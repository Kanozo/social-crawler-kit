/**
 * post-extractor.js
 * =================
 * Extraccion de posts desde fragmentos GraphQL de Facebook.
 *
 * Port fiel de `reaper.parsers.facebook.facebook_parser.FacebookContentParser`
 * (parse_edge y toda su maquinaria), que es la referencia canonica usada por
 * el crawler Python. Replica metodo a metodo:
 *
 *   - _extract_basic_info          → id, posted_at, permalink_url
 *   - _extract_author_common       → author {id, name, url, avatar, is_verified, work_info}
 *   - _extract_content             → text
 *   - _extract_attachments_common  → album / video / reels / simple / link + metadatos
 *   - _extract_comments            → comments con schema reaper
 *   - _extract_feedback_common     → reaction_count, share_count, comments_count, reactions
 *   - _parse_ranges                → hashtags [{tag,id,url,mobile_url}], mentions [{id,url}]
 *   - _extract_group_common        → group
 *   - original_post                → shares/reposts (common + fallback)
 *   - is_sponsored
 *
 * El envelope producido coincide con reaper's parse_edge.
 */
/* global */

// Marcador de default (equivale al keyword `default=` de reaper._safe_get).
// _safe_get(obj, "a", "b", _DEF("x")) → navega obj.a.b con fallback "x".
// Sin marcador, el ultimo argumento no-string tambien se toma como fallback.
const _DEF = (value) => ({ __default: value });

// ------------------------------------------------------------------
// REACCIONES (tipo canonico en ingles)
// ------------------------------------------------------------------
// El nodo de reaccion de Comet solo expone `id` (estable por tipo de
// reaccion) y `localized_name` (localizado segun el idioma de la sesion,
// p.ej. "Me gusta"). Para reportar el tipo canonico (Like, Wow, Angry,
// Haha, Sad, Love...) se mapea por id y, de respaldo, por el nombre
// localizado normalizado. IDs observados en trafico real de Comet.
const REACTION_BY_ID = {
  "1635855486666999": "Like", // Me gusta
  "1678524932434102": "Love", // Me encanta
  "478547315650144": "Wow", // Me asombra
  "444813342392137": "Angry", // Me enfada
  "115940658764963": "Haha", // Me divierte
  "613557422527858": "Care", // Me importa
  "908563459236466": "Sad", // Me entristece
};

const REACTION_BY_NAME = {
  "like": "Like",
  "love": "Love",
  "haha": "Haha",
  "wow": "Wow",
  "sad": "Sad",
  "angry": "Angry",
  "care": "Care",
  "me gusta": "Like",
  "me encanta": "Love",
  "me divierte": "Haha",
  "me asombra": "Wow",
  "me entristece": "Sad",
  "me enfada": "Angry",
  "me importa": "Care",
};

const PostExtractor = {
  /**
   * Extrae posts de un array de fragmentos GraphQL.
   *
   * @param {Array<object>} fragments - Fragmentos parseados.
   * @param {string} operation - Nombre de la operacion GraphQL.
   * @returns {Array<object>} Posts extraidos.
   */
  extract(fragments, operation) {
    const posts = [];
    const seenIds = new Set();
    const surface = this._detectSurface(operation);

    for (const fragment of fragments) {
      const data = (fragment && fragment.data) || {};

      // Patron 1: SERP de busqueda
      this._extractSerp(data, operation, surface, posts, seenIds);

      // DFS para coleccionar contenedores y stories directas
      const containers = [];
      const directStories = [];
      this._collect(data, containers, directStories, 0);

      // Patron 2: highlights (edges[].node.story)
      this._extractHighlights(containers, operation, posts, seenIds);

      // Patron 3: edges relay con nodo Story directo
      this._extractRelayEdges(containers, operation, surface, posts, seenIds);

      // Patron 4: Story unitaria en data.node
      this._extractSingleNode(data, operation, surface, posts, seenIds);

      // Patron 5: fallback DFS (Stories con post_id + comet_sections)
      this._extractFallbackStories(directStories, operation, surface, posts, seenIds);
    }

    return posts;
  },

  /**
   * Analiza fragmentos sin extraer, para diagnostico.
   * Cuenta cuantas estructuras reconoce el extractor actual.
   *
   * @param {Array<object>} fragments - Fragmentos parseados.
   * @returns {{containers: number, directStories: number}}
   */
  analyze(fragments) {
    let containers = 0;
    let directStories = 0;

    const collect = (data, depth) => {
      if (depth > 60 || !data || typeof data !== "object") return;
      if (Array.isArray(data)) {
        for (const item of data) collect(item, depth + 1);
        return;
      }
      if (data.__typename === "Story") directStories++;
      if (Array.isArray(data.edges)) containers++;
      for (const value of Object.values(data)) collect(value, depth + 1);
    };

    for (const fragment of fragments) {
      const data = (fragment && fragment.data) || {};
      collect(data, 0);
    }

    return { containers, directStories };
  },

  // ------------------------------------------------------------------
  // PATRONES DE EXTRACCION
  // ------------------------------------------------------------------

  _extractSerp(data, operation, surface, posts, seenIds) {
    const serp =
      data && data.serpResponse && data.serpResponse.results
        ? data.serpResponse.results
        : [];
    if (!Array.isArray(serp)) return;

    for (const edge of serp) {
      if (!edge || !edge.rendering_strategy) continue;
      const vm =
        edge.rendering_strategy.view_model &&
        edge.rendering_strategy.view_model.click_model;
      const story = vm && vm.story;
      if (story && story.__typename === "Story") {
        this._addPost(story, "search", operation, posts, seenIds);
      }
    }
  },

  _extractHighlights(containers, operation, posts, seenIds) {
    for (const container of containers) {
      const edges = container.edges || [];
      for (const edge of edges) {
        if (!edge || !edge.node) continue;
        const story = edge.node.story;
        if (story && story.__typename === "Story") {
          const normalized = this._normalizeHighlightStory(story);
          this._addPost(normalized, "group_highlight", operation, posts, seenIds);
        }
      }
    }
  },

  _extractRelayEdges(containers, operation, surface, posts, seenIds) {
    for (const container of containers) {
      const edges = container.edges || [];
      for (const edge of edges) {
        const story = edge.node;
        if (!story || typeof story !== "object") continue;
        if (story.__typename === "Story") {
          this._addPost(story, surface, operation, posts, seenIds);
          continue;
        }
        // Reels: creation_story no lleva __typename.
        if (this._isReelStory(story)) {
          this._addPost(story, surface, operation, posts, seenIds);
        }
      }
    }
  },

  _extractSingleNode(data, operation, surface, posts, seenIds) {
    const node = data && data.node;
    if (!node || typeof node !== "object") return;
    if (node.__typename === "Story" && (node.post_id || node.id)) {
      this._addPost(node, surface, operation, posts, seenIds);
      return;
    }
    if (this._isReelStory(node)) {
      this._addPost(node, surface, operation, posts, seenIds);
    }
  },

  _extractFallbackStories(directStories, operation, surface, posts, seenIds) {
    for (const story of directStories) {
      if (!story || typeof story !== "object") continue;
      // Reels: nodo plano sin comet_sections (firma de reaper).
      if (this._isReelStory(story)) {
        this._addPost(story, surface, operation, posts, seenIds);
        continue;
      }
      if (story.post_id && "comet_sections" in story) {
        this._addPost(story, surface, operation, posts, seenIds);
      }
    }
  },

/**
   * Detecta el nodo de un Reel/Short.
   *
   * Facebook sirve los reels con una estructura plana, distinta a la de un
   * post de feed: no hay `comet_sections`, el mensaje esta en `message` y el
   * contexto de video en `short_form_video_context`. Exigir comet_sections
   * (como hacia la deteccion anterior) los descartaba por completo.
   *
   * OJO: el nodo real de reel NO lleva `__typename`, asi que no se puede
   * exigir "__typename === Story" (eso descartaba todos los reels).
   *
   * @param {object} story
   * @returns {boolean}
   */
  _isReelStory(story) {
    if (!story || typeof story !== "object") return false;

    // Nodo creation_story: el reel principal de la pagina /reel/.
    if (
      story.creation_story &&
      typeof story.creation_story === "object" &&
      !Array.isArray(story.creation_story)
    ) {
      return true;
    }

    // Un post de feed de Facebook SIEMPRE trae comet_sections. Si el nodo no
    // lo trae pero tiene marcadores de reel, es un nodo plano de reel/short.
    if ("comet_sections" in story) return false;

    return Boolean(
      story.short_form_video_context ||
        story.fb_reel_react_button ||
        story.video ||
        (story.feedback && story.post_id)
    );
  },

  /**
   * Convierte un conteo localizado de Facebook a numero.
 *
 * El visor de Reels devuelve `share_count_reduced` como texto ya formateado:
 *   "9"          -> 9
 *   "3,5 mil"    -> 3500   (coma decimal es -> miles en es-ES)
 *   "1,2 M"      -> 1200000
 *
 * La parte fraccionaria se trunca, porque el propio valor de Facebook ya es
 * "reduced" (una aproximacion mostrada al usuario).
 *
 * @param {string|number} raw
 * @returns {number}
 */
_parseLocalizedCount(raw) {
  if (raw === null || raw === undefined || raw === "") return 0;
  if (typeof raw === "number") return raw;

  let s = String(raw).trim().replace(/ /g, " ");
  // Detectar el multiplicador.
  let multiplier = 1;
  // \b no sirve tras "5K": en "1,5K" la K esta pegada al digito, asi que
// hace falta comprobar el sufijo de forma explicita.
if (/\bmil\b/i.test(s) || /k\s*$/i.test(s) || /^\s*k\b/i.test(s)) {
    multiplier = 1000;
    s = s.replace(/\bmil\b|\bk\b/gi, "");
  } else if (/\bM\b/.test(s)) {
    multiplier = 1000000;
    s = s.replace(/\bM\b/g, "");
  } else if (/(,\d{3})+$/.test(s)) {
    // Solo comas y exactamente 3 digitos por grupo: es separador de miles
    // ("1,500"), no decimal ("1,5").
    multiplier = 1;
  }

  // "3,5" en es-ES significa 3.5 -> coma decimal. "3,500" con 3 digitos
  // tras la coma seria miles; Facebook usa punto para miles en enteros, asi
  // que la coma se trata siempre como decimal.
  // Se detecta primero si el separador es de miles o decimal ANTES de limpiar.
  // En es-ES la coma es decimal ("1,5" = 1.5) y el punto es de miles
  // ("1.500" = 1500); en formato ingles es al reves. Facebook usa la
  // convencion del idioma de la sesion, asi que se deduce por la forma:
  //   - coma con exactamente 3 digitos detrás y ningun otro separador -> miles
  //   - coma con 1-2 digitos detrás                                  -> decimal
  //   - punto con exactamente 3 digitos detrás                      -> miles
  //   - punto con 1-2 digitos detrás                                -> decimal
  const rawNums = s.replace(/[^\d.,]/g, "");

  let num;
  const commaGroups = (rawNums.match(/,\d{3}(?!\d)/g) || []).length;
  const dotGroups = (rawNums.match(/\.\d{3}(?!\d)/g) || []).length;
  const onlyOneSeparator =
    (rawNums.match(/[.,]/g) || []).length === 1;

  if (onlyOneSeparator) {
    const m = /^(\d+)([.,])(\d{1,3})$/.exec(rawNums);
    if (m && m[3].length === 3) {
      // Un solo separador de 3 digitos: es de miles, no decimal.
      num = parseInt(m[1] + m[3], 10);
    } else {
      num = parseFloat(rawNums.replace(",", "."));
    }
  } else if (commaGroups >= dotGroups && commaGroups > 0) {
    num = parseInt(rawNums.replace(/,/g, ""), 10);
  } else if (dotGroups > 0) {
    num = parseInt(rawNums.replace(/\./g, ""), 10);
  } else if (rawNums.indexOf(",") !== -1) {
    num = parseFloat(rawNums.replace(",", "."));
  } else {
    num = parseInt(rawNums, 10);
  }
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * multiplier);
},


  /**
 * Extrae el ID del video de un nodo de reel.
 *
 * Es el identificador que forma la URL publica del reel
 * (`https://www.facebook.com/reel/<id>`) y NO coincide con `post_id`.
 * Rutas observadas en trafico real, en este orden de prioridad:
 *
 *   1. node.video.id                          (visor GraphQL)
 *   2. node.attachments[].media.id            (visor GraphQL)
 *   3. node.short_form_video_context.video.id (SSR de la pagina /reel/)
 *   4. node.short_form_video_context.playback_video.id
 *
 * Solo se acepta un valor puramente numerico: evita construir URLs con ids
 * compuestos de otros campos.
 *
 * @param {object} node - Datos del media ya desenvueltos.
 * @returns {string|null}
 */
_reelVideoId(node) {
  if (!node || typeof node !== "object") return null;
  const isId = (v) => {
    const s = String(v || "").trim();
    return /^\d+$/.test(s) ? s : null;
  };

  const direct = isId(this._safeGet(node, "video", "id"));
  if (direct) return direct;

  const atts = this._safeGet(node, "attachments", null);
  if (Array.isArray(atts)) {
    for (const att of atts) {
      const id = isId(this._safeGet(att, "media", "id"));
      if (id) return id;
      const style = isId(this._safeGet(att, "style_type_rendered", "media", "id"));
      if (style) return style;
    }
  }

  const sfcId = isId(this._safeGet(node, "short_form_video_context", "video", "id"));
  if (sfcId) return sfcId;

  const playback = isId(this._safeGet(node, "short_form_video_context", "playback_video", "id"));
  if (playback) return playback;

  return null;
},

  /**
 * Extrae los datos de video de un nodo de reel, probando todas las rutas
 * conocidas segun la superficie de origen.
 *
 * Facebook entrega el `.mp4` y el poster en rutas distintas segun de donde
 * venga el reel, y en el visor de Reels (GraphQL) la URL del mp4 directamente
 * NO viaja: solo llega la ficha `attachments[0].media` con `id` y
 * `shareable_url`. Sin esto el adjunto salia con `url: null`.
 *
 * Rutas del video (mediante experimentation con el flujo real):
 *   SSR pagina /reel/  short_form_video_context.playback_video
 *                       .videoDeliveryLegacyFields.browser_native_{hd,sd}_url
 *   SSR/GraphQL        short_form_video_context.playback_video.uri
 *   feed/perfil        story_attachment.media.videoDeliveryLegacyFields
 *   visor reels        (no disponible: se deja null a proposito)
 *
 * Rutas del poster:
 *   1. short_form_video_context.video.first_frame_thumbnail
 *   2. short_form_video_context.playback_video.preferred_thumbnail.image.uri
 *   3. short_form_video_context.playback_video.thumbnailImage.uri
 *   4. media.preferred_thumbnail.image.uri / media.image.uri
 *   5. short_form_video_context.music_album_art_uri  (ultimo recurso)
 *
 * @param {object} node    - Nodo del reel ya desenvuelto.
 * @param {object} media   - Objeto media del adjunto (puede estar vacio).
 * @returns {{url: string|null, thumbnail_url: string|null,
 *            width: number|null, height: number|null,
 *            duration_ms: number|null}}
 */
