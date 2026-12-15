/**
 * Pinterest — Adaptador (SPEC-013).
 * ==================================
 * Registra el adaptador de Pinterest en `SC.registry` con el contrato de
 * SPEC-003 (§4.1). El núcleo no conoce nada de Pinterest: todo lo específico
 * de la red vive aquí.
 *
 * Pinterest usa API GET con endpoints `/resource/<Nombre>Resource/get/` y
 * respuestas `{resource_response:{status, data, bookmark}}`. Los pins tienen:
 * `id` (string numérico), `created_at` (formato HTTP date),
 * `pinner{id,username,full_name,image_medium_url}`, `is_promoted`, `is_video`,
 * `reaction_counts` (claves numéricas, ej. `{"1":4}` → likes),
 * `title`, `description`.
 *
 * Evidencia real (SPEC-013 /recon): dominios www/es.pinterest.com;
 * UserHomefeedResource (v3_home_feed, data=array), PinResource (v3_get_pin, data=objeto),
 * BaseSearchResource (bookmark). `images.orig`, `aggregated_pin_data`, `board` no
 * observados en previews truncados → hipótesis pendiente.
 *
 * Estado: T6 — parse, extract, normalize, validate, dedupKey, DOM, integration.
 */
/* global SC */

// ------------------------------------------------------------------
// PARSEO DE FECHA (HTTP date → UTC ISO-8601)
// ------------------------------------------------------------------

/**
 * Parsea una fecha HTTP-date y devuelve su valor UTC en formato ISO-8601.
 *
 * Formato: `"Mon, 12 Aug 2024 10:01:00 +0000"`.
 * `Date.parse` soporta este formato nativamente.
 *
 * Nunca lanza; devuelve `null` si no encaja el formato.
 *
 * @param {string} httpDate - Fecha en formato HTTP-date.
 * @returns {string|null} ISO-8601 UTC o `null`.
 */
function parsePinterestDate(httpDate) {
  try {
    if (!httpDate || typeof httpDate !== "string" || httpDate.trim() === "") return null;
    var ms = Date.parse(httpDate);
    if (isNaN(ms)) return null;
    return new Date(ms).toISOString();
  } catch (_) {
    return null;
  }
}

// ------------------------------------------------------------------
// EXTRACCIÓN DE HASHTAGS Y MENCIONES (expuestas fuera del IIFE para tests)
// ------------------------------------------------------------------

/**
 * Extrae hashtags de un texto: `#tag` → `[{tag}]`.
 * @param {string} text
 * @returns {object[]}
 */
