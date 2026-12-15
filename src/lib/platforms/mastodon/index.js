/**
 * Mastodon — Adaptador (SPEC-021).
 * ================================
 * Registra el adaptador de Mastodon en `SC.registry` con el contrato de
 * SPEC-003 (§4.1). El núcleo no conoce nada de Mastodon: todo lo específico de
 * la red vive aquí.
 *
 * Mastodon es federado, pero en la fase 1 solo se captura la instancia
 * decidida por el propietario: `https://mastodon.social/` (opción A, SPEC-021
 * §4.1). La UI web consume su API REST v1/v2 con GET y JSON.
 *
 * Evidencia real (SPEC-021 /recon 2026-12-02, `tests/fixtures/mastodon/`):
 *   - `timelines/home`, `timelines/tag`, `statuses/:id`, `statuses/:id/context`,
 *     `accounts/:id/statuses`, `trends/statuses`.
 *   - Wrapper de reblog: `url:null`, `content:""`, `uri` terminada en
 *     `/activity`; el estado real vive en `reblog`.
 *   - Quote 4.4: `quote{state:"accepted", quoted_status}` y un bloque
 *     `<p class="quote-inline">RE: …</p>` al principio de `content`.
 *   - Media `image` y `gifv` (URL `.mp4`), carrusel de 3 imágenes.
 *
 * ❓ Hipótesis (sin cuerpo real, Art. VIII): forma de `/api/v2/search`
 * (`{accounts,statuses,hashtags,collections}`), CW/`spoiler_text`,
 * `timelines/public`, `private`/`direct`, `video`/`audio`.
 *
 * Estado: SPEC-021 T3-T6 — parse, extract, normalize, validate, dedupKey.
 */
/* global SC */

