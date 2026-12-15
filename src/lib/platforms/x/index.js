/**
 * X (Twitter) — Adaptador (SPEC-011).
 * ==================================
 * Registra el adaptador de X en `SC.registry` con el contrato de SPEC-003
 * (§4.1). El núcleo no conoce nada de X: todo lo específico de la red vive
 * aquí. Evidencia del recon: `docs/platforms/x.md`.
 *
 * Estado: T2 — `parse` + `extract` (DFS iterativo). `normalize` y `validate`
 * siguen como stubs puros hasta T3/T4. `dom` llega en T5.
 */
/* global SC */

// ------------------------------------------------------------------
// PARSEO DE FECHA (RF-7) — fuera del IIFE para que `loadExtension`
// lo detecte como declaración de primer nivel.
// ------------------------------------------------------------------

/**
 * Mapa de meses abreviados a índice (0-11).
 *
 * X entrega fechas en inglés: `"Thu Nov 19 13:13:25 +0000 2026"`.
 *
 * @type {Object<string, number>}
 */
var MONTH_MAP = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

/**
 * Parsea una fecha de X y devuelve su valor UTC en formato ISO-8601.
 *
 * Formato: `"Thu Nov 19 13:13:25 +0000 2026"`.
 * Se parsea día, mes (mapa), hora/minuto/segundo, año y offset (±HHMM).
 * Se construye con `Date.UTC` y se resta el offset para obtener UTC real.
 *
 * Nunca lanza; devuelve `null` si no encaja el formato.
 *
 * @param {string} str - Fecha en formato de X.
 * @returns {string|null} ISO-8601 UTC o `null`.
 */
