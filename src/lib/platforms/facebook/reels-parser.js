/**
 * reels-parser.js
 * ===============
 * Parser del trafico GraphQL del VISOR DE REELS de Facebook.
 *
 * Por que hace falta uno propio (medido sobre trafico real con sesion):
 *
 *   El visor de Reels NO usa el formato Relay habitual
 *   (`data.require[...].__bbox.result.data`). Usa un STREAM JSON incremental:
 *   la respuesta son VARIOS documentos JSON concatenados, cada uno con
 *   `label`, `path` y un FRAGMENTO del arbol, etiquetados con `$defer$`.
 *
 *   Ejemplo real (FBUnifiedVideoContainerQuery, 5 reels, 22 documentos):
 *
 *     doc 1  path viewer.video_feed_unit_feed.edges.0
 *            -> { cursor, node }
 *     doc 2  path viewer.video_feed_unit_feed.edges.0.node.attachments.0.media
 *            -> { id, instream_extra_config, ... }
 *     doc 3  path viewer.video_feed_unit_feed.edges.0.node
 *            -> { post_id, creation_time, message, actors, privacy_scope, ... }
 *     doc 4  path viewer.video_feed_unit_feed.edges.0.node
 *            -> { post_id, url, feedback, fb_reel_react_button, video, ... }
 *
 *     El nodo del reel llega REPARTIDO en varios documentos que comparten el
 *     mismo `path`. Hay que fusionarlos (deep merge) para reconstruirlo.
 *
 * No toca el parser de posts: este modulo solo cubre el visor de reels, de
 * forma que el camino ya funciona (feed, perfil, busqueda) queda intacto.
 */
/* global */

/**
 * Divide el cuerpo en documentos JSON.
 *
 * Facebook concatena los fragmentos separados por saltos de linea. Se usa un
 * decoder incremental para tolerar cualquier separacion.
 *
 * @param {string} text - Cuerpo de la respuesta.
 * @returns {Array<object>} Documentos parseados (puede ser [] si no es JSON).
 */
function parseReelsStream(text) {
  if (!text || typeof text !== "string") return [];
  const trimmed = text.trim();
  if (!trimmed || trimmed[0] !== "{") return [];

  const docs = [];
  let idx = 0;
  let decoder = null;
  try {
    // JSON.parse con contexto no existe en JS plano; se hace a mano con
    // conteo de llaves respetando cadenas y escapes.
    decoder = null;
  } catch (_) {
    /* sin uso */
  }

  while (idx < trimmed.length) {
    while (idx < trimmed.length && /\s/.test(trimmed[idx])) idx++;
    if (idx >= trimmed.length) break;
    if (trimmed[idx] !== "{") {
      // Basura entre documentos: saltar hasta la siguiente llave.
      const next = trimmed.indexOf("{", idx);
      if (next === -1) break;
      idx = next;
      continue;
    }
    const end = _scanJsonObject(trimmed, idx);
    if (end === -1) break;
    const chunk = trimmed.slice(idx, end);
    try {
      docs.push(JSON.parse(chunk));
    } catch (_) {
      /* fragmento corrupto: se ignora */
    }
    idx = end;
  }
  return docs;
}

/**
 * Devuelve el indice justo despues del objeto JSON que empieza en `start`.
 * Respeta cadenas y escapes para no contar llaves dentro de texto.
 *
 * @param {string} s
 * @param {number} start
 * @returns {number} indice final, o -1 si no se cierra.
 */
