/**
 * Threads — Adaptador (SPEC-012).
 * ================================
 * Registra el adaptador de Threads en `SC.registry` con el contrato de
 * SPEC-003 (§4.1). El núcleo no conoce nada de Threads: todo lo específico
 * de la red vive aquí.
 *
 * Rutas verificadas en tráfico real (2026-11-30, ver docs/platforms/threads.md):
 *   data.feedData.edges[].node.text_post_app_thread.thread_items[].post  (feed)
 *   data.mediaData.edges[].node.thread_items[].post                       (perfil)
 *   data.searchResults.edges[].node.thread.thread_items[].post            (búsqueda)
 *   data.media.text_post_app_info.direct_replies.edges[].node.posts.edges[].node (replies)
 * El post real trae `pk`, `id`, `code`, `caption.text`, `permalink`, `user`,
 * `taken_at` (epoch segundos), `like_count`, `text_post_app_info{...}`, etc.
 * `text_post_app_info.content`, `duration_ms`, `view_count/play_count` NO aparecen.
 * Algunos bodies vienen precedidos de `for (;;);`.
 *
 * Estado: adaptador corregido contra evidencia real (SPEC-012, Art. VIII).
 */
/* global SC */

(function () {
  "use strict";

  // ------------------------------------------------------------------
  // PERMISIONES: hosts y URLs que este adaptador intercepta
  // ------------------------------------------------------------------

  /** Permalinks válidos de Threads. */
  var HOSTS = [
    "threads.net",
    "www.threads.net",
    "threads.com",
    "www.threads.com",
  ];

  /** Respuestas GraphQL de Threads que el interceptor debe leer (POST). */
  var NETWORK_URLS = [
    "https://www.threads.net/api/graphql*",
    "https://threads.net/api/graphql*",
    "https://www.threads.com/api/graphql*",
    "https://threads.com/api/graphql*",
    // Verificado en tráfico real: perfil, búsqueda y replies usan /graphql/query.
    "https://www.threads.net/graphql/query*",
    "https://threads.net/graphql/query*",
    "https://www.threads.com/graphql/query*",
    "https://threads.com/graphql/query*",
  ];

  // ------------------------------------------------------------------
  // OPERACIÓN (nombre legible de la petición)
  // ------------------------------------------------------------------

  /**
   * Extrae el nombre de la operación de la petición.
   *
   * Primero intenta `fb_api_req_friendly_name` del cuerpo (POST); si no
   * encaja, intenta el path de la URL (patrón `/api/graphql/...`).
   *
   * @param {object} details - Objeto de webRequest.onBeforeRequest.
   * @returns {string} Nombre de la operación, o "unknown".
   */
  function extractOperation(details) {
    try {
      var body = details && details.requestBody;
      if (body && body.raw) {
        var i;
        for (i = 0; i < body.raw.length; i++) {
          var entry = body.raw[i];
          if (entry && entry.string) {
            var m = /fb_api_req_friendly_name=([^&]+)/.exec(entry.string);
            if (m) return decodeURIComponent(m[1]);
          }
        }
      }
      var url = details && details.url;
      if (url) {
        var pm = /\/api\/graphql\/[^?#]*\/([A-Za-z0-9_]+)/.exec(String(url));
        if (pm) return pm[1];
      }
      return "unknown";
    } catch (_) {
      return "unknown";
    }
  }

  // ------------------------------------------------------------------
  // PARSEO DE LA RESPUESTA
  // ------------------------------------------------------------------

  /**
   * Parsea un cuerpo de respuesta de Threads.
   *
   * Nunca lanza (Art. V).
   *
   * @param {*} raw - Cuerpo crudo de la respuesta.
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {{kind: string, fragments: object[], raw: string}}
   */
  function parse(raw, ctx) {
    try {
      if (typeof raw !== "string") {
        return { kind: "json", fragments: [], raw: "" };
      }
      var text = raw.trim();
      // 151/352 bodies reales llevan el prefijo anti-JSON-hijacking `for (;;);`.
      if (text.indexOf("for (;;);") === 0) {
        text = text.substring("for (;;);".length).trim();
      }
      if (text === "") {
        return { kind: "json", fragments: [], raw: raw };
      }
      try {
        var single = JSON.parse(text);
        if (Array.isArray(single)) {
          return { kind: "json", fragments: single, raw: raw };
        }
        if (single && typeof single === "object") {
          return { kind: "json", fragments: [single], raw: raw };
        }
        return { kind: "json", fragments: [], raw: raw };
      } catch (_) {
        // NDJSON fallback
      }
      var lines = text.split(/\r?\n/);
      var nonEmpty = 0;
      var i;
      for (i = 0; i < lines.length; i++) {
        if (lines[i].trim() !== "") nonEmpty++;
      }
      if (nonEmpty < 2) {
        return { kind: "json", fragments: [], raw: raw };
      }
      var fragments = [];
      for (i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line === "") continue;
        try {
          fragments.push(JSON.parse(line));
        } catch (_) {
          // skip corrupt lines
        }
      }
      if (fragments.length === 0) {
        return { kind: "json", fragments: [], raw: raw };
      }
      return { kind: "ndjson", fragments: fragments, raw: raw };
    } catch (_) {
      return { kind: "json", fragments: [], raw: "" };
    }
  }

  // ------------------------------------------------------------------
  // EXTRACCIÓN
  // ------------------------------------------------------------------

  /**
   * Extrae los posts de una respuesta ya parseada.
   *
   * Nunca lanza (Art. V).
   *
   * @param {{kind: string, fragments: object[]}|object[]} parsed
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {{natives: object[], comments: object[], diagnostics: {}}}
   */
  /** Límites del recorrido: nunca bloquear la página (Art. V). */
  var MAX_EXTRACT_DEPTH = 18;
  var MAX_EXTRACT_NODES = 50000;

  /**
   * Subárboles que se saltan: copias de otros posts, usuarios y tokens.
   * `share_info`, `carousel_media` y `text_fragments` pueden contener posts
   * o firmas que NO deben convertirse en nativos propios.
   */
  var SKIP_KEYS = {
    // Ojo: NO saltar `user`: la ruta sintética `data.user.thread_items` pasa por ahí.
    users: true,
    suggested_users: true,
    mentioned_user: true,
    author: true,
    reply_to_author: true,
    root_post_author: true,
    share_info: true,
    quoted_post: true,
    reposted_post: true,
    quoted_attachment_post: true,
    carousel_media: true,
    text_fragments: true,
    logging_info_token: true,
    organic_tracking_token: true,
    video_dash_manifest: true,
    native: true,
    original: true,
  };

  /**
   * Firma de post (evita confundir usuarios o envoltorios con posts).
   * @param {*} o
   * @returns {boolean}
   */
  function looksLikePost(o) {
    if (!o || typeof o !== "object" || Array.isArray(o)) return false;
    var hasPkCode =
      (o.pk !== undefined && o.pk !== null && String(o.pk).trim() !== "") ||
      (o.code !== undefined && o.code !== null && String(o.code).trim() !== "");
    var hasId =
      o.id !== undefined && o.id !== null && String(o.id).trim() !== "";
    if (!hasPkCode && !hasId) return false;
    if (hasPkCode) {
      return !!(
        o.caption || o.user || o.text_post_app_info || o.permalink ||
        o.like_count !== undefined || o.taken_at !== undefined ||
        o.media_type !== undefined || o.code
      );
    }
    // Solo `id`: exigir señal fuerte (p. ej. `data.media` de replies tiene
    // `id` + `text_post_app_info` y NO es un post).
    return !!(
      o.caption || o.user || o.permalink ||
      o.like_count !== undefined || o.taken_at !== undefined
    );
  }

  /**
   * Añade un post deduplicado por pk/id/code dentro de esta extracción.
   */
  function addNative(post, seen, natives) {
    var identity = post.pk || post.id || post.code;
    if (identity === undefined || identity === null || String(identity).trim() === "") return;
    var key = String(identity);
    if (seen[key]) return;
    seen[key] = true;
    natives.push({ platform: "threads", via: "network", ...post });
  }

  /**
   * Recorrido acotado. Cubre las cuatro rutas observadas en tráfico real:
   * feedData / mediaData / searchResults / direct_replies, además de las
   * formas sintéticas antiguas (`viewer.thread_items`, `user.thread_items`,
   * `thread_items[]`, `edges[].node`).
   */
  function visit(value, depth, seen, natives, state) {
    if (depth > MAX_EXTRACT_DEPTH) return;
    state.nodes++;
    if (state.nodes > MAX_EXTRACT_NODES) return;

    if (Array.isArray(value)) {
      var i;
      for (i = 0; i < value.length; i++) {
        visit(value[i], depth + 1, seen, natives, state);
      }
      return;
    }
    if (!value || typeof value !== "object") return;

    // Envoltorio real de thread_items: { post, parent_post_unavailable_reason, __typename }.
    if (value.post && looksLikePost(value.post)) {
      addNative(value.post, seen, natives);
      // No se recorre el post: evita capturar reposts/quotes anidados.
      return;
    }
    if (looksLikePost(value)) {
      addNative(value, seen, natives);
      return;
    }

    var key;
    for (key in value) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      if (SKIP_KEYS[key]) continue;
      var child = value[key];
      if (!child || typeof child !== "object") continue;
      visit(child, depth + 1, seen, natives, state);
    }
  }

  function extract(parsed, ctx) {
    var diagnostics = {};
    var natives = [];

    try {
      var fragments = [];
      if (Array.isArray(parsed)) {
        fragments = parsed;
      } else if (parsed && Array.isArray(parsed.fragments)) {
        fragments = parsed.fragments;
      }

      var seen = Object.create(null);
      var state = { nodes: 0 };
      for (var i = 0; i < fragments.length; i++) {
        visit(fragments[i], 0, seen, natives, state);
      }
    } catch (_) {
      // Art. V: nunca lanza.
    }

    return { natives: natives, comments: [], diagnostics: diagnostics };
  }

  // ------------------------------------------------------------------
  // NORMALIZACIÓN AL ESQUEMA CANÓNICO post@2 (T3/T4)
  // ------------------------------------------------------------------

  /** Convierte un número (o string numérico) a entero; null si no es válido. */
  function numberOrNull(value) {
    if (typeof value === "number" && isFinite(value)) return Math.trunc(value);
    if (typeof value === "string" && value.trim() !== "" && isFinite(Number(value))) {
      return Math.trunc(Number(value));
    }
    return null;
  }

  /** Conteo con valor por defecto (null si el llamador lo pide explícitamente). */
  function countOr(value, fallback) {
    var n = numberOrNull(value);
    return n === null ? fallback : n;
  }

  /** `taken_at` real: epoch segundos; tolera epoch ms (> 1e12) y strings numéricos. */
  function epochToIso(value) {
    if (value === undefined || value === null || value === "") return null;
    var n = numberOrNull(value);
    if (n === null || n <= 0) return null;
    var ms = n > 1e12 ? n : n * 1000;
    try {
      var date = new Date(ms);
      return isNaN(date.getTime()) ? null : date.toISOString();
    } catch (_) {
      return null;
    }
  }

  /** Fecha de captura siempre en ISO-8601 UTC. */
  function capturedAt(ctx) {
    var value = ctx && ctx.now;
    try {
      // `instanceof Date` falla entre realms (ctx.now viene del host en los tests).
      if (value && typeof value.toISOString === "function" &&
          Object.prototype.toString.call(value) === "[object Date]") {
        return isNaN(value.getTime()) ? new Date().toISOString() : value.toISOString();
      }
      if (typeof value === "string" && value.trim() !== "") {
        var fromString = new Date(value);
        return isNaN(fromString.getTime()) ? new Date().toISOString() : fromString.toISOString();
      }
      if (typeof value === "number") {
        var fromNumber = new Date(value);
        return isNaN(fromNumber.getTime()) ? new Date().toISOString() : fromNumber.toISOString();
      }
    } catch (_) {
      // Art. V: nunca lanza.
    }
    return new Date().toISOString();
  }

  /** Campos sensibles observados en el payload real: nunca se guardan. */
  var NATIVE_SENSITIVE_KEYS = {
    logging_info_token: true,
    organic_tracking_token: true,
    video_dash_manifest: true,
  };

  /** Copia superficial saneada del nativo (también limpia carousel y share_info). */
  function cleanNative(native) {
    if (!native || typeof native !== "object") return native;
    var copy = {};
    var key;
    for (key in native) {
      if (!Object.prototype.hasOwnProperty.call(native, key)) continue;
      if (NATIVE_SENSITIVE_KEYS[key]) continue;
      var value = native[key];
      if (key === "carousel_media" && Array.isArray(value)) {
        copy[key] = value.map(cleanNative);
      } else if (key === "share_info" && value && typeof value === "object") {
        var shareCopy = {};
        var shareKey;
        for (shareKey in value) {
          if (!Object.prototype.hasOwnProperty.call(value, shareKey)) continue;
          var shareValue = value[shareKey];
          if (shareValue && shareValue.post && looksLikePost(shareValue.post)) {
            shareCopy[shareKey] = { post: cleanNative(shareValue.post) };
          } else if (shareValue && looksLikePost(shareValue)) {
            shareCopy[shareKey] = cleanNative(shareValue);
          } else {
            shareCopy[shareKey] = shareValue;
          }
        }
        copy[key] = shareCopy;
      } else {
        copy[key] = value;
      }
    }
    return copy;
  }

  /** Permalink canónico: `permalink` real o construido desde usuario + código. */
  function postUrl(post) {
    if (!post || typeof post !== "object") return null;
    if (typeof post.permalink === "string" && post.permalink.trim() !== "") return post.permalink;
    var user = post.user || {};
    var handle = user.username ? String(user.username) : null;
    var code = post.code ? String(post.code) : null;
    return handle && code
      ? "https://www.threads.com/@" + handle + "/post/" + code
      : null;
  }

  /** Autor canónico; `url` es el perfil y la foto va en `avatar`. */
  function buildAuthor(user) {
    var u = user && typeof user === "object" ? user : {};
    var handle = u.username ? String(u.username) : null;
    return {
      id: String(u.pk || u.id || ""),
      handle: handle,
      name: u.full_name || u.fullName || null,
      url: handle ? "https://www.threads.com/@" + handle : null,
      avatar: u.profile_pic_url || u.profilePicUrl || null,
      verified: Boolean(u.is_verified),
    };
  }

  /** Referencia al post original de un repost/quote. */
  function buildPostRef(post) {
    if (!post || typeof post !== "object") return null;
    var caption = post.caption && typeof post.caption === "object" ? post.caption.text : null;
    return {
      platform: "threads",
      id: String(post.pk || post.id || ""),
      url: postUrl(post),
      author: buildAuthor(post.user),
      text: typeof caption === "string" && caption !== "" ? caption : null,
      posted_at: epochToIso(post.taken_at),
    };
  }

  /** Un item de media: vídeo (con thumbnail) o imagen; `duration_ms` no observado. */
  function mapMediaItem(item, fallbackAlt) {
    if (!item || typeof item !== "object") return null;
    var candidates = item.image_versions2 && item.image_versions2.candidates;
    var thumb = candidates && Array.isArray(candidates) && candidates[0] && typeof candidates[0] === "object"
      ? candidates[0]
      : null;
    var alt = typeof item.accessibility_caption === "string" && item.accessibility_caption !== ""
      ? item.accessibility_caption
      : (fallbackAlt || null);

    var videos = item.video_versions;
    if (videos && Array.isArray(videos) && videos[0] && typeof videos[0] === "object") {
      var video = videos[0];
      return {
        type: "video",
        url: video.url || null,
        thumbnail_url: thumb && thumb.url ? thumb.url : null,
        width: numberOrNull(video.width),
        height: numberOrNull(video.height),
        duration_ms: null,
        alt: alt,
        title: null,
      };
    }
    if (thumb) {
      return {
        type: "image",
        url: thumb.url || null,
        thumbnail_url: thumb.url || null,
        width: numberOrNull(thumb.width),
        height: numberOrNull(thumb.height),
        duration_ms: null,
        alt: alt,
        title: null,
      };
    }
    return null;
  }

  /** Hashtags como array de strings (post@2), dedup case-insensitive. */
  function extractHashtags(text) {
    var result = [];
    if (typeof text !== "string" || text === "") return result;
    var re;
    try {
      re = /#([\p{L}\p{N}_]+)/gu;
    } catch (_) {
      re = /#([a-zA-Z0-9_]+)/g;
    }
    var seen = Object.create(null);
    var match;
    while ((match = re.exec(text)) !== null) {
      var tag = match[1];
      var key = tag.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      result.push(tag);
    }
    return result;
  }

  /** Menciones desde `text_fragments` (real); fallback a regex sobre el texto. */
  function extractMentions(native, text) {
    var result = [];
    var seen = Object.create(null);
    var tpa = native.text_post_app_info && typeof native.text_post_app_info === "object"
      ? native.text_post_app_info
      : {};
    var fragments = tpa.text_fragments && tpa.text_fragments.fragments;
    if (fragments && Array.isArray(fragments)) {
      for (var i = 0; i < fragments.length; i++) {
        var fragment = fragments[i];
        if (!fragment || fragment.fragment_type !== "mention") continue;
        var mentioned = (fragment.mention_fragment || {}).mentioned_user || {};
        var handle = mentioned.username ? String(mentioned.username) : null;
        if (!handle || seen[handle.toLowerCase()]) continue;
        seen[handle.toLowerCase()] = true;
        result.push({
          handle: handle,
          name: null,
          id: mentioned.pk || mentioned.id ? String(mentioned.pk || mentioned.id) : null,
          url: "https://www.threads.com/@" + handle,
        });
      }
    }
    if (result.length === 0 && typeof text === "string" && text !== "") {
      var re;
      try {
        re = /@([\p{L}\p{N}_.]+)/gu;
      } catch (_) {
        re = /@([a-zA-Z0-9_.]+)/g;
      }
      var match;
      while ((match = re.exec(text)) !== null) {
        var fallbackHandle = match[1];
        var key = fallbackHandle.toLowerCase();
        if (seen[key]) continue;
        seen[key] = true;
        result.push({
          handle: fallbackHandle,
          name: null,
          id: null,
          url: "https://www.threads.com/@" + fallbackHandle,
        });
      }
    }
    return result;
  }

  /**
   * Normaliza un post nativo de Threads al registro canónico post@2.
   * Nunca lanza (Art. V).
   *
   * @param {object} native - Objeto nativo de Threads (de extract).
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {object|null}
   */
  function normalize(native, ctx) {
    try {
      if (!native || typeof native !== "object") return null;

      var pk = native.pk || native.id || "";
      if (String(pk).trim() === "") return null;

      var tpa = native.text_post_app_info && typeof native.text_post_app_info === "object"
        ? native.text_post_app_info
        : {};
      var captionText = native.caption && typeof native.caption === "object" &&
        typeof native.caption.text === "string" && native.caption.text !== ""
        ? native.caption.text
        : null;
      var tpaContent = typeof tpa.content === "string" && tpa.content !== "" ? tpa.content : null;
      var text = captionText || tpaContent || null;

      var post = {
        schema: "social-crawler/post@2",
        platform: "threads",
        id: String(pk),
        key: "th:" + String(pk),
        url: postUrl(native),
        kind: "post",
        text: text,
        lang: native.detected_language || null,
        posted_at: epochToIso(native.taken_at || native.takenAt),
        captured_at: capturedAt(ctx),
        sponsored: false,
        author: buildAuthor(native.user),
        metrics: {
          likes: countOr(native.like_count, 0),
          replies: countOr(tpa.direct_reply_count, 0),
          reposts: countOr(tpa.repost_count, 0),
          quotes: countOr(tpa.quote_count, 0),
          views: null,
          shares: countOr(tpa.reshare_count, null),
          saves: null,
        },
        media: [],
        hashtags: extractHashtags(text),
        mentions: extractMentions(native, text),
        reply_to: null,
        original: null,
        source: {
          surface: ctx && ctx.surface ? ctx.surface : "feed",
          via: ctx && ctx.via ? ctx.via : "network",
          operation: ctx && ctx.operation ? ctx.operation : null,
          page_url: ctx && ctx.page_url ? ctx.page_url : "https://www.threads.net/",
        },
        native: cleanNative(native),
      };

      // --- kind / original: repost gana sobre quote (decisión determinista) ---
      var shareInfo = null;
      if (tpa.share_info && typeof tpa.share_info === "object") {
        shareInfo = tpa.share_info;
      } else if (native.share_info && typeof native.share_info === "object") {
        shareInfo = native.share_info;
      }
      if (shareInfo) {
        var unwrap = function (value) {
          if (!value || typeof value !== "object") return null;
          // Real: post directo. Sintético antiguo: envoltorio { post: {...} }.
          return value.post && typeof value.post === "object" ? value.post : value;
        };
        var reposted = unwrap(shareInfo.reposted_post);
        var quoted = unwrap(shareInfo.quoted_post);
        var originalPost = reposted || quoted;
        if (originalPost && looksLikePost(originalPost)) {
          post.kind = reposted ? "repost" : "quote";
          post.original = buildPostRef(originalPost);
        }
      }

      // --- reply_to: real lo guarda dentro de text_post_app_info ---
      var isReply = native.is_reply || tpa.is_reply;
      var replyToId = native.reply_to_post_id || tpa.reply_to_post_id;
      if (isReply && replyToId !== undefined && replyToId !== null && String(replyToId).trim() !== "") {
        post.reply_to = { key: "th:" + String(replyToId), url: null };
      }

      // --- media: carousel completo, o un único vídeo/imagen (sin duplicar) ---
      var carousel = native.carousel_media;
      if (Array.isArray(carousel) && carousel.length > 0) {
        for (var c = 0; c < carousel.length; c++) {
          var mediaItem = mapMediaItem(carousel[c], null);
          if (mediaItem) post.media.push(mediaItem);
        }
      } else {
        var singleMedia = mapMediaItem(native, null);
        if (singleMedia) post.media.push(singleMedia);
      }

      return post;
    } catch (_) {
      // Art. V: nunca lanza.
      return null;
    }
  }

  // ------------------------------------------------------------------
  // VALIDACIÓN (T3)
  // ------------------------------------------------------------------

  /**
   * Valida que un post de Threads merece salir hacia los sinks.
   * Nunca lanza; devuelve `true` o `false`.
   * @param {object} post
   * @returns {boolean}
   */
  function validate(post) {
    try {
      if (!post || typeof post !== "object") return false;
      var id = post.id;
      if (typeof id !== "string" || String(id).trim() === "") return false;
      var url = post.url;
      if (typeof url !== "string" || String(url).trim() === "") return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // DEDUPLICACIÓN (T3)
  // ------------------------------------------------------------------

  /**
   * Calcula la clave de deduplicación de un post de Threads.
   * Es `th:<pk>`.
   * @param {object} post
   * @returns {string|null}
   */
  function dedupKey(post) {
    try {
      var id = post && post.id;
      if (typeof id === "number") id = String(id);
      if (typeof id !== "string" || String(id).trim() === "") return null;
      return "th:" + String(id).trim();
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // ESCÁNER DOM (T5)
  // ------------------------------------------------------------------

  /**
   * Escáner DOM de Threads.
   * Nunca lanza.
   * @type {object|null}
   */
  var DOM_SCANNER = {
    matches: [
      "https://www.threads.net/*",
      "https://threads.net/*",
      "https://www.threads.com/*",
      "https://threads.com/*",
    ],

    scan: function scan(doc, emit) {
      if (!doc || typeof doc.querySelectorAll !== "function") return;

      var postTextEls;
      try {
        postTextEls = doc.querySelectorAll('[data-testid="postText"]');
      } catch (_) {
        return;
      }
      if (!postTextEls || postTextEls.length === 0) return;

      var posts = [];
      var seen = Object.create(null);
      var i, el, text, parent, linkEl, href;

      for (i = 0; i < postTextEls.length; i++) {
        try {
          el = postTextEls[i];
          text = String(el.innerText || el.textContent || "").trim();
          if (text === "") continue;

          parent = el.closest('[data-testid="postContainer"]') || el.closest("article");
          if (!parent) continue;

          linkEl = parent.querySelector('a[href*="/post/"]');
          href = linkEl ? linkEl.getAttribute("href") : "";

          var code = null;
          var handle = null;
          if (href) {
            var urlCodeMatch = /\/post\/([^/?#]+)/.exec(href);
            if (urlCodeMatch) code = urlCodeMatch[1];
            var urlHandleMatch = /\/@([^/?#]+)/.exec(href);
            if (urlHandleMatch) handle = urlHandleMatch[1];
          }

          var authorName = null;
          var authorNameEl = parent.querySelector('[data-testid="username"]');
          if (authorNameEl) {
            authorName = String(authorNameEl.innerText || authorNameEl.textContent || "").trim() || null;
          }

          var url = code && handle
            ? "https://www.threads.com/@${h}/post/${c}".replace("${h}", handle).replace("${c}", code)
            : href || null;

          var likeCount = null;
          var likeEl = parent.querySelector('[aria-label*="Me gusta"]');
          if (likeEl) {
            var likeText = String(likeEl.getAttribute("aria-label") || "");
            var likeNumMatch = /(\d[\d.,]*)/.exec(likeText);
            if (likeNumMatch) likeCount = parseInt(likeNumMatch[1].replace(/,/g, ""), 10) || null;
          }

          if (!code && !text) continue;

          if (code) {
            if (seen[code]) continue;
            seen[code] = true;
          }

          posts.push({
            platform: "threads",
            via: "dom",
            id: code ? String(code) : null,
            code: code,
            url: url,
            text: text,
            author: { name: authorName, handle: handle },
            posted_at: null,
            metrics: {
              likes: likeCount,
              replies: null, reposts: null, quotes: null,
              views: null, shares: null, saves: null,
            },
            media: [],
          });
        } catch (_) {
          // Art. V: nunca lanza.
        }
      }

      if (posts.length > 0 && typeof emit === "function") {
        emit(posts);
      }
    },
  };

  // ------------------------------------------------------------------
  // NORMALIZA POST PLANO DEL DOM AL SCHEMA post@2
  // ------------------------------------------------------------------

  /**
   * @param {object} domPost
   * @param {object} ctx
   * @returns {object|null}
   */
  function normalizeDom(domPost, ctx) {
    if (!domPost || typeof domPost !== "object") return null;
    var id = String(domPost.id || domPost.code || "").trim();
    if (!id) return null;
    var handle = domPost.author && domPost.author.handle ? String(domPost.author.handle).trim() : null;
    var url = domPost.url || (id && handle
      ? "https://www.threads.com/@${h}/post/${c}".replace("${h}", handle).replace("${c}", id)
      : null);
    var name = domPost.author && domPost.author.name ? String(domPost.author.name).trim() : null;
    var metrics = domPost.metrics || {};
    return {
      id: id,
      key: "th:" + id,
      url: url,
      author: {
        name: name || null,
        handle: handle,
        url: handle ? "https://www.threads.com/@${h}".replace("${h}", handle) : null,
      },
      text: domPost.text || null,
      kind: "post",
      posted_at: domPost.posted_at || null,
      metrics: {
        likes: metrics.likes || null,
        replies: metrics.replies || null,
        reposts: metrics.reposts || null,
        quotes: metrics.quotes || null,
        views: metrics.views || null,
        shares: metrics.shares || null,
        saves: metrics.saves || null,
      },
      media: domPost.media || [],
      source: { via: ctx && ctx.via === "dom" ? "dom" : "dom" },
      native: domPost,
      platform: "threads",
    };
  }

  // ------------------------------------------------------------------
  // ENTREGA: acrónimo de fichero y política "solo enlace"
  // ------------------------------------------------------------------

  var FILE_PREFIX = "th";
  var LINK_ONLY = false;

  // ------------------------------------------------------------------
  // DESCRIPTOR
  // ------------------------------------------------------------------

  var ADAPTER = {
    id: "threads",
    label: "Threads",
    hosts: HOSTS,
    network: {
      urls: NETWORK_URLS,
      methods: ["POST"],
      operation: extractOperation,
      ignored: [],
    },
    dom: DOM_SCANNER,
    parse: parse,
    extract: extract,
    normalize: normalize,
    normalizeDom: normalizeDom,
    validate: validate,
    dedupKey: dedupKey,
    filePrefix: FILE_PREFIX,
    linkOnly: LINK_ONLY,
  };

  // ------------------------------------------------------------------
  // REGISTRO
  // ------------------------------------------------------------------

  function register() {
    if (typeof SC === "undefined" || !SC) return null;
    SC.platforms = SC.platforms || {};
    SC.platforms.threads = ADAPTER;
    if (!SC.registry || typeof SC.registry.register !== "function") return null;
    SC.registry.register(ADAPTER);
    return ADAPTER;
  }

  register();
})();