function parseXDate(str) {
  try {
    if (typeof str !== "string" || str.trim() === "") return null;

    // Día, mes (3 letras), hora, minuto, segundo, offset, año
    // "Thu Nov 19 13:13:25 +0000 2026"
    var m = /^[\w]+ (\w{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{4}) (\d{4})$/.exec(str.trim());
    if (!m) return null;

    var monthIdx = MONTH_MAP[m[1]];
    if (monthIdx === undefined) return null;

    var day = parseInt(m[2], 10);
    var hour = parseInt(m[3], 10);
    var min = parseInt(m[4], 10);
    var sec = parseInt(m[5], 10);
    var year = parseInt(m[7], 10);

    // Offset en minutos
    var offsetStr = m[6];
    var offsetSign = offsetStr[0] === "+" ? 1 : -1;
    var offsetHours = parseInt(offsetStr.substring(1, 3), 10);
    var offsetMinutes = parseInt(offsetStr.substring(3, 5), 10);
    var offsetMs = offsetSign * (offsetHours * 3600000 + offsetMinutes * 60000);

    // Construir con UTC y ajustar al offset
    var epoch = Date.UTC(year, monthIdx, day, hour, min, sec) - offsetMs;
    return new Date(epoch).toISOString();
  } catch (_) {
    return null;
  }
}

(function () {
  "use strict";

  // ------------------------------------------------------------------
  // IDENTIDAD Y PERMISOS: hosts y URLs que este adaptador intercepta
  // ------------------------------------------------------------------

  /** Permalinks válidos de X. `twitter.com` redirige a `x.com`, pero el
   *  usuario puede tener el enlace antiguo abierto. */
  var HOSTS = ["x.com", "twitter.com"];

  /**
   * Respuestas GraphQL de X que el interceptor debe leer.
   *
   * El `queryId` es volátil (cambia con cada despliegue), así que se usa el
   * comodín `*` y se filtra el nombre de la operación leyendo el path
   * (`<qid>/<Operacion>`), nunca por subcadena de la URL: los bundles `.js`
   * de `abs.twimg.com` llevan el nombre de la operación en el nombre del
   * fichero (trampa del recon, `docs/platforms/x.md` §2).
   */
  var NETWORK_URLS = [
    "https://x.com/i/api/graphql/*",
    "https://twitter.com/i/api/graphql/*",
  ];

  /** Ruido conocido: telemetría form-urlencoded que no contiene tweets. */
  var IGNORED_URLS = [
    "https://x.com/i/api/1.1/graphql/viewer_context.json",
  ];

  /**
   * Operaciones observadas en tráfico real (2026-11-19). Solo las cuatro
   * primeras se recorren en esta spec; las demás se listan como evidencia y
   * para diagnosticar. La lista NO filtra: el filtro fino vive en
   * `parse`/`extract` (SPEC-011 §4.2).
   */
  var KNOWN_OPERATIONS = [
    "HomeTimeline",
    "TweetDetail",
    "SearchTimeline",
    "UserOriginalsTimeline",
    "TweetResultByRestId",
    "UserByScreenName",
    "UsersByRestIds",
  ];

  // ------------------------------------------------------------------
  // OPERACIÓN (nombre legible de la petición)
  // ------------------------------------------------------------------

  /** Hosts de la app que sirven GraphQL (con subdominios opcionales). */
  var OPERATION_RE =
    /^https?:\/\/(?:[a-z0-9-]+\.)*(?:x|twitter)\.com\/i\/api\/graphql\/[^/?#]+\/([A-Za-z0-9_]+)/i;

  /**
   * Extrae el nombre de la operación del path GraphQL.
   *
   * El path real es `/i/api/graphql/<queryId>/<Operacion>`: se devuelve el
   * **segundo** segmento tras `/i/api/graphql/`.
   *
   *   ".../graphql/KmJCeZ__ef1fNos7tKN_fg/HomeTimeline"      → "HomeTimeline"
   *   ".../graphql/dQDdKtt882nl-Km98FJGSQ/TweetDetail?foo=1" → "TweetDetail"
   *   ".../shared~bundle.HomeTimeline~bundle....js"          → "unknown"
   *
   * @param {object} details - Objeto de webRequest.onBeforeRequest.
   * @returns {string} Nombre de la operación, o "unknown" si no encaja.
   */
  function extractOperation(details) {
    try {
      var url = details && details.url;
      if (!url || typeof url !== "string") return "unknown";
      var m = OPERATION_RE.exec(url);
      return m ? m[1] : "unknown";
    } catch (_) {
      // Art. V: nunca lanza.
      return "unknown";
    }
  }

  // ------------------------------------------------------------------
  // PARSEO DE LA RESPUESTA (T2)
  // ------------------------------------------------------------------

  /**
   * Parsea el cuerpo de una respuesta GraphQL de X.
   *
   * X devuelve JSON (no NDJSON). Por robustez se acepta NDJSON: si el parseo
   * global falla y el cuerpo tiene varias líneas no vacías, se intenta línea a
   * línea y, si alguna parsea, se devuelve `kind: "ndjson"`.
   *
   * Nunca lanza (Art. V): un `raw` que no es string, un JSON roto o un escalar
   * (`null`, `42`) producen `fragments: []`.
   *
   * @param {*} raw - Cuerpo crudo de la respuesta.
   * @param {object} [ctx] - Contexto del pipeline (`operation`, `url`, …).
   * @returns {{kind: string, fragments: object[], raw: string}}
   */
  function parse(raw, ctx) {
    try {
      if (typeof raw !== "string") return { kind: "json", fragments: [], raw: "" };

      var text = raw.trim();
      if (text === "") return { kind: "json", fragments: [], raw: raw };

      // Cuerpo normal: un único objeto (o array) JSON.
      try {
        var single = JSON.parse(text);
        if (Array.isArray(single)) {
          return { kind: "json", fragments: single, raw: raw };
        }
        if (single && typeof single === "object") {
          return { kind: "json", fragments: [single], raw: raw };
        }
        // Escalares (`null`, `42`, `"texto"`) no aportan fragmentos.
        return { kind: "json", fragments: [], raw: raw };
      } catch (_) {
        // Se intenta NDJSON antes de darlo por perdido.
      }

      var lines = text.split(/\r?\n/);
      var nonEmpty = 0;
      var i;
      for (i = 0; i < lines.length; i++) {
        if (lines[i].trim() !== "") nonEmpty++;
      }
      if (nonEmpty < 2) return { kind: "json", fragments: [], raw: raw };

      var fragments = [];
      for (i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (line === "") continue;
        try {
          fragments.push(JSON.parse(line));
        } catch (_) {
          // Línea corrupta: se descarta y se sigue con las demás.
        }
      }
      if (fragments.length === 0) return { kind: "json", fragments: [], raw: raw };
      return { kind: "ndjson", fragments: fragments, raw: raw };
    } catch (_) {
      // Art. V: un fallo de parseo jamás se propaga.
      return { kind: "json", fragments: [], raw: "" };
    }
  }

  // ------------------------------------------------------------------
  // EXTRACCIÓN (T2)
  // ------------------------------------------------------------------

  /** Superficie de cada operación conocida (SPEC-011 §4.3). */
  var SURFACE_BY_OPERATION = {
    HomeTimeline: "feed",
    SearchTimeline: "search",
    UserOriginalsTimeline: "profile",
    TweetDetail: "detail",
  };

  /**
   * Claves que NUNCA se recorren: el original de un retuit y el tweet citado
   * no son nativos independientes (van dentro del contenedor para que T3 los
   * hidrate), y `note_tweet`/`core` solo se leen DESDE el tweet.
   */
  var BLOCKED_KEYS = {
    retweeted_status_result: true,
    quoted_status_result: true,
    note_tweet: true,
    core: true,
  };

  /**
   * Superficie de captura para una operación del path GraphQL.
   *
   * `HomeTimeline` → `"feed"`, `SearchTimeline` → `"search"`,
   * `UserOriginalsTimeline` → `"profile"`, `TweetDetail` → `"detail"`;
   * cualquier otra cosa (o nada) → `"unknown"`.
   *
   * @param {*} operation
   * @returns {string}
   */
  function surfaceFor(operation) {
    if (typeof operation !== "string") return "unknown";
    return SURFACE_BY_OPERATION[operation] || "unknown";
  }

  /**
   * Extrae los tweets de una respuesta ya parseada.
   *
   * Recorrido **DFS iterativo** (pila explícita, sin recursión) sobre los
   * fragmentos (`docs/platforms/x.md` §4):
   *
   *   - Item:   `…content.itemContent.tweet_results.result`
   *   - Módulo: `…content.items[].item.itemContent.tweet_results.result`
   *     (sin envoltorio `content` dentro de cada item; el DFS genérico cubre
   *     igualmente la variante con envoltorio)
   *
   * Reglas: se procesa un nodo `itemContent` y no se baja dentro de él; nunca
   * se recorren `retweeted_status_result`, `quoted_status_result`, `note_tweet`
   * ni `core`; `TweetWithVisibilityResults` se desenvuelve (`result.tweet`);
   * `TweetTombstone` se descarta y se cuenta; un `Tweet` sin `legacy` o sin
   * `rest_id` se descarta y se cuenta como malformado. Los duplicados del
   * mismo `rest_id` dentro de la MISMA respuesta se colapsan (el pipeline
   * deduplica entre respuestas).
   *
   * Forma del nativo (SPEC-011 §4.3):
   *   `{ tweet, promoted, operation, surface }`
   * donde `tweet` es el objeto `Tweet` real; `post@2.native` será `tweet`.
   *
   * @param {{kind: string, fragments: object[]}|object[]} parsed
   * @param {object} [ctx] - Contexto del pipeline (`operation`, …).
   * @returns {{natives: object[], comments: object[], diagnostics: {tombstones: number, malformed: number, surfaces: Object<string, number>}}}
   */
  function extract(parsed, ctx) {
    var diagnostics = { tombstones: 0, malformed: 0, surfaces: {} };
    var natives = [];

    try {
      var fragments = [];
      if (Array.isArray(parsed)) {
        fragments = parsed;
      } else if (parsed && Array.isArray(parsed.fragments)) {
        fragments = parsed.fragments;
      }

      var operation =
        ctx && typeof ctx.operation === "string" && ctx.operation !== ""
          ? ctx.operation
          : "unknown";
      var surface = surfaceFor(operation);
      var seen = Object.create(null);

      /** Empuja los hijos del nodo en orden de documento (pila LIFO). */
      function pushChildren(node, exceptKey) {
        var keys = Object.keys(node);
        for (var i = keys.length - 1; i >= 0; i--) {
          var key = keys[i];
          if (exceptKey && key === exceptKey) continue;
          if (BLOCKED_KEYS[key] === true) continue;
          stack.push(node[key]);
        }
      }

      /** Procesa un `tweet_results.result` y, si es un tweet válido, lo emite. */
      function handleResult(result, promoted) {
        if (!result || typeof result !== "object" || Array.isArray(result)) {
          diagnostics.malformed++;
          return;
        }

        // Tombstone: el tweet ya no existe (cuenta en diagnóstico, no emite).
        if (result.__typename === "TweetTombstone") {
          diagnostics.tombstones++;
          return;
        }

        var tweet = result;
        // Visibilidad restringida: el tweet real va envuelto en `.tweet`.
        if (result.__typename === "TweetWithVisibilityResults") {
          tweet = result.tweet;
        }

        if (
          !tweet ||
          typeof tweet !== "object" ||
          Array.isArray(tweet) ||
          !tweet.legacy ||
          typeof tweet.legacy !== "object" ||
          tweet.rest_id === undefined ||
          tweet.rest_id === null ||
          tweet.rest_id === ""
        ) {
          diagnostics.malformed++;
          return;
        }

        var id = String(tweet.rest_id);
        if (seen[id]) return; // mismo tweet repetido en la misma respuesta
        seen[id] = true;

        diagnostics.surfaces[surface] = (diagnostics.surfaces[surface] || 0) + 1;
        natives.push({
          tweet: tweet,
          promoted: !!promoted,
          operation: operation,
          surface: surface,
        });
      }

      var stack = [];
      var i;
      for (i = fragments.length - 1; i >= 0; i--) stack.push(fragments[i]);

      while (stack.length > 0) {
        var node = stack.pop();
        if (!node || typeof node !== "object") continue;

        if (Array.isArray(node)) {
          for (var a = node.length - 1; a >= 0; a--) stack.push(node[a]);
          continue;
        }

        // Tombstone fuera de un itemContent (p. ej. `data.tweetResult.result`).
        if (node.__typename === "TweetTombstone") {
          diagnostics.tombstones++;
          continue;
        }

        // Caso principal: item o módulo con `itemContent`.
        if (node.itemContent && typeof node.itemContent === "object") {
          var itemContent = node.itemContent;
          if (
            itemContent.tweet_results &&
            typeof itemContent.tweet_results === "object"
          ) {
            handleResult(itemContent.tweet_results.result, itemContent.promotedMetadata);
            // No se baja dentro de `itemContent`; el resto de hermanos sí.
            pushChildren(node, "itemContent");
            continue;
          }
        }

        // Robusto ante otras envolturas: cualquier `tweet_results` suelto.
        if (node.tweet_results && typeof node.tweet_results === "object") {
          handleResult(node.tweet_results.result, node.promotedMetadata);
          pushChildren(node, "tweet_results");
          continue;
        }

        pushChildren(node, null);
      }
    } catch (_) {
      // Art. V / RNF-1: nunca lanza; se devuelve lo acumulado.
    }

    return { natives: natives, comments: [], diagnostics: diagnostics };
  }

  // ------------------------------------------------------------------
  // NORMALIZACIÓN AL ESQUEMA CANÓNICO post@2 (T3/T4)
  // ------------------------------------------------------------------

  /**
   * Normaliza un tweet nativo al registro canónico post@2.
   *
   * El `native` es el objeto devuelto por `extract`:
   * `{ tweet, promoted, operation, surface }`.
   *
   * Mapeo principal (SPEC-011 §4.4):
   * - id/key/url de `rest_id`
   * - autor de `core.user_results.result` (forma nueva sin `legacy`)
   * - texto de `note_tweet.text` o `full_text`
   * - métricas de `legacy.*_count` y `views.count` (string→int)
   * - media de `entities.media` (photo/image, video, animated_gif/gif)
   * - kind por precedencia: retuit → reply → quote → post
   * - sponsored de `native.promoted`
   * - source de `ctx`
   *
   * Retuit: autor, texto y media salen del original
   * (`retweeted_status_result.result`); id/key/url del contenedor.
   *
   * Nunca lanza (Art. V): un tweet sin `rest_id` o sin autor válido
   * produce `null`.
   *
   * @param {object} native - Objeto nativo (forma de extract).
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {object|null}
   */
  function normalize(native, ctx) {
    try {
      if (!native || typeof native !== "object") return null;

      // Extraer el tweet real del wrapper de extract
      var tweet = native.tweet || native;
      if (!tweet || typeof tweet !== "object") return null;
      if (!tweet.rest_id || tweet.rest_id === "") return null;

      var now = ctx && ctx.now
        ? (ctx.now instanceof Date ? ctx.now : new Date(ctx.now))
        : new Date();

      // Determinar si es retuit y, en ese caso, obtener el original
      var isRetweet = !!(tweet.legacy && tweet.legacy.retweeted_status_result &&
        tweet.legacy.retweeted_status_result.result);
      var origin = isRetweet ? tweet.legacy.retweeted_status_result.result : tweet;

      // --- Campos básicos ---
      var id = String(tweet.rest_id);
      var authorScreen = null; // del original para handle/name
      if (origin && origin.core && origin.core.user_results &&
          origin.core.user_results.result) {
        authorScreen = origin.core.user_results.result.core &&
          origin.core.user_results.result.core.screen_name;
      }

      // URL: para retuits usar el screen_name del contenedor (quien publica el retuit).
      var containerScreen = null;
      if (isRetweet && tweet && tweet.core && tweet.core.user_results &&
          tweet.core.user_results.result) {
        containerScreen = tweet.core.user_results.result.core &&
          tweet.core.user_results.result.core.screen_name;
      }

      var post = {
        schema: "social-crawler/post@2",
        platform: "x",
        id: id,
        key: "x:" + id,
        url: (isRetweet ? containerScreen : authorScreen)
          ? "https://x.com/" + (isRetweet ? containerScreen : authorScreen) + "/status/" + id
          : "https://x.com/i/status/" + id,
        kind: "post",
        text: null,
        lang: null,
        posted_at: null,
        captured_at: now.toISOString(),
        sponsored: !!native.promoted,
      };

      // --- kind (precedencia §4.5) ---
      if (isRetweet) {
        post.kind = "repost";
      } else if (origin && origin.legacy && origin.legacy.in_reply_to_status_id_str) {
        post.kind = "reply";
      } else if (origin && origin.legacy && origin.legacy.is_quote_status) {
        post.kind = "quote";
      }

      // --- Autor (nuevo formato: core, avatar, verification) ---
      var authorResult = origin && origin.core && origin.core.user_results &&
        origin.core.user_results.result;
      var authorCore = authorResult && authorResult.core;
      var avatar = authorResult && authorResult.avatar;
      var verification = authorResult && authorResult.verification;

      post.author = {
        id: authorResult && authorResult.rest_id ? String(authorResult.rest_id) : null,
        handle: authorCore && authorCore.screen_name ? authorCore.screen_name : null,
        name: authorCore && authorCore.name ? authorCore.name : null,
        url: authorCore && authorCore.screen_name
          ? "https://x.com/" + authorCore.screen_name
          : null,
        avatar: avatar && avatar.image_url ? avatar.image_url : null,
        verified: (authorResult && authorResult.is_blue_verified === true) ||
          (verification && verification.verified === true),
      };

      // Si no hay autor, el post no es válido (validate lo detecta)
      if (!post.author.id && !post.author.handle) {
        return null;
      }

      // --- Texto ---
      // `note_tweet.text` tiene prioridad sobre `full_text`
      var noteTweetText = null;
      if (origin && origin.note_tweet &&
          origin.note_tweet.note_tweet_results &&
          origin.note_tweet.note_tweet_results.result) {
        noteTweetText = origin.note_tweet.note_tweet_results.result.note_tweet_text ||
          origin.note_tweet.note_tweet_results.result.text || null;
      }
      post.text = noteTweetText || (origin && origin.legacy && origin.legacy.full_text) || null;

      // --- Idioma ---
      post.lang = origin && origin.legacy && origin.legacy.lang ? origin.legacy.lang : null;

      // --- Fecha ---
      var created = origin && origin.legacy && origin.legacy.created_at;
      post.posted_at = parseXDate(created);
      // Fallback: si parseXDate devuelve null y existe un string, intentar como ISO/JS date.
      if (post.posted_at === null && typeof created === "string" && created.trim() !== "") {
        var fallback = new Date(created).getTime();
        if (!isNaN(fallback)) {
          post.posted_at = new Date(fallback).toISOString();
        }
      }

      // --- Métricas ---
      var leg = origin && origin.legacy;
      post.metrics = {
        likes: leg && typeof leg.favorite_count === "number" ? leg.favorite_count : null,
        replies: leg && typeof leg.reply_count === "number" ? leg.reply_count : null,
        reposts: leg && typeof leg.retweet_count === "number" ? leg.retweet_count : null,
        quotes: leg && typeof leg.quote_count === "number" ? leg.quote_count : null,
        shares: null,
        views: null,
        saves: leg && typeof leg.bookmark_count === "number" ? leg.bookmark_count : null,
      };

      // `views.count` es string numérico → int; si no es dígito → null
      var viewsCount = tweet && tweet.views && tweet.views.count;
      if (typeof viewsCount === "string" && /^\d+$/.test(viewsCount)) {
        post.metrics.views = parseInt(viewsCount, 10);
      }

      // --- Media ---
      post.media = [];
      var mediaItems = _extractMedia(origin);
      for (var mi = 0; mi < mediaItems.length; mi++) {
        post.media.push(mediaItems[mi]);
      }

      // --- Hashtags ---
      post.hashtags = [];
      if (leg && leg.entities && Array.isArray(leg.entities.hashtags)) {
        for (var hi = 0; hi < leg.entities.hashtags.length; hi++) {
          if (leg.entities.hashtags[hi] && leg.entities.hashtags[hi].text) {
            post.hashtags.push(leg.entities.hashtags[hi].text);
          }
        }
      }

      // --- Menciones ---
      post.mentions = [];
      if (leg && leg.entities && Array.isArray(leg.entities.user_mentions)) {
        for (var mj = 0; mj < leg.entities.user_mentions.length; mj++) {
          var mm = leg.entities.user_mentions[mj];
          if (mm && mm.id_str) {
            post.mentions.push({
              id: String(mm.id_str),
              handle: mm.screen_name || null,
              name: mm.name || null,
              url: mm.screen_name ? "https://x.com/" + mm.screen_name : null,
            });
          }
        }
      }

      // --- reply_to ---
      post.reply_to = null;
      if (leg && leg.in_reply_to_status_id_str) {
        var replyId = String(leg.in_reply_to_status_id_str);
        var replyScreen = leg.in_reply_to_screen_name || authorScreen || null;
        post.reply_to = {
          key: "x:" + replyId,
          url: replyScreen
            ? "https://x.com/" + replyScreen + "/status/" + replyId
            : "https://x.com/i/status/" + replyId,
        };
      }

      // --- original (cita) ---
      post.original = null;
      if (post.kind === "quote" && origin && origin.legacy) {
        // Caso principal: quoted_status_result.result existe
        if (origin.legacy.quoted_status_result &&
            origin.legacy.quoted_status_result.result) {
          var quoted = origin.legacy.quoted_status_result.result;
          post.original = {
            platform: "x",
            id: quoted.rest_id ? String(quoted.rest_id) : null,
            url: null,
            author: null,
            text: null,
            posted_at: null,
          };
          // Construir url del original
          if (quoted.core && quoted.core.user_results &&
              quoted.core.user_results.result &&
              quoted.core.user_results.result.core) {
            var qScreen = quoted.core.user_results.result.core.screen_name;
            var qId = quoted.rest_id ? String(quoted.rest_id) : null;
            post.original.url = qScreen && qId
              ? "https://x.com/" + qScreen + "/status/" + qId
              : null;
          }
          // Text del original
          post.original.text = quoted.legacy && quoted.legacy.full_text
            ? quoted.legacy.full_text
            : null;
          // posted_at del original
          post.original.posted_at = parseXDate(quoted.legacy && quoted.legacy.created_at);
        }
        // Fallback: solo quoted_status_id_str (sin resultado completo)
        else if (origin.legacy.quoted_status_id_str) {
          post.original = {
            platform: "x",
            id: String(origin.legacy.quoted_status_id_str),
            url: "https://x.com/i/status/" + origin.legacy.quoted_status_id_str,
            author: null,
            text: null,
            posted_at: null,
          };
        }
      }

      // --- source ---
      post.source = {
        surface: ctx && ctx.surface ? ctx.surface : "unknown",
        via: ctx && ctx.via ? ctx.via : "network",
        operation: ctx && ctx.operation ? ctx.operation : null,
        page_url: ctx && ctx.page_url ? ctx.page_url : "https://x.com/",
      };

      // --- native ---
      post.native = native.tweet || native;

      return post;
    } catch (_) {
      // Art. V: nunca lanza.
      return null;
    }
  }

  /**
   * Extrae la media de un tweet (sin envolver en normalize para reutilizar).
   *
   * Mapea `photo`→`{type:"image", url, width, height}`,
   * `video`→`{type:"video", url, duration_ms, thumbnail_url}`,
   * `animated_gif`→`{type:"gif", url, thumbnail_url}`.
   *
   * @param {object} tweet - Tweet objeto.
   * @returns {object[]}
   */
  function _extractMedia(tweet) {
    var result = [];
    try {
      var mediaItems = [];

      // `extended_entities.media` tiene prioridad sobre `entities.media`
      if (tweet && tweet.extended_entities && Array.isArray(tweet.extended_entities.media)) {
        mediaItems = tweet.extended_entities.media;
      } else if (tweet && tweet.legacy && tweet.legacy.entities &&
                 Array.isArray(tweet.legacy.entities.media)) {
        mediaItems = tweet.legacy.entities.media;
      }

      for (var i = 0; i < mediaItems.length; i++) {
        var med = mediaItems[i];
        if (!med || !med.type) continue;

        if (med.type === "photo") {
          result.push({
            type: "image",
            url: med.media_url_https || null,
            thumbnail_url: null,
            width: med.original_info && med.original_info.width
              ? med.original_info.width
              : null,
            height: med.original_info && med.original_info.height
              ? med.original_info.height
              : null,
            duration_ms: null,
            alt: null,
            title: null,
          });
        } else if (med.type === "video") {
          var mp4Url = null;
          var videoInfo = med.video_info;
          if (videoInfo && Array.isArray(videoInfo.variants)) {
            // Elegir el mp4 con mayor bitrate (descartar m3u8)
            for (var v = 0; v < videoInfo.variants.length; v++) {
              var vItem = videoInfo.variants[v];
              if (vItem.content_type === "video/mp4" &&
                  vItem.url &&
                  vItem.url.indexOf(".mp4") !== -1) {
                if (!mp4Url || (vItem.bitrate || 0) > (mp4Url.bitrate || 0)) {
                  mp4Url = vItem;
                }
              }
            }
          }
          result.push({
            type: "video",
            url: mp4Url ? mp4Url.url : null,
            thumbnail_url: med.media_url_https || null,
            width: null,
            height: null,
            duration_ms: videoInfo && videoInfo.duration_millis
              ? videoInfo.duration_millis
              : null,
            alt: null,
            title: null,
          });
        } else if (med.type === "animated_gif") {
          var gifUrl = null;
          if (med.video_info && Array.isArray(med.video_info.variants)) {
            for (var g = 0; g < med.video_info.variants.length; g++) {
              var gItem = med.video_info.variants[g];
              if (gItem.content_type === "video/mp4" && gItem.url) {
                gifUrl = gItem.url;
                break; // Usar el primer mp4
              }
            }
          }
          result.push({
            type: "gif",
            url: gifUrl,
            thumbnail_url: med.media_url_https || null,
            width: null,
            height: null,
            duration_ms: null,
            alt: null,
            title: null,
          });
        }
      }
    } catch (_) {
      // Nunca lanza.
    }
    return result;
  }

  // ------------------------------------------------------------------
  // VALIDACIÓN (T3)
  // ------------------------------------------------------------------

  /**
   * Valida que un post de X merece salir hacia los sinks.
   *
   * Reglas (SPEC-011 §4.9):
   * - `id` no vacío
   * - `key` comienza con `"x:"`
   * - `url` contiene `/status/<id>`
   * - `author.handle` no vacío
   * - `text` no nulo o `media.length > 0`
   *
   * Nunca lanza; devuelve `true` o `false`.
   *
   * @param {object} post
   * @returns {boolean}
   */
  function validate(post) {
    try {
      if (!post || typeof post !== "object") return false;

      var id = post.id;
      if (typeof id !== "string" || id === "") return false;

      var key = post.key;
      if (typeof key !== "string" || key.indexOf("x:") !== 0) return false;

      var url = post.url;
      if (typeof url !== "string" || url.indexOf("/status/" + id) === -1) return false;

      if (!post.author || typeof post.author !== "object") return false;
      if (typeof post.author.handle !== "string" || post.author.handle === "") return false;

      var hasText = post.text && typeof post.text === "string" && post.text.trim() !== "";
      var hasMedia = post.media && Array.isArray(post.media) && post.media.length > 0;
      if (!hasText && !hasMedia) return false;

      return true;
    } catch (_) {
      return false;
    }
  }

  // ------------------------------------------------------------------
  // DEDUPLICACIÓN
  // ------------------------------------------------------------------

  /**
   * Calcula la clave de deduplicación de un post de X.
   *
   * Es `x:<rest_id>`. Para los retuits la clave es la del **contenedor**
   * (cada retuit es una entrada distinta del feed), no la del original.
   *
   * Devuelve `null` si no hay id: a diferencia de Bluesky, no se inventa una
   * clave `unknown` que agruparía basura; el pipeline descarta el registro.
   *
   * @param {object} post
   * @returns {string|null}
   */
  function dedupKey(post) {
    try {
      var id = post && post.id;
      if (typeof id === "number") id = String(id);
      if (typeof id !== "string" || id === "") return null;
      return "x:" + id;
    } catch (_) {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // ESCÁNER DOM (T5)
  // ------------------------------------------------------------------

  /** Rutas de la interfaz que no son handles de usuario. */
  var RESERVED_PATHS = {
    home: true, explore: true, i: true, search: true, notifications: true,
    messages: true, settings: true, compose: true, intent: true,
  };

  /**
   * Extrae el id numérico de un permalink de tweet.
   *   "/usuario/status/1234567890" → "1234567890"
   * @param {string} href
   * @returns {string|null}
   */
  function domStatusId(href) {
    var m = /\/status\/(\d+)/.exec(String(href || ""));
    return m ? m[1] : null;
  }

  /**
   * Extrae el handle de una URL relativa `/handle`, descartando rutas de UI.
   * @param {string} href
   * @returns {string|null}
   */
  function domHandle(href) {
    var m = /^\/([^/?#]+)/.exec(String(href || ""));
    if (!m) return null;
    var h = m[1];
    if (RESERVED_PATHS[h] === true) return null;
    if (h.charAt(0) === "@") h = h.slice(1);
    return h || null;
  }

  /**
   * Convierte el texto de un `aria-label` localizado en un entero.
   *
   * X cambia el idioma ("104 Me gusta. Me gusta", "1.234 Likes", "1,2 mil").
   * Se toma el primer número y su sufijo de escala; nunca la palabra. El
   * `\b` final evita confundir "Me gusta" con el sufijo "M".
   *
   * @param {string} label
   * @returns {number|null}
   */
  function domNumber(label) {
    if (!label) return null;
    var s = String(label).replace(/\u00a0/g, " ");
    var m = /(\d[\d.,]*)\s*(mil|k|m)?\b/i.exec(s);
    if (!m) return null;
    var raw = m[1];
    var unit = (m[2] || "").toLowerCase();
    var mult = unit === "mil" || unit === "k" ? 1000 : unit === "m" ? 1000000 : 1;
    var value;
    if (mult > 1 && /^\d+[.,]\d{1,2}$/.test(raw)) {
      value = parseFloat(raw.replace(",", "."));
    } else {
      value = parseFloat(raw.replace(/[.,]/g, ""));
    }
    if (!isFinite(value)) return null;
    return Math.round(value * mult);
  }

  /**
   * Lee un contador de acción por el `aria-label` del botón.
   * @param {Element} article
   * @param {string} selector
   * @returns {number|null}
   */
  function domCounter(article, selector) {
    var el = article.querySelector ? article.querySelector(selector) : null;
    if (!el) return null;
    return domNumber(el.getAttribute("aria-label"));
  }

  /**
   * Extrae un post plano del DOM desde un `article[data-testid="tweet"]`.
   * @param {Element} article
   * @returns {object|null}
   */
  function scanArticle(article) {
    if (!article || typeof article.querySelector !== "function") return null;

    // --- Texto (React → innerText; en jsdom cae a textContent) ---
    var textEl = article.querySelector('[data-testid="tweetText"]');
    var text = textEl ? String(textEl.innerText || textEl.textContent || "").trim() : null;
    if (text === "") text = null;

    // --- Autor: [data-testid="User-Name"] ---
    var authorName = null;
    var authorHandle = null;
    var nameEl = article.querySelector('[data-testid="User-Name"]');
    if (nameEl) {
      var raw = String(nameEl.innerText || nameEl.textContent || "").trim();
      if (raw) authorName = (raw.split(/\n/)[0] || "").trim() || null;
      var links = nameEl.querySelectorAll ? nameEl.querySelectorAll('a[href^="/"]') : [];
      for (var l = 0; l < links.length; l++) {
        var h = domHandle(links[l].getAttribute("href"));
        if (h) { authorHandle = h; break; }
      }
    }

    // --- Permalink, id y fecha ---
    var statusLink = article.querySelector('a[href*="/status/"]');
    var href = statusLink ? statusLink.getAttribute("href") : "";
    var id = domStatusId(href);
    var timeEl = article.querySelector("time[datetime]");
    var postedAt = timeEl ? timeEl.getAttribute("datetime") : null;
    if (postedAt && !/^\d{4}-\d{2}-\d{2}T/.test(postedAt)) postedAt = null;

    var url = null;
    if (id) {
      url = authorHandle
        ? "https://x.com/" + authorHandle + "/status/" + id
        : (href ? "https://x.com" + href : null);
    }

    // --- Media ---
    var media = [];
    var photos = article.querySelectorAll('[data-testid="tweetPhoto"] img');
    for (var p = 0; p < photos.length; p++) {
      var src = photos[p].getAttribute("src");
      if (src) media.push({ type: "image", url: src });
    }
    var videos = article.querySelectorAll('[data-testid="videoComponent"], [data-testid="videoPlayer"]');
    for (var v = 0; v < videos.length; v++) {
      media.push({ type: "video", url: null }); // el DOM no expone el fichero
    }

    // --- Contexto social (retuit/recomendación) ---
    var ctxEl = article.querySelector('[data-testid="socialContext"]');
    var socialContext = ctxEl
      ? String(ctxEl.innerText || ctxEl.textContent || "").trim() || null
      : null;

    if (!id && !text && media.length === 0 && !authorHandle) return null;

    return {
      platform: "x",
      via: "dom",
      id: id,
      url: url,
      text: text,
      author: { name: authorName, handle: authorHandle },
      posted_at: postedAt,
      metrics: {
        likes: domCounter(article, '[data-testid="like"]'),
        replies: domCounter(article, '[data-testid="reply"]'),
        reposts: domCounter(article, '[data-testid="retweet"]'),
        quotes: null,
        views: null,
        shares: null,
        saves: null,
      },
      media: media,
      socialContext: socialContext,
    };
  }

  /**
   * Escáner DOM de X (SPEC-011 §4.10).
   *
   * Recorre `article[data-testid="tweet"]` y llama a `emit(posts)` UNA vez con
   * el array de posts planos. Contrato de `content-script.js`: `emit(postsArray)`.
   * No devuelve nada (evita el envío doble del content script). Nunca lanza.
   *
   * @type {{matches: string[], scan: function(Document, Function): void}}
   */
  var DOM_SCANNER = {
    matches: ["https://x.com/*", "https://twitter.com/*"],

    scan: function scan(doc, emit) {
      if (!doc || typeof doc.querySelectorAll !== "function") return;

      var articles;
      try {
        articles = doc.querySelectorAll('article[data-testid="tweet"]');
      } catch (_) {
        return;
      }
      if (!articles || articles.length === 0) return;

      var posts = [];
      var seen = Object.create(null);

      for (var i = 0; i < articles.length; i++) {
        try {
          var post = scanArticle(articles[i]);
          if (!post) continue;
          if (post.id) {
            if (seen[post.id]) continue;
            seen[post.id] = true;
          }
          posts.push(post);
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
  // NORMALIZA POST PLANO DEL DOM AL SCHEMA post@2 (SPEC-016 T1)
  // ------------------------------------------------------------------

  /**
   * Normaliza un post plano del DOM al schema post@2 (SPEC-016 T1).
   * @param {object} domPost
   * @param {object} ctx — { via, surface, page_url, now }
   * @returns {object|null}
   */
  function normalizeDom(domPost, ctx) {
    if (!domPost || typeof domPost !== "object") return null;
    var id = String(domPost.id || "").trim();
    if (!id) return null;
    var handle = domPost.author && domPost.author.handle ? String(domPost.author.handle).trim() : null;
    var url = domPost.url || (id && handle ? "https://x.com/" + handle + "/status/" + id : null);
    var name = domPost.author && domPost.author.name ? String(domPost.author.name).trim() : null;
    var metrics = domPost.metrics || {};
    return {
      id: id,
      key: "x:" + id,
      url: url,
      author: {
        name: name || null,
        handle: handle,
        url: handle ? "https://x.com/" + handle : null,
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
      platform: "x",
    };
  }

  // ------------------------------------------------------------------
  // ENTREGA: acrónimo de fichero y política "solo enlace"
  // ------------------------------------------------------------------

  /** Acrónimo con el que el sink nombra los ficheros (`x-<id>.json`). */
  var FILE_PREFIX = "x";

  /**
   * X no tiene el patrón "reel inservible" de Meta: siempre se entrega el
   * JSON completo. Se declara explícitamente `false` (SPEC-011 §4.1); el
   * registry lo normaliza a `null` porque no hay función de política.
   */
  var LINK_ONLY = false;

  // ------------------------------------------------------------------
  // DESCRIPTOR
  // ------------------------------------------------------------------

  /** Adaptador tal como lo consume `SC.registry` (SPEC-003 §4.1). */
  var ADAPTER = {
    id: "x",
    label: "X (Twitter)",
    hosts: HOSTS,
    network: {
      urls: NETWORK_URLS,
      methods: ["POST"],
      operation: extractOperation,
      ignored: IGNORED_URLS,
    },
    // T5: escáner DOM.
    dom: DOM_SCANNER,
    parse: parse,
    extract: extract,
    normalize: normalize,
    normalizeDom: normalizeDom,
    validate: validate,
    dedupKey: dedupKey,
    parseXDate: parseXDate,
    filePrefix: FILE_PREFIX,
    linkOnly: LINK_ONLY,
    // Evidencia del recon, expuesta para diagnóstico y para T2.
    KNOWN_OPERATIONS: KNOWN_OPERATIONS,
  };

  // ------------------------------------------------------------------
  // REGISTRO
  // ------------------------------------------------------------------

  /**
   * Registra el adaptador y lo expone en `SC.platforms.x`.
   * Si el núcleo no está cargado (orden de scripts roto), no hace nada.
   *
   * @returns {object|null} El adaptador registrado, o `null`.
   */
  function register() {
    if (typeof SC === "undefined" || !SC) return null;

    SC.platforms = SC.platforms || {};
    SC.platforms.x = ADAPTER;

    if (!SC.registry || typeof SC.registry.register !== "function") return null;
    SC.registry.register(ADAPTER);
    return ADAPTER;
  }

  register();
})();
