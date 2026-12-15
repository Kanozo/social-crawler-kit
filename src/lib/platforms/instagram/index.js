/**
 * index.js — Adaptador de Instagram (SPEC-003).
 * =============================================
 * Registra Instagram en `SC.registry` con el contrato de adaptador de SPEC-003
 * (§4.1). El núcleo no conoce nada de Instagram: todo lo específico de la red
 * vive aquí y en `ig-post-extractor.js`.
 *
 * Estado de la migración (SPEC-003):
 *   - Tarea 5 (esta): `hosts`, `network` (incluida `operation`), `parse`,
 *     `extract`, `validate`, `dedupKey`, `normalize` a `post@2` y
 *     `legacyPayload`.
 *   - La extracción NO se reescribe: `extract` llama a
 *     `IgPostExtractor.extractFromFragments`, exactamente igual que
 *     `processInstagramResponse` de la v2.16.
 *   - `validate` es una EXTRACCIÓN literal de la rama de Instagram de la
 *     v2.16 (`PostDispatcher._validateInstagram`) y `dedupKey` de
 *     `PostDispatcher._dedupKey` sin la parte de reels de Facebook. Los tests
 *     de caracterización comparan ambos lado a lado. El adaptador NO depende
 *     del dispatcher.
 *
 * Diferencias de forma con Facebook (mismo esquema de salida `post@2`):
 *   - El autor es `user`/`owner` (no `author`), con `username` como handle.
 *   - Las métricas son `like_count`/`comment_count` (no `reaction_count`/…).
 *   - Los medios vienen en `image_versions2`/`video_versions`/`carousel_media`
 *     ya normalizados por el extractor, no en `attachments`.
 *
 * Un adaptador no importa código de otro (Art. VI): los helpers (`toUtc`,
 * `toCount`, `toInt`, `mediaType`, …) se duplican aquí a propósito.
 */
/* global SC, GraphQLParser, IgPostExtractor */

