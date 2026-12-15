/**
 * post-dispatcher.js
 * ==================
 * Cola de envio de posts con deduplicacion y reintentos.
 *
 * Flujo por cada post:
 *   1. Verificar si ya se proceso (dedup por URL).
 *   2. Entregar el post a los sinks habilitados (`SC.sinks.dispatch`), que
 *      gestionan sus propios reintentos y su estado por destino (SPEC-004).
 *   3. Actualizar estadisticas.
 */
/* global SC, StatsManager, DEFAULT_CONFIG, TelegramClient */
const PostDispatcher = {
  /**
   * Dominios admitidos. El crawler es un extractor de Meta: cualquier otro
   * host significa que el nodo no es un post nuestro (anuncio, redirect,
   * iframe, recurso suelto) y no debe salir hacia Telegram.
   */
  ALLOWED_HOSTS: [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "web.facebook.com",
    "fb.com",
    "fb.watch",
    "fbcdn.net",
    "instagram.com",
    "www.instagram.com",
    "instagr.am",
  ],

  /**
   * Valida que un post merece salir hacia Telegram.
   *
   * Rechaza, por orden de gravedad:
   *   - sin objeto o sin id
   *   - URL ausente o de un host que no es Meta
   *   - `posted_at` vacio (post sin fecha = relleno, no contenido)
   *   - autor de relleno: id "unknown", name "Unknown", o sin url Y sin avatar
   *   - cuerpo totalmente vacio: sin texto, sin adjuntos y sin metricas
   *   - atribucion fallida: el permalink pertenece a un perfil distinto del
   *     autor y el post no tiene contenido propio (sintoma de un comentario o
   *     de un nodo contenedor tratado como post).
   *
   * @param {object} post
   * @param {string} postUrl
   * @returns {{valid: boolean, reason: string}}
   */
  _validateInstagram(post, postUrl) {
    const id = String(post.id || post.code || post.post_user_id || "").trim();
    if (!id || id === "unknown") {
      return { valid: false, reason: "post IG sin id ni code" };
    }
    const url = String(postUrl || post.permalink_url || post.post_url || "").trim();
    if (!url) {
      return { valid: false, reason: "post IG sin URL" };
    }
    const hostOk = this.ALLOWED_HOSTS.some(
      (h) => url === h || url.startsWith(h + "/") || url.includes("://" + h + "/")
    );
    if (!hostOk) {
      return { valid: false, reason: "dominio no permitido: " + url.slice(0, 80) };
    }
    // Un post cuya captura fallo (`capture_failed`) se acepta A PROPOSITO:
    // no hay contenido que enviar, pero el requisito es que la URL del post
    // llegue igualmente a Telegram. `TelegramClient` detecta que es una
    // concha vacia y manda solo el enlace.
    if (post.capture_failed === true) {
      return { valid: true, reason: "" };
    }
    if (post.raw_data_available === false || post.status === "error") {
      return { valid: false, reason: "post IG sin datos (status=error)" };
    }
    return { valid: true, reason: "" };
  },

  validatePost(post, postUrl) {
    if (!post || typeof post !== "object") {
      return { valid: false, reason: "post vacio o no es un objeto" };
    }

    // Instagram tiene OTRO esquema: `user` en vez de `author`, y
    // like_count/comment_count en vez de reaction_count/comments_count.
    // Aplicarle las reglas de Facebook rechazaba TODOS los posts de IG.
    const esIg =
      String(post.platform || "").toLowerCase() === "instagram" ||
      /instagram\.com|instagr\.am/i.test(String(postUrl || post.permalink_url || ""));
    if (esIg) return this._validateInstagram(post, postUrl);

    const id = String(post.id || "").trim();
    if (!id || id === "unknown" || id === "null") {
      return { valid: false, reason: "post sin id" };
    }

    const url = String(postUrl || post.permalink_url || post.post_url || "").trim();
    if (!url) {
      return { valid: false, reason: "post sin URL" };
    }
    const hostOk = PostDispatcher.ALLOWED_HOSTS.some(
      (h) => url === h || url.startsWith(h + "/") || url.includes("://" + h + "/")
    );
    if (!hostOk) {
      return { valid: false, reason: "dominio no permitido: " + url.slice(0, 80) };
    }

    // `posted_at` NO es motivo suficiente para descartar. Medido sobre el
    // trafico real: las tarjetas del feed de Reels (`story_card_info`,
    // `story_overlays`) NO traen `creation_time` en ninguna parte, asi que un
    // reel con autor y video completos salia rejectado como "posted_at vacio".
    // La fecha solo pesa cuando va acompañada de un autor de relleno, que es
    // el caso que si indica un post sin datos.

    const author = post.author && typeof post.author === "object" ? post.author : {};
    const authorId = String(author.id || "").trim();
    const authorName = String(author.name || "").trim();
    const placeholderId = !authorId || authorId === "unknown";
    const placeholderName = !authorName || /^unknown$/i.test(authorName);
    const noIdentity = !author.url && !author.avatar;
    if (placeholderId && placeholderName) {
      return {
        valid: false,
        reason: post.posted_at
          ? "autor de relleno (unknown/Unknown)"
          : "autor de relleno y posted_at vacio",
      };
    }
    if (placeholderId && noIdentity) {
      return { valid: false, reason: "autor sin id ni identidad" };
    }
    if (placeholderName && noIdentity) {
      return { valid: false, reason: "autor Unknown y sin url/avatar" };
    }

    const hasBody = Boolean(post.text) || (post.attachments || []).length > 0;
    const hasMetrics = Boolean(
      post.reaction_count || post.comments_count || post.share_count
    );
    // Sin contenido pero CON autor real y URL, el post sigue siendo
    // aprovechable: son tarjetas de grupo/feed cuyo contenido llega en
    // fragmentos diferidos que pueden no haberse capturado. Se acepta y el
    // cliente de Telegram envia el enlace en lugar de un JSON vacio.
    // Solo se rechaza si ademas no hay identidad de autor.
    if (!hasBody && !hasMetrics && placeholderId && noIdentity) {
      return { valid: false, reason: "post sin texto, adjuntos, metricas ni autor" };
    }

    // El post debe pertenecer al autor que declara. Si el permalink apunta al
    // perfil de OTRO usuario y no hay contenido propio, el nodo es un
    // comentario o un contenedor mal promotes: se descarta.
    const vanity = PostDispatcher._vanityFromUrl(url);
    const authorVanity = PostDispatcher._vanityFromUrl(author.url || "");
    if (
      !hasBody &&
      post.original_post &&
      vanity &&
      authorVanity &&
      vanity !== authorVanity
    ) {
      return {
        valid: false,
        reason:
          "autor no coincide con el permalink (posible comentario): " +
          vanity +
          " vs " +
          authorVanity,
      };
    }

    return { valid: true, reason: "" };
  },

  /**
   * Extrae el nombre de usuario (vanity) de una URL de Facebook/Instagram.
   * Ignora rutas numericas (`profile.php?id=`) y dominios.
   * @param {string} url
   * @returns {string}
   */
  _vanityFromUrl(url) {
    const s = String(url || "");
    const m = s.match(/facebook\.com\/(?:pages\/)?([A-Za-z0-9._-]+)/i);
    if (m) return m[1].toLowerCase();
    const i = s.match(/instagram\.com\/([A-Za-z0-9._-]+)/i);
    return i ? i[1].toLowerCase() : "";
  },
  /** @type {Array<{post: object, postUrl: string, key: string, canonical: object|null, delivery: object|null}>} */
  _queue: [],

  /** @type {Set<string>} URLs ya procesadas en esta sesion */
  _seen: new Set(),

  /** @type {boolean} Procesando la cola */
  _processing: false,

  /** @type {object} Configuracion activa */
  _config: null,

  /** @type {Map<string, Map<string, object>>} Comentarios paginados pendientes por post_id */
  _commentsBuffer: new Map(),

  /** @type {number|null} Timer del delay de settle antes de procesar la cola */
  _settleTimer: null,

  /** @type {number|null} Timer de persistencia debounced de _seen (~1s) */
  _persistSeenTimer: null,

  /**
   * Validacion de entrega por plataforma (SPEC-015).
   * Para plataformas no-Meta consultan el `adapter.validate` (espera canonical/post@2);
   * FB/IG usan legacy `validatePost` (espera native).
   * @param {object} item
   * @returns {{valid: boolean, reason: string}}
   */
  validateForItem(item) {
    var platform = (item.delivery && item.delivery.platform) || null;
    var adapter = (platform && typeof SC !== "undefined" && SC && SC.registry)
      ? SC.registry.get(platform) : null;
    var isMeta = platform === "facebook" || platform === "instagram";
    var post = isMeta ? item.post : (item.canonical || item.post);
    var postUrl = item.postUrl;

    if (adapter && !isMeta && typeof adapter.validate === "function") {
      try {
        var r = adapter.validate(post, postUrl);
        if (r === true) return { valid: true, reason: "" };
        if (r && typeof r === "object") return { valid: !!r.valid, reason: r.reason || "" };
        return { valid: false, reason: "adapter.validate rechazo" };
      } catch (_) {
        return { valid: false, reason: "adapter.validate lanzo" };
      }
    }
    return this.validatePost(post, postUrl);
  },

  /**
   * Inicializa el dispatcher con la configuracion activa.
   * Devuelve una promesa que resuelve tras cargar el historial de URLs vistas
   * desde el storage (B-04).
   * @param {object} config
   * @returns {Promise<void>}
   */
  async init(config) {
    this._config = config;
    this._processing = false;
    // Recuperar URLs vistas del storage para dedup persistente (await para
    // asegurar que _seen esta poblado antes de cualquier enqueue).
    await this._loadSeen();
  },

  /**
   * Envia un post nuevo a la cola de procesamiento.
   * Espera un breve intervalo (settle) para aglutinar comentarios
   * paginados que Facebook envia en operaciones separadas justo despues.
   *
   * El dedup usa una clave CANONICA, no la URL tal cual. El mismo reel llega
   * por dos vias con URL ligeramente distintas (la del visor, construida por
   * nosotros, y la de Facebook en el feed, con barra final y query), y con la
   * URL en crudo se enviaba dos veces. La clave se deriva del id del video,
   * que es el unico identificador estable de un reel.
   *
   * @param {object} post     - Post normalizado (del PostExtractor).
   * @param {string} postUrl  - URL del post.
   * @param {object|null} [canonical] - Registro canónico `post@2` que calcula
   *   el adaptador (SPEC-003). Opcional y retrocompatible: la v2.16 no lo pasa
   *   y el dispatcher solo lo guarda en el item de la cola; hoy nadie más lo
   *   consume (los sinks lo usarán en SPEC-004/005).
   * @param {object|null} [delivery] - Pistas de entrega del adaptador
   *   (`{ filePrefix, linkOnly }`, SPEC-004 §4.5). Opcional y retrocompatible:
   *   los caminos DOM (`HTML_STORIES`/`IG_MEDIA`) siguen llamando con dos
   *   argumentos y el dispatcher las calcula con `SC.pipeline.hintsFor`.
   */
  enqueue(post, postUrl, canonical, delivery) {
    const key = this._dedupKey(post, postUrl);
    if (!key || this._seen.has(key)) {
      // El mismo reel puede llegar dos veces: el fragmento del scroll, que
      // no trae el .mp4, y el post del HTML, que si lo trae. Si el primero
      // aun esta en la cola (sin enviar), se sustituye por el mas completo.
      // Lo ya enviado no se toca, para no duplicar en destino.
      const slot = key ? this._queue.find((it) => it.key === key) : null;
      if (slot && this._richness(post) > this._richness(slot.post)) {
        slot.post = post;
        slot.postUrl = postUrl || slot.postUrl;
        if (canonical) slot.canonical = canonical;
        slot.delivery = this._deliveryFor(post, slot.postUrl, delivery);
        this._scheduleSettle();
        return;
      }
      StatsManager.increment("duplicate");
      return;
    }
    this._seen.add(key);
    this._persistSeen();

    this._queue.push({
      post,
      postUrl,
      key,
      canonical: canonical || null,
      delivery: this._deliveryFor(post, postUrl, delivery),
    });

    // Delay de settle: permite que lleguen los CommentsListComponentsPaginationQuery
    // de este post antes de que se procese la cola.
    this._scheduleSettle();
  },

  /**
   * Puntua cuanta informacionutil trae un post.
   *
   * Sirve para decidir si un post merece sustituir a otro del mismo id que
   * sigue pendiente: el .mp4 y el avatar solo existen en unas pocas rutas del
   * trafico, asi que el primero en llegar no siempre es el mas completo.
   *
   * @param {object} post
   * @returns {number} Mayor es mas completo.
   */
  _richness(post) {
    if (!post || typeof post !== "object") return 0;
    let n = 0;
    const author = post.author || {};
    if (author.name) n += 1;
    if (author.url) n += 2;
    if (author.avatar) n += 2;
    if (post.text) n += 1;
    if (post.posted_at) n += 1;
    for (const a of post.attachments || []) {
      if (!a) continue;
      if (/\.mp4/.test(a.url || "")) n += 4;
      if (a.thumbnail_url) n += 2;
      if (a.width && a.height) n += 1;
      if (a.duration_ms) n += 1;
      if (a.permalink_url) n += 1;
    }
    if (post.permalink_url) n += 1;
    return n;
  },

  /**
   * Resuelve las pistas de entrega de un post (`{ filePrefix, linkOnly }`).
   *
   * El pipeline las calcula y las pasa como 4.º argumento de `enqueue`. Si no
   * vienen (caminos DOM, que encolan con dos argumentos, o código previo a
   * SPEC-004) se piden a `SC.pipeline.hintsFor`, que localiza el adaptador por
   * el host de la URL. Si el pipeline no está cargado o algo falla se devuelve
   * `null`: el sink usará su comportamiento genérico.
   *
   * @param {object} post
   * @param {string} postUrl
   * @param {object|null} [delivery] - Pistas ya calculadas.
   * @returns {object|null}
   */
  _deliveryFor(post, postUrl, delivery) {
    if (delivery && typeof delivery === "object") return delivery;
    try {
      if (
        typeof SC !== "undefined" &&
        SC &&
        SC.pipeline &&
        typeof SC.pipeline.hintsFor === "function"
      ) {
        return SC.pipeline.hintsFor(post, postUrl);
      }
    } catch (_) {
      // Art. V: sin pistas se entrega como siempre, nunca se rompe la cola.
    }
    return null;
  },

  /**
   * Marca una URL como ya registrada (register respondio duplicado).
   * La URL se registra en _seen sin enviar.
   * @param {string} postUrl
   */
  markRegistered(postUrl) {
    const key = this._dedupKey({ permalink_url: postUrl }, postUrl) || String(postUrl);
    this._seen.add(key);
    this._persistSeen();
  },

  /**
   * Indica si una URL ya fue vista.
   * @param {string} postUrl
   * @returns {boolean}
   */
  isSeen(postUrl) {
    const key = this._dedupKey({ permalink_url: postUrl }, postUrl) || String(postUrl);
    return this._seen.has(key);
  },

  /**
   * Cantidad de URLs en el historial de vistas (dedup persistente).
   * @returns {number}
   */
  seenSize() {
    return this._seen.size;
  },

  /** Cantidad de posts pendientes en la cola de procesamiento. */
  queueLength() {
    return this._queue.length;
  },

  /**
   * Delay de settle (ms) para aglutinar comentarios paginados.
   * Lee session.settleMs; acepta la antigua session.commentSettleMs
   * por retrocompatibilidad con configuraciones guardadas (T4).
   */
  settleDelay(config) {
    const cfg = config || this._config || DEFAULT_CONFIG;
    return (cfg.session && (cfg.session.settleMs ?? cfg.session.commentSettleMs)) || 2500;
  },

  /**
   * Calcula la clave de deduplicacion de un post.
   *
   * Prioridad:
   *   1. Reels de Facebook por id de video. El mismo reel llega por dos vias
   *      con URL ligeramente distintas (la del visor, construida por nosotros,
   *      y la de Facebook en el feed, con barra final), y con la URL en crudo
   *      se enviaba dos veces. El id del video es el unico identificador
   *      estable.
   *   2. Cualquier otro: URL canonicalizada, sin query ni barra final.
   *
   * @param {object} post
   * @param {string} postUrl
   * @returns {string} clave, o "" si no hay nada con que identificar.
   */
  _dedupKey(post, postUrl) {
    const urlCandidates = [
      post && post.permalink_url,
      post && post.post_url,
      postUrl,
    ].filter(Boolean);

    // 1) Reels de Facebook por id de video.
    for (const u of urlCandidates) {
      const m = /^https?:\/\/(?:www\.|web\.|m\.)?facebook\.com\/reel\/(\d+)/i.exec(String(u));
      if (m) return "fb-reel:" + m[1];
    }
    // Sin permalink: reconstruir desde el id del video o del adjunto de video.
    // Solo VIDEO/REEL: un id de foto tambien es numerico y generaba una
    // clave de deduplicacion de reel que no existe.
    const ids = [];
    for (const a of (post && post.attachments) || []) {
      if (!a || !a.id) continue;
      const t = String(a.type || "").toLowerCase();
      if (t === "video" || t === "reel") ids.push(a.id);
    }
    for (const id of ids) {
      if (/^\d+$/.test(String(id))) return "fb-reel:" + id;
    }

    // 2) Otros: URL canonicalizada.
    const raw = urlCandidates[0] || postUrl;
    if (!raw) return "";
    try {
      const parsed = new URL(String(raw));
      parsed.hash = "";
      const path = parsed.pathname.replace(/\/+$/, "");
      return (parsed.hostname.replace(/^www\./, "") + path).toLowerCase();
    } catch (_) {
      return String(raw).replace(/\/+$/, "").toLowerCase();
    }
  },

  /**
   * Programa el procesado de la cola tras un intervalo de agrupacion.
   *
   * El margen deja tiempo a que lleguen las paginaciones de comentarios de
   * Facebook, que van en operaciones separadas justo despues del post.
   */
  _scheduleSettle() {
    if (this._settleTimer) return;
    const cfg = this._config || DEFAULT_CONFIG;
    const delay = (cfg.session && (cfg.session.settleMs ?? cfg.session.commentSettleMs)) || 2500;
    this._settleTimer = setTimeout(() => {
      this._settleTimer = null;
      this._processQueue();
    }, delay);
  },

  /**
   * Limpia el historial de URLs vistas. Util para pruebas limpias.
   */
  async clearSeen() {
    this._seen = new Set();
    await this._persistSeen();
  },


  // ------------------------------------------------------------------
  // PROCESAMIENTO DE LA COLA
  // ------------------------------------------------------------------

  async _processQueue() {
    if (this._processing) return;
    this._processing = true;

    while (this._queue.length > 0) {
      const item = this._queue.shift();
      await this._processItem(item);
    }

    this._processing = false;
  },

  async _processItem(item) {
    const { post, postUrl } = item;

    // Validacion de calidad ANTES de cualquier gasto (descargas de captions,
    // reintentos y envio). Un post sin autor real, sin fecha o de un dominio
    // que no es Meta no debe salir nunca hacia Telegram.
    const check = this.validateForItem(item);
    if (!check.valid) {
      // Un rechazo es un fallo de entrega: se cuenta en `rejected` para el
      // desglose Y en `failed`, que es el contador que dibuja el popup.
      // Antes solo se contaba `rejected`, asi que "Fallidos" se quedaba en 0
      // mientras la lista de "ultimos errores" si mostraba las URLs.
      const plat = (item.delivery && item.delivery.platform) || null;
      await StatsManager.incrementByPlatform(plat, "rejected");
      StatsManager.increment("rejected");
      StatsManager.increment("failed");
      await StatsManager.addError("validate", postUrl || "", check.reason, plat);
      StatsManager.addFailedUrl(postUrl);
      return;
    }

    // Fusionar comentarios paginados acumulados para este post,
    // deduplicando por id de comentario.
    this._mergeBufferedComments(post);

    // Descargar y convertir los captions de adjuntos de video/reel
    // (replica de reaper: get_text_from_url + srt_to_dict). Best-effort.
    // Solo si session.fetchCaptions esta activo (desactivado por defecto:
    // es una peticion propia a la red, Art. I).
    const cfg = this._config || DEFAULT_CONFIG;
    if (cfg.session && cfg.session.fetchCaptions) {
      try {
        await PostExtractor.enrichCaptions(post);
      } catch (_) {
        /* silencioso: si falla se conserva la captions_url original */
      }
    }

    StatsManager.increment("captured");
    // Por plataforma: capturas validas.
    const platform = (item.delivery && item.delivery.platform) || null;
    await StatsManager.incrementByPlatform(platform, "captured");

    // Entrega via los sinks habilitados (SPEC-004 §4.1 / RF-2).
    // El dispatcher ya NO conoce destinos concretos ni sus reintentos: solo
    // compone el item del contrato y lee el estado por sink que devuelve
    // `SC.sinks.dispatch`.
    const deliveryItem = {
      platform: (item.delivery && item.delivery.platform) || null,
      post: item.canonical || null, // post@2
      native: post, // payload nativo
      legacy: post, // FB/IG: el nativo ES el legacy congelado (ADR-002)
      url: postUrl,
      delivery: item.delivery || null, // pistas para el sink (filePrefix, linkOnly)
    };

    if (
      typeof SC === "undefined" ||
      !SC ||
      !SC.sinks ||
      typeof SC.sinks.dispatch !== "function"
    ) {
      // Contexto sin registro de sinks (tests que cargan el dispatcher solo):
      // se cuenta el fallo, no se lanza (Art. V).
      await StatsManager.increment("failed");
      await StatsManager.incrementByPlatform(platform, "failed");
      await StatsManager.addError("delivery", postUrl, "SC.sinks no disponible", platform);
      await StatsManager.addFailedUrl(postUrl);
      return;
    }

    const { results, anyOk } = await SC.sinks.dispatch(deliveryItem, cfg);

    // Contadores por sink (SPEC-004 T6).
    for (const sinkId of Object.keys(results)) {
      const status = results[sinkId];
      if (status === "ok") {
        await StatsManager.incrementBySink(sinkId, "sent_ok");
      } else if (status === "fail") {
        await StatsManager.incrementBySink(sinkId, "failed");
      }
      // "off" no se cuenta (no se ejecutó el sink).
    }

    if (anyOk === true) {
      await StatsManager.increment("sent_ok");
      await StatsManager.incrementByPlatform(platform, "sent_ok");
      return;
    }

    // Ningun sink entrego el post. Se distingue "hubo intento real" (algun
    // sink en "fail") de "no habia ningun destino habilitado" (todos "off"):
    // solo en el primer caso se avisa por Telegram, igual que en v2.16.
    await StatsManager.increment("failed");
    await StatsManager.incrementByPlatform(platform, "failed");

    const failedSinks = Object.keys(results || {}).filter(
      (id) => results[id] === "fail"
    );

    if (failedSinks.length > 0) {
      for (const id of failedSinks) {
        await StatsManager.addError(
          "send",
          postUrl,
          "entrega fallida tras reintentos (" + id + ")",
          platform
        );
      }
      await StatsManager.addFailedUrl(postUrl);
      this._notifyFailed(postUrl);
      return;
    }

    await StatsManager.addError("delivery", postUrl, "Ningun destino habilitado", platform);
    await StatsManager.addFailedUrl(postUrl);
  },

  // ------------------------------------------------------------------
  // HELPERS
  // ------------------------------------------------------------------

  // ------------------------------------------------------------------
  // COMENTARIOS PAGINADOS
  // ------------------------------------------------------------------

  /**
   * Fusiona en el post los comentarios paginados acumulados via
   * bufferComments(). Deduplica por id de comentario y limpia el buffer.
   * @param {object} post
   */
  _mergeBufferedComments(post) {
    const postId = String(post.id || "");
    if (!postId) return;

    // El post puede identificarse por id numerico mientras el comentario
    // llega con el pfbid (o al reves). Se intenta tambien por URL.
    const candidates = [postId];
    const urlKey = String(post.permalink_url || post.post_url || "")
      .split("?")[0]
      .replace(/\/+$/, "");
    if (urlKey && this._commentsByUrl && this._commentsByUrl.has(urlKey)) {
      for (const k of this._commentsByUrl.get(urlKey)) {
        if (!candidates.includes(k)) candidates.push(k);
      }
    }

    let buffered = new Map();
    for (const key of candidates) {
      const b = this._commentsBuffer.get(key);
      if (b) for (const [cid, c] of b) buffered.set(cid, c);
      this._commentsBuffer.delete(key);
    }
    if (!this._commentsByUrl) this._commentsByUrl = new Map();
    this._commentsByUrl.delete(urlKey);
    if (buffered.size === 0) return;

    const existing = new Set();
    if (Array.isArray(post.comments)) {
      for (const c of post.comments) {
        if (c && c.id) existing.add(c.id);
      }
    } else {
      post.comments = [];
    }
    for (const comment of buffered.values()) {
      if (comment && comment.id && !existing.has(comment.id)) {
        post.comments.push(comment);
        existing.add(comment.id);
      }
    }
  },

  /**
   * Acumula comentarios de un post hasta que su post llegue a la cola.
   *
   * Los comentarios viajan en operaciones independientes del post (y a veces
   * antes que el), asi que se bufferizan y se fusionan en
   * `_mergeBufferedComments()` al procesar el post.
   *
   * @param {string} postId  Id del post (numero o pfbid).
   * @param {Array<object>} comments
   * @param {string} [postUrl] URL del post, para poder reasociar por URL.
   */
  bufferComments(postId, comments, postUrl) {
    const id = String(postId || "").trim();
    if (!id || !Array.isArray(comments) || comments.length === 0) return;

    if (!this._commentsBuffer.has(id)) this._commentsBuffer.set(id, new Map());
    const bucket = this._commentsBuffer.get(id);

    // Indice por URL: permite reasociar si el post se identifica por pfbid
    // mientras el comentario llegue con el id numerico (o al reves).
    const urlKey = String(postUrl || "").split("?")[0].replace(/\/+$/, "");
    if (urlKey) {
      if (!this._commentsByUrl) this._commentsByUrl = new Map();
      if (!this._commentsByUrl.has(urlKey)) this._commentsByUrl.set(urlKey, new Set());
      this._commentsByUrl.get(urlKey).add(id);
    }

    for (const c of comments) {
      if (!c || !c.id) continue;
      // Dedup global por id de comentario (evita repetir al reintentar).
      if (!this._commentIds) this._commentIds = new Set();
      if (this._commentIds.has(c.id)) continue;
      this._commentIds.add(c.id);
      bucket.set(c.id, c);
    }

    // El registro global crecia sin limite en sesiones largas; se acota a los
    // ultimos COMMENT_IDS_MAX (el buffer por post ya evita duplicados Nearby).
    if (this._commentIds.size > 5000) {
      const excess = this._commentIds.size - 5000;
      let i = 0;
      for (const id of this._commentIds.keys()) {
        if (i++ >= excess) break;
        this._commentIds.delete(id);
      }
    }
  },

  /**
   * Notifica una URL fallida al grupo de Telegram (solo la URL).
   * Silencioso: si no hay telegram configurado, no hace nada.
   * @param {string} postUrl
   */
  _notifyFailed(postUrl) {
    if (!postUrl) return;
    const cfg = this._config || DEFAULT_CONFIG;
    const delivery = cfg.delivery || {};
    const telegram = (delivery.telegram && delivery.telegram.token && delivery.telegram.chatId)
      ? delivery.telegram
      : null;
    if (!telegram) return;

    // TODO(SPEC-004): mover al sink cuando exista notificación genérica.
    TelegramClient.sendMessage(telegram.token, telegram.chatId, postUrl).catch(() => {
      // No propagar errores de notificacion: el flujo principal ya termino.
    });
  },

  _sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  },

  // ------------------------------------------------------------------
  // PERSISTENCIA DEL SET DE URLs VISTAS
  // ------------------------------------------------------------------

  async _loadSeen() {
    try {
      const result = await browser.storage.local.get("fb_seen_urls");
      const arr = result.fb_seen_urls || [];
      this._seen = new Set(arr);
    } catch (_) {
      this._seen = new Set();
    }
  },

  async _persistSeen() {
    // Debounce ~1s: no saturar storage con escrituras repetidas en racha (B-04).
    if (this._persistSeenTimer) return;
    this._persistSeenTimer = setTimeout(async () => {
      this._persistSeenTimer = null;
      try {
        const arr = Array.from(this._seen);
        const trimmed = arr.length > 5000 ? arr.slice(arr.length - 5000) : arr;
        await browser.storage.local.set({ fb_seen_urls: trimmed });
      } catch (_) {
        // Ignorar errores de storage
      }
    }, 1000);
  },
};
