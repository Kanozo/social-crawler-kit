/**
 * ig-post-extractor.js
 * =====================
 * Extraccion de posts y Reels de Instagram.
 *
 * Port fiel de `reaper.parsers.instagram.ig_post_parser.IgPostParser` y
 * `ig_reel_parser.IgReelParser`. Replica el contrato JSON de reaper:
 * las claves NO pueden cambiar (mismo schema del crawler Python).
 *
 * Localizacion del media (importante):
 *   El nodo `xig_polaris_media.if_not_gated_logged_out` solo aparece en el
 *   HTML SSR que Instagram sirve SIN sesion. Con la web logueada la media
 *   llega por `/api/graphql` bajo otros nombres de nodo y sin ese
 *   envoltorio, por lo que la busqueda se hace de forma RECURSIVA y por
 *   FIRMA DE CAMPOS (pk/code + media_type|image_versions2|display_uri|
 *   video_versions), no por path fijo. `_unwrapMedia` acepta ademas el
 *   envoltorio `{ media: {...} }` y el nodo sin envolver.
 *
 * Estructura Relay de Instagram (forma SSR, sin sesion):
 *
 *     require[N][3][i].__bbox.require[M][3][j].__bbox.result.data
 *       .xig_polaris_media
 *         .if_not_gated_logged_out   <- datos del post/reel
 *         .comments_connection.edges <- comentarios
 *         ...user.polaris_ordered_timeline_connection.edges <- feed
 *
 * Notas de implementacion:
 *   - post_user_id: "{user_pk}_{media_pk}" (formato IG estandar).
 *   - like_count / comment_count: 0 si Instagram no los expone en el JSON
 *     (la web no logueada no los entrega en el nodo Relay).
 *   - taken_at en items del feed: ausente; se decodifica desde el pk
 *     con el epoch offset de Instagram (Snowflake-like).
 *   - permalink_url es la fuente de verdad de la URL: final_url y post_url
 *     reciben el mismo permalink canonico (no la URL de navegacion, que
 *     puede traer query de tracking o un shortcode distinto).
 */
/* global */

/** Offset de epoch de Instagram para decodificar timestamps desde pk */
/**
 * Claves presentes en un nodo que PODRIAN dar una miniatura. Se usa para
 * diagnosticar que fields trajo Instagram cuando el thumbnail no se pudo
 * resolver (util para adaptar el catalogo si IG los renombra).
 * @param {object} node
 * @returns {string}
 */
function thumbDiagnostics(node) {
  if (!node || typeof node !== "object") return "";
  const found = Object.keys(node).filter((k) => THUMB_NAME_RE.test(k));
  return found.length ? found.join(",") : "(ninguna clave de miniatura)";
}

const _IG_EPOCH_MS = 1314220021721;

/**
 * Campos que Instagram usa para el thumbnail explicito, en orden de
 * preferencia. En reels suele ser `thumbnail_url`; `preview_url` aparece
 * en algunas superficies del web.
 */
const EXPLICIT_THUMB_FIELDS = [
  "thumbnail_url",
  "thumbnail_src",
  "thumbnail",
  "preview_url",
  "poster_url",
];

/** Nombres de campo que jamas son un thumbnail del media. */
const THUMB_EXCLUDE_RE = /video|audio|dash_manifest|profile_pic|avatar|owner_icon/i;

/** Nombres de campo que SI pueden contener un thumbnail. */
const THUMB_NAME_RE = /thumb|poster|preview|display|cover/i;

/**
 * Prioriza el campo mas especifico: "thumbnail" por encima de "cover",
 * que es mas generico.
 * @param {string} key
 * @returns {number} menor = mejor
 */
function thumbRank(key) {
  if (/thumbnail/i.test(key)) return 0;
  if (/poster/i.test(key)) return 1;
  if (/preview/i.test(key)) return 2;
  if (/display/i.test(key)) return 3;
  return 4;
}