(function () {
  "use strict";

  // ------------------------------------------------------------------
  // IDENTIDAD Y PERMISOS
  // ------------------------------------------------------------------

  /** Permalinks válidos de la instancia configurada (fase 1: opción A). */
  var HOSTS = ["mastodon.social"];

  /**
   * Respuestas de Mastodon que el interceptor debe leer (GET, JSON).
   *
   * No se incluye `/api/v1/timelines/public`: no se observó (la vista
   * “Explorar” usa `trends/statuses`) y no se implementa sin evidencia.
   */
  var NETWORK_URLS = [
    "https://mastodon.social/api/v1/timelines/home*",
    "https://mastodon.social/api/v1/timelines/tag/*",
    "https://mastodon.social/api/v1/statuses/*",
    "https://mastodon.social/api/v1/accounts/*/statuses*",
    "https://mastodon.social/api/v1/trends/statuses*",
    "https://mastodon.social/api/v2/search*",
  ];

  /**
   * Operaciones que se ignoran aunque el filtro de URL las deje pasar.
   * Son ruido de la UI (notificaciones, instancia, emojis…) sin estados.
   */
  var IGNORED_OPERATIONS = [
    "markers",
    "notifications",
    "custom_emojis",
    "instance",
    "follow_requests",
    "lists",
    "followed_tags",
    "announcements",
    "suggestions",
    "accounts/relationships",
    "trends/tags",
  ];

  /** Acrónimo con el que el sink nombra los ficheros (`mastodon-<id>.json`). */
  var FILE_PREFIX = "mastodon";

  // ------------------------------------------------------------------
  // OPERACIÓN (nombre legible de la petición)
  // ------------------------------------------------------------------

  /**
   * Deduce la operación del path de la API. Se usa para `source.operation` y
   * para la lista `ignored`.
   *
   *   /api/v1/timelines/home            → "timelines/home"
   *   /api/v1/timelines/tag/presentacion→ "timelines/tag"
   *   /api/v1/statuses/123              → "statuses/:id"
   *   /api/v1/statuses/123/context      → "statuses/:id/context"
   *   /api/v1/accounts/9/statuses       → "accounts/:id/statuses"
   *   /api/v1/trends/statuses           → "trends/statuses"
   *   /api/v2/search                    → "search"
   *
   * Cualquier otro path de `/api/v1|v2/` devuelve el resto del path sin barra
   * final (p. ej. "markers", "accounts/relationships") para que `ignored` casé.
   *
   * Nunca lanza.
   *
   * @param {object} details - Objeto de webRequest.onBeforeRequest.
   * @returns {string}
   */
  function extractOperation(details) {
    try {
      var url = details && details.url;
      if (!url) return "unknown";
      var path = String(url).split("?")[0].replace(/^https?:\/\/[^/]+/, "");

      if (/\/api\/v1\/timelines\/home\/?$/.test(path)) return "timelines/home";
      if (/\/api\/v1\/timelines\/tag\/[^/]+\/?$/.test(path)) return "timelines/tag";
      if (/\/api\/v1\/statuses\/[^/]+\/context\/?$/.test(path)) return "statuses/:id/context";
      if (/\/api\/v1\/statuses\/[^/]+\/?$/.test(path)) return "statuses/:id";
      if (/\/api\/v1\/accounts\/[^/]+\/statuses\/?$/.test(path)) return "accounts/:id/statuses";
      if (/\/api\/v1\/trends\/statuses\/?$/.test(path)) return "trends/statuses";
      if (/\/api\/v2\/search\/?$/.test(path)) return "search";

      var m = /\/api\/v[12]\/(.+)$/.exec(path);
      if (m) return m[1].replace(/\/+$/, "");
      return "unknown";
    } catch (_) {
      return "unknown";
    }
  }

  // ------------------------------------------------------------------
  // PARSEO DE LA RESPUESTA
  // ------------------------------------------------------------------

  /**
   * Parsea un cuerpo de respuesta de Mastodon.
   *
   * Formas observadas/deducidas:
   *   - Array de Status (home, tag, cuenta, trends).
   *   - Status suelto (detalle).
   *   - `{ancestors, descendants}` (contexto).
   *   - `{accounts, statuses, hashtags, collections}` (búsqueda, ❓ hipótesis).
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
        return { kind: "unknown", fragments: [], raw: "" };
      }
      var text = raw.trim();
      if (text === "") {
        return { kind: "unknown", fragments: [], raw: raw };
      }

      var data;
      try {
        data = JSON.parse(text);
      } catch (_) {
        return { kind: "unknown", fragments: [], raw: raw };
      }

      if (Array.isArray(data)) {
        return { kind: "json", fragments: data, raw: raw };
      }

      if (data && typeof data === "object") {
        // Contexto de un estado: se capturan ancestros y descendientes.
        if (Array.isArray(data.ancestors) || Array.isArray(data.descendants)) {
          var thread = [];
          if (Array.isArray(data.ancestors)) thread = thread.concat(data.ancestors);
          if (Array.isArray(data.descendants)) thread = thread.concat(data.descendants);
          return { kind: "json", fragments: thread, raw: raw };
        }
        // Búsqueda: ❓ forma documentada, sin fixture real de cuerpo.
        if (Array.isArray(data.statuses)) {
          return { kind: "json", fragments: data.statuses, raw: raw };
        }
        // Detalle: un Status suelto (id + uri).
        if (data.id && data.uri) {
          return { kind: "json", fragments: [data], raw: raw };
        }
        // Cualquier otro objeto (error, config de instancia) no aporta estados.
        return { kind: "json", fragments: [], raw: raw };
      }

      return { kind: "json", fragments: [], raw: raw };
    } catch (_) {
      return { kind: "unknown", fragments: [], raw: "" };
    }
  }

  // ------------------------------------------------------------------
  // EXTRACCIÓN
  // ------------------------------------------------------------------

  /**
   * Forma de un `Status` de Mastodon (SPEC-021 §4.4).
   * @param {*} value
   * @returns {boolean}
   */
  function isStatusShape(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    if (typeof value.id !== "string" || value.id === "") return false;
    if (typeof value.uri !== "string" || value.uri === "") return false;
    if (!value.account || typeof value.account !== "object") return false;
    if (typeof value.created_at !== "string") return false;
    if (typeof value.content !== "string" && typeof value.text !== "string") return false;
    return true;
  }

  /**
   * Indica si un estado es de visibilidad excluida (Art. III / RF-4).
   * @param {object} status
   * @returns {boolean}
   */
  function isHidden(status) {
    if (!status || typeof status !== "object") return false;
    return status.visibility === "private" || status.visibility === "direct";
  }

  /**
   * Copia superficial del estado (no se muta el JSON parseado).
   * @param {object} status
   * @returns {object}
   */
  function copyStatus(status) {
    var out = {};
    for (var key in status) {
      if (Object.prototype.hasOwnProperty.call(status, key)) out[key] = status[key];
    }
    return out;
  }

  /**
   * Extrae los estados de una respuesta ya parseada.
   *
   * DFS con forma de `Status`; al encontrar un candidato no baja al anidado
   * (`reblog`/`quote`) para no emitir el estado citado como post aparte.
   * En un reblog, la identidad de dedup es `reblog.uri` (nunca la
   * `…/activity` del wrapper).
   *
   * Nunca lanza (Art. V).
   *
   * @param {{kind: string, fragments: object[]}|object[]} parsed
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {{natives: object[], comments: object[], diagnostics: object}}
   */
  function extract(parsed, ctx) {
    var natives = [];
    var diagnostics = {
      fragments: 0,
      candidates: 0,
      emitted: 0,
      duplicates: 0,
      hidden: 0,
      discarded: 0,
    };

    try {
      var fragments = [];
      if (Array.isArray(parsed)) {
        fragments = parsed;
      } else if (parsed && Array.isArray(parsed.fragments)) {
        fragments = parsed.fragments;
      }
      diagnostics.fragments = fragments.length;

      var seen = Object.create(null);

      function handleStatus(status) {
        diagnostics.candidates++;

        var hasReblog = !!(status.reblog && typeof status.reblog === "object");
        var effective = hasReblog ? status.reblog : status;

        // Un reblog sin el estado real no produce post: no se inventa nada.
        if (hasReblog && (!effective.uri || !effective.account)) {
          diagnostics.discarded++;
          return;
        }

        // Defensa en profundidad: el wrapper y el estado efectivo.
        if (isHidden(status) || isHidden(effective)) {
          diagnostics.hidden++;
          return;
        }

        var uri = effective.uri;
        if (typeof uri !== "string" || uri === "") {
          diagnostics.discarded++;
          return;
        }

        if (seen[uri]) {
          diagnostics.duplicates++;
          return;
        }
        seen[uri] = true;

        var native = copyStatus(effective);
        // Pista de URL para el pipeline (SPEC-003): el wrapper de reblog trae
        // `url:null`, así que se usa la del estado efectivo y sin fallback a uri.
        native.permalinkUrl = typeof effective.url === "string" ? effective.url : null;
        if (hasReblog) {
          // `native.reblog` conserva el estado real para que normalize sepa que
          // es un repost; `booster` es la cuenta del wrapper (quien impulsa).
          native.reblog = effective;
          native.booster = status.account || null;
        }

        natives.push(native);
        diagnostics.emitted++;
      }

      function visit(node) {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (var i = 0; i < node.length; i++) visit(node[i]);
          return;
        }
        if (isStatusShape(node)) {
          handleStatus(node);
          // No descender: `reblog`/`quote` se usan como `original` en normalize.
          return;
        }
        for (var key in node) {
          if (Object.prototype.hasOwnProperty.call(node, key)) visit(node[key]);
        }
      }

      for (var f = 0; f < fragments.length; f++) visit(fragments[f]);
    } catch (_) {
      // Art. V: nunca lanza.
      return { natives: natives, comments: [], diagnostics: diagnostics };
    }

    return { natives: natives, comments: [], diagnostics: diagnostics };
  }

  // ------------------------------------------------------------------
  // TEXTO: HTML → TEXTO PLANO
  // ------------------------------------------------------------------

  /** Entidades HTML habituales en el `content` de Mastodon. */
  var ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };

  /**
   * Decodifica entidades HTML en una sola pasada (evita doble decodificación).
   * @param {string} text
   * @returns {string}
   */
  function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, function (m, body) {
      var lower = body.toLowerCase();
      if (lower.charAt(0) === "#") {
        var code;
        if (lower.charAt(1) === "x") {
          code = parseInt(lower.slice(2), 16);
        } else {
          code = parseInt(lower.slice(1), 10);
        }
        if (isNaN(code) || code <= 0 || code > 0x10ffff) return m;
        try {
          return String.fromCodePoint(code);
        } catch (_) {
          return m;
        }
      }
      return Object.prototype.hasOwnProperty.call(ENTITIES, lower) ? ENTITIES[lower] : m;
    });
  }

  /**
   * Convierte el `content` HTML de Mastodon a texto plano.
   *
   * - Elimina el bloque `<p class="quote-inline">…</p>` de los quotes.
   * - `<br>` y cierres de párrafo → salto de línea.
   * - Resto de etiquetas fuera.
   * - Decodifica entidades.
   *
   * Nunca lanza; devuelve `null` si no queda texto.
   *
   * @param {*} html
   * @returns {string|null}
   */
  function htmlToText(html) {
    try {
      if (typeof html !== "string") return null;
      var s = html;

      // Bloque de cita que Mastodon 4.4 antepone al `content` de un quote.
      s = s.replace(
        /<p[^>]*class=["'][^"']*quote-inline[^"']*["'][^>]*>[\s\S]*?<\/p>/gi,
        ""
      );
      s = s.replace(/<br\s*\/?>/gi, "\n");
      s = s.replace(/<\/(p|div|li|blockquote|h[1-6])>/gi, "\n");
      s = s.replace(/<[^>]*>/g, "");
      s = decodeEntities(s);
      s = s.replace(/[ \t]+\n/g, "\n");
      s = s.replace(/\n{3,}/g, "\n\n");
      s = s.replace(/[ \t]{2,}/g, " ");
      s = s.trim();

      return s === "" ? null : s;
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // NORMALIZACIÓN AL ESQUEMA CANÓNICO post@2
  // ------------------------------------------------------------------

  /**
   * Convierte un contador a entero o `null`.
   * @param {*} value
   * @returns {number|null}
   */
  function countOrNull(value) {
    var n = Number(value);
    if (value === null || value === undefined || value === "" || isNaN(n)) return null;
    return Math.trunc(n);
  }

  /**
   * Convierte una dimensión a entero o `null`.
   * @param {*} value
   * @returns {number|null}
   */
  function intOrNull(value) {
    return countOrNull(value);
  }

  /**
   * Fecha ISO-8601 → UTC ISO-8601; `null` si no se puede parsear.
   * @param {*} value
   * @returns {string|null}
   */
  function toIso(value) {
    try {
      if (!value || typeof value !== "string") return null;
      var ms = Date.parse(value);
      if (isNaN(ms)) return null;
      return new Date(ms).toISOString();
    } catch (_) {
      return null;
    }
  }

  /**
   * Mapea una `Account` de Mastodon a `post@2.author`.
   * @param {object} account
   * @returns {object|null}
   */
  function mapAccount(account) {
    if (!account || typeof account !== "object") return null;
    return {
      id: account.id !== null && account.id !== undefined ? String(account.id) : null,
      handle: account.acct || account.username || null,
      name: account.display_name || null,
      url: account.url || null,
      avatar: account.avatar || account.avatar_static || null,
      // No se observó un booleano `verified` en Account (SPEC-021 §9).
      verified: null,
    };
  }

  /**
   * Mapea `media_attachments[]` a `post@2.media`.
   * `unknown` se omite (no se inventa un tipo).
   * @param {*} attachments
   * @returns {object[]}
   */
  function mapMedia(attachments) {
    var out = [];
    if (!Array.isArray(attachments)) return out;

    for (var i = 0; i < attachments.length; i++) {
      var att = attachments[i];
      if (!att || typeof att !== "object") continue;

      var type = null;
      if (att.type === "image") type = "image";
      else if (att.type === "video") type = "video";
      else if (att.type === "gifv") type = "gif";
      else if (att.type === "audio") type = "audio";
      if (!type) continue;

      var meta = att.meta && typeof att.meta === "object" ? att.meta : null;
      var original =
        meta && meta.original && typeof meta.original === "object"
          ? meta.original
          : meta && meta.small && typeof meta.small === "object"
            ? meta.small
            : null;

      var durationMs = null;
      if (original && original.duration !== null && original.duration !== undefined) {
        var seconds = Number(original.duration);
        if (!isNaN(seconds)) durationMs = Math.round(seconds * 1000);
      }

      out.push({
        type: type,
        url: att.url || att.remote_url || null,
        thumbnail_url: att.preview_url || att.preview_remote_url || null,
        width: original ? intOrNull(original.width) : null,
        height: original ? intOrNull(original.height) : null,
        duration_ms: durationMs,
        alt: att.description || null,
        title: null,
      });
    }
    return out;
  }

  /**
   * Normaliza un estado nativo al registro canónico `post@2`.
   *
   * En un reblog, `url`, `text`, `author` e identidad salen de `reblog`; el
   * wrapper solo aporta el booster (`native.booster`). Nunca lanza.
   *
   * @param {object} native - Estado nativo (de extract).
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {object|null}
   */
  function normalize(native, ctx) {
    try {
      if (!native || typeof native !== "object") return null;

      var hasReblog = !!(native.reblog && typeof native.reblog === "object");
      var status = hasReblog ? native.reblog : native;
      if (!status || typeof status !== "object") return null;

      // Sin uri o sin account no hay identidad posible.
      if (typeof status.uri !== "string" || status.uri === "") return null;
      if (!status.account || typeof status.account !== "object") return null;
      if (status.id === null || status.id === undefined || String(status.id) === "") return null;

      // RF-4: defensa en profundidad (el filtro principal está en extract).
      if (isHidden(status) || isHidden(native)) return null;

      var now;
      if (ctx && ctx.now) {
        now = ctx.now instanceof Date ? ctx.now : new Date(ctx.now);
      } else {
        now = new Date();
      }

      var quoteStatus = null;
      if (status.quote && typeof status.quote === "object") {
        var quoted = status.quote.quoted_status;
        if (quoted && typeof quoted === "object" && quoted.uri) quoteStatus = quoted;
      }

      var kind = "post";
      if (hasReblog) kind = "repost";
      else if (quoteStatus) kind = "quote";
      else if (status.in_reply_to_id) kind = "reply";

      var text = htmlToText(status.content);
      if (text === null && typeof status.text === "string" && status.text.trim() !== "") {
        text = status.text.trim();
      }

      var originalSource = hasReblog ? status : quoteStatus;
      var original = null;
      if (originalSource) {
        original = {
          platform: "mastodon",
          id:
            originalSource.id !== null && originalSource.id !== undefined
              ? String(originalSource.id)
              : null,
          url: originalSource.url || null,
          author: mapAccount(originalSource.account),
          text: htmlToText(originalSource.content),
          posted_at: toIso(originalSource.created_at),
        };
      }

      // `native` recortado: lo útil para el consumidor, sin tokens/cabeceras.
      var application = status.application && typeof status.application === "object"
        ? {
            name: status.application.name || null,
            website: status.application.website || null,
          }
        : null;
      var trimmed = {
        id: String(status.id),
        uri: status.uri,
        url: typeof status.url === "string" ? status.url : null,
        created_at: typeof status.created_at === "string" ? status.created_at : null,
        visibility: status.visibility || null,
        sensitive: status.sensitive === true,
        spoiler_text: status.spoiler_text || "",
        language: status.language || null,
        in_reply_to_id:
          status.in_reply_to_id !== null && status.in_reply_to_id !== undefined
            ? String(status.in_reply_to_id)
            : null,
        edited_at: status.edited_at || null,
        quotes_count: countOrNull(status.quotes_count),
        quote_approval: status.quote_approval || null,
        tagged_collections: Array.isArray(status.tagged_collections)
          ? status.tagged_collections
          : [],
        application: application,
      };
      if (hasReblog) trimmed.booster = mapAccount(native.booster || native.account);

      return {
        schema: "social-crawler/post@2",
        platform: "mastodon",
        id: String(status.id),
        key: "mastodon:" + status.uri,
        url: typeof status.url === "string" && status.url !== "" ? status.url : null,
        kind: kind,
        author: mapAccount(status.account),
        text: text,
        lang: status.language || null,
        posted_at: toIso(status.created_at),
        captured_at: now.toISOString(),
        metrics: {
          likes: countOrNull(status.favourites_count),
          replies: countOrNull(status.replies_count),
          reposts: countOrNull(status.reblogs_count),
          quotes: countOrNull(status.quotes_count),
          views: null,
          shares: null,
          saves: null,
        },
        media: mapMedia(status.media_attachments),
        hashtags: Array.isArray(status.tags)
          ? status.tags
              .map(function (tag) {
                return tag && typeof tag.name === "string" ? tag.name : null;
              })
              .filter(function (name) {
                return typeof name === "string" && name !== "";
              })
          : [],
        mentions: Array.isArray(status.mentions)
          ? status.mentions
              .filter(function (m) {
                return m && typeof m === "object";
              })
              .map(function (m) {
                return {
                  id: m.id !== null && m.id !== undefined ? String(m.id) : null,
                  handle: m.acct || m.username || null,
                  name: m.username || null,
                  url: m.url || null,
                };
              })
          : [],
        reply_to: null,
        original: original,
        source: {
          via: "network",
          operation: ctx && typeof ctx.operation === "string" ? ctx.operation : null,
          page_url:
            ctx && typeof ctx.page_url === "string"
              ? ctx.page_url
              : ctx && typeof ctx.url === "string"
                ? ctx.url
                : null,
        },
        native: trimmed,
      };
    } catch (_) {
      // Art. V: nunca lanza.
      return null;
    }
  }

  // ------------------------------------------------------------------
  // VALIDACIÓN Y DEDUPLICACIÓN
  // ------------------------------------------------------------------

  /**
   * Valida que un post de Mastodon merece salir hacia los sinks.
   *
   * Exige id, key (uri), url http(s), author, metrics, media y source; rechaza
   * visibilidad `private`/`direct` y estados sin `uri`.
   *
   * Nunca lanza.
   *
   * @param {object} post
   * @returns {{valid: boolean, reason: string}}
   */
  function validate(post) {
    try {
      if (!post || typeof post !== "object") {
        return { valid: false, reason: "post vacío" };
      }
      if (typeof post.id !== "string" || post.id === "") {
        return { valid: false, reason: "sin id" };
      }
      if (
        typeof post.key !== "string" ||
        post.key.indexOf("mastodon:") !== 0 ||
        post.key.length <= "mastodon:".length
      ) {
        return { valid: false, reason: "sin uri" };
      }
      if (typeof post.url !== "string" || !/^https?:\/\//i.test(post.url)) {
        return { valid: false, reason: "url no es http(s)" };
      }
      if (!post.author || typeof post.author !== "object") {
        return { valid: false, reason: "sin author" };
      }
      if (!post.metrics || typeof post.metrics !== "object") {
        return { valid: false, reason: "sin metrics" };
      }
      if (!Array.isArray(post.media)) {
        return { valid: false, reason: "sin media" };
      }
      if (!post.source || typeof post.source !== "object" || !post.source.via) {
        return { valid: false, reason: "sin source" };
      }

      var visibility = post.native && post.native.visibility;
      if (visibility === "private" || visibility === "direct") {
        return { valid: false, reason: "visibilidad excluida" };
      }

      return { valid: true, reason: "" };
    } catch (_) {
      return { valid: false, reason: "validate lanzo" };
    }
  }

  /**
   * Clave de deduplicación: `post.key` (`mastodon:<uri>`), global entre
   * instancias.
   * @param {object} post
   * @returns {string}
   */
  function dedupKey(post) {
    try {
      return post && typeof post.key === "string" ? post.key : "";
    } catch (_) {
      return "";
    }
  }

  // ------------------------------------------------------------------
  // DESCRIPTOR
  // ------------------------------------------------------------------

  /** Adaptador tal como lo consume `SC.registry` (SPEC-003 §4.1). */
  var ADAPTER = {
    id: "mastodon",
    label: "Mastodon",
    hosts: HOSTS,
    network: {
      urls: NETWORK_URLS,
      methods: ["GET"],
      operation: extractOperation,
      ignored: IGNORED_OPERATIONS,
    },
    // Fase 1: solo red (SPEC-021 §3).
    dom: null,
    parse: parse,
    extract: extract,
    normalize: normalize,
    validate: validate,
    dedupKey: dedupKey,
    // Helpers expuestos para tests.
    extractOperation: extractOperation,
    htmlToText: htmlToText,
    filePrefix: FILE_PREFIX,
    linkOnly: null,
  };

  // ------------------------------------------------------------------
  // REGISTRO
  // ------------------------------------------------------------------

  /**
   * Registra el adaptador y lo expone en `SC.platforms.mastodon`.
   * Si el núcleo no está cargado (orden de scripts roto), no hace nada.
   *
   * @returns {object|null}
   */
  function register() {
    if (typeof SC === "undefined" || !SC) return null;

    SC.platforms = SC.platforms || {};
    SC.platforms.mastodon = ADAPTER;

    if (!SC.registry || typeof SC.registry.register !== "function") return null;
    SC.registry.register(ADAPTER);
    return ADAPTER;
  }

  register();
})();
