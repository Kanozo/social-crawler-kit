/**
 * index.js — Adaptador de Facebook (SPEC-003).
 * ===========================================
 * Registra Facebook en `SC.registry` con el contrato de adaptador de SPEC-003
 * (§4.1). El núcleo no conoce nada de Facebook: todo lo específico de la red
 * vive aquí y en los extractores de este mismo directorio.
 *
 * Estado de la migración (SPEC-003):
 *   - Tarea 3: `hosts`, `network` (incluida `operation`), `parse` y
 *     `extract`. La lógica se MOVIÓ tal cual desde `background.js`
 *     (`extractFriendlyName`, `extractOperation`, `isReelsOperation`,
 *     `processReelsResponse`, `processGraphQLResponse`), sin cambiarla.
 *   - Tarea 4 (esta): `normalize` a `post@2`, `validate`, `dedupKey` y
 *     `legacyPayload` propios. `validate` y `dedupKey` son una EXTRACCIÓN
 *     literal del comportamiento de la v2.16 (`PostDispatcher.validatePost` y
 *     `PostDispatcher._dedupKey`), no un rediseño: los tests de
 *     caracterización comparan ambos lado a lado. El adaptador ya NO depende
 *     del dispatcher.
 *
 * Excepción documentada a la pureza (§4.1): `parse` conserva una ventana
 * acotada de cuerpos del visor de Reels, porque Facebook reparte un mismo reel
 * en varios cuerpos consecutivos y solo se reconstruye mirándolos juntos. Es
 * lo que hacía `reelsRawBuffer` en la v2.16.
 */
/* global SC, GraphQLParser, PostExtractor, ReelsParser */