/**
 * Comprueba si un valor es una URL de imagen utilizable como thumbnail.
 *
 * Evita que se cuele un .vtt de subtitulos (`captions_url`, que en el
 * trafico real aparecia con mas frecuencia que el propio thumbnail) o
 * cualquier otro recurso que no sea una imagen.
 *
 * @param {*} v
 * @returns {boolean}
 */
_isImageUrl(v) {
    if (typeof v !== "string" || v.length < 20) return false;
    if (!/^https?:\/\//i.test(v)) return false;
    if (/\.(?:vtt|srt|m3u8|mpd|json)(?:\?|$)/i.test(v)) return false;
    if (/\.(?:jpe?g|png|webp|gif)(?:\?|$)/i.test(v)) return true;
    // Las URLs de fbcdn no siempre llevan extension.
    return /scontent|fbcdn\.net|\/t\d*\//i.test(v);
  },

  /**
 * Ultimo recurso para el thumbnail: el indice de imagenes de la pagina.
 *
 * El content-script recorre todos los nodos del documento y guarda
 * id -> imagen para videos y posts. Medido sobre el trafico real, esto
 * recupera el 43,8% de los videos que venían sin thumbnail en su propio
 * nodo (el nodo reducido del visor y el nodo completo del feed suelen
   * aparecer por separado).
   *
   * @param {object} n - Nodo del post.
   * @param {object} m - Media del adjunto.
   * @returns {string|null}
   */
_thumbnailFromIndex(n, m) {
    const index =
      this._entityIndex && this._entityIndex.thumbs
        ? this._entityIndex.thumbs
        : null;
    if (!index) return null;
    const ids = [];
    const push = (v) => {
      const s = String(v == null ? "" : v).trim();
      if (/^\d{6,}$/.test(s) && ids.indexOf(s) < 0) ids.push(s);
    };
    push(this._reelVideoId(n));
    push(this._safeGet(n, "post_id", null));
    push(this._reelVideoId(m));
    push(this._safeGet(m, "id", null));
    for (const id of ids) {
      const v = index[id];
      if (this._isImageUrl(v)) return v;
    }
    return null;
  },

  _extractReelVideoData(node, media) {
  const n = node && typeof node === "object" ? node : {};
  const m = media && typeof media === "object" ? media : {};

  // --- URL del video ---
  let url = null;
  let hd_url = null;
  const urlPaths = [
    // Ruta nueva (medida en trafico real con sesion): el .mp4 llega en
    // progressive_urls del fragmento de entrega. Antes no se leia y por eso
    // el adjunto salia con url: null.
    [n, "videoDeliveryResponseFragment", "videoDeliveryResponseResult", "progressive_urls"],
    [m, "videoDeliveryResponseFragment", "videoDeliveryResponseResult", "progressive_urls"],
    [n, "short_form_video_context", "playback_video", "videoDeliveryLegacyFields", "browser_native_hd_url"],
    [n, "short_form_video_context", "playback_video", "videoDeliveryLegacyFields", "browser_native_sd_url"],
    [n, "short_form_video_context", "playback_video", "uri"],
    [m, "videoDeliveryLegacyFields", "browser_native_hd_url"],
    [m, "videoDeliveryLegacyFields", "browser_native_sd_url"],
    [n, "story_attachment", "media", "videoDeliveryLegacyFields", "browser_native_hd_url"],
  ];
  for (const path of urlPaths) {
    const v = this._safeGet(path[0], ...path.slice(1), _DEF(null));
    if (typeof v === "string" && /^https?:\/\//i.test(v) && !/\.m3u8(\?|$)/i.test(v)) {
      url = v;
      break;
    }
    // progressive_urls es una lista: se prefiere la de calidad HD.
    if (Array.isArray(v) && v.length) {
      let pick = null;
      for (const item of v) {
        const pu = this._safeGet(item, "progressive_url", _DEF(null));
        if (typeof pu !== "string" || !/^https?:\/\//i.test(pu)) continue;
        // OJO: el default debe ir con _DEF; un string suelto se
        // interpretaria como otra clave de ruta.
        // En FBUnifiedVideoContainerQuery la calidad llega como clave DIRECTA
        // (`quality: "HD"`), no anidada en `metadata`. Se leen ambas.
        const q =
          this._safeGet(item, "quality", _DEF(null)) ??
          this._safeGet(item, "metadata", "quality", _DEF(null));
        if (String(q).toUpperCase() === "HD") {
          pick = pu;
          hd_url = pu;
          break;
        }
        if (!pick) pick = pu;
      }
      if (pick) {
        url = pick;
        break;
      }
    }
  }

  // Ultimo recurso antes de los campos legacy: el MP4 de prefetch DASH que
  // viaja en `extensions.all_video_dash_prefetch_representations`.
  if (!url) {
    const dashPaths = [
      [n, "extensions", "all_video_dash_prefetch_representations"],
      [m, "extensions", "all_video_dash_prefetch_representations"],
    ];
    for (const path of dashPaths) {
      const list = this._safeGet(path[0], ...path.slice(1), _DEF(null));
      if (!Array.isArray(list) || !list.length) continue;
      let best = null;
      let bestRank = -1;
      for (const rep of list) {
        const bu = this._safeGet(rep, "base_url", _DEF(null));
        if (typeof bu !== "string" || !/^https?:\/\//i.test(bu)) continue;
        if (/\.m3u8(\?|$)/i.test(bu) || /\.mpd(\?|$)/i.test(bu)) continue;
        const label = String(this._safeGet(rep, "quality_label", _DEF("")));
        const rank = parseInt(label, 10);
        if (isFinite(rank) && rank > bestRank) {
          bestRank = rank;
          best = bu;
        }
      }
      if (best) {
        url = best;
        break;
      }
    }
  }

  // --- Thumbnail / poster ---
  // Cascada ordenada por cobertura REAL medida sobre 168 nodos de video del
  // trafico capturado (tools/reel-lab/explore-media2.js):
  //   preferred_thumbnail.image.uri 32,7% | first_frame_thumbnail 29,2% |
  //   image.uri 8,3% | animated_preview_thumbnail 7,1%.
  // Se anaden las rutas de nivel de post y, como ultimo recurso, el indice
  // de la pagina por id de video.
  let thumbnail = null;
  const thumbPaths = [
    [n, "short_form_video_context", "video", "first_frame_thumbnail"],
    [n, "short_form_video_context", "video", "first_frame_thumbnail", "uri"],
    [n, "short_form_video_context", "video", "preferred_thumbnail", "image", "uri"],
    [n, "short_form_video_context", "video", "preferred_thumbnail", "uri"],
    [n, "short_form_video_context", "playback_video", "preferred_thumbnail", "image", "uri"],
    [n, "short_form_video_context", "playback_video", "thumbnailImage", "uri"],
    [n, "short_form_video_context", "playback_video", "image", "uri"],
    [n, "short_form_video_context", "playback_video", "first_frame_thumbnail"],
    [m, "preferred_thumbnail", "image", "uri"],
    [m, "preferred_thumbnail", "uri"],
    [m, "first_frame_thumbnail"],
    [m, "first_frame_thumbnail", "uri"],
    [m, "image", "uri"],
    [m, "image", "image", "uri"],
    [m, "thumbnailImage", "uri"],
    [m, "thumbnail_image", "uri"],
    [m, "thumbnail", "uri"],
    [m, "playable_image", "uri"],
    [m, "original_image", "uri"],
    [m, "animated_preview_thumbnail", "animated_image", "uri"],
    [m, "animated_preview_thumbnail", "animated_image", "uri"],
    // Nivel de post: la imagen del propio nodo, no solo la del media.
    [n, "preferred_thumbnail", "image", "uri"],
    [n, "first_frame_thumbnail"],
    [n, "first_frame_thumbnail", "uri"],
    [n, "image", "uri"],
    [n, "creation_story", "image", "uri"],
    [n, "creation_story", "first_frame_thumbnail", "uri"],
    [n, "story_attachment", "media", "preferred_thumbnail", "image", "uri"],
    [n, "story_attachment", "media", "image", "uri"],
    [n, "comet_sections", "content", "playable_video", "preferred_thumbnail", "image", "uri"],
  ];
  for (const path of thumbPaths) {
    const v = this._safeGet(path[0], ...path.slice(1), _DEF(null));
    if (this._isImageUrl(v)) {
      thumbnail = v;
      break;
    }
  }

  // Ultimo recurso: el indice de la pagina, por id de video o de post.
  if (!thumbnail) {
    thumbnail = this._thumbnailFromIndex(n, m);
  }

  // --- Dimensiones y duracion ---
  const pb =
    this._safeGet(n, "short_form_video_context", "playback_video", null) || {};
  const width =
    this._safeGet(pb, "width", null) ??
    this._safeGet(m, "original_width", null) ??
    // El media del nodo SSR del reel ya trae width/height propios.
    this._safeGet(m, "width", null) ??
    this._safeGet(n, "width", null);
  const height =
    this._safeGet(pb, "height", null) ??
    this._safeGet(m, "original_height", null) ??
    this._safeGet(m, "height", null) ??
    this._safeGet(n, "height", null);
  const secs =
    this._safeGet(pb, "length_in_second", null) ??
    // El visor de Reels (FBUnifiedVideoContainerQuery) los trae en el MEDIA,
    // no en short_form_video_context.
    this._safeGet(m, "length_in_second", null);
  let duration_ms = null;
  if (typeof secs === "number" && isFinite(secs)) duration_ms = Math.round(secs * 1000);
  else {
    const ms =
      this._safeGet(
        n, "short_form_video_context", "video", "playable_duration_in_ms", null
      ) ??
      this._safeGet(m, "playable_duration_in_ms", null) ??
      this._safeGet(m, "video_duration_msec", null) ??
      this._safeGet(m, "length_in_second", null);
    if (typeof ms === "number" && isFinite(ms)) {
      // `length_in_second` tambien puede llegar aqui en segundos.
      duration_ms = ms < 1000 ? Math.round(ms * 1000) : Math.round(ms);
    }
  }

  return { url, hd_url, thumbnail_url: thumbnail, width, height, duration_ms };
},

  /**
 * Rellena los campos vacios del adjunto de video de un reel.
 *
 * El visor de Reels entrega `attachments[0].media` solo con `id`,
 * `shareable_url` y `video_owner_type`, asi que el adjunto sale con
 * `url: null`, `permalink_url: null`, `caption: []` y `thumbnail_url: ""`.
 *
 * Aqui se busca el video y el poster en el resto del nodo (que si los trae en
 * `short_form_video_context`) y se rellena lo que falte, sin sobreescribir
 * nada que ya venga.
 *
 * @param {object} node        - Nodo del reel.
 * @param {Array<object>} attachments - Adjuntos ya extraidos.
 * @returns {Array<object>}
 */
_fillReelAttachment(node, attachments, reelUrl) {
    if (!Array.isArray(attachments) || !attachments.length) return attachments || [];

    for (const att of attachments) {
      if (!att || typeof att !== "object") continue;
      const type = String(att.type || "").toLowerCase();
      if (type !== "video" && type !== "reel") continue;

      // Solo se sale si el adjunto esta COMPLETO. Antes la guarda comprobaba
      // url y thumbnail, pero dejaba sin rellenar el permalink_url, que
      // ningun surface de Facebook envia para el adjunto.
      const yaTieneUrl = !!att.url;
      const yaTieneThumb = !!att.thumbnail_url;
      const yaTienePermalink = !!att.permalink_url;
      const yaTieneDimensiones = att.width != null && att.height != null;
      if (yaTieneUrl && yaTieneThumb && yaTienePermalink && yaTieneDimensiones) {
        continue;
      }

      // El media del adjunto aporta preferred_thumbnail si existe, pero el
      // fragmento de entrega del video (con el .mp4) suele estar en el nodo
      // raiz o en short_form_video_context. Se pasan ambos.
      const raw = this._safeGet(node, "attachments", null);
      const media = Array.isArray(raw) && raw.length
        ? this._safeGet(raw[0], "media", null)
        : null;

      // Si el media del adjunto no trae nada, se busca un fragmento de
      // entrega en cualquier parte del nodo.
      let fuente = media || {};
      if (!fuente.videoDeliveryResponseFragment && !fuente.videoDeliveryLegacyFields) {
        const frag = this._findVideoDeliveryFragment(node, 0);
        if (frag) fuente = frag;
      }

      const data = this._extractReelVideoData(node, fuente);

      if (!att.url && data.url) att.url = data.url;
      // Upgrade de calidad: el adjunto puede haber quedado con la URL SD
      // que devuelve `_videoPlaybackUrl`. Si la cascada encuentra el MP4 de
      // calidad HD, se sustituye.
      if (data.hd_url && att.url !== data.hd_url) att.url = data.hd_url;
      if (!att.thumbnail_url && data.thumbnail_url) {
        att.thumbnail_url = data.thumbnail_url;
      }
      // El permalink del adjunto no viaja en ninguna superficie. Se rellena
      // con la URL del reel, que ya se calculo para el post.
      if (!att.permalink_url && reelUrl) {
        att.permalink_url = reelUrl;
      }
      if (att.width == null && data.width != null) att.width = data.width;
      if (att.height == null && data.height != null) att.height = data.height;
      if (att.duration_ms == null && data.duration_ms != null) {
        att.duration_ms = data.duration_ms;
        att.playable_duration_in_ms = data.duration_ms;
      }
      // `caption` es un array; se deja vacio si no hay nada.
    }
    return attachments;
  },

  /**
 * Busca en profundidad un fragmento de entrega de video
 * (`videoDeliveryResponseFragment` o `videoDeliveryLegacyFields`).
 *
 * El .mp4 de un reel no cuelga del adjunto: viaja en un fragmento de entrega
 * que puede estar en el nodo raiz, en `short_form_video_context.playback_video`
 * o en `short_form_video_context.video`, segun la superficie. Antes no se
 * buscaba ahi y el adjunto quedaba con `url: null`.
 *
 * @param {object} node
 * @param {number} depth - Profundidad actual de la recursion.
 * @returns {object|null} Objeto con el fragmento, o null.
 */
_findVideoDeliveryFragment(node, depth) {
    if (!node || typeof node !== "object" || depth > 12) return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = this._findVideoDeliveryFragment(item, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    if (node.videoDeliveryResponseFragment || node.videoDeliveryLegacyFields) {
      return node;
    }
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (!value || typeof value !== "object") continue;
      const hit = this._findVideoDeliveryFragment(value, depth + 1);
      if (hit) return hit;
    }
    return null;
  },

  /**
   * Normaliza un Reel/Short al esquema de reaper.
   * Espejo de `FacebookReelParser._build_reel_dict`.
   *
   * @param {object} story - Nodo del reel.
   * @returns {object} Dict del reel.
   */
  _normalizeReelStory(story) {
    // creation_story envuelve al reel principal.
    const node =
      story.creation_story && typeof story.creation_story === "object"
        ? story.creation_story
        : story;

    const post = {};
    try {
      const sfc = this._safeGet(node, "short_form_video_context") || {};
      const msg = this._safeGet(node, "message") || {};
      const postId = this._safeGet(node, "post_id", null);

      post.id = postId !== null && postId !== undefined ? String(postId) : null;

      // El id del video es el que forma la URL publica del reel. OJO: NO es
      // el post_id. Medido en trafico real, post_id=122231620508585205
      // corresponde al reel https://www.facebook.com/reel/2075166653360745.
      // Usar el post_id producia URLs de tipo story.php?story_fbid=, que no
      // son la URL del reel.
      const videoId = this._reelVideoId(node);
      const reelUrl = videoId
        ? `https://www.facebook.com/reel/${videoId}`
        : null;

      // El visor de Reels (GraphQL) trae el permalink en `url`; el SSR de la
      // pagina lo trae en short_form_video_context.shareable_url.
      post.post_url = reelUrl || sfc.shareable_url || node.url || null;
      post.posted_at = this._parseTimestamp(this._creationTimeOf(node));

      post.author = this._enrichAuthor(this._extractAuthorCommon(node), node);
      post.text = msg.text !== undefined ? msg.text : "";

      const parsed = this._parseRanges(msg.ranges || []);
      post.hashtags = parsed.hashtags;
      post.mentions = parsed.mentions;

      post.attachments = this._extractAttachmentsCommon(node, true);
      post.attachments = this._fillReelAttachment(node, post.attachments, reelUrl);

      // Metricas de engagement: reaper las cachea desde fb_reel_react_button.
      const metrics = this._reelEngagement(node);
      Object.assign(post, metrics);

      // OJO: _safeGet trata un ultimo argumento STRING como clave de ruta,
      // nunca como default. Para replicar el default="Unknown" de reaper hay
      // que usar el marcador explicito _DEF.
      post.privacy = this._safeGet(node, "privacy_scope", "label", _DEF("Unknown"));
      post.comments = this._extractComments(node);

      const group = this._extractGroupCommon(node);
      if (group && group !== null) post.group = group;

// Sin gate `attached_story` aqui, a proposito: reaper
      // (FacebookReelParser._build_reel_dict) llama
      // `_extract_original_post_common` sin condiciones, porque un reel
      // compartilhado marca el original DENTRO del attachment
      // (`styles.attachment.style_infos[].fb_shorts_story`), no en
      // `attached_story`. Poner la guarda del feed (`parse_edge`) aqui
      // eliminaba los reshares legitimos.
      const originalPost = this._extractOriginalPostCommon(node);
      if (originalPost && originalPost !== null) post.original_post = originalPost;

      post.is_sponsored =
        this._safeGet(node, "transparency_ad_info", "should_display_ad_info", false) ||
        false;

      // Permalink: shareable_url del reel, o la ruta alternativa, o la
      // propia URL de la pagina (mismo orden que reaper).
      post.permalink_url =
        reelUrl ||
        sfc.shareable_url ||
        this._safeGet(sfc, "if_should_change_url_for_reels", "shareable_url") ||
        // El visor de Reels entrega el permalink ya limpio en `url`.
        node.url ||
        this._extractPermalinkFallback(node, post.id) ||
        post.post_url ||
        null;

      // NO se expone `video_id` en la raiz: el id del video ya vive en
      // `attachments[].id` y se deduce de `permalink_url` (/reel/<id>).
      // Reaper tampoco lo publica en el esquema del reel. Era un duplicado.
    } catch (err) {
      post.error = String((err && err.message) || err);
    }

    return post;
  },

  /**
   * Metricas del reel desde `fb_reel_react_button`, como hace reaper.
   * @param {object} node
   * @returns {{reaction_count: number, comments_count: number, share_count: number}}
   */
  _reelEngagement(node) {
    // Reaper prioriza el feedback de `fb_reel_react_button.story.feedback`
    // (el mas completo) y cae al `feedback` del propio nodo. Con
    // `_safeGet` sobre rutas encadenadas el fallback no se dispara cuando
    // la clave existe pero vale 0, asi que se resuelve por separado.
    const fromButton = this._safeGet(
      this._safeGet(node, "fb_reel_react_button"),
      "story",
      "feedback",
      "likers",
      "count",
      null
    );
    const fromNode = this._safeGet(node, "feedback", "likers", "count", null);

    // Facebook entrega `share_count_reduced` como CADENA localizada
    // ("3,5 mil", "9,3 mil"), no como numero. Se convierte a entero
    // aproximado para no mandar texto donde va un conteo. Nota: la parte
    // fraccionaria ("3,5") se trunca, por ser un valor reducido.
    const comments = this._safeGet(node, "feedback", "total_comment_count", 0);
    const rawShares = this._safeGet(node, "feedback", "share_count_reduced", 0);
    const shares =
      typeof rawShares === "number"
        ? rawShares
        : this._parseLocalizedCount(rawShares);

    return {
      reaction_count:
        fromButton !== null && fromButton !== undefined ? fromButton : fromNode || 0,
      comments_count: comments,
      share_count: shares,
    };
  },

  // ------------------------------------------------------------------
  // DFS PARA RECOLECTAR CONTENEDORES Y STORIES
  // ------------------------------------------------------------------

  /**
   * Detecta nodos que NO son un post: comentarios y contenedores de feedback.
   *
   * Un comentario de Facebook trae el post-comentado en `attached_story` y el
   * autor del comentario en `actors`. Si se normaliza como si fuera un post,
   * el resultado es un post con autor equivocado, texto vacio y el contenido
   * real del post acabado dentro de `original_post`.
   *
   * Senales (medidas sobre el trafico real):
   *   - `__typename` Comment / CommentEdge
   *   - clave `comment` / `comment_id` / `created_comment_time`
   *   - `attached_story` presente SIN `comet_sections` de nivel post
   *
   * @param {object} node
   * @returns {boolean}
   */
  _isCommentNode(node) {
    const n = node && typeof node === "object" ? node : {};
    const tn = String(n.__typename || "");
    if (tn === "Comment" || tn === "CommentEdge" || tn === "Feedback") return true;
    if (n.comment_id) return true;
    if (n.created_comment_time && !n.post_id) return true;
    // Un comentario TIENE post-comentado y su propio autor, pero no su propio
    // cuerpo de post (sin comet_sections de contenido y sin message propio).
    const hasAttached = Boolean(n.attached_story);
    const hasContentStory = Boolean(
      this._safeGet(n, "comet_sections", "content", "story", "__typename")
    );
    if (hasAttached && !hasContentStory && !n.message) return true;
    return false;
  },

  /**
   * Promueve al post el contenido que venia en `original_post` cuando en
   * realidad es el MISMO post.
   *
   * Senales (caso real reportado): post de Enrique HernandeZ, 11-oct-2025,
   * "dice ..", una foto, 56 reacciones y un comentario suyo posterior. La
   * extraccion devolvia `text: ""`, `attachments: []` y el contenido real
   * dentro de `original_post`, con `posted_at` del dia del comentario.
   *
   * Se considera el MISMO post cuando:
   *   - el post no tiene contenido propio (ni texto ni adjuntos), y
   *   - `original_post` si tiene contenido, y
   *   - el autor es el mismo (mismo id, o mismo nombre si no hay id).
   *
   * Un share real de OTRO autor no se toca: ahi `original_post` es correcto.
   *
   * @param {object} post Post normalizado (se muta).
   */
  _promoteSelfAttachedPost(post) {
    const inner = post && post.original_post;
    if (!inner || typeof inner !== "object") return;

    const hasOwnContent =
      Boolean(post.text) || (post.attachments && post.attachments.length > 0);
    const innerHasContent =
      Boolean(inner.text) || (inner.attachments && inner.attachments.length > 0);
    if (hasOwnContent || !innerHasContent) return;

    const outerId = String((post.author && post.author.id) || "").trim();
    const innerId = String((inner.author && inner.author.id) || "").trim();
    const outerName = String((post.author && post.author.name) || "").trim().toLowerCase();
    const innerName = String((inner.author && inner.author.name) || "").trim().toLowerCase();

    let sameAuthor = false;
    if (outerId && innerId && outerId !== "unknown") sameAuthor = outerId === innerId;
    else if (outerName && innerName) sameAuthor = outerName === innerName;
    if (!sameAuthor) return;

    // El contenido real es el interno.
    post.text = inner.text || "";
    if (inner.attachments && inner.attachments.length) {
      post.attachments = inner.attachments;
    }
    if (inner.posted_at && !post.posted_at) post.posted_at = inner.posted_at;
    // `posted_at` de nivel salia con la fecha del comentario: se corrige.
    if (inner.posted_at) post.posted_at = inner.posted_at;
    if (inner.hashtags && inner.hashtags.length && !post.hashtags.length) {
      post.hashtags = inner.hashtags;
    }
    if (inner.mentions && inner.mentions.length && !post.mentions.length) {
      post.mentions = inner.mentions;
    }
    // El id de pfbid es la misma publicacion: no anular el id numerico.
    delete post.original_post;
  },

  /**
 * Indica si un `original_post` aporta informacion real.
 *
 * Los extractores de share devuelven una cáscara vacia
 * (`{id, text:"", author:{}, attachments:[]}`) cuando la estructura no
 * coincide. Publicarla producia un `original_post` fantasma: el post real
 * aparecia "compartido" de si mismo, con texto y adjuntos vacios.
 *
 * @param {object} inner
 * @returns {boolean}
 */
  _hasOriginalPayload(inner) {
    if (!inner || typeof inner !== "object") return false;
    const a = inner.author || {};
    const hasAuthor = Boolean(a.id || a.name);
    const hasPayload = Boolean(inner.text) || (inner.attachments || []).length > 0;
    return hasAuthor || hasPayload;
  },

  _collect(data, containers, directStories, depth) {
    if (depth > 60) return;
    if (!data || typeof data !== "object") return;

    if (Array.isArray(data)) {
      for (const item of data) {
        this._collect(item, containers, directStories, depth + 1);
      }
      return;
    }

    if (data.__typename === "Story") {
      // Reaper solo acepta un Story si trae identidad de post: `post_id` o
      // `comet_sections` (patrones 1-3 de _process_traffic_fragment).
      // Aceptar CUALQUIER Story dejaba entrar nodos de comentario y de
      // feedback, que luego salian como posts con autor equivocado.
      const isPost =
        Boolean(data.post_id) ||
        Object.prototype.hasOwnProperty.call(data, "comet_sections");
      if (isPost && !this._isCommentNode(data)) {
        directStories.push(data);
      } else if (isPost && this._isCommentNode(data)) {
        // Un comentario puede traer SU attached_story: ese si es un post
        // valido y no debe perderse, asi que se recorre explicitamente.
        const inner = data.attached_story;
        if (inner && typeof inner === "object" && !this._isCommentNode(inner)) {
          directStories.push(inner);
        }
      }
    }
    // Nodo creation_story: el reel principal de la pagina /reel/.
    // No es un Story, asi que antes nunca se recolectaba.
    if (
      data.creation_story &&
      typeof data.creation_story === "object" &&
      !Array.isArray(data.creation_story)
    ) {
      directStories.push(data);
    }
    if (Array.isArray(data.edges)) {
      containers.push(data);
    }
    for (const value of Object.values(data)) {
      this._collect(value, containers, directStories, depth + 1);
    }
  },

  // ------------------------------------------------------------------
  // PARSE_EDGE (replica fiel de reaper.FacebookContentParser.parse_edge)
  // ------------------------------------------------------------------

  /**
   * Normaliza una Story a un dict de post con el esquema canonico de reaper.
   *
   * @param {object} story - Nodo Story del GraphQL.
   * @returns {object} Dict del post (nunca null; con la clave error si falla).
   */
  _normalizeStory(story) {
    // Reels y Shorts llegan como nodos PLANOS (post_id, message,
    // creation_time, short_form_video_context, feedback), sin comet_sections.
    // Reaper los trata aparte en FacebookReelParser._build_reel_dict.
    if (this._isReelStory(story)) {
      return this._normalizeReelStory(story);
    }

    const post = {};

    try {
      Object.assign(post, this._extractBasicInfo(story));
      post.post_url =
        this._safeGet(story, "comet_sections", "timestamp", "story", "url") || null;
      post.author = this._enrichAuthor(this._extractAuthorCommon(story), story);
      Object.assign(post, this._extractContent(story));
      post.attachments = this._extractAttachmentsCommon(story);
      post.comments = this._extractComments(story);
      Object.assign(post, this._extractFeedbackCommon(story));

      const msgRanges =
        this._safeGet(
          story, "comet_sections", "content", "story",
          "comet_sections", "message", "story", "message", "ranges", []
        ) ||
        this._safeGet(
          story, "comet_sections", "content", "story",
          "comet_sections", "message_container", "story", "message", "ranges", []
        ) ||
        [];
      const parsed = this._parseRanges(msgRanges);
      post.hashtags = parsed.hashtags;
      post.mentions = parsed.mentions;

      const group = this._extractGroupCommon(story);
      if (group && group !== null) post.group = group;

      const hasAttachedStory = Boolean(
        story.attached_story ||
        this._safeGet(story, "comet_sections", "content", "story", "attached_story")
      );

      if (hasAttachedStory) {
        let originalPost = this._extractOriginalPostCommon(story);
        if (!originalPost) {
          originalPost = this._extractOriginalPostFallback(story);
        } else if (!(originalPost.attachments && originalPost.attachments.length)) {
          const topAttached = story.attached_story || {};
          if (topAttached && typeof topAttached === "object") {
            const retried = this._extractAttachmentsFallback(topAttached);
            if (retried && retried.length) originalPost.attachments = retried;
          }
        }
        if (originalPost && originalPost !== null && this._hasOriginalPayload(originalPost)) {
          post.original_post = originalPost;
        }
      }

      // Un post NO es un share de si mismo. Cuando Facebook entrega el mismo
      // post como tarjeta (el caso real de un post con comentarios abiertos),
      // el contenido real llega anidado en `attached_story` y el nodo queda
      // con texto y adjuntos vacios. Si el autor coincide y el post no tiene
      // contenido propio, el contenido se promueve al post y se elimina el
      // `original_post` fantasma.
      this._promoteSelfAttachedPost(post);

      post.is_sponsored = story.sponsored_data != null;

      // Asegurar permalink siempre disponible (para envio a API/Telegram)
      if (!post.permalink_url) {
        post.permalink_url = this._extractPermalinkFallback(story, post.id);
      }
    } catch (err) {
      post.error = String((err && err.message) || err);
    }

    return post;
  },

  // ------------------------------------------------------------------
  // _extract_basic_info
  // ------------------------------------------------------------------

  _extractBasicInfo(edge) {
    const target = edge && typeof edge === "object" ? edge : {};
    return {
      id: this._safeGet(target, "post_id", _DEF("unknown")),
      posted_at: this._parseTimestamp(this._creationTimeOf(target)),
      permalink_url: this._safeGet(target, "permalink_url"),
    };
  },

  /**
   * Resuelve la marca de publicacion por varias rutas.
   *
   * Cada superficie la coloca en un sitio distinto:
   *   - Feed:     comet_sections.timestamp.story.creation_time
   *   - Reels:    creation_time en la raiz (llega en el fragmento $defer$)
   *   - Dialog:   comet_sections.metadata[].story.creation_time
   *   - Tarjetas: NO la traen en ninguna parte. Medido sobre el trafico
   *               real: 0 de 3 nodos de tarjetas del feed de Reels la traen,
   *               por eso un reel legitimo puede llegar sin posted_at.
   *
   * @param {object} node
   * @returns {number|null}
   */
  _creationTimeOf(node) {
    const n = node && typeof node === "object" ? node : {};
    const candidates = [
      this._safeGet(n, "creation_time", null),
      this._safeGet(n, "comet_sections", "timestamp", "story", "creation_time", null),
      this._safeGet(n, "comet_sections", "content", "story", "creation_time", null),
      this._safeGet(n, "creation_timestamp", null),
      this._safeGet(n, "publish_time", null),
    ];
    for (const c of candidates) {
      if (typeof c === "number" && isFinite(c) && c > 0) return c;
    }
    const meta = this._safeGet(n, "comet_sections", "metadata", null);
    if (Array.isArray(meta)) {
      for (const m of meta) {
        const ts = this._safeGet(m, "story", "creation_time", null);
        if (typeof ts === "number" && isFinite(ts) && ts > 0) return ts;
      }
    }
    return null;
  },

  _extractPermalinkFallback(story, postId) {
    const attUrl = this._safeGet(story, "story_attachment", "url");
    if (attUrl) return attUrl;
    if (postId && /^\d+$/.test(String(postId))) {
      return `https://www.facebook.com/story.php?story_fbid=${postId}`;
    }
    return "";
  },

  // ------------------------------------------------------------------
  // _extract_author_common (replica de reaper)
  // ------------------------------------------------------------------

  /**
   * Extrae el autor. Tres rutas en orden:
   *   1. comet_sections.content.story.actors[0]
   *   2. fallback_path personalizado (para SearchParser)
   *   3. short_form_video_context.video_owner (Reels)
   *
   * @param {object} story
   * @param {Array<string>} [fallbackPath]
   * @returns {{id, name, url, avatar, is_verified, work_info}}
   */
  /**
 * Normaliza la URL publica de un autor.
 *
 * Facebook manda el perfil con formas distintas segun la superficie:
 *   - ruta ya montada: "https://www.facebook.com/miguel.davila.9210"
 *   - solo el usuario:  "lacremaoficial1"
 *   - `uri_token`:      "LosPichyBoys"
 *   - nada:             entonces se construye con el id numerico.
 *
 * Con concatenar a pelo salian URLs como
 * "https://www.facebook.com/https://www.facebook.com/..." o
 * "https://www.facebook.com/lacremaoficial1" cuando lo que llega ya trae
 * el esquema.
 *
 * @param {object} actor           - Nodo del autor.
 * @param {string} actorId         - Id numerico del autor.
 * @param {string} [delegateUrl]   - URL ya montada desde delegate_page.
 * @returns {string}
 */
_authorUrl(actor, actorId, delegateUrl) {
  if (delegateUrl) return delegateUrl;

  const raw = this._safeGet(actor, "url", _DEF(null));
  if (typeof raw === "string" && raw) {
    // Si ya trae esquema, se respeta tal cual.
    if (/^https?:\/\//i.test(raw)) return raw;
    // Ruta relativa o nombre de usuario suelto.
    const clean = String(raw).replace(/^\/+/, "");
    if (/^[A-Za-z0-9._-]+$/.test(clean)) {
      return "https://www.facebook.com/" + clean;
    }
    return "https://www.facebook.com/" + clean;
  }

  if (actorId && /^\d+$/.test(String(actorId))) {
    return `https://www.facebook.com/profile.php?id=${actorId}`;
  }
  return "";
},

/**
 * Resuelve la URL del avatar de un autor probando las claves que usa
 * Facebook segun la superficie.
 *
 *   - displayPicture.uri          (video_owner del visor de Reels)
 *   - profile_picture.uri        (actors del feed)
 *   - profile_pic_url            (formato antiguo)
 *   - profile_picture_depth_0_increased.uri
 *   - picture.uri
 *
 * @param {object} actor
 * @returns {string} URL del avatar, o "" si ninguna existe.
 */
_authorAvatar(actor) {
    const a = actor && typeof actor === "object" ? actor : {};
    // Ordenado por cobertura REAL medida sobre 4.237 nodos de actor del
    // trafico capturado (tools/reel-lab/explore-media2.js):
    //   photo.uri 55,4% | profile_picture.uri 13,8% | depth_0/depth_1 y
    //   depth_0_increased 6,7% cada uno | displayPicture, _48 y similares.
    // `photo.uri` es la ruta mayoritaria y faltaba por completo.
    const paths = [
      ["photo", "uri"],
      ["photo", "image", "uri"],
      ["profile_picture", "uri"],
      ["profile_picture_depth_0_increased", "uri"],
      ["profile_picture_depth_0", "uri"],
      ["profile_picture_depth_1", "uri"],
      ["profile_picture", "image", "uri"],
      ["displayPicture", "uri"],
      ["picture", "uri"],
      ["picture", "image", "uri"],
      ["profile_pic_url"],
      ["profilePicUrl"],
      ["profile_picture_48", "uri"],
      ["profile_picture_for_sticky_bar", "uri"],
      ["profilePictureForReplyExpander", "uri"],
      ["settings_dropdown_profile_picture", "uri"],
      ["profile_picture_uri"],
      ["user_avatar", "uri"],
    ];
    for (const p of paths) {
      const v = this._safeGet(a, ...p, _DEF(null));
      if (typeof v === "string" && /^https?:\/\//i.test(v)) return v;
    }
    return "";
  },

  /**
   * Devuelve los candidatos a autor del nodo, en orden de prioridad.
   *
   * No basta con `actors[]`: el visor de Reels esconde el dueno del video en
   * `attachments[].media.owner` y en `owner`, y el autor del post puede estar
   * en `video_owner`. Se recorren TODOS para que el avatar se pueda buscar en
   * el primero que lo traiga.
   *
   * @param {object} story
   * @returns {Array<object>} Actores candidatos (pueden estar vacios).
   */
  _authorCandidates(story) {
    if (!story || typeof story !== "object") return [];
    const out = [];
    const push = (v) => {
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(v);
    };
    const pushList = (v) => {
      if (Array.isArray(v)) for (const a of v) push(a);
    };

    pushList(this._safeGet(story, "comet_sections", "content", "story", "actors"));
    pushList(this._safeGet(story, "actors", null));
    push(this._safeGet(story, "video_owner", null));
    push(this._safeGet(story, "short_form_video_context", "video_owner", null));
    push(this._safeGet(story, "owner", null));
    push(this._safeGet(story, "actor", null));
    push(
      this._safeGet(
        story,
        "comet_sections",
        "context_layout",
        "story",
        "comet_sections",
        "actor_photo",
        "story",
        "actors",
        null
      )
    );

    // El dueno del video suele venir en el media del adjunto.
    const raw = this._safeGet(story, "attachments", null);
    const list = Array.isArray(raw)
      ? raw
      : this._safeGet(raw, "edges", null) || [];
    if (Array.isArray(list)) {
      for (const att of list.slice(0, 4)) {
        if (!att || typeof att !== "object") continue;
        push(this._safeGet(att, "media", "owner", null));
        push(this._safeGet(att, "media", "video_owner", null));
        push(this._safeGet(att, "styles", "attachment", "media", "owner", null));
        push(this._safeGet(att, "styles", "attachment", "media", null));
        push(this._safeGet(att, "media", null));
        push(this._safeGet(att, "target_group", null));
      }
    }
    return out;
  },

/**
   * Completa el autor cuando el nodo no traia toda la informacion.
   *
   * Cascada, en orden:
   *   1. Los candidatos a autor del propio nodo (`owner`, `media.owner`,
   *      `video_owner`, `actors[]`...). El visor de Reels esconde al dueno
   *      del video en `attachments[].media.owner`, y ahi suele venir el
   *      avatar aunque el nodo del post no traiga ninguno.
   *   2. El indice de la pagina: mapa id -> actor con foto. Medido sobre el
   *      trafico real, resuelve el 54,2% de los actores que venian sin foto.
   *   3. La url estable `profile.php?id=<actorId>` para que author.url nunca
   *      quede vacio.
   *
   * @param {object} author - Autor ya normalizado (se modifica).
   * @param {object} story  - Nodo del post.
   * @returns {object} El autor.
   */
  _enrichAuthor(author, story) {
    const a = author && typeof author === "object" ? author : {};

    // 1) Otros candidatos del mismo nodo.
    if (!a.avatar) {
      for (const cand of this._authorCandidates(story)) {
        const av = this._authorAvatar(cand);
        if (av) {
          a.avatar = av;
          if (!a.name || a.name === "unknown" || a.name === "Unknown") {
            const n = this._safeGet(cand, "name", null);
            if (n) a.name = n;
          }
          break;
        }
      }
    }

    // El id puede venir codificado en el propio nodo del visor. Solo tiene
    // sentido para nodos de reel: en un post de feed ese id no es el autor.
    const idFromNode =
      this._isReelStory(story) && this._reelOwnerActorId(story)
        ? this._reelOwnerActorId(story)
        : null;
    const index = this._entityIndex && this._entityIndex.actors
      ? this._entityIndex.actors
      : null;

    // 2) Indice de la pagina.
    if (index) {
      for (const id of [a.id, idFromNode]) {
        if (!id) continue;
        const hit = index[String(id)];
        if (!hit) continue;
        if (!a.name || a.name === "unknown" || a.name === "Unknown") {
          if (hit.name) a.name = hit.name;
        }
        if (!a.url && hit.url) a.url = hit.url;
        if (!a.avatar && hit.avatar) a.avatar = hit.avatar;
      }
    }

    // 3) Url estable para que author.url nunca salga vacio.
    if (!a.url) {
      const numeric = String(a.id || idFromNode || "");
      if (/^\d{6,}$/.test(numeric)) {
        a.url = "https://www.facebook.com/profile.php?id=" + numeric;
      }
    }
    if (!a.id || a.id === "unknown") {
      const numeric = String(idFromNode || "");
      if (/^\d{6,}$/.test(numeric)) a.id = numeric;
    }
    return a;
  },

  _extractAuthorCommon(story, fallbackPath) {
    // Ruta 1: comet_sections.content.story.actors (feed normal)
    let actors = this._safeGet(story, "comet_sections", "content", "story", "actors");

    // Ruta 1b: `actors` en la raiz del nodo. Es lo que trae el visor de
    // Reels (FBUnifiedVideoContainerQuery), que no usa comet_sections.
    // Sin esta ruta el autor salia "Unknown" en todos los reels.
    if (!actors || !Array.isArray(actors) || actors.length === 0) {
      const rootActors = this._safeGet(story, "actors", null);
      if (Array.isArray(rootActors)) actors = rootActors;
    }

    // Ruta 2: fallback personalizado
    if ((!actors || !Array.isArray(actors)) && fallbackPath) {
      actors = this._safeGet(story, ...fallbackPath);
    }
    if ((!actors || !Array.isArray(actors)) && fallbackPath && Array.isArray(fallbackPath) && fallbackPath.includes("actors")) {
      const arr = this._safeGet(story, ...fallbackPath);
      if (Array.isArray(arr)) actors = arr;
    }

    if (actors && Array.isArray(actors) && actors.length > 0) {
      const actor = actors[0] || {};
      const authorId = this._safeGet(actor, "id", _DEF("unknown"));
      const ctxActors = this._safeGet(
        story, "comet_sections", "context_layout", "story",
        "comet_sections", "actor_photo", "story", "actors", []
      );
      const ctxName =
        Array.isArray(ctxActors) && ctxActors.length > 0
          ? this._safeGet(ctxActors[0], "name")
          : null;
      const authorName =
        this._safeGet(actor, "name") || ctxName || "unknown";

      return {
        id: authorId,
        name: authorName,
        url: this._authorUrl(actor, authorId),
        avatar: this._authorAvatar(actor),
        is_verified: actor.is_verified || false,
        work_info: this._safeGet(actor, "work_info", _DEF("")),
      };
    }

    // Ruta 3: video_owner (Reels)
    const videoOwner = this._safeGet(story, "short_form_video_context", "video_owner");
    if (videoOwner && typeof videoOwner === "object") {
      const ownerId = this._safeGet(videoOwner, "id", _DEF("unknown"));
      const uriToken = this._safeGet(videoOwner, "delegate_page", "uri_token");
      const delegatePageUrl = uriToken ? `https://www.facebook.com/${uriToken}` : "";
      return {
        id: ownerId,
        name: this._safeGet(videoOwner, "name", _DEF("Unknown")),
        // El visor de Reels entrega el nombre de usuario sin esquema
        // ("lacremaoficial1"), y `url` con la ruta ya montada. Antes se
        // aceptaba cualquiera de los dos sin normalizar y salia
        // "https://www.facebook.com/https://www.facebook.com/..." o una
        // URL suelta sin esquema.
        url: this._authorUrl(videoOwner, ownerId, delegatePageUrl),
        avatar: this._authorAvatar(videoOwner),
        delegate_page: {
          id: this._safeGet(videoOwner, "delegate_page", "id"),
          url: delegatePageUrl,
        },
        is_verified: videoOwner.is_verified || false,
        work_info: "",
      };
    }

    // Ruta 4: `actors` en la raiz, sin comet_sections ni video_owner.
    // Es la forma del visor de Reels cuando el nodo trae autor pero no
    // contexto de video.
    const rootActors = this._safeGet(story, "actors", null);
    if (Array.isArray(rootActors) && rootActors.length) {
      const actor = rootActors[0] || {};
      const actorId = this._safeGet(actor, "id", _DEF("unknown"));
      return {
        id: actorId,
        name: this._safeGet(actor, "name", _DEF("Unknown")),
        url: this._authorUrl(actor, actorId),
        avatar: this._authorAvatar(actor),
        is_verified: actor.is_verified || false,
        work_info: this._safeGet(actor, "work_info", _DEF("")),
      };
    }

    // Default
    return {
      id: "unknown",
      name: "Unknown",
      url: "",
      avatar: "",
      is_verified: false,
      work_info: "",
    };
  },

  // ------------------------------------------------------------------
  // _extract_content
  // ------------------------------------------------------------------

  _extractContent(story) {
    const target = story && typeof story === "object" ? story : {};
    const message = this._safeGet(target, "comet_sections", "content", "story", "message");
    const text =
      message && typeof message === "object" ? this._safeGet(message, "text", _DEF("")) : "";
    return { text };
  },

  // ------------------------------------------------------------------
  // _extract_feedback_common (replica de reaper)
  // ------------------------------------------------------------------

  _extractFeedbackCommon(story) {
    let feedback = this._safeGet(
      story,
      "comet_sections", "feedback", "story",
      "story_ufi_container", "story",
      "feedback_context", "feedback_target_with_context",
      "comet_ufi_summary_and_actions_renderer", "feedback",
    );

    if (!feedback || typeof feedback !== "object") {
      feedback = this._safeGet(story, "feedback") || {};
      if (!feedback || typeof feedback !== "object") {
        return { reaction_count: 0, share_count: 0, comments_count: 0, reactions: [] };
      }
    }

    let reactionCount = this._safeGet(feedback, "reaction_count", "count", 0);
    let shareCount = this._safeGet(feedback, "share_count", "count", 0);

    let commentsCount = this._safeGet(
      story,
      "comet_sections", "feedback", "story", "story_ufi_container", "story",
      "feedback_context", "feedback_target_with_context", "comment_list_renderer",
      "feedback", "comment_rendering_instance_for_feed_location", "comments", "total_count"
    );
    if (commentsCount === null || commentsCount === undefined) {
      commentsCount = this._safeGet(feedback, "total_comment_count");
    }

    // Fallback feeds de grupo: adaptive_ufi_action_renderers
    const adaptive = feedback.adaptive_ufi_action_renderers || [];
    if (Array.isArray(adaptive)) {
      for (const renderer of adaptive) {
        if (!renderer || typeof renderer !== "object") continue;
        const rf = renderer.feedback || {};
        const rt = renderer.__typename || "";

        if (rt === "UFIStoryReactActionRenderer") {
          const rc = this._safeGet(rf, "reaction_count", "count");
          if (rc !== null && rc !== undefined) reactionCount = rc;
        } else if (rt === "UFICommentActionRenderer") {
          const cc = this._safeGet(rf, "comment_rendering_instance", "comments", "total_count");
          if (cc !== null && cc !== undefined) commentsCount = cc;
        } else if (rt === "XFBUFIAdaptiveShareActionRenderer") {
          const sc = this._safeGet(rf, "share_count", "count");
          if (sc !== null && sc !== undefined) shareCount = sc;
        }
      }
    }

    if (commentsCount === null || commentsCount === undefined) commentsCount = 0;

    // Top reactions (desglose por tipo). type: tipo canonico en ingles
    // (Like, Wow, Angry, Haha, Sad, Love...) derivado del id estable de la
    // reaccion y, de respaldo, del nombre localizado tal cual se lee del
    // post. Si no se reconoce, se conserva el localized_name del post.
    const topEdges = this._safeGet(feedback, "top_reactions", "edges", []);
    const reactions = Array.isArray(topEdges)
      ? topEdges
          .filter((e) => e && typeof e === "object" && this._safeGet(e, "node"))
          .map((e) => ({
            id: this._safeGet(e, "node", "id"),
            type: this._reactionType(e.node) || "Unknown",
            count: e.reaction_count || 0,
          }))
      : [];

    return {
      reaction_count: reactionCount,
      share_count: shareCount,
      comments_count: commentsCount,
      reactions,
    };
  },

  /**
   * Deriva el tipo canonico de una reaccion (Like, Love, Haha, Wow, Sad,
   * Angry, Care) a partir del id estable de la reaccion. Respaldo: el
   * localized_name normalizado (minusculas, sin acentos). Si no se
   * reconoce, devuelve el localized_name original del post.
   *
   * @param {object|null} node - Nodo de la reaccion de Comet.
   * @returns {string}
   */
  _reactionType(node) {
    if (!node || typeof node !== "object") return "Unknown";

    const id = this._safeGet(node, "id", _DEF(""));
    if (id && REACTION_BY_ID[id]) return REACTION_BY_ID[id];

    const localized = this._safeGet(node, "localized_name", _DEF(""));
    if (localized) {
      const key = String(localized).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      if (REACTION_BY_NAME[key]) return REACTION_BY_NAME[key];
      return String(localized);
    }

    return "Unknown";
  },

  // ------------------------------------------------------------------
  // _extract_comments + _build_comment_dict (replica de reaper)
  // ------------------------------------------------------------------

  _extractComments(story) {
    const commentsNode = this._safeGet(
      story,
      "comet_sections", "feedback", "story",
      "story_ufi_container", "story",
      "feedback_context", "feedback_target_with_context",
      "comment_list_renderer", "feedback",
      "comment_rendering_instance_for_feed_location", "comments",
    );

    if (!commentsNode || typeof commentsNode !== "object") return [];

    const edges = this._safeGet(commentsNode, "edges", []);
    if (!Array.isArray(edges)) return [];

    return edges
      .filter(
        (e) => e && typeof e === "object" && e.node && typeof e.node === "object"
      )
      .map((e) => this._buildCommentDict(e.node))
      .filter(Boolean);
  },

  /**
   * Extrae comentarios paginados de la operacion dedicada
   * CommentsListComponentsPaginationQuery (replica de PostParser reaper).
   *
   * La respuesta trae ``data.node`` (Feedback) con:
   *   - ``id``: base64 de "feedback:<post_id>" → identifica el post.
   *   - ``comment_rendering_instance_for_feed_location.comments.edges``
   *     → comentarios paginados para adjuntar a ese post.
   *
   * @param {Array<object>} fragments
   * @param {string} operation
   * @returns {Array<{postId: string, comments: Array<object>}>}
   */
  extractCommentsPagination(fragments, operation) {
    const op = (operation || "").toLowerCase();
    if (!op.includes("commentslistcomponentspaginationquery")) return [];

    const results = [];
    for (const fragment of fragments) {
      const data = (fragment && fragment.data) || {};
      const node = data.node || {};
      const commentsNode =
        node.comment_rendering_instance_for_feed_location &&
        node.comment_rendering_instance_for_feed_location.comments;
      if (!commentsNode || typeof commentsNode !== "object") continue;

      const postId = PostExtractor._decodeFeedbackId(node.id);
      if (!postId) continue;

      const edges = Array.isArray(commentsNode.edges) ? commentsNode.edges : [];
      const comments = edges
        .filter((e) => e && typeof e === "object" && e.node && typeof e.node === "object")
        .map((e) => this._buildCommentDict(e.node))
        .filter(Boolean);

      results.push({ postId, comments });
    }
    return results;
  },

  /**
   * Recolecta comentarios de CUALQUIER operacion por FORMA, no por nombre.
   *
   * Medido sobre 376 ficheros de trafico capturado: los comentarios llegan
   * por dos operaciones distintas y our `extractCommentsPagination` solo
   * cubria una, y solo si el nombre de operacion era correcto.
   *
   *   CommentsListComponentsPaginationQuery -> 120 comentarios
   *     data.node.comment_rendering_instance_for_feed_location.edges
   *     post_id: data.node.id = base64("feedback:<post_id>")
   *
   *   CometSinglePostDialogContentQuery     -> 180 comentarios
   *     data.node_v2.comet_sections.feedback.story.story_ufi_container.story
   *       .feedback_context.feedback_target_with_context.comment_list_renderer
   *       .feedback.comment_rendering_instance_for_feed_location.edges
   *     post_id: data.node_v2.post_id
   *
   * Tras la recursion se hace una pasada generica que localiza nodos de
   * comentario por sus claves (`legacy_fbid` + `body` + `author`), de modo que
   * una ruta nueva de Facebook no vuelva a dejarnos a cero.
   *
   * @param {Array<object>} fragments
   * @returns {Array<{postId: string, postUrl: string, comments: Array<object>}>}
   */
  extractCommentsFromFragments(fragments) {
    const byPost = new Map();
    const add = (postId, postUrl, node) => {
      if (!node || typeof node !== "object") return;
      const c = this._buildCommentDict(node);
      if (!c || !c.id) return;
      const key = String(postId || "");
      if (!key) return;
      if (!byPost.has(key)) {
        byPost.set(key, { postId: key, postUrl: postUrl || "", comments: [], _ids: new Set() });
      }
      const bucket = byPost.get(key);
      if (!bucket._ids.has(c.id)) {
        bucket._ids.add(c.id);
        bucket.comments.push(c);
      }
      if (!bucket.postUrl && postUrl) bucket.postUrl = postUrl;
    };

    for (const fragment of fragments || []) {
      const data = (fragment && fragment.data) || fragment || {};
      if (!data || typeof data !== "object") continue;

      // --- A) CommentsListComponentsPaginationQuery ---
      const node = data.node;
      if (node && typeof node === "object") {
        const edges = this._safeGet(
          node, "comment_rendering_instance_for_feed_location", "comments", "edges", []
        );
        const pid = this._decodeFeedbackId(node.id);
        if (Array.isArray(edges)) {
          for (const e of edges) if (e && e.node) add(pid, "", e.node);
        }
        // Variante: edges directamente en la instancia de render.
        const edges2 = this._safeGet(
          node, "comment_rendering_instance_for_feed_location", "edges", []
        );
        if (Array.isArray(edges2)) {
          for (const e of edges2) if (e && e.node) add(pid, "", e.node);
        }
        // Variante: anidado en comment_list_renderer.feedback.
        const edges3 = this._safeGet(
          node, "comment_list_renderer", "feedback",
          "comment_rendering_instance_for_feed_location", "comments", "edges", []
        );
        if (Array.isArray(edges3)) {
          for (const e of edges3) if (e && e.node) add(pid, "", e.node);
        }
      }

      // --- B) CometSinglePostDialogContentQuery (node_v2) ---
      const nv = data.node_v2;
      if (nv && typeof nv === "object") {
        const pid = String(nv.post_id || "");
        const url = nv.permalink_url || this._safeGet(nv, "url", _DEF(""));
        const edges = this._safeGet(
          nv, "comet_sections", "feedback", "story",
          "story_ufi_container", "story",
          "feedback_context", "feedback_target_with_context",
          "comment_list_renderer", "feedback",
          "comment_rendering_instance_for_feed_location", "edges", []
        );
        if (Array.isArray(edges)) {
          for (const e of edges) if (e && e.node) add(pid, url, e.node);
        }
      }
    }

    // --- C) Pasada generica: nodos con forma de comentario no vistos ---
    // El id del post se hereda del contenedor mas cercano que lo declare,
    // porque el nodo de comentario solo trae SU id ("comment:...").
    const collect = (obj, depth, inheritedId, inheritedUrl) => {
      if (depth > 24 || !obj || typeof obj !== "object") return;
      if (Array.isArray(obj)) {
        for (const it of obj) collect(it, depth + 1, inheritedId, inheritedUrl);
        return;
      }
      let pid = "";
      let url = "";
      if (typeof obj.post_id === "string" && obj.post_id) {
        pid = obj.post_id;
        url = obj.permalink_url || "";
      } else if (obj.id && typeof obj.id === "string") {
        const dec = this._decodeFeedbackId(obj.id);
        if (dec) pid = dec;
      }
      if (pid) {
        inheritedId = pid;
        inheritedUrl = url || inheritedUrl;
      }

      if (obj.legacy_fbid && obj.body && obj.author && inheritedId) {
        // El propio nodo puede traer la URL del post comentado.
        const own = this._safeGet(obj, "feedback", "url", _DEF(""));
        add(inheritedId, (own || "").split("?")[0] || inheritedUrl, obj);
      }
      for (const k of Object.keys(obj)) {
        collect(obj[k], depth + 1, inheritedId, inheritedUrl);
      }
    };
    for (const fragment of fragments || []) {
      const data = (fragment && fragment.data) || fragment;
      collect(data, 0, "", "");
    }

    const out = [];
    for (const bucket of byPost.values()) {
      delete bucket._ids;
      if (bucket.comments.length) out.push(bucket);
    }
    return out;
  },

  /**
   * Decodifica el id tipo "feedback:<post_id>" (base64) de una respuesta
   * de paginacion de comentarios, devolviendo solo el post_id.
   * @param {*} id
   * @returns {string}
   */
  _decodeFeedbackId(id) {
    if (!id || typeof id !== "string") return "";
    try {
      const raw =
        typeof atob === "function"
          ? atob(id)
          : Buffer.from(id, "base64").toString("utf8");
      const s = String(raw);
      // Solo vale el id del post. El propio comentario trae ids
      // "comment:<post_id>_<comment_id>" que NO son un post_id.
      if (!s.startsWith("feedback:")) return "";
      return s.slice("feedback:".length).trim();
    } catch (_) {
      return "";
    }
  },

  _buildCommentDict(node) {
    if (!node || typeof node !== "object") return null;
    const author = node.author || {};
    const authorId = this._safeGet(author, "id", _DEF(""));

    const reactions = this._safeGet(
      node, "feedback", "top_reactions", "edges", []
    )
      .filter((e) => e && typeof e === "object" && e.node)
      .map((e) => ({
        id: this._safeGet(e, "node", "id"),
        count: e.reaction_count || 0,
      }));

    return {
      id: node.legacy_fbid,
      depth: node.depth || 0,
      text: this._safeGet(node, "body", "text"),
      created_at: this._parseTimestamp(node.created_time),
      author: {
        id: authorId,
        name: author.name || "",
        profile_url:
          author.url || `https://www.facebook.com/profile.php?id=${authorId}`,
        gender: author.gender || "",
        avatar: this._safeGet(author, "profile_picture_depth_0_increased", "uri"),
      },
      replies_count: this._safeGet(node, "feedback", "replies_fields", "total_count", 0),
      reactions,
      reaction_count: this._safeGet(node, "feedback", "reactors", "count_reduced", 0),
    };
  },

  // ------------------------------------------------------------------
  // _extract_attachments_common (replica de reaper)
  // ------------------------------------------------------------------

  /**
   * Extrae adjuntos (fotos, videos, albumes, reels, links).
   *
   * @param {object} story
   * @param {boolean} [includeVideoMetadata=true] - Enriquece videos/reels.
   * @returns {Array<object>}
   */
  _extractAttachmentsCommon(story, includeVideoMetadata = true) {
    const attachments = [];
    const raw = story && typeof story === "object" ? (story.attachments || []) : [];

    for (const att of raw) {
      if (!att || typeof att !== "object") continue;

      let style = att.styles || {};
      const stylesObj = style && typeof style === "object" ? style : {};
      let rendererType = this._safeGet(stylesObj, "__typename", _DEF(""));
      let media = this._safeGet(att, "media");

      // Formato highlight/group: style_type_renderer
      if ((!style || typeof style !== "object") && att.style_type_renderer) {
        const str = att.style_type_renderer || {};
        style =
          typeof str === "object"
            ? { ...str, attachment: str.attachment || {} }
            : { attachment: {} };
        rendererType = style.__typename || "";
        media = this._safeGet(style, "attachment", "media") || this._safeGet(att, "media");
        att.media = media;
        att.styles = style;
      }

      if (rendererType === "StoryAttachmentAlbumStyleRenderer") {
        const album = this._extractAlbumAttachment(style);
        if (album && album.length) attachments.push(...album);
      } else if (
        rendererType === "StoryAttachmentVideoStyleRenderer" ||
        rendererType === "StoryAttachmentUnifiedLightweightVideoStyleRenderer"
      ) {
        // Retorno directo: el video principal reemplaza toda la lista
        return this._extractVideoAttachment(style);
      } else if (rendererType === "StoryAttachmentFBReelsStyleRenderer") {
        const mediaType = media && media.__typename;
        if (mediaType === "GenericAttachmentMedia") return [];
      } else {
        const simple = this._extractSimpleAttachment(att, story, includeVideoMetadata);
        if (simple && simple !== null) attachments.push(simple);
      }
    }

    return attachments;
  },

  _extractAlbumAttachment(style) {
    const nodes = this._safeGet(style, "attachment", "all_subattachments", "nodes", []);
    if (!Array.isArray(nodes)) return [];
    return nodes
      .filter((node) => node && typeof node === "object")
      .map((node) => ({
        type: this._safeGet(node, "media", "__typename", _DEF("Photo")),
        id: this._safeGet(node, "media", "id", _DEF("")),
        url: this._safeGet(node, "media", "image", "uri"),
        caption: this._safeGet(node, "media", "accessibility_caption", _DEF("")),
      }));
  },

  _extractVideoAttachment(style) {
    const media = this._safeGet(style, "attachment", "media") || {};
    const captions = this._processCaptionsLocales(
      media.video_available_captions_locales || []
    );
    return [
      {
        type: media.__typename,
        id: media.id || "",
        url: this._videoPlaybackUrl(media),
        permalink_url: this._videoPermalink(media),
        caption: captions,
        thumbnail_url: this._videoThumbnail(media),
        playable_duration_in_ms: media.playable_duration_in_ms,
        width: media.width,
        height: media.height,
      },
    ];
  },

  _videoPlaybackUrl(media) {
    if (!media || typeof media !== "object") return null;
    const legacy = this._safeGet(media, "videoDeliveryLegacyFields", "browser_native_sd_url");
    if (legacy) return String(legacy);
    const progressive = this._safeGet(
      media,
      "videoDeliveryResponseFragment",
      "videoDeliveryResponseResult",
      "progressive_urls",
      [],
    );
    // Se recorren TODAS las entradas y se prefiere HD: en el trafico real la
    // lista llega ordenada [SD, HD], asi que devolver la primera entregaba
    // siempre la version de baja calidad.
    let fallback = null;
    for (const entry of progressive || []) {
      if (!entry || typeof entry !== "object") continue;
      const pu = entry.progressive_url;
      if (typeof pu !== "string" || !/^https?:\/\//i.test(pu)) continue;
      const q =
        entry.quality ?? this._safeGet(entry, "metadata", "quality", null);
      if (String(q).toUpperCase() === "HD") return String(pu);
      if (!fallback) fallback = String(pu);
    }
    return fallback;
  },

  _videoPermalink(media) {
    if (!media || typeof media !== "object") return null;
    const permalink = media.url || media.permalink_url;
    return permalink ? String(permalink) : null;
  },

  // Resuelve el thumbnail de un video: thumbnailImage.uri (canonico reaper)
  // o, si el media no lo trae, preferred_thumbnail.image.uri y
  // first_frame_thumbnail (estructura actual del unified lightweight
  // renderer, verificado contra trafico real).
  _videoThumbnail(media) {
    if (!media || typeof media !== "object") return "";
    const canonical = this._safeGet(media, "thumbnailImage", "uri", _DEF(""));
    if (canonical) return canonical;
    const preferred = this._safeGet(media, "preferred_thumbnail", "image", "uri", _DEF(""));
    if (preferred) return preferred;
    const firstFrame = media.first_frame_thumbnail;
    return firstFrame && typeof firstFrame === "string" ? firstFrame : "";
  },

  _processCaptionsLocales(captionsLocales) {
    const captions = [];
    for (const item of captionsLocales || []) {
      if (!item || typeof item !== "object") continue;
      const locale = String(item.locale || "");
      const language =
        item.localized_language || item.localized_unambiguous_language || "";
      if (
        locale.startsWith("en_") ||
        locale.startsWith("es_") ||
        language === "English" ||
        language === "Español"
      ) {
        captions.push({
          locale,
          language,
          captions_url: item.captions_url || "",
        });
      }
    }
    return captions;
  },

  // ------------------------------------------------------------------
  // CAPTIONS: descarga del .srt + conversion a bloques (replica de
  // reaper get_text_from_url + srt_to_dict). Se aplica sobre el post
  // ya normalizado, sustituyendo cada captions_url por su contenido.
  // ------------------------------------------------------------------

  /** @type {Map<string, string|null>} Cache de descargas por URL */
  _captionsCache: new Map(),

  /**
   * Descarga el texto de una URL (replica de reaper get_text_from_url).
   * Usa headers realistas y timeout; devuelve null si falla.
   * @param {string} url
   * @returns {Promise<string|null>}
   */
  async _fetchText(url) {
    if (this._captionsCache.has(url)) return this._captionsCache.get(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const resp = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
      });
      if (!resp.ok) {
        this._captionsCache.set(url, null);
        return null;
      }
      const text = await resp.text();
      this._captionsCache.set(url, text);
      return text;
    } catch (_) {
      this._captionsCache.set(url, null);
      return null;
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Convierte el contenido de un archivo SRT en una lista de bloques
   * indexados por tiempo (replica fiel de reaper utils/media.srt_to_dict).
   * @param {string} content
   * @returns {Array<{time: string, text: string}>}
   */
  _srtToDict(content) {
    const result = [];
    if (!content || typeof content !== "string" || !content.trim()) return result;

    const blocks = content.trim().split(/\n\s*\n/);
    const timePattern =
      /^(\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3})$/;

    for (const block of blocks) {
      const lines = block.trim().split("\n");
      if (lines.length < 2) continue;

      const indexOffset = /^\d+$/.test(lines[0].trim()) ? 1 : 0;
      if (indexOffset >= lines.length) continue;

      const timeLine = lines[indexOffset].trim();
      const match = timePattern.exec(timeLine);
      if (!match) continue;

      const text = lines
        .slice(indexOffset + 1)
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .join("\n");

      if (text) result.push({ time: match[1], text });
    }
    return result;
  },

  /**
   * Enriquece los captions de un post ya normalizado: descarga cada
   * captions_url, convierte el SRT a bloques {time, text} y sustituye
   * la URL. Recorre attachments y nested posts (original_post/shared).
   * Mutante e idempotente. Errores de red se ignoran (queda la URL).
   * @param {object} post
   * @returns {Promise<void>}
   */
  async enrichCaptions(post) {
    const seen = new Set();
    const stack = [post];
    while (stack.length > 0) {
      const obj = stack.pop();
      if (!obj || typeof obj !== "object") continue;
      if (seen.has(obj)) continue;
      seen.add(obj);

      if (Array.isArray(obj.caption)) {
        for (const item of obj.caption) {
          if (!item || typeof item !== "object") continue;
          const url = item.captions_url;
          // Replica de reaper: get_text_from_url fallida o vacia ->
          // srt_to_dict(None) -> []. captions_url SIEMPRE termina como
          // array (posiblemente vacio), nunca como string.
          if (typeof url !== "string" || !url) {
            item.captions_url = [];
            continue;
          }
          const text = await this._fetchText(url);
          item.captions_url = text !== null ? this._srtToDict(text) : [];
        }
      }

      for (const value of Object.values(obj)) {
        if (value && typeof value === "object") stack.push(value);
      }
    }
  },

  _extractSimpleAttachment(att, story, includeVideoMetadata) {
    const media = this._safeGet(att, "media");
    if (!media || typeof media !== "object") return null;

    const mediaTypename = media.__typename || "";
    const isVideo = mediaTypename === "Video" || media.is_playable;

    if (isVideo) {
      return this._extractVideoOrReelSimple(att, story, media, includeVideoMetadata);
    }

    // Foto
    const photoMedia = this._safeGet(att, "styles", "attachment", "media") || {};
    return {
      type: mediaTypename || "Photo",
      id: media.id || "",
      url:
        this._safeGet(photoMedia, "photo_image", "uri", _DEF("")) ||
        this._safeGet(photoMedia, "image", "uri", _DEF("")),
      caption: photoMedia.accessibility_caption || "",
    };
  },

  _extractVideoOrReelSimple(att, story, media, includeVideoMetadata) {
    // El media de primer nivel suele ser una referencia: resolver el completo.
    const hasData = Boolean(media.url || media.width);
    const fullMedia = hasData
      ? media
      : this._safeGet(att, "styles", "attachment", "media") || media;

    const sfcRaw = story && story.short_form_video_context;
    const sfc = sfcRaw && typeof sfcRaw === "object" ? sfcRaw : {};

    let isReelContext = Boolean(
      media.playback_duration_in_ms || media.is_short_video || Object.keys(sfc).length
    );
    const permalink = this._videoPermalink(fullMedia);
    if (!isReelContext && permalink && permalink.includes("/reel/")) {
      isReelContext = true;
    }
    const contentType = isReelContext ? "reel" : "video";

    const url =
      this._safeGet(
        sfc, "playback_video", "videoDeliveryLegacyFields", "browser_native_sd_url"
      ) ||
      this._videoPlaybackUrl(fullMedia);

    const captions = this._processCaptionsLocales(
      this._safeGet(sfc, "playback_video", "video_available_captions_locales", []) ||
        fullMedia.video_available_captions_locales ||
        []
    );

    const result = {
      type: contentType,
      id: media.id || "",
      url,
      permalink_url: permalink,
      caption: captions,
    };

    if (includeVideoMetadata) {
      const videoNode = this._safeGet(sfc, "video") || {};
      const reshareCtx = this._safeGet(sfc, "fb_shorts_reshare_context") || {};
      const isReshare = reshareCtx.is_reshare || false;
      let reshareCreator = {};
      if (isReshare) {
        const rawCreator = this._safeGet(reshareCtx, "reshare_creator") || {};
        reshareCreator = {
          id: rawCreator.id,
          name: rawCreator.name,
          is_verified: rawCreator.is_verified,
          url: rawCreator.url,
        };
      }
      result.duration_ms =
        videoNode.playable_duration_in_ms || fullMedia.playable_duration_in_ms;
      result.width =
        this._safeGet(sfc, "playback_video", "width") || fullMedia.width;
      result.height =
        this._safeGet(sfc, "playback_video", "height") || fullMedia.height;
      result.thumbnail_url =
        this._safeGet(sfc, "playback_video", "thumbnailImage", "uri") ||
        this._videoThumbnail(fullMedia) ||
        "";
      result.reshare_creator = reshareCreator;
    }

    return result;
  },

  // ------------------------------------------------------------------
  // _extract_group_common (replica de reaper)
  // ------------------------------------------------------------------

  _extractGroupCommon(story, innerCs, contStory) {
    // Fuente 1: campo `to` del story
    const to = this._safeGet(story, "to");
    if (to && typeof to === "object" && to.__typename === "Group") {
      const avatar = this._safeGet(
        story,
        "comet_sections", "context_layout", "story",
        "comet_sections", "actor_photo", "story",
        "to", "profile_picture", "uri", "",
      );
      return {
        id: this._safeGet(to, "id", _DEF("unknown")),
        name: this._safeGet(to, "name", _DEF("Unknown Group")),
        url: this._safeGet(to, "url", _DEF("")),
        avatar,
      };
    }

    // Fuente 2: inner_cs.title.story.to (SearchParser)
    if (innerCs && typeof innerCs === "object") {
      const titleTo = this._safeGet(innerCs, "title", "story", "to") || {};
      if (titleTo && typeof titleTo === "object" && titleTo.__typename === "Group") {
        return { id: titleTo.id || "", name: titleTo.name || null, url: titleTo.url || null, avatar: "" };
      }
    }

    // Fuente 3: feedback.associated_group
    const associated = this._safeGet(story, "feedback", "associated_group") || {};
    if (associated && associated.id) {
      return { id: associated.id || "", name: associated.name || null, url: associated.url || null, avatar: "" };
    }

    // Fuente 4: media.creation_story.target_group (SearchParser)
    if (contStory && typeof contStory === "object") {
      for (const att of contStory.attachments || []) {
        if (!att || typeof att !== "object") continue;
        const targetGroup = this._safeGet(
          att, "styles", "attachment", "media", "creation_story", "target_group"
        ) || {};
        if (targetGroup && targetGroup.id) {
          return { id: targetGroup.id || "", name: null, url: null, avatar: "" };
        }
      }
    }

    return null;
  },

  // ------------------------------------------------------------------
  // _parse_ranges (hashtags + mentions, replica de reaper)
  // ------------------------------------------------------------------

  _parseRanges(ranges) {
    const hashtags = [];
    const mentions = [];

    for (const rangeItem of ranges || []) {
      if (!rangeItem || typeof rangeItem !== "object") continue;
      const entity = rangeItem.entity || {};
      const typename = entity.__typename || "";

      if (typename === "Hashtag") {
        const rawUrl = entity.url || "";
        // El corte por "?" va ANTES de quitar la barra final, para no dejar
        // "cuba/" dentro del tag (mismo orden que reaper._parse_ranges).
        const tag = rawUrl
          ? String(rawUrl).split("hashtag/").slice(-1)[0].split("?")[0].replace(/\/$/, "")
          : "";
        hashtags.push({
          tag,
          id: entity.id || "",
          url: rawUrl,
          mobile_url: entity.mobileUrl || "",
        });
      } else if (typename === "Profile" || typename === "User" || typename === "Page") {
        mentions.push({
          id: entity.id || "",
          url: entity.url || "",
        });
      }
    }

    return { hashtags, mentions };
  },

  // ------------------------------------------------------------------
  // ORIGINAL POST (shares / reposts) — replica de reaper
  // ------------------------------------------------------------------

  _extractOriginalPostCommon(story) {
    const sharedReel = this._extractSharedReel(story);
    if (sharedReel && sharedReel !== null) return sharedReel;
    return this._extractSharedPost(story);
  },

  _extractSharedReel(story) {
    try {
      const attachments = story.attachments || [];
      const firstAtt = attachments && attachments.length ? attachments[0] : {};
      if (!firstAtt || typeof firstAtt !== "object") return null;

      const styleInfos = this._safeGet(firstAtt, "styles", "attachment", "style_infos");
      if (!styleInfos) return null;
      const styleInfoList = Array.isArray(styleInfos) ? styleInfos : [];

      for (const styleInfo of styleInfoList) {
        if (!styleInfo || typeof styleInfo !== "object") continue;
        const original = styleInfo.fb_shorts_story;
        if (!original || typeof original !== "object") continue;

        const owner = this._safeGet(original, "short_form_video_context", "video_owner");
        const video = this._safeGet(original, "short_form_video_context", "playback_video");

        const captions = this._processCaptionsLocales(
          this._safeGet(video, "video_available_captions_locales", [])
        );

        let attachment = [];
        if (video && typeof video === "object") {
          attachment = [
            {
              type: "video",
              id: this._safeGet(video, "id", _DEF("")),
              url: this._safeGet(video, "videoDeliveryLegacyFields", "browser_native_sd_url"),
              thumbnail_url: this._videoThumbnail(video),
              caption: captions,
              duration_ms: video.length_in_second
                ? parseInt(video.length_in_second, 10) * 1000
                : undefined,
              width: video.width,
              height: video.height,
            },
          ];
        }

        const ownerId =
owner && typeof owner === "object" ? this._safeGet(owner, "id", _DEF("")) : "";

        return {
          id: this._safeGet(original, "post_id"),
          permalink_url: this._safeGet(original, "short_form_video_context", "shareable_url"),
          posted_at: this._parseTimestamp(this._safeGet(original, "creation_time")),
          text: this._safeGet(original, "message", "text"),
          author: {
            id: ownerId,
            name:
              owner && typeof owner === "object"
                ? this._safeGet(owner, "name", _DEF(""))
                : "",
            url:
              (owner && typeof owner === "object" ? owner.url : null) ||
              `https://www.facebook.com/profile.php?id=${ownerId}`,
            avatar:
              owner && typeof owner === "object"
                ? this._safeGet(owner, "displayPicture", "uri")
                : "",
            is_verified:
              owner && typeof owner === "object"
                ? this._safeGet(owner, "is_verified", false)
                : false,
          },
          attachments: attachment,
        };
      }
    } catch (err) { /* debug */ }
    return null;
  },

  _extractSharedPost(story) {
    try {
      const original = story.attached_story;
      if (!original || typeof original !== "object") return null;

      const owner = this._safeGet(original, "feedback", "owning_profile");
      const actors = this._safeGet(
        original,
        "comet_sections", "context_layout", "story",
        "comet_sections", "actor_photo", "story", "actors", [],
      );
      const avatar =
        Array.isArray(actors) && actors.length > 0
          ? this._safeGet(actors[0], "profile_picture", "uri")
          : "";

      const ownerId = owner && typeof owner === "object" ? this._safeGet(owner, "id", _DEF("")) : "";
      const author =
        owner && typeof owner === "object"
          ? {
              id: ownerId,
              name: this._safeGet(owner, "name", _DEF("")),
              url:
                owner.url || `https://www.facebook.com/profile.php?id=${ownerId}`,
              avatar,
              is_verified: false,
            }
          : {};

      const storyAtt = this._safeGet(
        story,
        "comet_sections", "content", "story",
        "comet_sections", "attached_story", "story",
        "attached_story", "comet_sections",
        "attached_story_layout", "story",
      );

      let text = "";
      let attachments = [];
      let postedAt = null;

      if (storyAtt && typeof storyAtt === "object") {
        text = this._safeGet(storyAtt, "message", "text", _DEF(""));

        if (!storyAtt.is_text_only_story) {
          for (const att of storyAtt.attachments || []) {
            if (!att || typeof att !== "object") continue;
            const media = this._safeGet(att, "styles", "attachment", "media");
            if (!media || typeof media !== "object") continue;

            let url = null;
            let caption = "";
            if (media.__typename === "Video") {
              url = this._safeGet(media, "videoDeliveryLegacyFields", "browser_native_sd_url");
              caption = this._processCaptionsLocales(media.video_available_captions_locales || []);
            } else {
              url = this._safeGet(media, "photo_image", "uri");
              caption = media.accessibility_caption || "";
            }
            attachments.push({
              type: media.__typename,
              id: media.id || "",
              thumbnail_url: this._videoThumbnail(media),
              url,
              caption,
            });
          }

          // Fallback album (StoryAttachmentAlbumStyleRenderer)
          if (!attachments.length) {
            attachments = this._extractAttachmentsCommon(storyAtt);
          }
        }

        for (const meta of this._safeGet(storyAtt, "comet_sections", "metadata", [])) {
          if (!meta || typeof meta !== "object") continue;
          const ts = this._safeGet(meta, "story", "creation_time");
          if (ts) {
            postedAt = this._parseTimestamp(ts);
            break;
          }
        }
      }

      const permalinkUrl = original.permalink_url || "";
      // Sin `story_att` no hay post compartido que describir. Reaper devuelve
      // None en este caso (facebook_parser.py:1002); devolver aqui un objeto
      // vacio producia un `original_post` fantasma con author:{} y text:"".
      if (!storyAtt || typeof storyAtt !== "object") return null;
      const result = {
        id: permalinkUrl
          ? String(permalinkUrl).split("/").filter(Boolean).slice(-1)[0] || ""
          : "",
        permalink_url: permalinkUrl,
        posted_at: postedAt,
        text,
        author,
        attachments,
      };

      // Ultima guarda: un original_post sin texto, sin adjuntos y sin autor
      // identificable no es informacion, es ruido.
      const a = result.author || {};
      const hasAuthor = Boolean(a.id || a.name);
      const hasPayload = Boolean(result.text) || (result.attachments || []).length > 0;
      if (!hasAuthor && !hasPayload) return null;

      return result;
    } catch (err) { /* debug */ }
    return null;
  },

  _extractOriginalPostFallback(story) {
    try {
      if (!story || typeof story !== "object") return null;
      const topAttached = story.attached_story || {};
      const contentAttached =
        this._safeGet(story, "comet_sections", "content", "story", "attached_story") || {};

      if (
        (!topAttached || typeof topAttached !== "object") &&
        (!contentAttached || typeof contentAttached !== "object")
      ) {
        return null;
      }

      const deepAttached =
        this._safeGet(contentAttached, "comet_sections", "content", "story") || {};
      const source =
        deepAttached && Object.keys(deepAttached).length ? deepAttached : contentAttached;

      const text =
        this._safeGet(deepAttached, "comet_sections", "message", "story", "message", "text", _DEF("")) ||
        this._safeGet(deepAttached, "comet_sections", "message_container", "story", "message", "text", _DEF("")) ||
        this._safeGet(deepAttached, "message", "text", _DEF("")) ||
        this._safeGet(contentAttached, "comet_sections", "message", "story", "message", "text", _DEF("")) ||
        this._safeGet(contentAttached, "comet_sections", "message_container", "story", "message", "text", _DEF("")) ||
        this._safeGet(contentAttached, "message", "text", _DEF("")) ||
        "";

      const takeActorFromLayout = (root) => {
        if (!root || typeof root !== "object") return {};
        const arr = this._safeGet(
          root,
          "comet_sections", "context_layout", "story",
          "comet_sections", "actor_photo", "story", "actors",
        );
        return arr && Array.isArray(arr) && arr.length ? arr[0] : {};
      };

      const actorFromTop = takeActorFromLayout(topAttached);
      const actorFromContentArr = source.actors || contentAttached.actors || [];
      const actorFromContent =
        Array.isArray(actorFromContentArr) && actorFromContentArr.length
          ? actorFromContentArr[0]
          : {};
      const actorFromCtx = takeActorFromLayout(contentAttached);

      let actor = actorFromTop && Object.keys(actorFromTop).length ? actorFromTop : actorFromContent;
      if (!actor.name) {
        actor =
          actorFromCtx && Object.keys(actorFromCtx).length ? actorFromCtx : actorFromContent;
      }
      if (!actor || typeof actor !== "object") actor = {};

      const author = {
        id: actor.id,
        name: actor.name || actor.__typename,
        url: this._authorUrl(
          actor.url || actor.profile_url
            ? { url: actor.url || actor.profile_url }
            : actor,
          actor.id
        ),
        avatar: this._authorAvatar(actor),
        is_verified: actor.is_verified || false,
        work_info: this._safeGet(actor, "work_info", _DEF("")),
      };

      let creationTime = null;
      const metadataList = this._safeGet(
        topAttached,
        "comet_sections", "context_layout", "story",
        "comet_sections", "metadata", [],
      );
      for (const metaItem of metadataList || []) {
        creationTime = this._safeGet(metaItem, "story", "creation_time");
        if (creationTime) break;
      }

      const postId =
        this._safeGet(deepAttached, "post_id") ||
        this._safeGet(contentAttached, "post_id") ||
        this._safeGet(topAttached, "id") ||
        "";

      const metaFirst = this._safeGet(
        topAttached,
        "comet_sections", "context_layout", "story",
        "comet_sections", "metadata", [{}],
      );
      const metaFirstObj = Array.isArray(metaFirst) ? metaFirst[0] : metaFirst;

      const permalinkUrl =
        this._safeGet(deepAttached, "url") ||
        this._safeGet(topAttached, "permalink_url") ||
        (typeof topAttached.url === "string" ? topAttached.url : "") ||
        this._safeGet(metaFirstObj, "story", "url") ||
        "";

      const originalAttachments =
        this._extractAttachmentsCommon(deepAttached) ||
        this._extractAttachmentsCommon(contentAttached) ||
        (topAttached && typeof topAttached === "object"
          ? this._extractAttachmentsFallback(topAttached)
          : []);

      return {
        id: postId,
        text,
        permalink_url: permalinkUrl,
        posted_at: this._parseTimestamp(creationTime),
        author,
        attachments: originalAttachments,
      };
    } catch (err) { /* debug */ }
    return null;
  },

  // ------------------------------------------------------------------
  // ATTACHMENTS FALLBACK (DFS sobre nodos StoryAttachment) — reaper
  // ------------------------------------------------------------------

  _extractAttachmentsFallback(searchRoot) {
    const rawNodes = this._findAllNodes(
      searchRoot,
      (n) =>
        n &&
        typeof n === "object" &&
        n.__typename === "StoryAttachment" &&
        "target" in n &&
        "styles" in n,
    );

    if (!rawNodes || rawNodes.length === 0) return [];

    const attachments = [];
    const seenDedup = new Set();

    for (const node of rawNodes) {
      const dedupKey = node.deduplication_key;
      if (dedupKey) {
        if (seenDedup.has(dedupKey)) continue;
        seenDedup.add(dedupKey);
      }

      const styleList = node.style_list || [];
      const primaryStyle = styleList.length ? styleList[0] : "unknown";
      const styles = node.styles || {};
      const attachmentData = styles.attachment || {};
      const media = attachmentData.media || {};

      const built = this._buildAttachmentFromMedia(
        media,
        styles.__typename || "",
        primaryStyle,
        attachmentData,
      );

      const subNodes = this._safeGet(node, "all_subattachments", "nodes", []);
      if (subNodes && Array.isArray(subNodes) && subNodes.length) {
        built.type = "album";
        built.items = subNodes
          .filter(
            (sub) => sub && typeof sub === "object" && sub.media && typeof sub.media === "object"
          )
          .map((sub) =>
            this._buildAttachmentFromMedia(sub.media, "", "photo", {})
          );
      }

      attachments.push(built);
    }

    return attachments;
  },

  _buildAttachmentFromMedia(media, styleTypename, primaryStyle, attachmentData) {
    if (!media || typeof media !== "object") media = {};
    const mediaTypename = media.__typename || "";

    const isPhoto =
      String(styleTypename).includes("Photo") ||
      String(mediaTypename).includes("Photo") ||
      primaryStyle === "photo";
    const isVideo =
      String(styleTypename).includes("Video") ||
      String(mediaTypename).includes("Video") ||
      primaryStyle === "video";
    const isLink = String(styleTypename).includes("Link") || primaryStyle === "link";

    if (isPhoto) {
      const photoImage = media.photo_image || {};
      return {
        type: mediaTypename || "Photo",
        id: media.id || null,
        url: photoImage.uri || null,
        caption: media.accessibility_caption || "",
      };
    }

    if (isVideo) {
      return {
        type: mediaTypename || "Video",
        id: media.id || null,
        url: this._safeGet(media, "videoDeliveryLegacyFields", "browser_native_sd_url", _DEF("")),
        thumbnail_url: this._videoThumbnail(media),
        caption: this._processCaptionsLocales(media.video_available_captions_locales || []),
      };
    }

    if (isLink) {
      return {
        type: "link",
        url: this._safeGet(attachmentData, "url"),
        title: this._safeGet(attachmentData, "title", "text"),
        description: this._safeGet(attachmentData, "description", "text"),
        caption: media.accessibility_caption || "",
      };
    }

    return {
      type: primaryStyle || "unknown",
      id: media.id || null,
      url: media.url || null,
      caption: "",
    };
  },

  // ------------------------------------------------------------------
  // NORMALIZACION DE HIGHLIGHT STORIES (replica de reaper)
  // ------------------------------------------------------------------

  _normalizeHighlightStory(story) {
    const normalized = { ...story };
    const cs = story.comet_sections || {};
    const contentStory = (cs.content || {}).story || {};

    // post_id
    const postId = contentStory.post_id || story.post_id;
    if (postId) normalized.post_id = postId;

    const tsUrl =
      this._safeGet(cs, "timestamp", "story", "url") ||
      contentStory.url ||
      story.url ||
      "";

    // permalink_url
    normalized.permalink_url =
      story.permalink_url || contentStory.url || "";

    // Mensaje real: content.story.comet_sections.message/message_container
    const inner = contentStory.comet_sections || {};
    let realMsg =
      this._safeGet(inner, "message", "story", "message") ||
      this._safeGet(inner, "message_container", "story", "message") ||
      contentStory.message ||
      {};
    realMsg = realMsg && typeof realMsg === "object" ? realMsg : {};

    // Fallback: highlights compartidos anidan en attached_story
    if (!realMsg.text) {
      const deepAttached = this._safeGet(
        contentStory, "attached_story", "comet_sections", "content", "story", "comet_sections"
      ) || {};
      realMsg =
        this._safeGet(deepAttached, "message", "story", "message") ||
        this._safeGet(deepAttached, "message_container", "story", "message") ||
        {};
      realMsg = realMsg && typeof realMsg === "object" ? realMsg : {};
    }
    if (contentStory) contentStory.message = realMsg;

    if (contentStory.attachments) {
      normalized.attachments = contentStory.attachments;
    }

    // Timestamp desde context_layout metadata
    let creationTime = null;
    const layouts = (cs.context_layout || {}).story || {};
    const tsNodes = this._findAllNodes(
      layouts,
      (n) => n && typeof n === "object" && n.__typename === "CometFeedStoryMinimizedTimestampStrategy"
    );
    if (tsNodes.length > 0) {
      creationTime = this._safeGet(tsNodes[0], "story", "creation_time");
    }

    normalized.comet_sections = normalized.comet_sections || {};
    normalized.comet_sections.timestamp = normalized.comet_sections.timestamp || {};
    normalized.comet_sections.timestamp.story = {
      ...((normalized.comet_sections.timestamp || {}).story || {}),
      creation_time: creationTime,
      url: tsUrl,
    };

    return normalized;
  },

  // ------------------------------------------------------------------
  // HELPERS
  // ------------------------------------------------------------------

  /**
   * Safe get con default (replica de reaper._safe_get, que usa `default=`).
   *
   * En JS no hay keyword args, asi que el default se marca con _DEF().
   * Tambien acepta como fallback el ultimo argumento si NO es string
   * (numeros, arrays u objetos, ej. _, []) para mantener compatibilidad.
   */
  _safeGet(obj, ...keys) {
    let fallback = null;
    if (keys.length > 0) {
      const last = keys[keys.length - 1];
      if (last && typeof last === "object" && Object.prototype.hasOwnProperty.call(last, "__default")) {
        fallback = last.__default;
        keys.pop();
      } else if (typeof last !== "string") {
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

  /**
   * Formatea una fecha en la zona horaria de La Habana (America/Havana).
   * El reaper de referencia usaba datetime.fromtimestamp() / datetime.now()
   * en una maquina local cubana: emitia hora local Havana naive
   * (YYYY-MM-DDTHH:MM:SS, sin offset). Replicamos eso exactamente,
   * independiente de la zona del navegador del usuario.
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
   * Convertir timestamp unix (segundos) a ISO string en zona Havana
   * (replica de reaper corriendo en hora local cubana).
   * Acepta None de forma segura.
   */
  _parseTimestamp(ts) {
    if (ts === null || ts === undefined || ts === "") return null;
    const n = Number(ts);
    if (Number.isNaN(n)) return String(ts);
    return this._formatHavana(new Date(n * 1000));
  },

  /**
   * DFS para encontrar todos los nodos que cumplen una condicion.
   */
  _findAllNodes(data, condition, depth = 0) {
    if (depth > 30) return [];
    if (!data || typeof data !== "object") return [];

    const results = [];

    if (Array.isArray(data)) {
      for (const item of data) {
        results.push(...this._findAllNodes(item, condition, depth + 1));
      }
      return results;
    }

    if (condition(data)) results.push(data);

    for (const value of Object.values(data)) {
      results.push(...this._findAllNodes(value, condition, depth + 1));
    }

    return results;
  },

  /**
   * Indica si un nodo del DOM/SSR es un Reel.
   *
   * El visor de Reels sirve el nodo `creation_story` SIN `post_id` y SIN
   * `comet_sections`, asi que la condicion de feed ("Story + post_id +
   * comet_sections") no lo reconnaia y se descartaba. Aqui se busca por
   * FIRMA: un adjunto cuyo media es un Video.
   *
   * @param {object} node
   * @returns {boolean}
   */
  _isReelStory(node) {
    if (!node || typeof node !== "object") return false;
    const target =
      node.creation_story && typeof node.creation_story === "object"
        ? node.creation_story
        : node;

    // Un post de feed nunca es reel, aunque tenga video adjunto.
    if (target.post_id && "comet_sections" in target) return false;

    if (target.short_form_video_context || target.fb_reel_react_button) {
      return true;
    }

    const ctr = this._safeGet(target, "content_type_renderer", null);
    if (
      ctr &&
      typeof ctr === "object" &&
      /reel/i.test(String(this._safeGet(ctr, "__typename", _DEF(""))))
    ) {
      return true;
    }

    const raw = this._safeGet(target, "attachments", null);
    const list = Array.isArray(raw)
      ? raw
      : this._safeGet(raw, "edges", null) || null;
    if (!Array.isArray(list)) return false;
    for (const att of list) {
      if (!att || typeof att !== "object") continue;
      const media =
        this._safeGet(att, "media", null) ||
        this._safeGet(att, "styles", "attachment", "media", null);
      if (!media || typeof media !== "object") continue;
      if (
        media.__typename === "Video" ||
        media.videoDeliveryResponseFragment ||
        media.videoDeliveryLegacyFields
      ) {
        return true;
      }
    }
    return false;
  },

  /**
 * Decodifica base64 a texto sin depender de `atob`.
 *
 * El content script corre en el navegador (donde `atob` existe), pero el
 * extractor tambien se ejecuta en el service worker, en pruebas y en el
 * laboratorio, y ahi `atob` puede no estar. Implementacion propia para que
 * el camino del visor de Reels funcione en todos los entornos.
 *
 * @param {string} input
 * @returns {string}
 */
_base64Decode(input) {
    const s = String(input || "").replace(/-/g, "+").replace(/_/g, "/");
    if (typeof atob === "function") {
      try {
        return atob(s);
      } catch (_) {
        /* sigue con la implementacion manual */
      }
    }
    const chars =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
    let out = "";
    let i = 0;
    while (i < s.length) {
      const enc1 = chars.indexOf(s.charAt(i++));
      const enc2 = chars.indexOf(s.charAt(i++));
      const enc3 = chars.indexOf(s.charAt(i++));
      const enc4 = chars.indexOf(s.charAt(i++));
      if (enc1 < 0 || enc2 < 0) return out;
      out += String.fromCharCode((enc1 << 2) | (enc2 >> 4));
      if (enc3 !== 64 && enc3 >= 0) {
        out += String.fromCharCode(((enc2 & 15) << 4) | (enc3 >> 2));
      }
      if (enc4 !== 64 && enc4 >= 0) {
        out += String.fromCharCode(((enc3 & 3) << 6) | enc4);
      }
    }
    return out;
  },

  /**
 * * Descifra el id del visor para obtener el actor dueno del reel.
 *
 * En el HTML real de facebook.com/reel/<id>, `creation_story.id` es un base64
 * con forma `S:_I<actorId>:VK:<videoId>`. Ejemplo medido:
 *   UzpfSTEwMDA0NDIzMjk3OTQ3OTpWSzo5ODEwMDAzNDgyODM5MzM=
 *   -> "S:_I100044232979479:VK:981000348283933"
 * El segmento `_I100044232979479` es el id del actor dueno, que NO aparece
 * en ningun `actors[]` del visor.
 *
 * @param {object} node - Nodo creation_story del visor.
 * @returns {string|null} Id del actor, o null.
 */
_reelOwnerActorId(node) {
    const raw =
      this._safeGet(node, "id", null) ||
      this._safeGet(node, "creation_story", "id", null);
    if (typeof raw !== "string" || !raw) return null;
    let decoded = raw;
    if (!/^\d+$/.test(raw)) {
      decoded = this._base64Decode(raw);
    }
    // Solo se acepta el segmento `_I<actorId>`. Una regex suelta de "cualquier
    // numero largo" producia profile.php?id=<post_id> en posts de feed, que
    // no es el autor.
    const m = String(decoded).match(/_I(\d{6,})/);
    return m ? m[1] : null;
  },

  /**
   * Rellena el autor de un reel del visor con el indice de actores de la
   * pagina. Sin esto el autor sale como "Unknown" porque el visor no incluye
   * los `actors` del reel.
   *
   * @param {object} post  - Post normalizado (se modifica).
   * @param {object} node  - Nodo creation_story.
   * @param {object|null} index - Mapa actorId -> {name,url,avatar}.
   */
_fillReelAuthorFromIndex(post, node, index) {
    const actorId = this._reelOwnerActorId(node);
    if (!actorId) return;
    const hit = index && index[actorId] ? index[actorId] : null;
    const author = post.author || {};
    const actual = author.name && author.name !== "Unknown";
    if (!actual && hit && hit.name) author.name = hit.name;
    if (!author.url) {
      author.url = (hit && hit.url) || `https://www.facebook.com/profile.php?id=${actorId}`;
    }
    if (!author.avatar && hit && hit.avatar) author.avatar = hit.avatar;
    post.author = author;
  },

  _findPostIdInStory(story) {
    if (story.post_id) return String(story.post_id);

    // Reels: el post_id vive en el nodo creation_story, no en la raiz.
    const creation = story.creation_story;
    if (creation && typeof creation === "object" && creation.post_id) {
      return String(creation.post_id);
    }
    // Reels: tambien puede venir solo en short_form_video_context.
    const sfcId = this._safeGet(
      story, "short_form_video_context", "video", "id", _DEF(null)
    );
    if (sfcId) return String(sfcId);

    // Reels del VISOR (HTML de facebook.com/reel/<id>): el nodo no trae
    // post_id ni short_form_video_context. El identificador util es el id
    // del video, que cuelga de attachments[0].media.id.
    if (this._isReelStory(story)) {
      const target =
        story.creation_story && typeof story.creation_story === "object"
          ? story.creation_story
          : story;
      const mediaId = this._reelVideoId(target);
      if (mediaId) return String(mediaId);
    }

    const cs = story.comet_sections || {};
    const tsUrl = this._safeGet(cs, "timestamp", "story", "url") || "";
    const m = String(tsUrl).match(/\/posts\/(\d+)/);
    if (m) return m[1];
    return this._safeGet(cs, "content", "story", "post_id");
  },

  _detectSurface(operation) {
    const op = (operation || "").toLowerCase();
    // Reels/Shorts/videos: operaciones propias de ese player, para que las
    // estadisticas no las sumen dentro de "feed".
    if (
      op.includes("reel") ||
      op.includes("shorts") ||
      op.includes("short_form_video") ||
      op.includes("unifiedvideo") ||
      op.includes("watch") ||
      op.includes("videoplayer")
    ) {
      return "fb Reels";
    }
    if (op.includes("search") || op.includes("serp")) return "search";
    if (op.includes("group")) return "group";
    if (op.includes("profile") || op.includes("user")) return "profile";
    if (op.includes("page")) return "page";
    if (op.includes("newsfeed") || op.includes("news_feed") || op.includes("feed"))
      return "timeline";
    return "feed";
  },

  // ------------------------------------------------------------------
  // ADD POST + ENVELOPE
  // ------------------------------------------------------------------

  _addPost(story, surface, operation, posts, seenIds) {
    const postId = this._findPostIdInStory(story);
    if (!postId || seenIds.has(postId)) return;
    seenIds.add(postId);

    const post = this._normalizeStory(story);
    post.id = String(postId);
    post.surface = surface;
    post.graphql_operation = operation;
    posts.push(post);
  },

  // ------------------------------------------------------------------
  // EXTRACCION DESDE HTML RENDERIZADO (refuerzo)
  // ------------------------------------------------------------------

  /**
   * Normaliza stories provenientes del HTML renderizado
   * (bloques <script type="application/json"> leidos por el content script).
   *
   * Replica reaper.SearchParser._extract_initial_posts:
   * recibe la lista de nodos Story localizados y los convierte en posts,
   * deduplicando por post_id.
   *
   * @param {Array<object>} stories - Nodos Story del DOM.
   * @param {string} surface - Superficie inferida de la URL (search/group/profile/...).
   * @returns {Array<object>} Posts normalizados.
   */
  extractHtmlStories(stories, surface, actorIndex) {
    const posts = [];
    const seenIds = new Set();
    const idx =
      actorIndex && typeof actorIndex === "object" ? actorIndex : null;
    // El indice de la pagina (actores y thumbnails por id) se expone en
    // la instancia mientras dura la extraccion, para que los normalizadores
    // puedan consultarlo como ultimo recurso.
    this._entityIndex = idx
      ? { actors: idx.actors || idx, thumbs: idx.thumbs || {} }
      : null;
    if (!Array.isArray(stories)) return posts;

    for (const story of stories) {
      if (!story || typeof story !== "object") continue;

      // Post de feed: la firma clasica de reaper.
      const isFeed =
        story.__typename === "Story" && story.post_id && "comet_sections" in story;
      // Reel: el del visor llega sin post_id ni comet_sections, asi que se
      // reconoce por firma (adjunto con media Video). Antes exigia la firma
      // de feed y el visor no producia NADA.
      const isReel = !isFeed && this._isReelStory(story);
      if (!isFeed && !isReel) continue;

      // En un reel el identificador es el del VIDEO: es el que forma la URL
      // publica /reel/<id>. El post_id no sirve para permalinks de reel.
      const target =
        story.creation_story && typeof story.creation_story === "object"
          ? story.creation_story
          : story;
      const postId = isReel
        ? String(this._reelVideoId(target) || this._findPostIdInStory(story))
        : this._findPostIdInStory(story);
      if (!postId || postId === "null" || postId === "undefined") continue;
      if (seenIds.has(postId)) continue;
      seenIds.add(postId);

      const post = isFeed
        ? this._normalizeStory(story)
        : this._normalizeReelStory(story);
      post.id = String(postId);
      post.surface = surface || "html";
      post.graphql_operation = "html";
      if (isReel) {
        post.permalink_url = "https://www.facebook.com/reel/" + postId;
        post.post_url = post.permalink_url;
        // El visor no trae actors del reel: se recuperan del indice de
        // actores de la misma pagina, correlacionando con el id codificado
        // en `creation_story.id`.
        this._fillReelAuthorFromIndex(post, target, idx ? idx.actors || idx : null);
      }
      if (!post.permalink_url) {
        post.permalink_url = this._extractPermalinkFallback(story, postId);
      }
      posts.push(post);
    }

    this._entityIndex = null;
    return posts;
  },
};