/**
 * Bluesky — Adaptador (SPEC-010).
 * ================================
 * Registra el adaptador de Bluesky en `SC.registry` con el contrato de
 * SPEC-003 (§4.1). El núcleo no conoce nada de Bluesky: todo lo específico
 * de la red vive aquí.
 *
 * Estado: T5 — content-script DOM.
 */
/* global SC */

(function () {
  "use strict";

  // ------------------------------------------------------------------
  // PERMISIONS: hosts y URLs que este adaptador intercepta
  // ------------------------------------------------------------------

  /** Permalinks válidos de Bluesky (`bsky.app`). */
  var HOSTS = ["bsky.app"];

  /** Respuestas de Bluesky que el interceptor debe leer (GET, xrpc public). */
  var NETWORK_URLS = [
    "https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed*",
    "https://public.api.bsky.app/xrpc/app.bsky.feed.getTimeline*",
    "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread*",
    "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed*",
    "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile*",
  ];

  // ------------------------------------------------------------------
  // OPERACIÓN (nombre legible de la petición)
  // ------------------------------------------------------------------

  /**
   * Extrae el nombre de la operación del path xRPC.
   *
   * `/xrpc/app.bsky.feed.getFeed` → `"getFeed"`
   * `/xrpc/app.bsky.feed.getPostThread` → `"getPostThread"`
   *
   * @param {object} details - Objeto de webRequest.onBeforeRequest.
   * @returns {string} Nombre de la operación, o "unknown".
   */
  function extractOperation(details) {
    try {
      var url = details && details.url;
      if (!url) return "unknown";
      var m = /\/xrpc\/app\.bsky\.\w+\.(get\w+)/.exec(String(url));
      return m ? m[1] : "unknown";
    } catch (_) {
      return "unknown";
    }
  }

  // ------------------------------------------------------------------
  // PARSEO DE LA RESPUESTA
  // ------------------------------------------------------------------

  /**
   * Parsea un cuerpo de respuesta de Bluesky.
   *
   * Bluesky devuelve JSON (array u objeto) o NDJSON (líneas separadas por `\n`).
   *
   * - Si `raw` empieza con `[` → JSON array: `kind: "json"`, fragments = parsed
   * - Si `raw` contiene `\n` → NDJSON: split por `\n`, parsear cada línea → `kind: "ndjson"`
   * - Si no → JSON single: `kind: "json"`, fragments = [parsed]
   * - Si JSON.parse falla en cualquier caso → `kind: "json"`, fragments: []
   *
   * @param {string} raw - Cuerpo crudo de la respuesta.
   * @param {object} [ctx] - Contexto del pipeline (`operation`, `url`, …).
   * @returns {{kind: string, fragments: object[], raw: string}} Respuesta parseada.
   */
  function parse(raw, ctx) {
    try {
      if (typeof raw !== "string" || raw.trim() === "") {
        return { kind: "json", fragments: [], raw: "" };
      }

      // JSON array: empieza con `[`
      if (raw[0] === "[") {
        var arr = JSON.parse(raw);
        return { kind: "json", fragments: Array.isArray(arr) ? arr : [arr], raw: raw };
      }

      // NDJSON: múltiples líneas, cada una es un JSON válido
      if (raw.indexOf("\n") !== -1) {
        var lines = raw.split("\n");
        var ndjsonFragments = [];
        for (var i = 0; i < lines.length; i++) {
          var line = lines[i].trim();
          if (line === "") continue;
          try {
            ndjsonFragments.push(JSON.parse(line));
          } catch (_) {
            // Si alguna línea no es JSON válida, se salta.
          }
        }
        // Si no se encontró ningún fragmento NDJSON válido, intentar como JSON simple
        if (ndjsonFragments.length === 0) {
          try {
            var singleFallback = JSON.parse(raw);
            return { kind: "json", fragments: [singleFallback], raw: raw };
          } catch (_) {
            return { kind: "json", fragments: [], raw: typeof raw === "string" ? raw : "" };
          }
        }
        return { kind: "ndjson", fragments: ndjsonFragments, raw: raw };
      }

      // JSON single: un objeto
      var single = JSON.parse(raw);
      return { kind: "json", fragments: [single], raw: raw };
    } catch (_) {
      // Art. V: un fallo de parseo jamás se propaga.
      return { kind: "json", fragments: [], raw: typeof raw === "string" ? raw : "" };
    }
  }

  // ------------------------------------------------------------------
  // EXTRACCIÓN
  // ------------------------------------------------------------------

  /**
   * Extrae posts y comentarios de una respuesta ya parseada.
   *
   * Itera sobre los fragmentos parseados y busca objetos `post` dentro
   * de respuestas getFeed (puede venir envuelto en `{ feed: [...] }` o
   * como un item directo `{ post: {...} }` con `uri`/`record`).
   *
   * @param {{kind: string, fragments: object[]}} parsed
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {{natives: object[], comments: object[]}}
   */
  function extract(parsed, ctx) {
    try {
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.fragments)) {
        return { natives: [], comments: [] };
      }

      var natives = [];
      var rkeyRe = /app\.bsky\.feed\.post\/(\w+)$/;

      function extractPost(post, reason) {
        if (!post || typeof post !== "object") {
          return null;
        }

        var rkey = "";
        var m = rkeyRe.exec(post.uri || "");
        if (m) {
          rkey = m[1];
        } else {
          return null;
        }

        var author = post.author || {};
        return {
          id: rkey,
          uri: post.uri || "",
          cid: post.cid || "",
          author: {
            did: author.did || "",
            handle: author.handle || "",
            displayName: author.displayName || "",
            avatar: author.avatar || "",
            verified: author.verification &&
              author.verification.verifications &&
              author.verification.verifications.length > 0,
          },
          record: post.record || {},
          likeCount: post.likeCount || 0,
          replyCount: post.replyCount || 0,
          repostCount: post.repostCount || 0,
          quoteCount: post.quoteCount || 0,
          bookmarkCount: post.bookmarkCount || 0,
          indexedAt: post.indexedAt || "",
          isRepost: !!(reason && reason.reason === "repost"),
          repostedBy: (reason && reason.repostedBy) ? reason.repostedBy.handle || "" : "",
          repostedAt: (reason && reason.repostedAt) ? reason.repostedAt : "",
        };
      }

      var i, frag, j, item, native;

      for (i = 0; i < parsed.fragments.length; i++) {
        frag = parsed.fragments[i];
        if (!frag || typeof frag !== "object") {
          continue;
        }

        // Caso 1: fragment envuelve un array feed → iterar items
        if (frag.feed && Array.isArray(frag.feed)) {
          for (j = 0; j < frag.feed.length; j++) {
            item = frag.feed[j];
            if (item && item.post) {
              native = extractPost(item.post, item.reason || null);
              if (native) {
                natives.push(native);
              }
            }
            // Sin post ni uri/record → skip
          }
          continue;
        }

        // Caso 2: fragment es un item directo con campo `post`
        if (frag.post) {
          native = extractPost(frag.post, frag.reason || null);
          if (native) {
            natives.push(native);
          }
          continue;
        }

        // Caso 3: fragment tiene uri + record directamente (post sin envoltura)
        if (frag.uri && frag.record && frag.cid) {
          native = extractPost(frag, null);
          if (native) {
            natives.push(native);
          }
          continue;
        }

        // Caso 4: sin datos reconocibles → skip
      }

      return { natives: natives, comments: [] };
    } catch (_) {
      // Art. V: nunca lanza.
      return { natives: [], comments: [] };
    }
  }

  // ------------------------------------------------------------------
  // NORMALIZACIÓN AL ESQUEMA CANÓNICO post@2
  // ------------------------------------------------------------------

  /**
   * Normaliza el post nativo de Bluesky al registro canónico post@2.
   *
   * Convierte el native (extraído en T2) a social-crawler/post@2.
   * Nunca lanza — devuelve null en cualquier error.
   *
   * @param {object} native - Objeto native de Bluesky (de extract).
   * @param {object} [ctx] - Contexto del pipeline.
   * @returns {object|null} Post@2 normalizado o null.
   */
  function normalize(native, ctx) {
    try {
      // Validar mínimo: necesita id y uri
      if (!native || typeof native !== "object" || Array.isArray(native)) {
        return null;
      }
      if (!native.id || !native.uri) {
        return null;
      }

      var now = ctx && ctx.now
        ? (ctx.now instanceof Date ? ctx.now : new Date(ctx.now))
        : new Date();

      // --- Campos básicos ---
      var post = {
        schema: "social-crawler/post@2",
        platform: "bluesky",
        id: native.id,
        key: "bluesky:" + native.id,
        url: "https://bsky.app/profile/" + (native.author && native.author.handle || "unknown") + "/post/" + native.id,
        kind: "post",
        text: native.record && native.record.text ? native.record.text : null,
        lang: native.record && native.record.langs && native.record.langs.length
          ? native.record.langs[0]
          : null,
        posted_at: native.record && native.record.createdAt ? native.record.createdAt : null,
        captured_at: now.toISOString(),
        sponsored: false,
      };

      // --- Author ---
      var author = native.author || {};
      post.author = {
        id: author.did || null,
        handle: author.handle || null,
        name: author.displayName || null,
        url: author.handle ? "https://bsky.app/profile/" + author.handle : null,
        avatar: author.avatar || null,
        verified: author.verification &&
          author.verification.verifications &&
          author.verification.verifications.length > 0,
      };

      // --- Metrics ---
      post.metrics = {
        likes: native.likeCount || null,
        replies: native.replyCount || null,
        reposts: native.repostCount || null,
        quotes: native.quoteCount || null,
        shares: null,
        views: null,
        saves: native.bookmarkCount || null,
      };

      // --- Media (de record.embed) ---
      post.media = [];
      var embed = native.record && native.record.embed;
      if (embed) {
        if (embed.$type === "app.bsky.embed.images") {
          var images = embed.images;
          if (Array.isArray(images)) {
            for (var i = 0; i < images.length; i++) {
              var img = images[i];
              var ref = img && img.image && img.image.ref && img.image.ref.$link
                ? img.image.ref.$link
                : null;
              var did = native.author && native.author.did || "";
              post.media.push({
                type: "image",
                url: ref ? "https://cdn.bsky.app/img/feed_fullsize/plain/" + did + "/" + ref : null,
                thumbnail_url: ref ? "https://cdn.bsky.app/img/feed_thumbnail/plain/" + did + "/" + ref : null,
                width: img.aspectRatio ? img.aspectRatio.width : null,
                height: img.aspectRatio ? img.aspectRatio.height : null,
                duration_ms: null,
                alt: img.alt || null,
                title: null,
              });
            }
          }
        } else if (embed.$type === "app.bsky.embed.video") {
          post.media.push({
            type: "video",
            url: null,
            thumbnail_url: null,
            width: embed.aspectRatio ? embed.aspectRatio.width : null,
            height: embed.aspectRatio ? embed.aspectRatio.height : null,
            duration_ms: null,
            alt: null,
            title: null,
          });
        } else if (embed.$type === "app.bsky.embed.external") {
          post.media.push({
            type: "link",
            url: embed.external && embed.external.uri ? embed.external.uri : null,
            thumbnail_url: embed.external && embed.external.thumb ? embed.external.thumb : null,
            width: null,
            height: null,
            duration_ms: null,
            alt: null,
            title: embed.external && embed.external.title ? embed.external.title : null,
          });
        } else if (embed.$type === "app.bsky.embed.record") {
          post.media.push({
            type: "quote",
            url: null,
            thumbnail_url: null,
            width: null,
            height: null,
            duration_ms: null,
            alt: null,
            title: null,
          });
        }
      }

      // --- Hashtags ---
      post.hashtags = [];
      if (native.record && native.record.text) {
        var hashMatches = native.record.text.match(/#[a-zA-Z0-9_]+/g);
        if (hashMatches) {
          post.hashtags = hashMatches;
        }
      }

      // --- Mentions ---
      post.mentions = [];
      if (native.record && native.record.text) {
        var mentionMatches = native.record.text.match(/@([a-zA-Z0-9][a-zA-Z0-9._-]*\.[a-z]{2,})/g);
        if (mentionMatches) {
          post.mentions = mentionMatches.map(function (m) {
            var handle = m.substring(1); // sin @
            return {
              id: null,
              handle: handle,
              name: null,
              url: "https://bsky.app/profile/" + handle,
            };
          });
        }
      }

      // --- reply_to ---
      post.reply_to = null;
      if (native.record && native.record.reply && native.record.reply.parent) {
        var parentUri = native.record.reply.parent.uri || "";
        var parentM = /app\.bsky\.feed\.post\/(\w+)$/.exec(parentUri);
        post.reply_to = {
          key: parentM ? "bluesky:" + parentM[1] : null,
          url: null,
        };
      }

      // --- original (quote) ---
      post.original = null;
      if (embed && embed.$type === "app.bsky.embed.record" && embed.record && embed.record.uri) {
        var origM = /app\.bsky\.feed\.post\/(\w+)$/.exec(embed.record.uri);
        post.original = {
          platform: "bluesky",
          id: origM ? origM[1] : null,
          url: origM ? "https://bsky.app/profile/.../post/" + origM[1] : null,
          author: null,
          text: null,
          posted_at: null,
        };
      }

      // --- comments (siempre vacío — Bluesky no los extrae aquí) ---
      post.comments = [];

      // --- context (siempre null — Bluesky no tiene grupos) ---
      post.context = null;

      // --- source ---
      post.source = {
        surface: ctx && ctx.surface ? ctx.surface : "feed",
        via: ctx && ctx.via ? ctx.via : "network",
        operation: ctx && ctx.operation ? ctx.operation : null,
        page_url: ctx && ctx.page_url ? ctx.page_url : "https://bsky.app/",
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
  // VALIDACIÓN
  // ------------------------------------------------------------------

  /**
   * Valida que un post de Bluesky merece salir hacia los sinks.
   *
   * Un post válido tiene un rkey no vacío y una URI que contiene
   * app.bsky.feed.post.
   *
   * @param {object} native
   * @param {string} url
   * @returns {{valid: boolean, reason?: string}}
   */
  function validate(post, url) {
    try {
      if (!post || typeof post !== "object") {
        return { valid: false, reason: "post inválido" };
      }
      if (!post.id || String(post.id).trim() === "") {
        return { valid: false, reason: "sin id" };
      }
      // `uri` puede estar en el canonical o en post.native (estructura nativa).
      var uri = post.uri || (post.native && post.native.uri);
      if (!uri || uri.indexOf("app.bsky.feed.post") === -1) {
        return { valid: false, reason: "URI no es post de Bluesky" };
      }
      return { valid: true };
    } catch (_) {
      return { valid: false, reason: "error interno" };
    }
  }

  // ------------------------------------------------------------------
  // DEDUPLICACIÓN
  // ------------------------------------------------------------------

  /**
   * Calcula la clave de deduplicación de un post de Bluesky.
   *
   * Usa el patrón bluesky:<rkey> donde rkey se extrae del native.id.
   *
   * @param {object} post
   * @param {string} url
   * @returns {string}
   */
  function dedupKey(post, url) {
    var id = post && post.id;
    return id ? "bluesky:" + id : "bluesky:unknown";
  }

  // ------------------------------------------------------------------
  // EXTRAE RKEY DE URL DE POST BLUESKY
  // ------------------------------------------------------------------

  /**
   * Extrae rkey de una URL de post Bluesky.
   * @param {string} url
   * @returns {string|null}
   */
  function bskyRkey(url) {
    if (!url) return null;
    var m = /\/profile\/[^/]+\/post\/([a-zA-Z0-9]+)/.exec(url);
    return m ? m[1] : null;
  }

  /**
   * Normaliza un post plano del DOM al schema post@2 (SPEC-016 T2).
   * @param {object} domPost
   * @param {object} ctx
   * @returns {object|null}
   */
  function normalizeDom(domPost, ctx) {
    if (!domPost || typeof domPost !== "object") return null;
    var id = String(domPost.id || "").trim();
    if (!id) return null;
    var handle = domPost.author && domPost.author.handle ? String(domPost.author.handle).trim() : null;
    var url = domPost.url || (id && handle ? "https://bsky.app/profile/" + handle + "/post/" + id : null);
    var name = domPost.author && domPost.author.name ? String(domPost.author.name).trim() : null;
    var metrics = domPost.metrics || {};
    var media = [];
    var imgs = domPost.images || [];
    for (var i = 0; i < imgs.length; i++) {
      media.push({ type: "image", url: imgs[i] });
    }
    // URI canónica para validación del adaptador.
    var uri = handle ? "at://" + handle + "/app.bsky.feed.post/" + id : null;
    return {
      id: id,
      key: "bluesky:" + id,
      url: url,
      uri: uri,
      author: {
        handle: handle,
        name: name || null,
        url: handle ? "https://bsky.app/profile/" + handle : null,
      },
      text: domPost.text || null,
      kind: "post",
      posted_at: domPost.posted_at || null,
      metrics: {
        likes: metrics.likes || null,
        replies: metrics.replies || null,
        reposts: metrics.reposts || null,
        quotes: null,
        views: null,
        shares: metrics.shares || null,
        saves: null,
      },
      media: media,
      source: { via: "dom" },
      native: domPost,
      platform: "bluesky",
    };
  }

  // ------------------------------------------------------------------
  // ENTREGA: acrónimo de fichero y política "solo enlace"
  // ------------------------------------------------------------------

  /**
   * Acrónimo con el que el sink nombra los ficheros de esta red
   * (`bluesky-<id>.json`).
   */
  var FILE_PREFIX = "bluesky";

  /**
   * Indica que un post debe entregarse SOLO como enlace.
   *
   * Bluesky no tiene el patrón "reel inservible" de Meta: siempre se
   * entrega el JSON completo.
   *
   * @param {object} native
   * @param {object|null} _post
   * @param {string} _url
   * @returns {null}
   */
  function linkOnly(native, _post, _url) {
    return null;
  }

  // ------------------------------------------------------------------
  // DOM SCANNER — Fallback para cuando no hay captura por red
  // ------------------------------------------------------------------

  /**
   * Función auxiliar: extrae un número de texto como "1.2K", "45", "0".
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
   * Extrae el rkey de una URL de post: /post/3n2kqudghn225 → "3n2kqudghn225".
   *
   * @param {string} href
   * @returns {string|null}
   */
  function extractRkey(href) {
    var m = /\/post\/(\w+)$/.exec(String(href || ""));
    return m ? m[1] : null;
  }

  /**
   * Extrae el handle de una URL de perfil: /profile/handle.bsky.social → "handle.bsky.social".
   *
   * @param {string} href
   * @returns {string|null}
   */
  function extractHandle(href) {
    var m = /\/profile\/([^/]+)/.exec(String(href || ""));
    return m ? m[1] : null;
  }

  /**
   * Escáner DOM para Bluesky.
   *
   * Recorre los items del feed (`[data-testid^="feedItem-by-"]`) y extrae
   * los campos visibles del DOM para emitir cada post encontrado.
   *
   * Bluesky renderiza texto con innerText (React), NO textContent.
   *
   * @type {object|null}
   */
  var DOM_SCANNER = {
    matches: ["https://bsky.app/*"],

    scan: function scan(doc, emit) {
      if (!doc || !doc.querySelectorAll) return;

      var items = doc.querySelectorAll('[data-testid^="feedItem-by-"]');
      if (!items || items.length === 0) return;

      var posts = [];
      var i, item, el, postText, actorLink, postLink, imgEls;

      for (i = 0; i < items.length; i++) {
        item = items[i];

        // --- Texto del post (React → innerText) ---
        el = item.querySelector('[data-testid="postText"]');
        postText = el
          ? (el.innerText || el.textContent || "").trim()
          : null;

        // --- Autor: nombre y handle ---
        el = item.querySelector('[data-testid="actorName"]');
        var authorName = el ? el.textContent.trim() : null;
        actorLink = el && el.querySelector("a");
        var authorHandle = actorLink
          ? extractHandle(actorLink.getAttribute("href"))
          : null;

        // --- URL del post ---
        postLink = item.querySelector('a[href*="/post/"]');
        var href = postLink ? postLink.getAttribute("href") : "";
        var rkey = extractRkey(href);
        var url = rkey && authorHandle
          ? "https://bsky.app/profile/" + authorHandle + "/post/" + rkey
          : href || null;

        // --- Métricas ---
        var likes = extractNumber(
          item.querySelector('[data-testid="likeCount"]')
            ? item.querySelector('[data-testid="likeCount"]').textContent
            : null
        );

        var repliesEl = item.querySelector('[data-testid="replyBtn"]');
        var replies = extractNumber(repliesEl
          ? repliesEl.getAttribute("aria-label")
          : null);

        var repostsEl = item.querySelector('[data-testid="repostBtn"]');
        var reposts = extractNumber(repostsEl
          ? repostsEl.getAttribute("aria-label")
          : null);

        // --- Imágenes ---
        imgEls = item.querySelectorAll('[data-testid="postText"] img');
        var images = [];
        if (imgEls) {
          var j;
          for (j = 0; j < imgEls.length; j++) {
            var src = imgEls[j].getAttribute("src");
            if (src) {
              images.push(src);
            }
          }
        }

        // Emitir si hay al menos autor o texto
        if (!authorName && !postText) continue;

        posts.push({
          platform: "bluesky",
          via: "dom",
          id: rkey || null,
          url: url,
          text: postText || null,
          author: {
            name: authorName || null,
            handle: authorHandle || null,
          },
          posted_at: null,
          metrics: {
            likes: likes,
            replies: replies,
            reposts: reposts,
          },
          images: images,
        });
      }

      if (posts.length > 0 && typeof emit === "function") {
        emit(posts);
      }
    },
  };

  // ------------------------------------------------------------------
  // REGISTRO
  // ------------------------------------------------------------------

  SC.registry.register({
    id: "bluesky",
    label: "Bluesky",
    hosts: HOSTS,
    network: {
      urls: NETWORK_URLS,
      methods: ["GET"],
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
    linkOnly: linkOnly,
  });

})();