(function () {
  "use strict";

  /** Permalinks válidos de Instagram (rama IG de `ALLOWED_HOSTS`, v2.16). */
  var HOSTS = ["instagram.com", "www.instagram.com", "instagr.am"];

  /** Respuestas de Instagram que el interceptor debe leer. */
  var NETWORK_URLS = [
    "https://*.instagram.com/api/graphql*",
    "https://*.instagram.com/graphql/*",
  ];

  // ------------------------------------------------------------------
  // OPERACIÓN (nombre legible de la petición)
  // ------------------------------------------------------------------

  /**
   * Nombre de la operación de la petición.
   *
   * Instagram no manda `fb_api_req_friendly_name`: el nombre útil es el último
   * segmento del path (`/api/graphql` → `"graphql"`).
   *
   * @param {object} details - Objeto de webRequest.onBeforeRequest.
   * @returns {string} Nombre de la operación, o "unknown".
   */
  function extractOperation(details) {
    try {
      const url = new URL(String((details && details.url) || ""));
      const segments = url.pathname.split("/").filter(Boolean);
      return segments.length ? segments[segments.length - 1] : "unknown";
    } catch (_) {
      return "unknown";
    }
  }

  // ------------------------------------------------------------------
  // PARSEO DE LA RESPUESTA
  // ------------------------------------------------------------------

  /**
   * Parsea un cuerpo de respuesta de Instagram.
   *
   * `GraphQLParser` es genérico (Relay JSON + NDJSON incrementales), no de
   * Facebook: se reutiliza tal cual.
   *
   * @param {string} raw - Cuerpo crudo de la respuesta.
   * @param {object} [ctx] - Contexto del pipeline (`operation`, `url`, …).
   * @returns {{kind: string, fragments: object[], raw: string}} Respuesta parseada.
   */
  function parse(raw, ctx) {
    try {
      if (typeof raw !== "string" || raw.trim() === "") {
        return { kind: "graphql", fragments: [], raw: "" };
      }
      return { kind: "graphql", fragments: GraphQLParser.parse(raw) || [], raw: raw };
    } catch (_) {
      // Art. V: un fallo de parseo jamás se propaga.
      return { kind: "graphql", fragments: [], raw: typeof raw === "string" ? raw : "" };
    }
  }

  // ------------------------------------------------------------------
  // EXTRACCIÓN
  // ------------------------------------------------------------------

  /**
   * Construye el nativo de reserva cuando la captura de un media falla.
   *
   * Réplica literal de `_enqueueIgFallback` (v2.16): el requisito es explícito
   * — *cuando la captura falla se envía la URL* —, así que se encola una concha
   * con `capture_failed: true` y `raw_data_available: false`. El sink detecta
   * que no hay contenido y manda solo el enlace.
   *
   * Se conserva la condición original para el respaldo por página
   * (`pageUrl.indexOf("instagram.com") === 0`, sin esquema), que en la práctica
   * casi nunca se cumple: el respaldo real es siempre el `code`.
   *
   * @param {object} node - Nodo media original (o sus datos ya desenvueltos).
   * @param {string} pageUrl - URL de la página/respuesta.
   * @returns {object|null} Nativo de reserva, o null si no hay ni `code`.
   */
  function buildFallback(node, pageUrl) {
    const code = node && (node.code || node.shortcode || node.short_code);
    const pk = node && (node.pk || node.id);
    const permalink =
      (code && "https://www.instagram.com/p/" + code + "/") ||
      (String(pageUrl || "").indexOf("instagram.com") === 0 ? pageUrl : "") ||
      "";

    if (!permalink) return null; // sin ninguna referencia no hay nada que enviar

    return {
      platform: "instagram",
      id: pk ? String(pk) : code ? String(code) : undefined,
      code: code || undefined,
      permalink_url: permalink,
      post_url: permalink,
      status: "error",
      raw_data_available: false,
      capture_failed: true,
    };
  }

  /**
   * Extrae posts de una respuesta ya parseada.
   *
   * Misma llamada que `processInstagramResponse` de la v2.16. Los media que el
   * extractor reconoce por firma pero no logra normalizar NO se pierden: se
   * emiten con el fallback de `_enqueueIgFallback` para que al menos llegue su
   * URL (ver `buildFallback`).
   *
   * Instagram no manda comentarios paginados por esta vía, así que `comments`
   * siempre va vacío (se mantiene el canal del contrato por uniformidad).
   *
   * @param {{kind: string, fragments: object[]}} parsed
   * @param {object} [ctx] - Contexto del pipeline (`operation`, `url`, …).
   * @returns {{natives: object[], comments: object[], diagnostics: Object}}
   *   `diagnostics` es la bolsa libre que el pipeline copia al resumen y que la
   *   popup muestra como contadores (T6c). Instagram no tiene analizador propio:
   *   solo aporta el número de fragmentos.
   */
  function extract(parsed, ctx) {
    try {
      if (!parsed || typeof parsed !== "object") {
        return { natives: [], comments: [], diagnostics: {} };
      }

      const fragments = Array.isArray(parsed.fragments) ? parsed.fragments : [];
      const pageUrl = (ctx && ctx.url) || "";

      const natives = IgPostExtractor.extractFromFragments(fragments, pageUrl) || [];

      // Segunda pasada acotada: media identificables cuyo post se quedó por el
      // camino (normalización nula o sin id ni URL) salen con el fallback.
      const seen = Object.create(null);
      for (const post of natives) {
        if (post && post.id !== undefined && post.id !== null) seen[String(post.id)] = true;
      }

      for (const fragment of fragments) {
        const candidates = IgPostExtractor.findMediaNodes(fragment, { limit: 20 }) || [];
        for (const candidate of candidates) {
          if (!candidate) continue;
          const media = candidate.media || {};
          const mediaKey = String(media.pk || media.code || media.id || "");
          if (mediaKey && seen[mediaKey]) continue;

          let post = null;
          try {
            post = IgPostExtractor.normalize(candidate.node, pageUrl);
          } catch (_) {
            post = null;
          }
          // Si el extractor sí lo normalizó, ya está en `natives`.
          if (post && (post.id || post.post_url)) continue;

          // Los datos del media son la fuente del `code`/`pk`; el envoltorio
          // Relay (`xig_polaris_media`) puede no exponerlos en su raíz.
          const fallback =
            buildFallback(media, pageUrl) || buildFallback(candidate.node, pageUrl);
          if (!fallback) continue;

          const fbKey = String(fallback.id || fallback.permalink_url);
          if (seen[fbKey]) continue;
          seen[fbKey] = true;
          natives.push(fallback);
        }
      }

      return {
        natives: natives,
        comments: [],
        diagnostics: { fragments: fragments.length },
      };
    } catch (_) {
      // Un extractor que lanza no puede tumbar la captura (Art. V).
      return { natives: [], comments: [], diagnostics: {} };
    }
  }

  // ------------------------------------------------------------------
  // VALIDACIÓN (extracción literal de la rama IG de la v2.16)
  // ------------------------------------------------------------------

  /**
   * Valida que un post de Instagram merece salir hacia los sinks.
   *
   * EXTRACCIÓN de `PostDispatcher._validateInstagram` (SPEC-003 §4.5): mismos
   * mensajes, mismo orden de comprobaciones y misma lista de hosts (la del
   * propio adaptador).
   *
   * Detalles del comportamiento heredado:
   *   - El id puede venir en `id`, `code` o `post_user_id`.
   *   - `capture_failed: true` se acepta A PROPÓSITO: no hay contenido, pero el
   *     requisito es que la URL llegue igualmente.
   *   - `status: "error"` / `raw_data_available: false` se rechazan (salvo que
   *     vengan con `capture_failed`).
   *
   * Única diferencia: el dispatcher nunca ve `null` (`validatePost` lo ataja
   * antes), el adaptador sí. Se ataja aquí para no lanzar; el resto de entradas
   * —incluidas primitivas— produce exactamente lo mismo que la referencia.
   *
   * @param {object} post
   * @param {string} postUrl
   * @returns {{valid: boolean, reason: string}}
   */
  function validate(post, postUrl) {
    if (post === null || post === undefined) {
      return { valid: false, reason: "post vacio o no es un objeto" };
    }

    const id = String(post.id || post.code || post.post_user_id || "").trim();
    if (!id || id === "unknown") {
      return { valid: false, reason: "post IG sin id ni code" };
    }
    const url = String(postUrl || post.permalink_url || post.post_url || "").trim();
    if (!url) {
      return { valid: false, reason: "post IG sin URL" };
    }
    const hostOk = HOSTS.some(
      (h) => url === h || url.startsWith(h + "/") || url.includes("://" + h + "/")
    );
    if (!hostOk) {
      return { valid: false, reason: "dominio no permitido: " + url.slice(0, 80) };
    }
    // Un post cuya captura falló (`capture_failed`) se acepta A PROPÓSITO:
    // no hay contenido que enviar, pero el requisito es que la URL del post
    // llegue igualmente a destino. El sink detecta que es una concha vacía y
    // manda solo el enlace.
    if (post.capture_failed === true) {
      return { valid: true, reason: "" };
    }
    if (post.raw_data_available === false || post.status === "error") {
      return { valid: false, reason: "post IG sin datos (status=error)" };
    }
    return { valid: true, reason: "" };
  }

  // ------------------------------------------------------------------
  // DEDUPLICACIÓN (extracción literal de la rama no-reel de la v2.16)
  // ------------------------------------------------------------------

  /**
   * Calcula la clave de deduplicación de un post de Instagram.
   *
   * EXTRACCIÓN de `PostDispatcher._dedupKey` SIN la lógica de reels de
   * Facebook (`fb-reel:<id>`): esa regla es exclusiva de FB, donde el video id
   * es el único identificador estable. En Instagram el permalink canónico ya
   * es estable.
   *
   * URL canonicalizada: sin hash, sin query, sin barra final y host sin `www.`,
   * en minúsculas. Prioridad: `permalink_url` → `post_url` → URL de la página.
   *
   * @param {object} post
   * @param {string} postUrl
   * @returns {string} clave, o "" si no hay nada con que identificar.
   */
  function dedupKey(post, postUrl) {
    const urlCandidates = [
      post && post.permalink_url,
      post && post.post_url,
      postUrl,
    ].filter(Boolean);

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
  }

  // ------------------------------------------------------------------
  // ENTREGA: acrónimo de fichero y política "solo enlace" (SPEC-004 §4.5)
  // ------------------------------------------------------------------

  /**
   * Acrónimo con el que el sink nombra los ficheros de esta red
   * (`ig-<id>.json`). El sink NO adivina la plataforma: la lee de aquí.
   */
  const FILE_PREFIX = "ig";

  /**
   * URL de reel deducible de un nativo.
   *
   * MOVED VERBATIM desde `TelegramClient._reelUrlFor` de la v2.16, que era la
   * MISMA función para Facebook e Instagram (SPEC-004 tarea 4: cero cambios de
   * comportamiento). En tráfico real de Instagram es una rama muerta: los
   * nativos de IG no traen `attachments` ni permalinks `/reel/<id>` de
   * Facebook. Se conserva literal a propósito; si algún día se quiere limpiar,
   * que sea con golden files de CA-1 delante.
   *
   * @param {object} native
   * @param {string} postUrl
   * @returns {string|null}
   */
  function reelUrlFor(native, postUrl) {
    const candidates = [
      native && native.permalink_url,
      native && native.post_url,
      postUrl,
    ].filter(Boolean);
    for (const u of candidates) {
      const m = /^https?:\/\/(?:www\.|web\.|m\.)?facebook\.com\/reel\/(\d+)/i.exec(String(u));
      if (m) return "https://www.facebook.com/reel/" + m[1];
    }
    const ids = [];
    for (const a of (native && native.attachments) || []) {
      if (!a || !a.id) continue;
      const t = String(a.type || "").toLowerCase();
      if (t === "video" || t === "reel") ids.push(a.id);
    }
    for (const id of ids) {
      if (/^\d+$/.test(String(id))) return "https://www.facebook.com/reel/" + id;
    }
    return null;
  }

  /**
   * Indica que un post no trae NADA aprovechable, ni siquiera en su JSON.
   *
   * MOVED VERBATIM desde `TelegramClient._isEmptyShell` de la v2.16. Mira los
   * campos de Instagram (`caption`, `like_count`, `comment_count`,
   * `video_versions`, `image_versions`, `thumbnail`) y también los de Facebook,
   * porque `IgPostExtractor` puede emitir `attachments`. Sin mirar los campos
   * de IG, un reel con 1.200 likes y vídeo pero sin pie parecía una concha
   * vacía y se perdían sus métricas.
   *
   * @param {object} native
   * @returns {boolean}
   */
  function isEmptyShell(native) {
    if (!native || typeof native !== "object") return true;
    if (native.text && String(native.text).trim()) return false;
    if (native.caption && String(native.caption).trim()) return false;

    if (
      (native.reaction_count || 0) > 0 ||
      (native.comments_count || 0) > 0 ||
      (native.like_count || 0) > 0 ||
      (native.comment_count || 0) > 0
    ) {
      return false;
    }
    if ((native.share_count || 0) > 0) return false;

    for (const a of native.attachments || []) {
      if (a && (a.url || a.thumbnail_url)) return false;
    }
    if (native.thumbnail && String(native.thumbnail).trim()) return false;
    for (const v of native.video_versions || []) {
      if (v && (v.url || v.src)) return false;
    }
    for (const v of native.image_versions || []) {
      if (v && (v.url || v.src)) return false;
    }
    return true;
  }

  /**
   * Indica que el JSON de un reel es inservible y conviene enviar su URL.
   *
   * MOVED VERBATIM desde `TelegramClient._isUselessReel` de la v2.16. Los dos
   * casos medidos: autor ausente (`user`/`owner` en Instagram) y adjunto de
   * vídeo vacío. Las métricas (`like_count`/`comment_count`) y el texto
   * (`caption`/`text`) salvan siempre el JSON.
   *
   * @param {object} native
   * @returns {boolean}
   */
  function isUselessReel(native) {
    if (!native || typeof native !== "object") return false;

    const tieneMetricas =
      (native.reaction_count || 0) > 0 ||
      (native.comments_count || 0) > 0 ||
      (native.like_count || 0) > 0 ||
      (native.comment_count || 0) > 0;
    const tieneTexto =
      !!(native.text && String(native.text).trim()) ||
      !!(native.caption && String(native.caption).trim());

    const author = native.author || native.user;
    const sinAutor =
      !author ||
      (!author.name && !author.id && !author.username && !author.pk) ||
      String(author.name || author.username || "").toLowerCase() === "unknown" ||
      String(author.id || author.pk || "").toLowerCase() === "unknown";
    if (sinAutor && !tieneMetricas && !tieneTexto) return true;

    for (const a of native.attachments || []) {
      if (!a) continue;
      const type = String(a.type || "").toLowerCase();
      const esVideoOReel = type === "video" || type === "reel";
      if (!esVideoOReel) continue;

      const sinUrl = !a.url;
      const sinPermalink = !a.permalink_url;
      const sinThumb = !a.thumbnail_url;
      const sinCaption = !a.caption || a.caption.length === 0;
      if (sinUrl && sinPermalink && sinThumb && sinCaption) {
        if (!tieneMetricas && !tieneTexto) return true;
      }
    }

    for (const lista of [native.video_versions, native.image_versions]) {
      for (const v of lista || []) {
        if (!v) continue;
        const vUrl = v.url || v.src;
        if (vUrl && String(vUrl).trim()) return false;
      }
    }
    if (native.thumbnail && String(native.thumbnail).trim()) return false;

    return false;
  }

  /**
   * Indica si el post pertenece a una red de Meta (Facebook o Instagram).
   *
   * MOVED VERBATIM desde `TelegramClient._esMeta` de la v2.16. Se conserva la
   * doble comprobación (campo `platform` y dominio de la URL) porque el
   * resultado cambia: un permalink `instagr.am` no casa con el regex, y sin el
   * campo `platform` la v2.16 enviaba JSON en vez de enlace. Cambiarlo sería
   * cambiar el comportamiento, no el diseño.
   *
   * @param {object} native
   * @param {string} postUrl
   * @returns {boolean}
   */
  function esMeta(native, postUrl) {
    const platform = String((native && native.platform) || "").toLowerCase();
    if (platform === "instagram" || platform === "facebook") return true;
    const url = String(
      (native && (native.permalink_url || native.post_url)) || postUrl || ""
    );
    return /facebook\.com|instagram\.com|fb\.com|fb\.me/i.test(url);
  }

  /**
   * Decide si un post debe entregarse SOLO como enlace (SPEC-004 §4.5).
   *
   * Es la política que vivía en `TelegramClient.sendPost` de la v2.16, movida
   * tal cual:
   *
   *   1. reel con id de vídeo deducible e inservible como JSON → URL del reel;
   *   2. concha vacía (en Instagram: `capture_failed`, nodo sin contenido) →
   *      URL del post, solo si `esMeta` lo confirma.
   *
   * Pura y NUNCA lanza: cualquier fallo devuelve `null` (JSON), el camino
   * seguro (Art. V).
   *
   * @param {object} native
   * @param {object|null} _post - Registro canónico (por contrato; no se usa).
   * @param {string} url - Permalink canónico del post.
   * @returns {string|null} URL a enviar como mensaje, o null para enviar JSON.
   */
  function linkOnly(native, _post, url) {
    try {
      const reelUrl = reelUrlFor(native, url);
      if (reelUrl && isUselessReel(native)) return reelUrl;
      if (!reelUrl && isEmptyShell(native) && esMeta(native, url)) {
        return typeof url === "string" && url ? url : null;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // NORMALIZACIÓN AL ESQUEMA CANÓNICO post@2
  // ------------------------------------------------------------------

  /** Forma canónica de una fecha UTC (`schemas/post.v2.schema.json`). */
  const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

  /**
   * @param {*} value
   * @returns {string|null} El string si es no vacío; si no, null.
   */
  function strOrNull(value) {
    return typeof value === "string" && value ? value : null;
  }

  /**
   * Identificador no vacío como string.
   * @param {*} value
   * @returns {string|null}
   */
  function idOrNull(value) {
    if (value === null || value === undefined || value === "") return null;
    return String(value);
  }

  /**
   * Contador canónico: entero >= 0 o null (nunca negativo ni fraccionario).
   * @param {*} value
   * @returns {number|null}
   */
  function toCount(value) {
    if (typeof value === "number") {
      return isFinite(value) && value >= 0 ? Math.round(value) : null;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      return parseInt(value.trim(), 10);
    }
    return null;
  }

  /**
   * Entero canónico (dimensiones, duración, profundidad): entero o null.
   * @param {*} value
   * @returns {number|null}
   */
  function toInt(value) {
    if (typeof value === "number") {
      return isFinite(value) ? Math.round(value) : null;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      return parseInt(value.trim(), 10);
    }
    return null;
  }

  /**
   * Convierte una fecha del nativo de Instagram a UTC ISO-8601 (`...Z`).
   *
   * HIPÓTESIS (misma duda abierta que en el adaptador de Facebook, SPEC-003
   * §9): la forma real de las fechas de IG no está verificada en tráfico real
   * (pendiente de fixtures de SPEC-002, CA-3). Lo sabido: `taken_at` llega en
   * epoch de SEGUNDOS en las respuestas de red, y los items del feed que no lo
   * traen se decodifican desde el `pk` con el epoch de Instagram
   * (`_IG_EPOCH_MS = 1314220021721`, ver `memory.md`). `IgPostExtractor`
   * entrega `posted_at` ya formateado como hora de La Habana SIN offset, así
   * que hoy la rama de "string sin offset" es la que se usa en la práctica.
   *
   * Reglas: número = epoch (ms si > 1e12, si no segundos); string con
   * offset/Z = `Date.parse`; string sin offset = hora local del navegador.
   * Si no se puede parsear → null.
   *
   * @param {*} value
   * @returns {string|null}
   */
  function toUtc(value) {
    if (value === null || value === undefined || value === "") return null;

    if (typeof value === "number") {
      if (!isFinite(value)) return null;
      const ms = value > 1e12 ? value : value * 1000;
      const d = new Date(ms);
      return isNaN(d.getTime()) ? null : d.toISOString();
    }

    if (typeof value === "string") {
      const s = value.trim();
      if (!s) return null;
      const t = Date.parse(s);
      if (isNaN(t)) return null;
      return new Date(t).toISOString();
    }

    return null;
  }

  /**
   * Mapea un tipo de media de Instagram al enum canónico
   * `image|video|gif|audio|link`. Desconocido → `link` (nunca fuera del enum).
   * @param {*} rawType
   * @returns {"image"|"video"|"gif"|"audio"|"link"}
   */
  function mediaType(rawType) {
    const t = String(rawType || "").toLowerCase();
    if (t.includes("gif") || t.includes("animated")) return "gif";
    if (t.includes("audio")) return "audio";
    if (t.includes("photo") || t === "image") return "image";
    if (t.includes("video") || t.includes("reel") || t.includes("short")) return "video";
    return "link";
  }

  /**
   * `source.via` solo admite `network|dom|ssr` (schema post@2).
   * @param {*} via
   * @returns {"network"|"dom"|"ssr"}
   */
  function normalizeVia(via) {
    return via === "dom" || via === "ssr" ? via : "network";
  }

  /**
   * `captured_at`: se respeta `ctx.now` si ya es UTC ISO-8601 válido.
   * @param {object} ctx
   * @returns {string}
   */
  function capturedAt(ctx) {
    const now = ctx.now;
    if (typeof now === "string" && UTC_ISO.test(now) && !isNaN(Date.parse(now))) {
      return now;
    }
    return new Date().toISOString();
  }

  /**
   * Texto del post: `caption` (string o `{ text }` de la forma Relay cruda) y,
   * si no hay, `text`.
   *
   * OJO: en el nativo que emite `IgPostExtractor`, `caption` es el
   * `accessibility_caption` (descripción de accesibilidad) y `text` es el pie
   * real; en el nodo crudo de IG, `caption` es el pie (`{ text }`). Se respeta
   * el orden pedido por SPEC-003 (§4.5) — `caption` primero — a la espera de
   * fixtures reales (CA-3) que confirmen cuál llega en cada superficie.
   *
   * @param {object} native
   * @returns {string|null}
   */
  function textOf(native) {
    const caption = native.caption;
    if (typeof caption === "string" && caption) return caption;
    if (caption && typeof caption === "object") {
      const text = strOrNull(caption.text);
      if (text) return text;
    }
    return strOrNull(native.text);
  }

  /**
   * Handle canónico de Instagram: `username` (o `handle`), sin `@`.
   * @param {object} user
   * @returns {string|null}
   */
  function authorHandle(user) {
    const raw = strOrNull(user.username) || strOrNull(user.handle);
    if (!raw) return null;
    return raw.replace(/^@/, "") || null;
  }

  /**
   * Autor canónico. El nativo de IG usa `user`/`owner`; los comentarios del
   * extractor traen `user: { id, username, is_verified }`.
   * @param {object} user
   * @returns {object}
   */
  function normalizeAuthor(user) {
    const u = user && typeof user === "object" ? user : {};
    const handle = authorHandle(u);
    return {
      id: idOrNull(u.id) || idOrNull(u.pk),
      handle: handle,
      name: strOrNull(u.full_name) || strOrNull(u.name),
      // El extractor no emite la URL del perfil; se construye del handle, que
      // es un permalink público estable (`instagram.com/<usuario>`).
      url:
        strOrNull(u.url) ||
        strOrNull(u.profile_url) ||
        (handle ? "https://www.instagram.com/" + handle : null),
      avatar:
        strOrNull(u.avatar) ||
        strOrNull(u.profile_pic_url) ||
        strOrNull(u.profile_image_uri),
      verified: !!u.is_verified,
    };
  }

  /**
   * Lista de versiones (`{ url, width, height }`) de un nodo de imagen/video.
   * Acepta la forma ya normalizada por el extractor (`image_versions`) y la
   * cruda de Instagram (`image_versions2.candidates`).
   * @param {object} node
   * @param {string} normalizedKey
   * @param {string} rawKey
   * @returns {object[]}
   */
  function versionList(node, normalizedKey, rawKey) {
    if (!node || typeof node !== "object") return [];
    const normalized = node[normalizedKey];
    if (Array.isArray(normalized)) return normalized;
    const raw = node[rawKey];
    if (raw && typeof raw === "object" && Array.isArray(raw.candidates)) {
      return raw.candidates;
    }
    if (Array.isArray(raw)) return raw;
    return [];
  }

  /**
   * Primera versión con URL usable.
   * @param {object[]} versions
   * @returns {string|null}
   */
  function firstUrl(versions) {
    for (const v of versions) {
      const url = strOrNull(v && v.url);
      if (url) return url;
    }
    return null;
  }

  /**
   * Texto alternativo de un media (accesibilidad o pie del nodo).
   * @param {object} node
   * @returns {string|null}
   */
  function altOf(node) {
    if (!node || typeof node !== "object") return null;
    return (
      strOrNull(node.alt) ||
      strOrNull(node.accessibility_caption) ||
      strOrNull(node.caption)
    );
  }

  /**
   * Entradas canónicas de media de UN nodo (post suelto o hijo de carrusel).
   * @param {object} node
   * @returns {object[]}
   */
  function mediaFromNode(node) {
    const out = [];
    if (!node || typeof node !== "object") return out;

    const videos = versionList(node, "video_versions", "video_versions");
    const images = versionList(node, "image_versions", "image_versions2");
    const thumbnail = strOrNull(node.thumbnail) || firstUrl(images);

    if (videos.length) {
      const v = videos[0] || {};
      out.push({
        type: "video",
        url: firstUrl(videos),
        thumbnail_url: thumbnail,
        width: toInt(v.width),
        height: toInt(v.height),
        duration_ms: toInt(
          typeof node.video_duration === "number" ? node.video_duration * 1000 : node.duration_ms
        ),
        alt: altOf(node),
        title: null,
      });
    } else if (images.length) {
      // Un vídeo suele traer `image_versions2`: es su póster, no un medio
      // adicional, así que solo se emite la imagen cuando no hay vídeo.
      const img = images[0] || {};
      out.push({
        type: "image",
        url: firstUrl(images),
        // La primera versión de IG es la mayor: la última sirve de miniatura.
        thumbnail_url: images.length > 1 ? firstUrl(images.slice(-1)) : null,
        width: toInt(img.width),
        height: toInt(img.height),
        duration_ms: null,
        alt: altOf(node),
        title: null,
      });
    }

    return out;
  }

  /**
   * Adjuntos canónicos de Instagram.
   *
   * Prioridad:
   *   1. Un array `attachments`/`media` ya en forma FB: se mapea tal cual.
   *   2. `carousel_media`: media de cada hijo.
   *   3. `video_versions`/`image_versions2` del propio nodo.
   *
   * `type` siempre cae dentro de `image|video|gif|audio|link`.
   *
   * @param {object} native
   * @returns {object[]}
   */
  function normalizeMedia(native) {
    const explicit = Array.isArray(native.attachments)
      ? native.attachments
      : Array.isArray(native.media)
        ? native.media
        : [];

    if (explicit.length) {
      const out = [];
      for (const att of explicit) {
        if (!att || typeof att !== "object") continue;
        out.push({
          type: mediaType(att.type),
          url: strOrNull(att.url),
          thumbnail_url: strOrNull(att.thumbnail_url),
          width: toInt(att.width),
          height: toInt(att.height),
          duration_ms: toInt(att.duration_ms),
          alt: strOrNull(att.alt) || strOrNull(att.caption),
          title: strOrNull(att.title),
        });
      }
      return out;
    }

    const carousel = Array.isArray(native.carousel_media) ? native.carousel_media : [];
    if (carousel.length) {
      const out = [];
      for (const child of carousel) {
        for (const entry of mediaFromNode(child)) out.push(entry);
      }
      return out;
    }

    return mediaFromNode(native);
  }

  /**
   * Hashtags canónicos: `[{ tag }]` o `["tag"]` → `["tag"]`, sin vacíos.
   * @param {object[]|string[]} hashtags
   * @returns {string[]}
   */
  function normalizeHashtags(hashtags) {
    return (Array.isArray(hashtags) ? hashtags : [])
      .map((h) => (h && typeof h === "object" ? h.tag : h))
      .filter(Boolean)
      .map(String);
  }

  /**
   * Menciones canónicas. El nativo de IG no las emite; se mantiene el campo
   * por uniformidad con el esquema.
   * @param {object[]} mentions
   * @returns {object[]}
   */
  function normalizeMentions(mentions) {
    const out = [];
    for (const m of Array.isArray(mentions) ? mentions : []) {
      if (!m || typeof m !== "object") continue;
      out.push({
        id: idOrNull(m.id) || idOrNull(m.pk),
        handle: authorHandle(m),
        name: strOrNull(m.full_name) || strOrNull(m.name),
        url: strOrNull(m.url),
      });
    }
    return out;
  }

  /**
   * Post original (repost/compartido) canónico, si el nativo lo trae.
   * @param {object} original
   * @returns {object|null}
   */
  function normalizeOriginal(original) {
    if (!original || typeof original !== "object") return null;
    return {
      platform: "instagram",
      id: idOrNull(original.id) || idOrNull(original.pk),
      url: strOrNull(original.permalink_url) || strOrNull(original.post_url),
      author: normalizeAuthor(original.author || original.user || original.owner),
      text: textOf(original),
      posted_at: toUtc(original.posted_at || original.taken_at),
    };
  }

  /**
   * Comentarios canónicos. El extractor los emite como `{ text, user }`.
   * @param {object[]} comments
   * @returns {object[]}
   */
  function normalizeComments(comments) {
    const out = [];
    for (const c of Array.isArray(comments) ? comments : []) {
      if (!c || typeof c !== "object") continue;
      // IG crudo usa `like_count`; el esquema de FB, `reaction_count`.
      const likes = toCount(c.like_count);
      out.push({
        id: idOrNull(c.id) || idOrNull(c.pk),
        author: normalizeAuthor(c.author || c.user),
        text: strOrNull(c.text),
        created_at: toUtc(c.created_at),
        likes: likes !== null ? likes : toCount(c.reaction_count),
        replies_count: toCount(c.replies_count),
        depth: toInt(c.depth),
      });
    }
    return out;
  }

  /**
   * Contexto canónico. El nativo de IG no describe grupos ni tableros: se
   * mantiene la forma de Facebook para el `group` y, si no, null.
   * @param {object} group
   * @returns {object|null}
   */
  function normalizeContext(group) {
    if (!group || typeof group !== "object") return null;
    return {
      type: "group",
      id: idOrNull(group.id),
      name: strOrNull(group.name),
      url: strOrNull(group.url),
    };
  }

  /**
   * Indica si el nativo declara un Reel (`media_type` 2 / "Reel" o
   * `__typename` con "reel"). `media_type` llega como número crudo (1 foto,
   * 2 video/reel, 8 carrusel) o ya mapeado a texto por el extractor.
   * @param {object} native
   * @returns {boolean}
   */
  function declaresReel(native) {
    const mt = native.media_type;
    if (mt === 2 || mt === "2") return true;
    return /reel/i.test(String(mt || "")) || /reel/i.test(String(native.__typename || ""));
  }

  /**
   * Indica si el nativo trae vídeo (versiones, adjuntos o `media_type`).
   * @param {object} native
   * @returns {boolean}
   */
  function hasVideo(native) {
    if (Array.isArray(native.video_versions) && native.video_versions.length) return true;
    if (/video/i.test(String(native.media_type || ""))) return true;
    const list = Array.isArray(native.attachments)
      ? native.attachments
      : Array.isArray(native.media)
        ? native.media
        : [];
    for (const att of list) {
      if (att && typeof att === "object" && mediaType(att.type) === "video") return true;
    }
    return false;
  }

  /**
   * Clasifica el post: reel, video o post común.
   * @param {object} native
   * @returns {"post"|"video"|"reel"}
   */
  function postKind(native) {
    if (declaresReel(native)) return "reel";
    if (hasVideo(native)) return "video";
    return "post";
  }

  /**
   * Normaliza el post nativo de Instagram al registro canónico
   * `social-crawler/post@2` (ADR-002, SPEC-003 §4.4).
   *
   * Nunca lanza: un nativo inválido devuelve `null` (Art. V).
   *
   * @param {object} native - Post del esquema de reaper (salida de `IgPostExtractor`).
   * @param {object} [ctx] - `{ operation, url, via, now, includeNative }`.
   * @returns {object|null}
   */
  function normalize(native, ctx) {
    try {
      if (!native || typeof native !== "object" || Array.isArray(native)) return null;

      const id = idOrNull(native.id) || idOrNull(native.pk) || idOrNull(native.code)
        || idOrNull(native.shortcode) || idOrNull(native.short_code);
      if (!id || id === "unknown") return null;

      // Sin URL pública no hay registro canónico posible (el schema la exige).
      const url = String(native.permalink_url || native.post_url || "").trim();
      if (!url) return null;

      const c = ctx && typeof ctx === "object" ? ctx : {};

      return {
        schema: "social-crawler/post@2",
        platform: "instagram",
        id: id,
        // `key` es `platform:id`; el `dedupKey` del adaptador es otro concepto
        // (dedupe de captura, por URL canonicalizada).
        key: "instagram:" + id,
        url: url,
        kind: postKind(native),
        author: normalizeAuthor(native.user || native.owner || native.author),
        text: textOf(native),
        lang: null,
        posted_at: toUtc(native.posted_at || native.taken_at),
        captured_at: capturedAt(c),
        metrics: {
          likes: toCount(native.like_count),
          replies: toCount(native.comment_count),
          shares: toCount(native.share_count),
        },
        media: normalizeMedia(native),
        hashtags: normalizeHashtags(native.hashtags),
        mentions: normalizeMentions(native.mentions),
        reply_to: null,
        original: normalizeOriginal(native.original_post),
        comments: normalizeComments(native.comments),
        context: normalizeContext(native.group),
        sponsored: !!native.is_sponsored,
        source: {
          surface: strOrNull(native.surface),
          via: normalizeVia(c.via),
          operation: strOrNull(c.operation),
          page_url: strOrNull(c.url),
        },
        // ADR-002: el payload nativo es opcional y se activa por configuración.
        native: c.includeNative ? native : null,
      };
    } catch (_) {
      // Un fallo de normalización nunca se propaga (Art. V).
      return null;
    }
  }

  // ------------------------------------------------------------------
  // PAYLOAD LEGACY (contrato congelado con *reaper*)
  // ------------------------------------------------------------------

  /**
   * Payload legacy de Instagram hacia Telegram: el nativo TAL CUAL.
   *
   * Es el contrato congelado con *reaper* (ADR-002 §4): conserva sus claves, su
   * hora de La Habana sin offset y los nombres `ig-<id>.json`. Aquí no se toca
   * nada; se devuelve el nativo por identidad. `post` (el registro `post@2`) se
   * acepta solo por contrato, para que el sink elija formato.
   *
   * @param {object} native - Post del esquema de reaper.
   * @param {object} [_post] - Registro canónico `post@2` (no se usa).
   * @returns {object} El nativo, sin transformar.
   */
  function legacyPayload(native, _post) {
    return native;
  }

  // ------------------------------------------------------------------
  // DOM SCANNER: extract media from rendered HTML (SPEC-003 T7)
  // ------------------------------------------------------------------

  /**
   * Instagram: busca nodos media en los bloques JSON por FIRMA DE CAMPOS
   * (pk/code + media_type|image_versions2|display_uri|video_versions), a
   * cualquier profundidad del Relay. No se ata a `xig_polaris_media`, que
   * solo existe en el HTML SSR sin sesión; con la web logueada la media
   * llega por /api/graphql bajo otros nombres.
   *
   * Deduplica por pk dentro del bloque y salta los subárboles que
   * normalize() ya resuelve (carrusel, comentarios, feed del autor).
   *
   * @param {object} block - Bloque JSON parseado.
   * @param {Set} [seen] - IDs ya vistos (dedup por bloque).
   * @returns {object[]} Nodos media encontrados.
   */
  function collectMediaNodes(block, seen) {
    // Salto INCONDICIONAL: carrusel, comentarios y feed del autor se
    // resuelven dentro de IgPostExtractor.normalize; sus hijos no son posts
    // independientes.
    var SKIP = new Set([
      "carousel_media",
      "comments_connection",
      "polaris_ordered_timeline_connection",
    ]);
    var seenSet = seen || new Set();
    var sink = [];
    var LIMIT = 10;

    var walk = function (node, depth) {
      if (sink.length >= LIMIT) return;
      if (!node || typeof node !== "object" || depth > 60) return;

      if (Array.isArray(node)) {
        for (var k = 0; k < node.length; k++) walk(node[k], depth + 1);
        return;
      }

      var media = unwrapMedia(node);
      if (media) {
        var key = String(media.pk || media.code || media.id || "");
        if (key && !seenSet.has(key)) {
          seenSet.add(key);
          sink.push(media);
        }
      }

      var keys = Object.keys(node);
      for (var ki = 0; ki < keys.length; ki++) {
        var key = keys[ki];
        var value = node[key];
        if (!value || typeof value !== "object") continue;
        if (SKIP.has(key)) continue;
        walk(value, depth + 1);
      }
    };

    walk(block, 0);
    return sink;
  }

  /**
   * Desenvuelve hasta obtener los datos del media. Acepta la forma SSR
   * ({ if_not_gated_logged_out }), la directa de GraphQL y la envuelta
   * en { media }.
   *
   * @param {object} node - Nodo JSON a desenvolver.
   * @returns {object|null} Datos del media o null.
   */
  function unwrapMedia(node) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return null;

    var isMediaData = function (o) {
      if (!o || typeof o !== "object" || Array.isArray(o)) return false;
      var hasPk =
        typeof o.pk === "string" ||
        typeof o.pk === "number" ||
        (typeof o.id === "string" && /^\d+$/.test(o.id));
      var hasCode = typeof o.code === "string" && o.code.length > 0;
      var hasContent =
        "media_type" in o ||
        "image_versions2" in o ||
        "display_uri" in o ||
        "video_versions" in o;
      return hasContent && (hasPk || hasCode);
    };

    var gated = node.if_not_gated_logged_out;
    if (gated && typeof gated === "object" && isMediaData(gated)) return gated;
    if (isMediaData(node)) return node;
    var inner = node.media;
    if (inner && typeof inner === "object" && isMediaData(inner)) return inner;
    return null;
  }

  /**
   * Escanea el DOM buscando media de Instagram en bloques JSON.
   *
   * Recorre todos los `<script type="application/json">`, parsea cada uno y
   * extrae nodos media por firma de campos. Envía los media al background
   * vía `emit()`.
   *
   * Devuelve el array de media para compatibilidad (el emit también los
   * envía al background).
   *
   * @param {Document} doc - Documento del navegador.
   * @param {Function} emit - Función callback para enviar media al background.
   * @returns {object[]} Nodos media encontrados.
   */
  function scanDom(doc, emit) {
    var scripts = doc.querySelectorAll('script[type="application/json"]');
    var allMedia = [];

    for (var i = 0; i < scripts.length; i++) {
      var script = scripts[i];
      var parsed;
      try {
        parsed = JSON.parse(script.textContent || "");
      } catch (_) {
        continue;
      }

      var mediaNodes = collectMediaNodes(parsed);
      if (mediaNodes.length > 0) {
        emit(mediaNodes);
        allMedia = allMedia.concat(mediaNodes);
      }
    }

    return allMedia;
  }

  SC.registry.register({
    id: "instagram",
    label: "Instagram",
    hosts: HOSTS,
    network: {
      urls: NETWORK_URLS,
      methods: ["POST"],
      operation: extractOperation,
      // La lista de operaciones ignoradas es del usuario y la aplica el core.
      ignored: [],
    },
    dom: {
      matches: ["https://*.instagram.com/*", "https://*.instagr.am/*"],
      scan: scanDom,
    },
    parse: parse,
    extract: extract,
    normalize: normalize,
    validate: validate,
    dedupKey: dedupKey,
    legacyPayload: legacyPayload,
    filePrefix: FILE_PREFIX,
    linkOnly: linkOnly,
  });
})();