(function () {
  "use strict";

  /** Permalinks válidos de Facebook (`PostDispatcher.ALLOWED_HOSTS` de FB). */
  var HOSTS = [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "web.facebook.com",
    "fb.com",
    "fb.watch",
    "fbcdn.net",
  ];

  /** Respuestas de Facebook que el interceptor debe leer. */
  var NETWORK_URLS = [
    "https://*.facebook.com/api/graphql*",
    "https://*.facebook.com/batched_sidecar*",
    "https://*.facebook.com/webgraphql*",
    "https://*.facebook.com/graphql*",
  ];

  /** Tamaño de la ventana de cuerpos crudos del visor de Reels. */
  var REELS_WINDOW = 4;

  /** Últimos cuerpos crudos del visor, para fusionar mitades de un mismo reel. */
  var reelsRawBuffer = [];

  // ------------------------------------------------------------------
  // OPERACIÓN (nombre legible de la petición)
  // ------------------------------------------------------------------

  /**
   * Extrae `fb_api_req_friendly_name` del CUERPO de la peticion.
   *
   * El nombre de la operacion NO viaja en la URL (esa solo trae `doc_id`), sino
   * como parametro del POST. Sin esto, `operation` valia siempre un doc_id y
   * ni el filtrado de `ignoredOperations` ni la deteccion de
   * `CommentsListComponentsPaginationQuery` funcionaban nunca.
   *
   * @param {object} details - Objeto de webRequest.onBeforeRequest.
   * @returns {string} Nombre de la operacion, o "".
   */
  function extractFriendlyName(details) {
    try {
      const body = details && details.requestBody;
      if (!body) return "";

      if (Array.isArray(body.formData)) {
        for (const f of body.formData) {
          if (f && f.key === "fb_api_req_friendly_name") return String(f.value || "");
        }
      }

      if (body.raw && body.raw.byteLength) {
        const text = new TextDecoder().decode(body.raw);
        const m = /fb_api_req_friendly_name=([^&]+)/.exec(text);
        if (m) {
          try {
            return decodeURIComponent(m[1]);
          } catch (_) {
            return m[1];
          }
        }
      }
    } catch (_) {
      return "";
    }
    return "";
  }

  /**
   * Nombre de la operacion de la peticion.
   *
   * Prioriza `fb_api_req_friendly_name` (el nombre real, que es lo que usan la
   * config de ignorados y la deteccion de comentarios) y cae al `doc_id`.
   *
   * @param {object} details
   * @returns {string}
   */
  function extractOperation(details) {
    const friendly = extractFriendlyName(details);
    if (friendly) return friendly;
    try {
      const url = new URL(details.url);
      const docId = url.searchParams.get("doc_id");
      if (docId) return docId;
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
   * Indica si una respuesta viene del visor de Reels.
   *
   * Esa superficie NO usa Relay `data.require`: devuelve un stream de
   * documentos JSON incrementales (label + path + fragmento, con $defer$).
   * Se reconoce por la operacion y por un marcador del propio cuerpo.
   *
   * @param {string} operation - Nombre de la operacion.
   * @param {string} rawBody - Cuerpo crudo.
   * @returns {boolean}
   */
  function isReelsOperation(operation, rawBody) {
    const op = String(operation || "").toLowerCase();
    if (
      op.includes("unifiedvideocontainer") ||
      op.includes("unifiedvideomedia") ||
      op.includes("reelsfeed") ||
      op.includes("fb_reels")
    ) {
      return true;
    }
    // La operacion no siempre viaja en la URL (va en el cuerpo del POST), asi
    // que se busca tambien la firma del stream en el propio cuerpo.
    return (
      /video_feed_unit_feed/.test(rawBody) &&
      /"path"\s*:/.test(rawBody) &&
      /\$(defer|stream)\$/.test(rawBody)
    );
  }

  /**
   * Guarda el cuerpo en la ventana del visor y reconstruye los nodos de reel.
   *
   * Facebook reparte los datos de cada reel en varios fragmentos, y en algunas
   * respuestas llega la mitad de video (url, feedback, fb_reel_react_button) y
   * en otras la de contenido (message, actors, creation_time). Por eso se
   * conservan los ultimos cuerpos y se fusionan por post_id.
   *
   * @param {string} raw - Cuerpo crudo de esta respuesta.
   * @returns {object[]} Nodos de reel reconstruidos (puede ser []).
   */
  function parseReels(raw) {
    reelsRawBuffer.push(raw);
    while (reelsRawBuffer.length > REELS_WINDOW) reelsRawBuffer.shift();
    return ReelsParser.extractReelNodes(reelsRawBuffer.slice()) || [];
  }

  /**
   * Parsea un cuerpo de respuesta de Facebook.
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

      const operation = (ctx && ctx.operation) || "";

      // Visor de Reels: formato stream incremental, distinto del Relay normal.
      if (isReelsOperation(operation, raw)) {
        return { kind: "reels", fragments: parseReels(raw), raw: raw };
      }

      return { kind: "graphql", fragments: GraphQLParser.parse(raw) || [], raw: raw };
    } catch (_) {
      // Art. V: un fallo de parseo jamas se propaga.
      return { kind: "graphql", fragments: [], raw: typeof raw === "string" ? raw : "" };
    }
  }

  // ------------------------------------------------------------------
  // EXTRACCION
  // ------------------------------------------------------------------

  /**
   * Normaliza los nodos del visor de Reels al esquema de post de Facebook.
   *
   * @param {object[]} nodes - Nodos reconstruidos por `ReelsParser`.
   * @param {string} operation - Operacion GraphQL de la respuesta.
   * @returns {object[]} Posts listos para el pipeline.
   */
  function extractReels(nodes, operation) {
    const posts = [];
    for (const node of nodes || []) {
      if (!node || typeof node !== "object") continue;

      const post = PostExtractor._normalizeReelStory(node);
      if (!post) continue;

      const postUrl = post.permalink_url || post.post_url || node.url || "";
      const id = node.post_id || post.id;
      if (!id || !postUrl) continue;

      post.id = String(id);
      post.surface = "fb Reels";
      post.graphql_operation = operation || "FBUnifiedVideoContainerQuery";
      posts.push(post);
    }
    return posts;
  }

  /**
   * Recoge los comentarios paginados que viajan en operaciones aparte.
   *
   * Se devuelven por un canal explicito (no se bufferizan aqui) para que
   * `extract` siga siendo pura; el pipeline los fusiona con su post.
   *
   * @param {object[]} fragments
   * @returns {Array<{postId: string, postUrl: string, comments: object[]}>}
   */
  function collectComments(fragments) {
    const out = [];
    const buckets = PostExtractor.extractCommentsFromFragments(fragments) || [];
    for (const bucket of buckets) {
      if (bucket && bucket.postId && bucket.comments && bucket.comments.length) {
        out.push({
          postId: bucket.postId,
          postUrl: bucket.postUrl || "",
          comments: bucket.comments,
        });
      }
    }
    return out;
  }

  /**
   * Diagnóstico de una respuesta de Facebook.
   *
   * `PostExtractor.analyze` cuenta las estructuras que el extractor reconoce
   * (`containers`, `directStories`) sin extraer nada. Es solo informativo: si el
   * analizador fallara, el extract devuelve lo que ya tenga (`fragments`) en vez
   * de perder los posts (Art. V).
   *
   * @param {object[]} fragments
   * @returns {{fragments: number, containers?: number, directStories?: number}}
   */
  function diagnosticsOf(fragments) {
    const out = { fragments: fragments.length };
    try {
      const info = PostExtractor.analyze(fragments);
      if (info && typeof info === "object") {
        if (typeof info.containers === "number") out.containers = info.containers;
        if (typeof info.directStories === "number") out.directStories = info.directStories;
      }
    } catch (_) {
      /* el diagnóstico nunca puede tumbar la extracción */
    }
    return out;
  }

  /**
   * Extrae posts y comentarios de una respuesta ya parseada.
   *
   * @param {{kind: string, fragments: object[]}} parsed
   * @param {object} [ctx] - Contexto del pipeline (`operation`, `url`, …).
   * @returns {{natives: object[], comments: Array<{postId, postUrl, comments}>, diagnostics: Object}}
   *   `diagnostics` es la bolsa libre que el pipeline copia al resumen y que la
   *   popup muestra como contadores (T6c).
   */
  function extract(parsed, ctx) {
    try {
      if (!parsed || typeof parsed !== "object") {
        return { natives: [], comments: [], diagnostics: {} };
      }

      const fragments = Array.isArray(parsed.fragments) ? parsed.fragments : [];
      const operation = (ctx && ctx.operation) || "";

      // En el visor de Reels los fragmentos son nodos de reel ya reconstruidos,
      // no documentos Relay: `analyze` no aplica, solo se cuenta cuántos son.
      const diagnostics =
        parsed.kind === "reels" ? { fragments: fragments.length } : diagnosticsOf(fragments);

      let natives = [];
      if (parsed.kind === "reels") {
        natives = extractReels(fragments, operation);
      } else if (parsed.kind === "graphql") {
        natives = PostExtractor.extract(fragments, operation) || [];
      }

      return {
        natives: natives,
        comments: collectComments(fragments),
        diagnostics: diagnostics,
      };
    } catch (_) {
      // Un extractor que lanza no puede tumbar la captura (Art. V).
      return { natives: [], comments: [], diagnostics: {} };
    }
  }

  // ------------------------------------------------------------------
  // VALIDACION (extraccion literal de la rama FB de la v2.16)
  // ------------------------------------------------------------------

  /**
   * Extrae el nombre de usuario (vanity) de una URL de Facebook.
   * Ignora rutas numericas (`profile.php?id=`) y dominios.
   * Mismo regex que `PostDispatcher._vanityFromUrl`, sin la parte de Instagram.
   * @param {string} url
   * @returns {string} Vanity en minusculas, o "".
   */
  function _vanityFromUrl(url) {
    const s = String(url || "");
    const m = s.match(/facebook\.com\/(?:pages\/)?([A-Za-z0-9._-]+)/i);
    return m ? m[1].toLowerCase() : "";
  }

  /**
   * Valida que un post de Facebook merece salir hacia los sinks.
   *
   * EXTRACCION de la rama de Facebook de `PostDispatcher.validatePost` de la
   * v2.16 (SPEC-003 §4.5): mismos mensajes, mismo orden de comprobaciones y
   * misma lista de hosts (la del propio adaptador). No incluye la rama de
   * Instagram: eso es competencia del adaptador de Instagram.
   *
   * Rechaza, por orden:
   *   - sin objeto o sin id
   *   - URL ausente o de un host que no es de Facebook
   *   - autor de relleno: id "unknown", name "Unknown", o sin url Y sin avatar
   *   - cuerpo totalmente vacio: sin texto, sin adjuntos y sin metricas
   *   - atribucion fallida: el permalink pertenece a un perfil distinto del
   *     autor y el post no tiene contenido propio
   *
   * @param {object} post
   * @param {string} postUrl
   * @returns {{valid: boolean, reason: string}}
   */
  function validate(post, postUrl) {
    if (!post || typeof post !== "object") {
      return { valid: false, reason: "post vacio o no es un objeto" };
    }

    const id = String(post.id || "").trim();
    if (!id || id === "unknown" || id === "null") {
      return { valid: false, reason: "post sin id" };
    }

    const url = String(postUrl || post.permalink_url || post.post_url || "").trim();
    if (!url) {
      return { valid: false, reason: "post sin URL" };
    }
    const hostOk = HOSTS.some(
      (h) => url === h || url.startsWith(h + "/") || url.includes("://" + h + "/")
    );
    if (!hostOk) {
      return { valid: false, reason: "dominio no permitido: " + url.slice(0, 80) };
    }

    // `posted_at` NO es motivo suficiente para descartar: las tarjetas del
    // feed de Reels no traen `creation_time`. Solo pesa junto a un autor de
    // relleno (ver `post-dispatcher.js` de la v2.16).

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
    // Sin contenido pero CON autor real y URL el post sigue siendo
    // aprovechable (tarjetas de grupo/feed): se acepta y el sink manda el
    // enlace. Solo se rechaza si ademas no hay identidad de autor.
    if (!hasBody && !hasMetrics && placeholderId && noIdentity) {
      return { valid: false, reason: "post sin texto, adjuntos, metricas ni autor" };
    }

    // El post debe pertenecer al autor que declara. Si el permalink apunta al
    // perfil de OTRO usuario y no hay contenido propio, el nodo es un
    // comentario o un contenedor mal promovido: se descarta.
    const vanity = _vanityFromUrl(url);
    const authorVanity = _vanityFromUrl(author.url || "");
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
  }

  // ------------------------------------------------------------------
  // DEDUPLICACION (extraccion literal de la rama FB de la v2.16)
  // ------------------------------------------------------------------

  /**
   * Calcula la clave de deduplicacion de un post de Facebook.
   *
   * EXTRACCION de `PostDispatcher._dedupKey` de la v2.16 (SPEC-003 §4.5).
   *
   * Prioridad:
   *   1. Reels por id de video (`fb-reel:<id>`): el mismo reel llega por dos
   *      vias con URLs ligeramente distintas y el id del video es el unico
   *      identificador estable.
   *   2. Cualquier otro: URL canonicalizada (sin hash, sin query, sin barra
   *      final, host sin `www.`), en minusculas.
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

    // 1) Reels de Facebook por id de video.
    for (const u of urlCandidates) {
      const m = /^https?:\/\/(?:www\.|web\.|m\.)?facebook\.com\/reel\/(\d+)/i.exec(
        String(u)
      );
      if (m) return "fb-reel:" + m[1];
    }
    // Sin permalink: reconstruir desde el id del adjunto de VIDEO/REEL. Un id
    // de foto tambien es numerico y generaba una clave de reel inexistente.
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
  }

  // ------------------------------------------------------------------
  // ENTREGA: acronimo de fichero y politica "solo enlace" (SPEC-004 §4.5)
  // ------------------------------------------------------------------

  /**
   * Acronimo con el que el sink nombra los ficheros de esta red
   * (`fb-<id>.json`). El sink NO adivina la plataforma: la lee de aqui.
   */
  const FILE_PREFIX = "fb";

  /**
   * URL publica de un reel a partir de su id de video.
   *
   * MOVED VERBATIM desde `TelegramClient._reelUrlFor` de la v2.16 (SPEC-004
   * tarea 4): el id NO es el `post_id`, es el del video, y vive en el adjunto
   * de tipo video/reel. Solo se aceptan ids numericos: el id de una foto
   * tambien lo es y producia un `/reel/<id>` inexistente.
   *
   * @param {object} native
   * @param {string} postUrl
   * @returns {string|null} URL del reel, o null si el post no es un reel.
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
   * MOVED VERBATIM desde `TelegramClient._isEmptyShell` de la v2.16: sin autor
   * real, sin texto, sin metricas y sin adjuntos con contenido. Mira los campos
   * de Facebook y los de Instagram porque la v2.16 usaba UNA sola funcion para
   * ambas redes (mismo criterio, cero cambios de comportamiento).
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
   * MOVED VERBATIM desde `TelegramClient._isUselessReel` de la v2.16. Dos
   * casos medidos en trafico real:
   *
   *   1. Autor ausente (`author.id === "unknown"`, `author.name === "Unknown"`
   *      o sin datos): el nodo llega sin `actors`.
   *   2. Adjunto de video vacio: el contenedor existe sin video ni foto.
   *
   * Las metricas y el texto reales SIEMPRE salvan el JSON: con 38.000 likes,
   * perderlos para enviar una URL a secas es peor.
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
   * Decide si un post debe entregarse SOLO como enlace (SPEC-004 §4.5).
   *
   * Es la politica que vivia en `TelegramClient.sendPost` de la v2.16,
   * movida tal cual para que el sink no conozca ninguna red:
   *
   *   1. reel con id de video deducible e inservible como JSON → URL del reel;
   *   2. concha vacia (tarjeta de feed/grupo) → URL del post.
   *
   * En Facebook la comprobacion `_esMeta` de la v2.16 sobraba: el adaptador ya
   * esta atendiendo un host de Facebook, asi que siempre valia `true`.
   *
   * Pura y NUNCA lanza: cualquier fallo devuelve `null` (JSON), que es el
   * camino seguro (Art. V).
   *
   * @param {object} native
   * @param {object|null} _post - Registro canonico (por contrato; no se usa).
   * @param {string} url - Permalink canonico del post.
   * @returns {string|null} URL a enviar como mensaje, o null para enviar JSON.
   */
  function linkOnly(native, _post, url) {
    try {
      const reelUrl = reelUrlFor(native, url);
      if (reelUrl && isUselessReel(native)) return reelUrl;
      if (!reelUrl && isEmptyShell(native)) {
        return typeof url === "string" && url ? url : null;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // NORMALIZACION AL ESQUEMA CANONICO post@2
  // ------------------------------------------------------------------

  /** Forma canonica de una fecha UTC (`schemas/post.v2.schema.json`). */
  const UTC_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

  /**
   * Segmentos de ruta de Facebook que NO son un vanity de perfil.
   * Evita publicar `profile.php` o `groups` como `author.handle`.
   */
  const RESERVED_HANDLES = [
    "profile.php",
    "permalink.php",
    "story.php",
    "pages",
    "groups",
    "people",
    "watch",
    "reel",
    "reels",
    "share",
    "photo",
    "photos",
    "video",
    "videos",
    "hashtag",
  ];

  /**
   * @param {*} value
   * @returns {string|null} El string si es no vacio; si no, null.
   */
  function strOrNull(value) {
    return typeof value === "string" && value ? value : null;
  }

  /**
   * Identificador no vacio como string.
   * @param {*} value
   * @returns {string|null}
   */
  function idOrNull(value) {
    if (value === null || value === undefined || value === "") return null;
    return String(value);
  }

  /**
   * Contador canonico: entero >= 0 o null (nunca negativo ni fraccionario).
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
   * Entero canonico (dimensiones, duracion, profundidad): entero o null.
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
   * Convierte una fecha del nativo de Facebook a UTC ISO-8601 (`...Z`).
   *
   * Hipotesis: la forma real de `posted_at` de FB no esta verificada en
   * trafico real (pendiente de fixtures de SPEC-002, CA-3). OJO: el nativo de
   * la v2.16 ya viene formateado por `PostExtractor._parseTimestamp` como hora
   * de La Habana SIN offset ("2026-11-08T12:43:00"), asi que la rama de
   * "string sin offset" es la que se usa hoy en la practica.
   *
   * Reglas: numero = epoch (ms si > 1e12, si no segundos); string con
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
   * Mapea un tipo de adjunto de Facebook al enum canonico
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
   * Handle canonico a partir de la URL del autor. `profile.php` (perfil
   * numerico) y las rutas de seccion no son un handle.
   * @param {string} url
   * @returns {string|null}
   */
  function authorHandle(url) {
    const h = _vanityFromUrl(url);
    if (!h || RESERVED_HANDLES.indexOf(h) >= 0) return null;
    return h;
  }

  /**
   * Autor canonico. Acepta el `author` del post y el de los comentarios, que
   * usa `profile_url` en vez de `url`.
   * @param {object} author
   * @returns {object}
   */
  function normalizeAuthor(author) {
    const a = author && typeof author === "object" ? author : {};
    const url =
      strOrNull(a.url) || strOrNull(a.profile_url) || strOrNull(a.profileUrl);
    return {
      id: idOrNull(a.id),
      handle: url ? authorHandle(url) : null,
      name: strOrNull(a.name),
      url: url,
      avatar: strOrNull(a.avatar) || strOrNull(a.avatar_url),
      verified: !!a.is_verified,
    };
  }

  /**
   * Adjuntos canonicos.
   * @param {object[]} attachments
   * @returns {object[]}
   */
  function normalizeMedia(attachments) {
    const out = [];
    for (const att of attachments) {
      if (!att || typeof att !== "object") continue;
      out.push({
        type: mediaType(att.type),
        url: strOrNull(att.url),
        thumbnail_url: strOrNull(att.thumbnail_url),
        width: toInt(att.width),
        height: toInt(att.height),
        duration_ms: toInt(att.duration_ms),
        // `caption` es un string (alt de la foto) o una lista de subtitulos.
        alt: strOrNull(att.alt) || strOrNull(att.caption),
        title: strOrNull(att.title),
      });
    }
    return out;
  }

  /**
   * Hashtags canonicos: `[{ tag }]` → `["tag"]`, sin vacios.
   * @param {object[]} hashtags
   * @returns {string[]}
   */
  function normalizeHashtags(hashtags) {
    return (Array.isArray(hashtags) ? hashtags : [])
      .map((h) => h && h.tag)
      .filter(Boolean)
      .map(String);
  }

  /**
   * Menciones canonicas.
   * @param {object[]} mentions
   * @returns {object[]}
   */
  function normalizeMentions(mentions) {
    const out = [];
    for (const m of Array.isArray(mentions) ? mentions : []) {
      if (!m || typeof m !== "object") continue;
      out.push({
        id: idOrNull(m.id),
        handle: strOrNull(m.handle),
        name: strOrNull(m.name),
        url: strOrNull(m.url),
      });
    }
    return out;
  }

  /**
   * Post original (share/repost) canonico.
   * @param {object} original
   * @returns {object|null}
   */
  function normalizeOriginal(original) {
    if (!original || typeof original !== "object") return null;
    return {
      platform: "facebook",
      id: idOrNull(original.id),
      url: strOrNull(original.permalink_url) || strOrNull(original.post_url),
      author: normalizeAuthor(original.author),
      text: strOrNull(original.text),
      posted_at: toUtc(original.posted_at),
    };
  }

  /**
   * Comentarios canonicos.
   * @param {object[]} comments
   * @returns {object[]}
   */
  function normalizeComments(comments) {
    const out = [];
    for (const c of Array.isArray(comments) ? comments : []) {
      if (!c || typeof c !== "object") continue;
      out.push({
        id: idOrNull(c.id),
        author: normalizeAuthor(c.author),
        text: strOrNull(c.text),
        created_at: toUtc(c.created_at),
        likes: toCount(c.reaction_count),
        replies_count: toCount(c.replies_count),
        depth: toInt(c.depth),
      });
    }
    return out;
  }

  /**
   * Contexto canonico: por ahora solo grupos de Facebook.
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
   * `source.via` solo admite `network|dom|ssr` (schema post@2).
   * @param {*} via
   * @returns {"network"|"dom"|"ssr"}
   */
  function normalizeVia(via) {
    return via === "dom" || via === "ssr" ? via : "network";
  }

  /**
   * `captured_at`: se respeta `ctx.now` si ya es UTC ISO-8601 valido.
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
   * Clasifica el post: reel, video o post comun.
   * @param {object} native
   * @param {string} deduped - Clave de deduplicacion del adaptador (`fb-reel:<id>` en reels).
   * @returns {"post"|"video"|"reel"}
   */
  function postKind(native, deduped) {
    if (
      deduped.indexOf("fb-reel:") === 0 ||
      /reels/i.test(String(native.surface || ""))
    ) {
      return "reel";
    }
    for (const att of Array.isArray(native.attachments) ? native.attachments : []) {
      if (!att || typeof att !== "object") continue;
      if (mediaType(att.type) === "video") return "video";
    }
    return "post";
  }

  /**
   * Normaliza el post nativo de Facebook al registro canonico
   * `social-crawler/post@2` (ADR-002, SPEC-003 §4.4).
   *
   * Nunca lanza: un nativo invalido devuelve `null` (Art. V).
   *
   * @param {object} native - Post del esquema de reaper.
   * @param {object} [ctx] - `{ operation, url, via, now, includeNative }`.
   * @returns {object|null}
   */
  function normalize(native, ctx) {
    try {
      if (!native || typeof native !== "object" || Array.isArray(native)) return null;

      const id = idOrNull(native.id);
      if (!id || id === "unknown" || id === "null") return null;

      // Sin URL publica no hay registro canonico posible (el schema la exige).
      const url = String(native.permalink_url || native.post_url || "").trim();
      if (!url) return null;

      const c = ctx && typeof ctx === "object" ? ctx : {};
      const key = "facebook:" + id;

      return {
        schema: "social-crawler/post@2",
        platform: "facebook",
        id: id,
        // `key` es `platform:id`; el `dedupKey` del adaptador es otro concepto
        // (dedupe de captura, con tratamiento especial de reels).
        key: key,
        url: url,
        kind: postKind(native, dedupKey(native, url)),
        author: normalizeAuthor(native.author),
        text: strOrNull(native.text),
        lang: null,
        posted_at: toUtc(native.posted_at),
        captured_at: capturedAt(c),
        metrics: {
          likes: toCount(native.reaction_count),
          replies: toCount(native.comments_count),
          shares: toCount(native.share_count),
        },
        media: normalizeMedia(
          Array.isArray(native.attachments) ? native.attachments : []
        ),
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
        // ADR-002: el payload nativo es opcional y se activa por configuracion.
        native: c.includeNative ? native : null,
      };
    } catch (_) {
      // Un fallo de normalizacion nunca se propaga (Art. V).
      return null;
    }
  }

  // ------------------------------------------------------------------
  // PAYLOAD LEGACY (contrato congelado con *reaper*)
  // ------------------------------------------------------------------

  /**
   * Payload legacy de Facebook hacia Telegram: el nativo TAL CUAL.
   *
   * Es el contrato congelado con *reaper* (ADR-002 §4): conserva sus claves,
   * su hora de La Habana sin offset y los nombres `fb-<id>.json`. Aqui no se
   * toca nada; se devuelve el nativo por identidad. `post` (el registro
   * `post@2`) se acepta solo por contrato, para que el sink elija formato.
   *
   * Los golden files de CA-1 llegaran con los fixtures de SPEC-002.
   *
   * @param {object} native - Post del esquema de reaper.
   * @param {object} [_post] - Registro canonico `post@2` (no se usa).
   * @returns {object} El nativo, sin transformar.
   */
  function legacyPayload(native, _post) {
    return native;
  }

  // ------------------------------------------------------------------
  // DOM SCANNER: extract stories from rendered HTML (SPEC-003 T7)
  // ------------------------------------------------------------------

  /**
   * Indica que una cadena parece ser una URL de imagen (no de otro recurso).
   * Se usa en `collectEntityIndex` para distinguir avatares/miniaturas de
   * otros enlaces en el blob JSON.
   *
   * @param {*} v
   * @returns {boolean}
   */
  function isImageUrl(v) {
    if (typeof v !== "string" || v.length < 20) return false;
    if (!/^https?:\/\//i.test(v)) return false;
    if (/\.(?:vtt|srt|m3u8|mpd|json)(?:\?|$)/i.test(v)) return false;
    if (/\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(v)) return true;
    return /scontent|fbcdn\.net|\/t\d*\//i.test(v);
  }

  /**
   * Recoge un nodo Story (post o reel) de un blob JSON.
   *
   * Misma lógica que `collectStories` del content-script.js anterior:
   *   - Facebook feed: Story con `post_id` + `comet_sections`
   *   - Reels: nodos con `creation_story` o marcadores de reel
   *     (`short_form_video_context`, `fb_reel_react_button`, etc.)
   *
   * @param {object} block - Bloque JSON parseado de un <script> tag.
   * @returns {object[]} Stories encontrados.
   */
  function collectStories(block) {
    var stories = [];
    var walk = function (node, depth) {
      if (!node || typeof node !== "object" || depth > 60) return;
      if (Array.isArray(node)) {
        for (var k = 0; k < node.length; k++) walk(node[k], depth + 1);
        return;
      }
      // Facebook: posts de feed (con comet_sections).
      if (
        node.__typename === "Story" &&
        node.post_id &&
        "comet_sections" in node
      ) {
        stories.push(node);
        return;
      }

      // Facebook: Reels/Shorts. Vienen como nodos PLANOS, sin comet_sections.
      if (
        node.creation_story &&
        typeof node.creation_story === "object" &&
        !Array.isArray(node.creation_story)
      ) {
        stories.push(node);
        return;
      }
      // El nodo real de reel no lleva __typename, se detecta por marcadores.
      if (!("comet_sections" in node)) {
        if (
          node.short_form_video_context ||
          node.fb_reel_react_button ||
          node.video ||
          (node.feedback && node.post_id)
        ) {
          stories.push(node);
        }
      }
      var keys = Object.keys(node);
      for (var ki = 0; ki < keys.length; ki++) {
        walk(node[keys[ki]], depth + 1);
      }
    };
    walk(block, 0);
    return stories;
  }

  /**
   * Indice actorId -> {name, url, avatar} de la página.
   *
   * El visor de Reels no incluye los `actors` del reel, solo los de la
   * página (dueno, perfiles relacionados). Con este índice el extractor
   * puede resolver el autor correlacionando con el id codificado en
   * `creation_story.id`.
   *
   * @param {object} block - Bloque JSON parseado de un <script> tag.
   * @returns {{actors: Object, thumbs: Object}}
   */
  function collectEntityIndex(block) {
    var actors = {};
    var thumbs = {};
    var AVATAR = [
      ["photo", "uri"],
      ["photo", "image", "uri"],
      ["profile_picture", "uri"],
      ["profile_picture_depth_0_increased", "uri"],
      ["profile_picture_depth_0", "uri"],
      ["profile_picture_depth_1", "uri"],
      ["displayPicture", "uri"],
      ["picture", "uri"],
      ["profile_pic_url"],
      ["profilePicUrl"],
      ["profile_picture_48", "uri"],
      ["profile_picture_for_sticky_bar", "uri"],
      ["profilePictureForReplyExpander", "uri"],
      ["settings_dropdown_profile_picture", "uri"],
      ["user_avatar", "uri"],
    ];
    var THUMB = [
      ["preferred_thumbnail", "image", "uri"],
      ["preferred_thumbnail", "uri"],
      ["first_frame_thumbnail"],
      ["first_frame_thumbnail", "uri"],
      ["image", "uri"],
      ["image", "image", "uri"],
      ["thumbnailImage", "uri"],
      ["thumbnail_image", "uri"],
      ["thumbnail", "uri"],
      ["playable_image", "uri"],
      ["original_image", "uri"],
      ["animated_preview_thumbnail", "animated_image", "uri"],
    ];
    var pick = function (node, paths) {
      for (var pi = 0; pi < paths.length; pi++) {
        var parts = paths[pi];
        var cur = node;
        var ok = true;
        for (var qi = 0; qi < parts.length; qi++) {
          if (!cur || typeof cur !== "object") { ok = false; break; }
          cur = cur[parts[qi]];
        }
        if (ok && isImageUrl(cur)) return cur;
      }
      return null;
    };

    var walk = function (node, depth) {
      if (!node || typeof node !== "object" || depth > 60) return;
      if (Array.isArray(node)) {
        for (var ki = 0; ki < node.length; ki++) walk(node[ki], depth + 1);
        return;
      }
      var id = String(node.id == null ? "" : node.id);
      var numeric = /^\d{6,}$/.test(id);

      if (numeric) {
        var avatar = pick(node, AVATAR);
        var thumb = pick(node, THUMB);
        if (thumb && !thumbs[id]) thumbs[id] = thumb;
        if ((avatar || node.name) && !actors[id]) {
          actors[id] = {
            name: node.name || null,
            url:
              node.url ||
              (node.username ? "https://www.facebook.com/" + node.username : null),
            avatar: avatar,
          };
        }
      }
      var keys = Object.keys(node);
      for (var i = 0; i < keys.length; i++) {
        walk(node[keys[i]], depth + 1);
      }
    };
    walk(block, 0);
    return { actors: actors, thumbs: thumbs };
  }

  /**
   * Escanea el DOM buscando stories de Facebook en bloques JSON.
   *
   * Recorre todos los `<script type="application/json">`, parsea cada uno y
   * extrae stories con DFS. Luego recoge el índice de entidades para resolver
   * autores de Reels. Envía stories + actorIndex al background vía `emit()`.
   *
   * Devuelve el array de stories para compatibilidad (el emit también los
   * envía al background).
   *
   * @param {Document} doc - Documento del navegador.
   * @param {Function} emit - Función callback para enviar stories al background.
   * @returns {object[]} Stories encontrados.
   */
  function scanDom(doc, emit) {
    var scripts = doc.querySelectorAll('script[type="application/json"]');
    var allStories = [];

    for (var i = 0; i < scripts.length; i++) {
      var script = scripts[i];
      var parsed;
      try {
        parsed = JSON.parse(script.textContent || "");
      } catch (_) {
        continue;
      }

      var stories = collectStories(parsed);
      if (stories.length === 0) continue;

      // Índice de actores: para resolver autores de Reels.
      var entityIndex = collectEntityIndex(parsed);

      emit(stories, entityIndex);
      allStories = allStories.concat(stories);
    }

    return allStories;
  }

  SC.registry.register({
    id: "facebook",
    label: "Facebook",
    hosts: HOSTS,
    network: {
      urls: NETWORK_URLS,
      methods: ["POST"],
      operation: extractOperation,
      // La lista de operaciones ignoradas es del usuario y la aplica el core.
      ignored: [],
    },
    dom: {
      matches: ["https://*.facebook.com/*", "https://*.fb.com/*", "https://*.fb.watch/*", "https://*.fbcdn.net/*"],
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