const IgPostExtractor = {
  /**
   * Normaliza el nodo `xig_polaris_media` (leido del HTML renderizado o
   * de una respuesta GraphQL de Instagram) a un post con el schema reaper.
   *
   * El tipo (post vs reel) se decide por la URL de la pagina, igual que
   * reaper.InstagramScraper.detect_instagram_content_type (con fallback
   * al media_type del nodo).
   *
   * @param {object} mediaRoot - Nodo `xig_polaris_media` de Instagram.
   * @param {string} pageUrl   - URL de la pagina navegada.
   * @returns {object} Post normalizado (schema reaper).
   */
  normalize(mediaRoot, pageUrl) {
    if (!mediaRoot || typeof mediaRoot !== "object") return null;
    // Acepta el nodo tal cual venga: envuelto (SSR) o directo (GraphQL).
    if (!this._unwrapMedia(mediaRoot)) return null;
    // Se pasa el nodo ORIGINAL (no el desenvuelto) porque los comentarios
    // y el feed del autor cuelgan del envoltorio, no de los datos del media.
    const type = this._detectType(mediaRoot, pageUrl);
    return type === "reel"
      ? this._normalizeReel(mediaRoot, pageUrl)
      : this._normalizePost(mediaRoot, pageUrl);
  },

  /**
   * Busca nodos media dentro de fragmentos GraphQL o de bloques JSON sueltos
   * (scripts del DOM). Recorre el Relay cache a CUALQUIER profundidad y los
   * detecta por FIRMA DE CAMPOS, no por nombre de nodo.
   *
   * Motivo: `xig_polaris_media.if_not_gated_logged_out` solo existe en el
   * HTML SSR que sirve Instagram cuando NO hay sesion. Con la web logueada
   * la media llega por `/api/graphql` bajo otros nombres de nodo y sin ese
   * envoltorio, por lo que un path fijo no encuentra nada.
   *
   * Firma de un nodo media (los campos que exige el parser de reaper):
   *   identidad  : pk (o id numerico) + code
   *   contenido  : media_type | image_versions2 | display_uri | video_versions
   * Los comentarios (pk + text + user, sin code ni media_type) NO entran.
   *
   * @param {object|Array<object>} block - Bloque JSON a inspeccionar.
   * @param {object} [options]
   * @param {number} [options.maxDepth=60] - Profundidad maxima de recursion.
   * @param {number} [options.limit=25]    - Maximo de nodos devueltos.
   * @returns {Array<{node: object, media: object, path: string, score: number}>}
   *   `node` es el ENVOLTORIO Relay (conserva comments_connection y campos
   *   de miniatura que cuelgan fuera del media); `media` son los datos.
   */
  findMediaNodes(block, options) {
    const opts = options || {};
    const maxDepth = typeof opts.maxDepth === "number" ? opts.maxDepth : 60;
    const limit = typeof opts.limit === "number" ? opts.limit : 25;
    const found = [];
    const seen = new Map();

    // Sub-arboles que NO se recorren para deteccion. El salto es
    // INCONDICIONAL salvo `polaris_ordered_timeline_connection`, que SI
    // contiene posts validos (ver nota mas abajo).
    //
    // BUG CORREGIDO: `polaris_ordered_timeline_connection` estaba en SKIP
    // para que `user.polaris_ordered_timeline_connection.edges[].node` no
    // colgara el feed del autor como posts extra. Pero en la query de post
    // suelto (PolarisLoggedOut*PostRootContentQueryRelayPreloader) el
    // contenido del media SOLO existe ahi: `xig_polaris_media` trae pk+code
    // pero sin `video_versions`/`image_versions2`/`media_type`, asi que no
    // pasa `_isMediaData` y el extractor devolvia 0 posts.
    // Ahora se salta SOLO cuando el contenedor es un usuario.
    const SKIP = new Set([
      "carousel_media",
      "comments_connection",
    ]);
    const SKIP_SI_ES_USUARIO = new Set([
      "polaris_ordered_timeline_connection",
    ]);

    const walk = (node, depth, path) => {
      if (found.length >= limit) return;
      if (!node || typeof node !== "object" || depth > maxDepth) return;

      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i++) {
          walk(node[i], depth + 1, `${path}[${i}]`);
        }
        return;
      }

      const media = this._unwrapMedia(node);
      if (media) {
        const key = String(media.pk || media.code || media.id || "");
        if (key) {
          const score = this._mediaScore(media);
          const entry = seen.get(key);
          // Mismo media puede aparecer varias veces con distinta riqueza
          // (p.ej. un preview sin like_count y el nodo completo). Se
          // actualiza la MISMA entrada para no dejar referencias obsoletas
          // en el array de salida.
          if (entry === undefined) {
            seen.set(key, { node, media, path, score });
            found.push(seen.get(key));
          } else if (score > entry.score) {
            entry.node = node;
            entry.media = media;
            entry.path = path;
            entry.score = score;
          }
        }
      }

      for (const key of Object.keys(node)) {
        const value = node[key];
        if (!value || typeof value !== "object") continue;
        if (SKIP.has(key)) continue;
        // El timeline del AUTOR son posts del feed, no del post que estamos
        // leyendo: ahi si se salta. En el post suelto es contenido nuestro.
        if (SKIP_SI_ES_USUARIO.has(key) && this._looksLikeUser(node)) continue;
        walk(value, depth + 1, `${path}.${key}`);
      }
    };

    walk(block, 0, "$");

    // A igualdad de pk, gana el nodo mas completo (mas campos de reaper).
    found.sort((a, b) => b.score - a.score);
    return found;
  },

  /**
   * Desenvuelve un nodo Relay hasta obtener el objeto de datos del media.
   * Acepta las tres formas que usa Instagram:
   *   1. SSR:    { if_not_gated_logged_out: { pk, code, media_type, ... } }
   *   2. GraphQL directo: { pk, code, media_type, ... }
   *   3. Envuelto:  { media: { pk, code, ... } }
   *
   * @param {object} node
   * @returns {object|null} Datos del media, o null si el nodo no es media.
   */
  _unwrapMedia(node) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return null;

    const gated = node.if_not_gated_logged_out;
    if (gated && typeof gated === "object" && this._isMediaData(gated)) return gated;

    if (this._isMediaData(node)) return node;

    const inner = node.media;
    if (inner && typeof inner === "object" && this._isMediaData(inner)) return inner;

    return null;
  },

  /**
   * Firma de datos de media de Instagram.
   * @param {object} o
   * @returns {boolean}
   */
  /**
   * Indica si el objeto es un usuario de Instagram (para no confundir su
   * feed con los posts del media que estamos leyendo).
   */
  _looksLikeUser(o) {
    if (!o || typeof o !== "object") return false;
    const tn = String(this._safeGet(o, "__typename", "") || "");
    if (/User$/i.test(tn)) return true;
    return typeof o.username === "string" && o.username.length > 0
      && o.pk !== undefined && !o.video_versions && !o.image_versions2;
  },

  _isMediaData(o) {
    if (!o || typeof o !== "object" || Array.isArray(o)) return false;

    const hasPk =
      typeof o.pk === "string" ||
      typeof o.pk === "number" ||
      (typeof o.id === "string" && /^\d+$/.test(o.id));
    const hasCode = typeof o.code === "string" && o.code.length > 0;
    const hasContentSignal =
      "media_type" in o ||
      "image_versions2" in o ||
      "display_uri" in o ||
      "video_versions" in o;

    // Requiere senal de contenido Y de identidad: sin pk ni code el nodo
// no sirve como post (p.ej. envolturas de comentarios o de config).
    if (!hasContentSignal) return false;
    return Boolean(hasPk || hasCode);
  },

  /**
   * Puntua la completitud de un nodo media (para preferir el mejor cuando
   * hay varios candidatos con el mismo pk).
   * @param {object} node
   * @returns {number}
   */
  _mediaScore(node) {
    if (!node || typeof node !== "object") return 0;
    let score = 0;
    for (const key of [
      "pk",
      "code",
      "media_type",
      "taken_at",
      "display_uri",
      "image_versions2",
      "video_versions",
      "caption",
      "accessibility_caption",
      "like_count",
      "comment_count",
      "user",
      "link",
      "location",
      "usertags",
      "carousel_media",
      "comments_connection",
    ]) {
      if (node[key] !== undefined && node[key] !== null) score++;
    }
    return score;
  },

  /**
   * Busca el nodo media principal (el mas completo) dentro de un bloque.
   * Equivalente a reaper._find_relay_media_root, pero por firma de campos.
   *
   * @param {object} block - Bloque JSON (respuesta GraphQL o script del DOM).
   * @returns {object|null} Datos del media, o null si no existe.
   */
  findMediaRoot(block) {
    const nodes = this.findMediaNodes(block, { limit: 1 });
    return nodes.length ? nodes[0].media : null;
  },

  /**
   * Extrae posts de fragmentos GraphQL de Instagram. No depende del nombre
   * del nodo: usa la busqueda recursiva por firma (findMediaNodes) y se
   * deduplica por pk, quedandose con el nodo mas completo.
   *
   * @param {Array<object>} fragments - Fragmentos parseados.
   * @param {string} url - URL de la respuesta.
   * @returns {Array<object>} Posts extraidos.
   */
  extractFromFragments(fragments, url) {
    const posts = [];
    if (!Array.isArray(fragments)) return posts;
    const seenKeys = new Set();
    for (const fragment of fragments) {
      const candidates = this.findMediaNodes(fragment, { limit: 20 });
      for (const candidate of candidates) {
        const post = this.normalize(candidate.node, url || "");
        if (!post) continue;
        const key = post.id ? `id:${post.id}` : `url:${post.post_url}`;
        if (!post.id && !post.post_url) continue;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        posts.push(post);
      }
    }
    return posts;
  },

  // ------------------------------------------------------------------
  // TIPO DE CONTENIDO (replica de detect_instagram_content_type)
  // ------------------------------------------------------------------

  _detectType(mediaRoot, pageUrl) {
    const path = this._pathOf(pageUrl);
    // /reel/<shortcode> -> reel
    if (/^\/reel\/[A-Za-z0-9_-]+(?:\/|$)/i.test(path)) return "reel";
    // /p/<shortcode> -> post
    if (/^\/p\/[A-Za-z0-9_-]+(?:\/|$)/i.test(path)) return "post";
    // Fallback por media_type del nodo (2 = Reel). Mismo orden que
    // reaper.detect_instagram_content_type (gana el path de la URL).
    const data = this._unwrapMedia(mediaRoot) || {};
    if (data.media_type === 2) return "reel";
    return "post";
  },

  _pathOf(url) {
    try {
      return new URL(String(url || "")).pathname || "/";
    } catch (_) {
      return String(url || "").split("?")[0] || "/";
    }
  },

  // ------------------------------------------------------------------
  // POST REGULAR (replica de IgPostParser)
  // ------------------------------------------------------------------

  _normalizePost(mediaRoot, pageUrl) {
    const result = this._normalizeBase(mediaRoot, pageUrl, "regular_post");
    return result;
  },

  // ------------------------------------------------------------------
  // REEL (replica de IgReelParser)
  // ------------------------------------------------------------------

  _normalizeReel(mediaRoot, pageUrl) {
    const result = this._normalizeBase(mediaRoot, pageUrl, "regular_reel");
    const node = this._unwrapMedia(mediaRoot) || {};
    result.media_repost_count = this._safeGet(node, "media_repost_count", 0);
    return result;
  },

  // ------------------------------------------------------------------
  // BASE COMUN (campos compartidos post/reel)
  // ------------------------------------------------------------------

  _normalizeBase(mediaRoot, pageUrl, typename) {
    const node = this._unwrapMedia(mediaRoot) || {};

    const code = node.code;
    const mediaPk = node.pk;
    const userPk = this._safeGet(node, "user", "pk");
    const mediaTypeRaw = this._safeGet(node, "media_type", 0);
    const hasMedia = mediaPk !== null && mediaPk !== undefined;
    const isReel = typename === "regular_reel";

    const thumbnailUrl = this._resolveThumbnail(node, mediaRoot);
    if (!thumbnailUrl && hasMedia) {
      // En reels la miniatura es imprescindible; si no aparece, se avisa
      // con las claves que si trajo el nodo para poder ampliar el catalogo.
      try {
        console.warn(
          `[IgPostExtractor] sin thumbnail (code=${code}, media_type=${mediaTypeRaw}); claves presentes: ${thumbDiagnostics(node)}`
        );
      } catch (_) {
        /* console no disponible */
      }
    }

    // Permalink canonico del media. Se calcula una sola vez y alimenta
    // permalink_url, final_url y post_url, para que los tres coincidan.
    const permalinkUrl = this._permalinkFor(node, pageUrl, typename);

    const result = {
      platform: "instagram",
      status: hasMedia ? "ok" : "error",
      error: hasMedia
        ? null
        : "No se encontro ningun nodo media con la firma requerida",
      raw_data_available: hasMedia,
      // permalink_url es la fuente de verdad: final_url y post_url deben
      // apuntar al mismo permalink canonico (no a la URL de navegacion,
      // que puede traer query de tracking o un shortcode distinto).
      final_url: permalinkUrl,
      post_url: permalinkUrl,
      scraped_at: this._formatHavana(new Date()),
      code,
      id: mediaPk !== null && mediaPk !== undefined ? String(mediaPk) : undefined,
      post_user_id:
        userPk && hasMedia ? `${userPk}_${mediaPk}` : hasMedia ? String(mediaPk) : undefined,
      permalink_url: permalinkUrl,
      posted_at: this._parseTimestamp(node.taken_at),
      user: this._buildUser(node.user),
      location: node.location !== undefined ? node.location : null,
      thumbnail: thumbnailUrl,
      caption: node.accessibility_caption !== undefined ? node.accessibility_caption : null,
      like_count: this._safeGet(node, "like_count", 0),
      comment_count: this._safeGet(node, "comment_count", 0),
      link: node.link !== undefined ? node.link : null,
      text: this._safeGet(node, "caption", "text", null),
      media_type: this._mapMediaType(mediaTypeRaw),
      // Ambos parsers de reaper declaran image_versions y video_versions como
      // "list | None" y los rellenan desde data, con independencia del
      // typename (ig_post_parser.py:220 tambien emite video_versions).
      image_versions: isReel
        ? undefined
        : this._safeGet(node, "image_versions2", "candidates", null),
      video_versions:
        node.video_versions !== undefined ? node.video_versions : null,
      tagged_users: this._extractTaggedUsers(node),
      comments: this._extractComments(mediaRoot),
      feed: this._extractFeed(node, typename),
      __typename: typename,
    };

    if (mediaTypeRaw === 8) {
      result.carousel_media_count = this._safeGet(node, "carousel_media_count", null);
    }

    return result;
  },

  /**
   * Resuelve la URL del thumbnail. En reels es CRITICO obtenerla, asi que
   * la busqueda es jerarquica y ademas tiene un escaneo profundo de
   * respaldo: no depende de una lista cerrada de nombres de campo, porque
   * Instagram los cambia entre superficies (SSR, /api/graphql, feed, reels).
   *
   * Orden:
   *   1. Campos explicitos: thumbnail_url, thumbnail_src, thumbnail,
   *      preview_url, poster_url  (tambien en el envoltorio Relay).
   *   2. thumbnail_resources     -> la mas pequena por config_width*height.
   *   3. image_versions2         -> en video es el frame/poster del video;
   *                                 en imagen son las variaciones.
   *   4. display_uri / display_url -> el display de 640 que usa reaper.
   *   5. Escaneo profundo: cualquier campo /thumb|poster|preview|display/
   *      cover/ con valor http(s), en el media y en el envoltorio.
   *
   * Se descartan siempre los campos /video|audio|profile_pic|avatar/ para no
   * devolver el propio video ni el avatar del autor por error.
   *
   * Mejora sobre reaper, que solo mira `display_uri`
   * (ig_post_parser.py:218 / ig_reel_parser.py:215) y en video suele venir
   * ausente o ser de baja resolucion.
   *
   * @param {object} node     - Datos del media ya desenvueltos.
   * @param {object} [wrapper]- Envoltorio Relay, por si la miniatura cuelga
   *                            de fuera del media.
   * @returns {string|null} URL del thumbnail, o null si no hay ninguna.
   */
  _resolveThumbnail(node, wrapper) {
    if (!node || typeof node !== "object") return null;

    const sources = [node];
    if (wrapper && typeof wrapper === "object" && wrapper !== node) {
      sources.push(wrapper);
    }

    // 1) Campos explicitos de miniatura.
    for (const src of sources) {
      for (const field of EXPLICIT_THUMB_FIELDS) {
        const value = src[field];
        if (typeof value === "string" && /^https?:\/\//i.test(value)) return value;
      }
    }

    // 2) thumbnail_resources: la mas pequena.
    for (const src of sources) {
      const resources = src.thumbnail_resources;
      if (Array.isArray(resources) && resources.length) {
        const best = this._smallestVariant(
          resources.map((r) => ({
            url: r && r.src,
            width: r && r.config_width,
            height: r && r.config_height,
          }))
        );
        if (best) return best;
      }
    }

    // 3) image_versions2: frame de video o variaciones de la imagen.
    for (const src of sources) {
      const candidates = this._safeGet(src, "image_versions2", "candidates", null);
      if (Array.isArray(candidates) && candidates.length) {
        const best = this._smallestVariant(
          candidates.map((c) => ({
            url: c && c.url,
            width: c && c.width,
            height: c && c.height,
          }))
        );
        if (best) return best;
      }
    }

    // 4) display_uri / display_url (640x640, el de reaper).
    for (const src of sources) {
      const display = src.display_uri || src.display_url;
      if (typeof display === "string" && display) return display;
    }

    // 5) Respaldo: escaneo profundo de campos con forma de miniatura.
    for (const src of sources) {
      const deep = this._deepFindThumbUrl(src);
      if (deep) return deep;
    }

    return null;
  },

  /**
   * Escanea en profundidad (radio limitado) buscando una URL de miniatura
   * en cualquier campo cuyo nombre lo sugiera. Es la red de seguridad para
   * cuando Instagram usa un nombre de campo que no recognise el catalogo.
   *
   * @param {object} node
   * @param {number} [maxDepth=4]
   * @returns {string|null}
   */
  _deepFindThumbUrl(node, maxDepth) {
    const limit = typeof maxDepth === "number" ? maxDepth : 4;
    const best = { rank: Infinity, url: null };
    const seen = new Set();

    const walk = (value, depth) => {
      if (!value || typeof value !== "object" || depth > limit) return;
      if (seen.has(value)) return;
      seen.add(value);

      if (Array.isArray(value)) {
        for (const item of value) walk(item, depth + 1);
        return;
      }

      for (const key of Object.keys(value)) {
        const child = value[key];

        if (typeof child === "string") {
          if (!/^https?:\/\//i.test(child)) continue;
          if (THUMB_EXCLUDE_RE.test(key)) continue;
          if (!THUMB_NAME_RE.test(key)) continue;
          const rank = thumbRank(key);
          if (rank < best.rank) {
            best.rank = rank;
            best.url = child;
          }
          continue;
        }

        // No se baja a subarboles que no pueden contener miniaturas.
        if (THUMB_EXCLUDE_RE.test(key)) continue;
        if (child && typeof child === "object") walk(child, depth + 1);
      }
    };

    walk(node, 0);
    return best.url;
  },

  _smallestVariant(items) {
    let bestUrl = null;
    let bestArea = Infinity;
    for (const item of items) {
      if (!item || typeof item.url !== "string" || !item.url) continue;
      const w = Number(item.width);
      const h = Number(item.height);
      if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;
      const area = w * h;
      if (area < bestArea) {
        bestArea = area;
        bestUrl = item.url;
      }
    }
    return bestUrl;
  },

  _permalinkFor(node, pageUrl, typename) {
    const code = node.code;
    const isReel = this._safeGet(node, "media_type", 0) === 2;
    if (!code) return pageUrl || "";
    if (typename === "regular_reel" && isReel) {
      return `https://www.instagram.com/reel/${code}`;
    }
    return `https://www.instagram.com/p/${code}`;
  },

  // ------------------------------------------------------------------
  // COMENTARIOS (replica de _extract_comments_from_connection)
  // ------------------------------------------------------------------

  _extractComments(mediaRoot) {
    // comments_connection cuelga del envoltorio Relay (xig_polaris_media),
    // no de los datos del media; en otras respuestas esta dentro. Se
    // miran ambos niveles.
    let edges = this._safeGet(mediaRoot, "comments_connection", "edges", null);
    if (!edges) {
      edges = this._safeGet(
        this._unwrapMedia(mediaRoot),
        "comments_connection",
        "edges",
        []
      );
    }
    const comments = [];
    for (const edge of Array.isArray(edges) ? edges : []) {
      const n = this._safeGet(edge, "node") || {};
      const user = this._safeGet(n, "user") || {};
      comments.push({
        text: this._safeGet(n, "text", null),
        user: {
          id: this._safeGet(user, "id", null),
          username: this._safeGet(user, "username", null),
          is_verified: this._safeGet(user, "is_verified", false),
        },
      });
    }
    return comments;
  },

  // ------------------------------------------------------------------
  // FEED DEL PERFIL (replica de _extract_profile_feed + _build_feed_entry)
  // ------------------------------------------------------------------

  _extractFeed(postData, typename) {
    const edges = this._safeGet(
      postData,
      "user", "polaris_ordered_timeline_connection", "edges",
      []
    );
    const mainPk = postData.pk;
    const feed = [];
    for (const edge of Array.isArray(edges) ? edges : []) {
      const node = this._safeGet(edge, "node") || {};
      const entry = this._buildFeedEntry(node, postData, typename);
      if (!entry) continue;
      if (mainPk !== null && mainPk !== undefined && entry.id === String(mainPk)) {
        continue;
      }
      feed.push(entry);
    }
    return feed;
  },

  /**
   * Replica fiel de reaper _build_feed_entry: image_versions para
   * regular_post, video_versions para regular_reel.
   * @param {object} data
   * @param {object} parentPostData
   * @param {string} typename
   * @returns {object|null}
   */
  _buildFeedEntry(data, parentPostData, typename) {
    const mediaPk = data.pk;
    if (mediaPk === null || mediaPk === undefined) return null;
    const code = data.code;
    const mediaTypeRaw = this._safeGet(data, "media_type", 0);
    const user = this._safeGet(data, "user") || null;
    const userPk = this._safeGet(data, "user", "pk");
    const isReel = typename === "regular_reel";

    let finalUser = user ? this._buildUser(user) : null;
    const parentUser = this._safeGet(parentPostData, "user");
    if (parentUser && userPk === this._safeGet(parentUser, "pk", "")) {
      finalUser = this._buildUser(parentUser);
    }

    const entry = {
      post_user_id: userPk ? `${userPk}_${mediaPk}` : String(mediaPk),
      id: mediaPk,
      code,
      permalink_url: code
        ? `https://www.instagram.com/p/${code}`
        : this._safeGet(parentPostData, "final_url", ""),
      posted_at: this._decodePkTimestamp(mediaPk),
      media_type: this._mapMediaType(mediaTypeRaw),
      text: this._safeGet(data, "caption", "text", null),
      caption: this._safeGet(data, "accessibility_caption", null),
      thumbnail: this._resolveThumbnail(data),
      like_count: this._safeGet(data, "like_count", 0),
      comment_count: this._safeGet(data, "comment_count", 0),
    };

    if (isReel) {
      entry.video_versions = this._safeGet(data, "video_versions", null);
    } else {
      entry.image_versions = [
        { url: this._safeGet(data, "display_uri", null) },
      ];
    }

    entry.user = finalUser;

    if (mediaTypeRaw === 8) {
      entry.carousel_media_count = this._safeGet(data, "carousel_media_count", null);
    }

    return entry;
  },

  // ------------------------------------------------------------------
  // CONSTRUCTORES DE SUBESTRUCTURAS
  // ------------------------------------------------------------------

  _buildUser(user) {
    if (!user || typeof user !== "object") return null;
    return {
      id: this._safeGet(user, "pk", null) || this._safeGet(user, "id", null),
      username: this._safeGet(user, "username", null),
      full_name: this._safeGet(user, "full_name", null),
      profile_pic_url:
        this._safeGet(user, "profile_pic_url", null) ||
        this._safeGet(user, "profile_image_uri", null),
      is_verified: this._safeGet(user, "is_verified", false),
      is_private: this._safeGet(user, "is_private", false),
    };
  },

  _extractTaggedUsers(data) {
    const tagged = [];
    const tags = this._safeGet(data, "usertags", "in", []);
    for (const tag of Array.isArray(tags) ? tags : []) {
      const user = this._safeGet(tag, "user");
      if (user) {
        const built = this._buildUser(user);
        if (built) tagged.push(built);
      }
    }
    return tagged;
  },

  // ------------------------------------------------------------------
  // UTILIDADES ESTATICAS
  // ------------------------------------------------------------------

  /**
   * Decodifica el timestamp de publicacion desde el pk de Instagram.
   * ID Snowflake-like: timestamp_ms = (pk >> 23) + IG_EPOCH_MS.
   * Se usa BigInt porque los pk superan 2^53 (precision de Number).
   *
   * @param {string|number|null} pk - pk numerico del media.
   * @returns {string|null} "YYYY-MM-DDTHH:MM:SS" (Havana naive) o null.
   */
  _decodePkTimestamp(pk) {
    if (pk === null || pk === undefined) return null;
    try {
      const big =
        typeof pk === "bigint" ? pk : BigInt(String(pk).replace(/\.0$/, ""));
      const tsMs = (big >> 23n) + BigInt(_IG_EPOCH_MS);
      return this._formatHavana(new Date(Number(tsMs)));
    } catch (_) {
      return null;
    }
  },

  /**
   * Convierte codigo numerico de media_type de Instagram a string legible.
   * @param {*} mediaTypeRaw
   * @returns {string}
   */
  _mapMediaType(mediaTypeRaw) {
    const mapping = { 1: "Photo", 2: "Reel", 8: "carousel" };
    return Object.prototype.hasOwnProperty.call(mapping, mediaTypeRaw)
      ? mapping[mediaTypeRaw]
      : `unknown(${mediaTypeRaw})`;
  },

  /**
   * Timestamp unix (segundos) a ISO "YYYY-MM-DDTHH:MM:SS" en zona Havana
   * (replica de reaper corriendo en hora local cubana). Acepta null.
   * @param {*} ts
   * @returns {string|null}
   */
  _parseTimestamp(ts) {
    if (ts === null || ts === undefined || ts === "") return null;
    const n = Number(ts);
    if (Number.isNaN(n)) return String(ts);
    return this._formatHavana(new Date(n * 1000));
  },

  /**
   * Formatea una fecha en America/Havana naive (misma convencion de
   * reaper y PostExtractor).
   * @param {Date} date
   * @returns {string}
   */
  _formatHavana(date) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Havana",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const get = (type) => {
      const p = parts.find((x) => x.type === type);
      return p ? p.value : "00";
    };
    return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}`;
  },

  /**
   * Safe get con default (misma convencion que PostExtractor).
   * @param {object} obj
   * @param {...string|*} keys
   * @returns {*}
   */
  _safeGet(obj, ...keys) {
    let fallback = null;
    if (keys.length > 0) {
      const last = keys[keys.length - 1];
      if (typeof last !== "string") {
        fallback = keys.pop();
      }
    }
    let current = obj;
    for (const key of keys) {
      if (current === null || current === undefined || typeof current !== "object") {
        return fallback;
      }
      current = current[key];
    }
    return current !== undefined && current !== null ? current : fallback;
  },
};