function extractHashtags(text) {
  if (!text || typeof text !== "string") return [];
  var matches = text.match(/#([a-zA-Z0-9_]+)/g);
  if (!matches) return [];
  var result = [];
  for (var i = 0; i < matches.length; i++) {
    result.push({ tag: matches[i].substring(1) });
  }
  return result;
}

/**
 * Extrae menciones de un texto: `@user` → `[{handle, name: null, id: null, url}]`.
 * @param {string} text
 * @returns {object[]}
 */
function extractMentions(text) {
  if (!text || typeof text !== "string") return [];
  var matches = text.match(/@([a-zA-Z0-9_.]+)/g);
  if (!matches) return [];
  var result = [];
  for (var i = 0; i < matches.length; i++) {
    var handle = matches[i].substring(1);
    result.push({
      handle: handle,
      name: null,
      id: null,
      url: "https://www.pinterest.com/" + handle + "/",
    });
  }
  return result;
}

(function () {
  "use strict";

  // ------------------------------------------------------------------
  // IDENTIDAD Y PERMISOS: hosts y URLs que este adaptador intercepta
  // ------------------------------------------------------------------

  /** Permalinks válidos de Pinterest. */
  var HOSTS = ["pinterest.com", "www.pinterest.com", "es.pinterest.com"];

  /**
   * Respuestas de Pinterest que el interceptor debe leer (GET, resource API).
   *
   * Los endpoints reales son:
   *   /resource/HomeFeedResource/get/
   *   /resource/BoardPinsResource/get/
   *   /resource/UserPinsResource/get/
   *   /resource/KeywordSearchResource/get/
   *   /resource/SectionResource/get/
   */
  var NETWORK_URLS = [
    "*/resource/*Resource/get/*",
  ];

  // ------------------------------------------------------------------
  // OPERACIÓN (nombre legible de la petición)
  // ------------------------------------------------------------------

  /**
   * Extrae el nombre de la operación del path resource API.
   *
   * `/resource/HomeFeedResource/get/` → `"HomeFeed"`
   * `/resource/BoardPinsResource/get/` → `"BoardPins"`
   *
   * @param {object} details - Objeto de webRequest.onBeforeRequest.
   * @returns {string} Nombre de la operación, o "unknown".
   */
  function extractOperation(details) {
    try {
      var url = details && details.url;
      if (!url) return "unknown";
      var m = /\/resource\/([A-Za-z0-9]+)Resource\/get\//.exec(String(url));
      return m ? m[1] : "unknown";
    } catch (_) {
      return "unknown";
    }
  }

  // ------------------------------------------------------------------
  // PARSEO DE LA RESPUESTA
  // ------------------------------------------------------------------

  /**
   * Parsea un cuerpo de respuesta de Pinterest.
   *
   * Pinterest devuelve JSON simple (no NDJSON). La estructura es:
   * `{resource_response:{status, data, bookmark}}`.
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
      if (text === "") {
        return { kind: "json", fragments: [], raw: raw };
      }
      // Intentar JSON simple.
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
        // NDJSON fallback.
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
          // skip corrupt lines.
        }
      }
      if (fragments.length === 0) {
        return { kind: "json", fragments: [], raw: raw };
      }
      return { kind: "ndjson", fragments: fragments, raw: raw };
    } catch (_) {
      // Art. V: nunca lanza.
      return { kind: "json", fragments: [], raw: "" };
    }
  }

  // ------------------------------------------------------------------
  // EXTRACCIÓN
  // ------------------------------------------------------------------

  /**
   * Extrae los pins de una respuesta ya parseada.
   *
   * Busca pins en:
   *   - `parsed.resource_response?.data` (puede ser un pin directo o array)
   *   - `parsed.resource_response?.data?.results` (si es objeto con results)
   *
   * Nunca lanza (Art. V).
   *
   * @param {{kind: string, fragments: object[]}|object[]} parsed
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {{natives: object[], comments: object[], diagnostics: {}}}
   */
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

      var i, frag;
      for (i = 0; i < fragments.length; i++) {
        frag = fragments[i];
        if (!frag || typeof frag !== "object") continue;

        // Obtener el array de datos de resource_response.
        var resourceResponse = frag && frag.resource_response;
        if (!resourceResponse || typeof resourceResponse !== "object") continue;

        var data = resourceResponse.data;
        if (!data) continue;

        // Caso 1: data es un array de pins.
        if (Array.isArray(data)) {
          for (var j = 0; j < data.length; j++) {
            var pin = data[j];
            if (pin && typeof pin === "object" && pin.id) {
              natives.push({ platform: "pinterest", via: "network", ...pin });
            }
          }
          continue;
        }

        // Caso 2: data es un objeto con campo `results` (array).
        if (data.results && Array.isArray(data.results)) {
          for (var k = 0; k < data.results.length; k++) {
            var pin2 = data.results[k];
            if (pin2 && typeof pin2 === "object" && pin2.id) {
              natives.push({ platform: "pinterest", via: "network", ...pin2 });
            }
          }
          continue;
        }

        // Caso 3: data es un pin directo (objeto con id).
        if (data.id) {
          natives.push({ platform: "pinterest", via: "network", ...data });
        }
      }
    } catch (_) {
      // Art. V: nunca lanza.
    }

    return { natives: natives, comments: [], diagnostics: diagnostics };
  }

  // ------------------------------------------------------------------
  // NORMALIZACIÓN AL ESQUEMA CANÓNICO post@2 (T3/T4)
  // ------------------------------------------------------------------

  /**
   * Normaliza un pin nativo al registro canónico post@2.
   *
   * Mapeo:
   *   - id/key/url de `native.id`
   *   - autor de `native.pinner`
   *   - text = title + description
   *   - posted_at de `native.created_at` (HTTP date → UTC ISO-8601)
   *   - metrics: likes, saves
   *   - media: image (images.orig), video (videos.video_list)
   *   - context: board info
   *   - source: promoted flag, via
   *   - hashtags y mentions extraídos del text
   *
   * Nunca lanza (Art. V).
   *
   * @param {object} native - Objeto nativo de Pinterest (de extract).
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {object|null}
   */
  function normalize(native, ctx) {
    try {
      if (!native || typeof native !== "object") return null;

      var pinId = native.id || "";
      if (String(pinId).trim() === "") return null;

      var now = ctx && ctx.now
        ? (ctx.now instanceof Date ? ctx.now : new Date(ctx.now))
        : new Date();

      var id = String(pinId);
      var url = id ? "https://www.pinterest.com/pin/" + id + "/" : null;

      var pinner = native.pinner || {};
      var board = native.board || {};

      // Construir text: title + description.
      var title = native.title || "";
      var description = native.description || "";
      var textParts = [title, description].filter(function (p) { return p.trim() !== ""; });
      var text = textParts.length > 0 ? textParts.join(" ") : null;

      // --- Post base ---
      var post = {
        schema: "social-crawler/post@2",
        platform: "pinterest",
        id: id,
        key: "pin:" + id,
        url: url,
        kind: "post",
        text: text,
        lang: null,
        posted_at: null,
        captured_at: now.toISOString(),
        sponsored: native.is_promoted === true,
      };

      // --- Autor ---
      post.author = {
        id: pinner.id ? String(pinner.id) : null,
        handle: pinner.username || null,
        name: pinner.full_name || null,
        url: pinner.image_medium_url || null,
        avatar: pinner.image_medium_url || null,
        verified: false,
      };

      // --- Fecha (HTTP date → UTC ISO-8601) ---
      if (native.created_at) {
        post.posted_at = parsePinterestDate(native.created_at);
      }

      // --- Métricas ---
      // Evidencia real: reaction_counts usa claves numéricas (ej. {"1":4}), no .like.
      var reactions = native.reaction_counts || {};
      var aggStats = native.aggregated_pin_data &&
        native.aggregated_pin_data.aggregated_stats ?
        native.aggregated_pin_data.aggregated_stats : {};
      var likeVal = null;
      if (reactions["1"] !== undefined && reactions["1"] !== null) likeVal = reactions["1"];
      else if (reactions.like !== undefined && reactions.like !== null) likeVal = reactions.like;
      post.metrics = {
        likes: likeVal,
        replies: null,
        reposts: null,
        quotes: null,
        views: null,
        shares: null,
        saves: aggStats.saves !== undefined && aggStats.saves !== null ? aggStats.saves : null,
      };

      // --- Media ---
      post.media = [];

      // Imagen principal: images.orig (hipótesis no verificada en previews truncados).
      var images = native.images || {};
      var orig = images.orig || {};
      if (orig.url) {
        post.media.push({
          type: "image",
          url: orig.url || null,
          thumbnail_url: null,
          width: orig.width || null,
          height: orig.height || null,
          duration_ms: null,
          alt: native.alt_text || null,
          title: native.title || null,
        });
      }

      // Video: dos formas reales observadas.
      // - Sintética/hipótesis antigua: video_list es array con video_resources[0].src.
      // - Real (BaseSearchResource/PinResource, /recon 2026-11-27): video_list es
      //   objeto con claves de formato (V_HLSV4, V_HLSV3_MOBILE, V_EXP*, ...) y cada
      //   formato tiene {url,width,height,duration,thumbnail,...} directo.
      var videos = native.videos;
      if (videos && videos.video_list) {
        var vl = videos.video_list;
        var videoUrl = null;
        var videoWidth = null;
        var videoHeight = null;
        var videoDuration = null;
        var videoThumb = null;

        if (Array.isArray(vl)) {
          if (vl.length > 0) {
            var firstVideo = vl[0];
            if (firstVideo && firstVideo.video_resources && firstVideo.video_resources.length > 0) {
              var vr = firstVideo.video_resources[0] || {};
              videoUrl = vr.src || null;
              videoWidth = vr.width || null;
              videoHeight = vr.height || null;
              videoDuration = firstVideo.duration_ms !== undefined ? firstVideo.duration_ms : null;
              videoThumb = firstVideo.thumbnail_url || null;
            }
          }
        } else if (typeof vl === "object") {
          var pref = ["V_HLSV4", "V_HLSV3_MOBILE", "V_EXP7", "V_EXP6", "V_EXP5", "V_EXP4", "V_EXP3"];
          var picked = null;
          var pk;
          for (pk = 0; pk < pref.length; pk++) {
            if (vl[pref[pk]] && vl[pref[pk]].url) { picked = vl[pref[pk]]; break; }
          }
          if (!picked) {
            var vkeys = Object.keys(vl);
            for (pk = 0; pk < vkeys.length; pk++) {
              if (vl[vkeys[pk]] && vl[vkeys[pk]].url) { picked = vl[vkeys[pk]]; break; }
            }
          }
          if (picked) {
            videoUrl = picked.url || null;
            videoWidth = picked.width || null;
            videoHeight = picked.height || null;
            // Real: duration en ms (ej. 10833). Compatibilidad: duration_ms si aparece.
            videoDuration = picked.duration !== undefined && picked.duration !== null
              ? picked.duration
              : (picked.duration_ms !== undefined ? picked.duration_ms : null);
            videoThumb = picked.thumbnail || picked.thumbnail_url || null;
          }
        }

        if (videoUrl) {
          post.media.push({
            type: "video",
            url: videoUrl,
            thumbnail_url: videoThumb,
            width: videoWidth,
            height: videoHeight,
            duration_ms: videoDuration,
            alt: native.alt_text || null,
            title: native.title || null,
          });
        }
      }

      // Hashtags del text.
      post.hashtags = extractHashtags(text);

      // Menciones del text.
      post.mentions = extractMentions(text);

      // --- reply_to ---
      post.reply_to = null;

      // --- original (no aplica en Pinterest) ---
      post.original = null;

      // --- Contexto (board) ---
      if (board.name || board.url) {
        post.context = {
          board: {
            name: board.name || null,
            url: board.url || null,
          },
        };
      } else {
        post.context = null;
      }

      // --- comments (siempre vacío — Pinterest no los extrae aquí) ---
      post.comments = [];

      // --- source ---
      post.source = {
        surface: ctx && ctx.surface ? ctx.surface : "feed",
        via: ctx && ctx.via ? ctx.via : "network",
        operation: ctx && ctx.operation ? ctx.operation : null,
        page_url: ctx && ctx.page_url ? ctx.page_url : "https://www.pinterest.com/",
      };

      // --- native ---
      post.native = native;

      return post;
    } catch (_) {
      // Art. V: nunca lanza.
      return null;
    }
  }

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
    var id = String(domPost.id || "").trim();
    if (!id) return null;
    var handle = domPost.author && domPost.author.handle ? String(domPost.author.handle).trim() : null;
    var name = domPost.author && domPost.author.name ? String(domPost.author.name).trim() : null;
    var url = domPost.url || (id ? "https://www.pinterest.com/pin/" + id + "/" : null);
    var metrics = domPost.metrics || {};
    return {
      id: id,
      key: "pin:" + id,
      url: url,
      author: {
        name: name || null,
        handle: handle,
        url: handle ? "https://www.pinterest.com/" + handle + "/" : null,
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
      platform: "pinterest",
    };
  }

  // ------------------------------------------------------------------
  // VALIDACIÓN (T3)
  // ------------------------------------------------------------------

  /**
   * Valida que un post de Pinterest merece salir hacia los sinks.
   *
   * Reglas:
   * - `id` no vacío
   * - `url` no vacío
   *
   * Nunca lanza; devuelve `true` o `false`.
   *
   * @param {object} post
   * @returns {boolean}
   */
  function validate(post) {
    try {
      if (!post || typeof post !== "object") return false;
      if (String(post.id || "").trim() === "") return false;
      if (String(post.url || "").trim() === "") return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // DEDUPLICACIÓN
  // ------------------------------------------------------------------

  /**
   * Calcula la clave de deduplicación de un post de Pinterest.
   * Es `"pin:" + id`.
   * @param {object} post
   * @returns {string}
   */
  function dedupKey(post) {
    try {
      var id = post && post.id;
      return "pin:" + String(id || "");
    } catch (_) {
      return "pin:";
    }
  }

  // ------------------------------------------------------------------
  // ESCÁNER DOM (T5)
  // ------------------------------------------------------------------

  /**
   * Extrae un número de texto como "123", "1.2K" → entero o null.
   *
   * @param {string} text
   * @returns {number|null}
   */
  function extractNumber(text) {
    if (!text) return null;
    text = text.trim().replace(/[^\d.KM]/g, "");
    if (/K$/i.test(text)) {
      var num = parseFloat(text);
      return isNaN(num) ? null : Math.round(num * 1000);
    }
    if (/M$/i.test(text)) {
      var numM = parseFloat(text);
      return isNaN(numM) ? null : Math.round(numM * 1000000);
    }
    return parseInt(text, 10) || null;
  }

  /**
   * Extrae el ID numérico de una URL de pin: "/pin/1234567890/" → "1234567890".
   * @param {string} href
   * @returns {string|null}
   */
  function domPinId(href) {
    var m = /\/pin\/(\d+)/.exec(String(href || ""));
    return m ? m[1] : null;
  }

  /**
   * Escáner DOM de Pinterest.
   *
   * Recorre enlaces `a[href*="/pin/"]` y extrae texto, autor, URL e imagen.
   * Emite `emit(postsArray)` una vez.
   *
   * Nunca lanza (Art. V).
   *
   * @type {{matches: string[], scan: function(Document, Function): void}}
   */
  var DOM_SCANNER = {
    matches: [
      "https://www.pinterest.com/*",
      "https://pinterest.com/*",
    ],

    scan: function scan(doc, emit) {
      if (!doc || typeof doc.querySelectorAll !== "function") return;

      var pinLinks;
      try {
        pinLinks = doc.querySelectorAll("a[href*=\"/pin/\"]");
      } catch (_) {
        return;
      }
      if (!pinLinks || pinLinks.length === 0) return;

      var posts = [];
      var seen = Object.create(null);
      var i, linkEl, href, pinId, text, imgSrc, authorHandle;

      for (i = 0; i < pinLinks.length; i++) {
        try {
          linkEl = pinLinks[i];
          href = linkEl.getAttribute("href") || "";
          pinId = domPinId(href);
          if (!pinId) continue;

          // Evitar duplicados del mismo ID.
          if (seen[pinId]) continue;
          seen[pinId] = true;

          // --- Texto ---
          text = String((linkEl.innerText || linkEl.textContent || "")).trim();
          if (text === "") text = null;

          // --- Autor: buscar enlace de pinner cerca del pin. ---
          authorHandle = null;
          var container = linkEl.closest("[data-test-id='pin'], [data-test-id='pinWrapper'], [class*='pin']") || linkEl.parentElement;
          if (container && container.querySelectorAll) {
            var cLinks = container.querySelectorAll("a[href^=\"/\"]");
            var ck;
            for (ck = 0; ck < cLinks.length; ck++) {
              var cHref = cLinks[ck].getAttribute("href") || "";
              if (cHref.indexOf("/pin/") === 0) continue;
              var am = /^\/([^/?#]+)\/?$/.exec(cHref);
              if (am) { authorHandle = am[1]; break; }
            }
          }

          // --- Imagen ---
          imgSrc = null;
          var imgEl = linkEl.querySelector("img");
          if (imgEl) {
            imgSrc = imgEl.getAttribute("src") || imgEl.getAttribute("data-src") || null;
          }

          // Construir URL canónica.
          var pinUrl = pinId ? "https://www.pinterest.com/pin/" + pinId + "/" : null;

          // --- Métricas (si disponibles en atributos) ---
          var likes = null;
          var saveLabel = linkEl.getAttribute("aria-label");
          if (saveLabel) {
            var saveMatch = /(\d[\d.,]*)/.exec(saveLabel);
            if (saveMatch) likes = parseInt(saveMatch[1].replace(/[,.]/g, ""), 10) || null;
          }

          if (!pinId) continue;

          posts.push({
            platform: "pinterest",
            via: "dom",
            id: pinId,
            url: pinUrl,
            text: text,
            author: {
              name: null,
              handle: authorHandle || null,
            },
            posted_at: null,
            metrics: {
              likes: likes,
              replies: null,
              reposts: null,
              quotes: null,
              views: null,
              shares: null,
              saves: null,
            },
            media: imgSrc ? [{ type: "image", url: imgSrc }] : [],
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
  // ENTREGA: acrónimo de fichero y política "solo enlace"
  // ------------------------------------------------------------------

  /** Acrónimo con el que el sink nombra los ficheros (`pin-<id>.json`). */
  var FILE_PREFIX = "pin";

  /**
   * Pinterest no tiene el patrón "reel inservible" de Meta: siempre se
   * entrega el JSON completo.
   */
  var LINK_ONLY = null;

  // ------------------------------------------------------------------
  // DESCRIPTOR
  // ------------------------------------------------------------------

  /** Adaptador tal como lo consume `SC.registry` (SPEC-003 §4.1). */
  var ADAPTER = {
    id: "pinterest",
    label: "Pinterest",
    hosts: HOSTS,
    network: {
      urls: NETWORK_URLS,
      methods: ["GET"],
      operation: extractOperation,
      ignored: [],
    },
    // T5: escáner DOM.
    dom: DOM_SCANNER,
    parse: parse,
    extract: extract,
    normalize: normalize,
    normalizeDom: normalizeDom,
    validate: validate,
    dedupKey: dedupKey,
    // Exponer helpers para tests.
    parsePinterestDate: parsePinterestDate,
    extractHashtags: extractHashtags,
    extractMentions: extractMentions,
    filePrefix: FILE_PREFIX,
    linkOnly: LINK_ONLY,
  };

  // ------------------------------------------------------------------
  // REGISTRO
  // ------------------------------------------------------------------

  /**
   * Registra el adaptador y lo expone en `SC.platforms.pinterest`.
   * Si el núcleo no está cargado (orden de scripts roto), no hace nada.
   *
   * @returns {object|null} El adaptador registrado, o `null`.
   */
  function register() {
    if (typeof SC === "undefined" || !SC) return null;

    SC.platforms = SC.platforms || {};
    SC.platforms.pinterest = ADAPTER;

    if (!SC.registry || typeof SC.registry.register !== "function") return null;
    SC.registry.register(ADAPTER);
    return ADAPTER;
  }

  register();
})();