function _scanJsonObject(s, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Fusiona en profundidad dos objetos, sin perder datos.
 * @param {object} target
 * @param {object} source
 * @returns {object} target (mutado)
 */
function _deepMerge(target, source) {
  if (!source || typeof source !== "object") return target;
  for (const key of Object.keys(source)) {
    const sv = source[key];
    const tv = target[key];
    if (
      sv &&
      typeof sv === "object" &&
      !Array.isArray(sv) &&
      tv &&
      typeof tv === "object" &&
      !Array.isArray(tv)
    ) {
      _deepMerge(tv, sv);
    } else if (tv === undefined) {
      target[key] = sv;
    } else if (
      tv &&
      typeof tv === "object" &&
      !Array.isArray(tv) &&
      sv &&
      typeof sv === "object" &&
      !Array.isArray(sv)
    ) {
      _deepMerge(tv, sv);
    } else if (Array.isArray(sv) && Array.isArray(tv)) {
      // Dos arrays no se pisan: se fusionan elemento a elemento. Sin esto,
      // el `attachments` del fragmento diferido (que trae `owner` con
      // avatar) se descartaba porque el documento inicial ya tenia uno.
      if (tv.length === 0) {
        target[key] = sv;
      } else {
        for (let i = 0; i < sv.length; i++) {
          if (tv[i] === undefined || tv[i] === null) {
            tv[i] = sv[i];
          } else if (
            sv[i] && typeof sv[i] === "object" && !Array.isArray(sv[i]) &&
            tv[i] && typeof tv[i] === "object" && !Array.isArray(tv[i])
          ) {
            _deepMerge(tv[i], sv[i]);
          }
        }
        if (tv.length < sv.length) tv.length = sv.length;
      }
    }
  }
  return target;
}

/**
 * Reconstruye el arbol a partir de los fragmentos, aplicando cada `path`.
 *
 * @param {Array<object>} docs - Documentos del stream.
 * @returns {object} Arbol fusionado.
 */
function mergeReelsDocuments(docs) {
  const root = {};
  for (const doc of docs) {
    const path = doc && doc.path;
    const data = doc && doc.data;
    if (!data || typeof data !== "object") continue;
    if (!Array.isArray(path) || path.length === 0) {
      _deepMerge(root, data);
      continue;
    }
    // Navegar/crear hasta el destino, creando arrays segun el indice.
    let cur = root;
    for (let i = 0; i < path.length; i++) {
      const seg = path[i];
      if (typeof seg === "number") {
        // Un indice puede apuntar a un ELEMENTO de array (edges.0.node), que
        // es un objeto normal, no un array. Antes se exigia `Array.isArray` y
        // eso BORRABA el nodo que ya habia traido el documento inicial,
        // perdiendo media, thumbnails y progressive_urls.
        if (!cur[seg] || typeof cur[seg] !== "object") cur[seg] = {};
        cur = cur[seg];
        continue;
      }
      if (!cur[seg] || typeof cur[seg] !== "object") cur[seg] = {};
      cur = cur[seg];
    }
    // Ultimo paso: fusionar SIEMPRE en el destino. Varios documentos
    // comparten el mismo path (p.ej. `...edges.0.node` llega en 2-3
    // fragmentos $defer$), y sobrescribir perdia el primero.
    _deepMerge(cur, data);
  }
  return root;
}

const ReelsParser = {
  parseStream: parseReelsStream,
  mergeDocuments: mergeReelsDocuments,

/**
 * Reconstruye los nodos de reel a partir de los fragmentos.
 *
 * Detalle importante del trafico real: cada respuesta del visor trae SOLO una
 * mitad de cada reel. En una misma respuesta, los edges pares traen el
 * fragmento de video (url, feedback, fb_reel_react_button) y los impares el
 * de contenido (message, actors, creation_time). El nodo COMPLETO se obtiene
 * fusionando fragmentos de varias respuestas que comparten el mismo post_id.
 *
 * Este metodo mantiene por eso un store por post_id y fusiona cada fragmento
 * que llega:
 *
 * @param {string|Array<string>} text - Cuerpo(es) capturado(s).
 * @returns {Array<object>} Nodos de reel COMPLETOS (los aun incompletos se
 *   incluyen solo si traen al menos url o texto, para no perder nada).
 */
extractReelNodes(text) {
  const bodies = Array.isArray(text) ? text : [text];
  const docs = [];
  for (const b of bodies) {
    const d = this.parseStream(b);
    for (const item of d) docs.push(item);
  }
  if (!docs.length) return [];

  // Fusionar el arbol de cada respuesta por separado.
  const mergedPerResponse = [];
  let current = [];
  let currentCount = -1;
  for (const doc of docs) {
    const isFinal = !!(doc.extensions && doc.extensions.is_final);
    const data = doc && doc.data;
    if (!data || typeof data !== "object") continue;
    current.push(doc);
    if (isFinal) {
      mergedPerResponse.push(this.mergeDocuments(current));
      current = [];
      currentCount = -1;
    }
  }
  if (current.length) mergedPerResponse.push(this.mergeDocuments(current));

  // Recolectar TODOS los nodos con post_id de cada arbol fusionado.
  const store = new Map();
  const collect = (obj, depth) => {
    if (depth > 50 || !obj || typeof obj !== "object") return;
    if (!Array.isArray(obj)) {
      if (obj.post_id) {
        const pid = String(obj.post_id);
        if (!store.has(pid)) store.set(pid, {});
        // Fusionar dos mitades del mismo reel.
        _deepMerge(store.get(pid), obj);
      }
      for (const k of Object.keys(obj)) collect(obj[k], depth + 1);
      return;
    }
    for (const it of obj) collect(it, depth + 1);
  };
  for (const tree of mergedPerResponse) collect(tree, 0);

  const nodes = [];
  for (const [pid, node] of store) {
    // Un nodo cuenta si trae identidad util: url de reel o texto.
    if (!node.url && !node.video && !(node.message && node.message.text)) continue;
    node.post_id = pid;
    nodes.push(node);
  }
  return nodes;
},
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = ReelsParser;
}