/**
 * sink-local.js — Sink de entrega JSON local (SPEC-005).
 *
 * Contracto de sink:
 *   init(config) → abre IndexedDB, guarda prefijo, layout, includeNative, flush config
 *   accept(item) → put en IndexedDB (y programa flush automático)
 *   flush()      → regenera fichero(s) (implementado en T3+)
 *   flush('single') → exportación manual (ignora debounce)
 *
 * Debounce de flush automático (RNF-2):
 *   - Se acumulan triggers en `flushCounter` y se programa timer `flushTimer`.
 *   - Si se alcanza `FLUSH_EVERY_N` → flush inmediato.
 *   - Si pasa `FLUSH_EVERY_MS` sin alcanzar N → flush por timer.
 *   - flush() y flush('single') llamadas directamente ignoran debounce.
 *
 * El registro que se guarda en IndexedDB:
 *   { key, post: item.post, native?: ..., delivery: item.delivery }
 *
 * Si includeNative es false, no se guarda el campo `native`.
 *
 * Referencia de estilo: IIFE, 'use strict', JSDoc español.
 */
/* global SC */

(function () {
  'use strict';

  /** Configuración guardada por `init()`. */
  var cfg = {};

  /** Estado de debounce para flush automático. */
  var flushCounter = 0;
  var flushTimer = null;
  var FLUSH_EVERY_N = 25;
  var FLUSH_EVERY_MS = 30000;
  var _flushResult = null;

  /**
   * Inicializa el sink con la configuración del usuario.
   *
   * Guarda los parámetros de `delivery.local` para usarlos en `accept()` y
   * `flush()`. No abre la base de datos aquí: se abre perezosamente en
   * la primera llamada a `accept()`.
   *
   * También lee los umbrales de debounce de flush:
   *   - `flush.everyN` → número de posts para flush inmediato (default 25)
   *   - `flush.everyMs` → milisegundos de espera (default 30000)
   *
   * @param {object} [config] - Configuración de la extensión (v3).
   * @returns {Promise<void>}
   */
  function init(config) {
    var delivery = config && config.delivery;
    var local = delivery && delivery.local;
    cfg = local && typeof local === 'object' ? local : {};

    // Leer umbrales de debounce (RNF-2).
    var flushCfg = local && local.flush;
    FLUSH_EVERY_N = (flushCfg && typeof flushCfg.everyN === 'number' && flushCfg.everyN > 0)
      ? flushCfg.everyN : 25;
    FLUSH_EVERY_MS = (flushCfg && typeof flushCfg.everyMs === 'number' && flushCfg.everyMs > 0)
      ? flushCfg.everyMs : 30000;

    return Promise.resolve();
  }

  /**
   * Construye la clave canónica de un post.
   *
   * Regla: `post.key` prima; si no existe, se compone de `<platform>:<id>`.
   *
   * @param {object} item
   * @returns {string}
   */
  function buildKey(item) {
    if (!item || typeof item !== 'object') return '';
    var post = item.post;
    if (post && typeof post.key === 'string' && post.key) return post.key;

    var platform = item.platform ? String(item.platform) : 'unknown';
    var id = post && post.id != null ? String(post.id) : '0';
    return platform + ':' + id;
  }

  /**
   * Construye el registro para guardar en IndexedDB.
   *
   * Regla de `includeNative`: si es `false`, se omite el campo `native`
   * para ahorrar espacio (puede duplicar el tamaño).
   *
   * @param {object} item
   * @returns {object}
   */
  function buildRecord(item) {
    var record = {
      key: buildKey(item),
      post: item.post,
      delivery: item.delivery || null,
    };

    // includeNative: por defecto true en la config (config.js lo sanea).
    var includeNative = cfg.includeNative;
    if (includeNative !== false && item.native && typeof item.native === 'object') {
      record.native = item.native;
    }

    return record;
  }

  /**
   * Devuelve la función `put` del módulo IDB.
   *
   * Se obtiene de `SC.sinks._idbPut` (que el script sink-local-idb.js
   * asigna al final) o de `module.exports.put` cuando se ejecuta en Node.
   * Si no se encuentra, devuelve `null`.
   * @returns {Function|null}
   */
  function getPutFn() {
    // Priorizar la vía global (extensión + tests): SC.sinks._idbPut.
    if (typeof SC !== 'undefined' && SC && SC.sinks && SC.sinks._idbPut) {
      return SC.sinks._idbPut;
    }
    // Fallback para tests que cargan el módulo directamente en Node.
    if (typeof module !== 'undefined' && module.exports && module.exports.put) {
      return module.exports.put;
    }
    return null;
  }

  /**
   * Devuelve la función `getAll` del módulo IDB.
   *
   * @returns {Function|null}
   */
  function getAllFn() {
    if (typeof SC !== 'undefined' && SC && SC.sinks && SC.sinks._idbGetAll) {
      return SC.sinks._idbGetAll;
    }
    if (typeof module !== 'undefined' && module.exports && module.exports.getAll) {
      return module.exports.getAll;
    }
    return null;
  }

  /**
   * Devuelve la función `getRecordsByDate` del módulo IDB.
   *
   * @returns {Function|null}
   */
  function getRecordsByDateFn() {
    if (typeof SC !== 'undefined' && SC && SC.sinks && SC.sinks._idbGetRecordsByDate) {
      return SC.sinks._idbGetRecordsByDate;
    }
    if (typeof module !== 'undefined' && module.exports && module.exports.getRecordsByDate) {
      return module.exports.getRecordsByDate;
    }
    return null;
  }

  /**
   * Entrega un item a IndexedDB.
   *
   * Construye la clave y el registro, llama a `put()` de `sink-local-idb`.
   * Nunca lanza: cualquier error se convierte en `{ ok: false }`.
   *
   * @param {{platform?: string, post?: object, native?: object, legacy?: object, url?: string, delivery?: object}} item
   * @returns {Promise<{ok: boolean}>}
   */
  function accept(item) {
    try {
      if (!item || typeof item !== 'object') {
        return Promise.resolve({ ok: false });
      }
      if (!item.post || typeof item.post !== 'object') {
        return Promise.resolve({ ok: false });
      }

      var putFn = getPutFn();
      if (!putFn) {
        return Promise.resolve({ ok: false });
      }

      var record = buildRecord(item);
      return putFn(record).then(
        function () {
          // T4: layout per-post → fichero inmediato por post.
          if (cfg.layout === 'per-post') {
            _flushPerPost(record, item);
          } else {
            // T6: layout per-platform → programa flush automático (debounce).
            _scheduleFlush();
          }
          return { ok: true };
        },
        function () {
          return { ok: false };
        }
      );
    } catch (_) {
      return Promise.resolve({ ok: false });
    }
  }

  /**
   * Escribe un fichero JSON individual para un registro (layout per-post).
   *
   * Ruta: `${folder}/posts/${platform}/${key}.json`
   * Contenido: { key, post } o { key, post, native } según includeNative.
   *
   * @param {object} record - Registro guardado en IndexedDB.
   * @param {object} item - Item original (para leer includeNative).
   * @returns {void}
   */
  function _flushPerPost(record, item) {
    if (!record || !item) return;

    var includeNative = cfg.includeNative !== false;
    var folder = cfg.folder || 'social-crawler';
    var key = record.key || '';
    var platform = extractPlatform(key);

    // Construir el contenido del fichero.
    var data = { key: key, post: record.post };
    if (includeNative && record.native) {
      data.native = record.native;
    }

    var filename = folder + '/posts/' + platform + '/' + key + '.json';
    _downloadFile(JSON.stringify(data, null, 2), filename);
  }

  /**
   * Genera y descarga un fichero JSON usando `browser.downloads.download`.
   *
   * Si `browser.downloads` no está disponible (MV2 antiguo, Node, tests
   * sin doble), la función se silencia y no lanza (Art. V).
   *
   * @param {string} content - Contenido JSON del fichero.
   * @param {string} filename - Nombre relativo (carpeta + nombre).
   * @returns {void}
   */
  function _downloadFile(content, filename) {
    if (typeof browser === 'undefined' || !browser || !browser.downloads) return;
    try {
      browser.downloads.download({
        url: URL.createObjectURL(new Blob([content], { type: 'application/json' })),
        filename: filename,
        conflictAction: 'overwrite',
        saveAs: false,
      }).catch(function () { /* silencioso: no es fallo del sink */ });
    } catch (_) { /* silencioso: cualquier error de serialización */ }
  }

  /**
   * Programa un flush automático basado en los umbrales everyN / everyMs (RNF-2).
   *
   * Se invoca tras cada `accept()` exitoso (solo layout per-platform).
   * Reglas:
   *   - Si flushCounter >= FLUSH_EVERY_N → flush inmediato.
   *   - Si hay un timer activo → no hacer nada (espera al timeout).
   *   - Si no hay timer → programar flush en FLUSH_EVERY_MS.
   *
   * @returns {void}
   */
  function _scheduleFlush() {
    flushCounter += 1;

    // Si ya se alcanzó N → flush inmediato
    if (flushCounter >= FLUSH_EVERY_N) {
      _doFlush();
      return;
    }

    // Si hay un timer activo → no hacer nada (espera al timeout)
    if (flushTimer) return;

    // Programar flush en T segundos
    flushTimer = setTimeout(function () {
      flushTimer = null;
      _doFlush();
    }, FLUSH_EVERY_MS);
  }

  /**
   * Ejecuta el flush real y reinicia el contador.
   *
   * Llama a `flush()` directamente, SIN debounce (para que las llamadas
   * manuales flush() / flush('single') también se ejecuten al instante).
   *
   * @returns {void}
   */
  function _doFlush() {
    flushCounter = 0;
    flushTimer = null;
    _flushResult = flush();
  }

  /**
   * Extrae la fecha UTC (YYYY-MM-DD) de un registro.
   *
   * @param {object} record
   * @returns {string}
   */
  function extractDate(record) {
    var post = record && record.post;
    var postedAt = post && post.posted_at;
    if (postedAt && typeof postedAt === 'string') {
      return postedAt.slice(0, 10);
    }
    return new Date().toISOString().slice(0, 10);
  }

  /**
   * Extrae el identificador de plataforma de una clave.
   *
   * @param {string} key — formato "<platform>:<id>"
   * @returns {string}
   */
  function extractPlatform(key) {
    if (!key || typeof key !== 'string') return 'unknown';
    var sep = key.indexOf(':');
    return sep >= 0 ? key.slice(0, sep) : key;
  }

  /**
   * Vaciado de datos: genera ficheros JSON por plataforma y fecha (flush 'auto')
   * o genera un único fichero con todos los registros (flush 'single').
   *
   * Al inicio resetea el estado de debounce (flushCounter / flushTimer) porque
   * cualquier llamada a flush consume los posts acumulados.
   *
   * Flujo 'auto' (per-platform):
   *   1. Lee TODOS los registros de IndexedDB.
   *   2. Agrupa por { platform, date }.
   *   3. Para cada grupo → genera fichero con wrapper export@1.
   *   4. Llama a browser.downloads.download() para cada fichero.
   *
   * Flujo 'single':
   *   1. Lee TODOS los registros de IndexedDB.
   *   2. Genera un fichero con wrapper export@1 (layout: single).
   *   3. Llama a browser.downloads.download().
   *
   * Si downloads falla, no lanza, no cuenta como fallo del sink.
   *
   * @param {string} [type] - 'auto' (per-platform), 'single' (todo junto) o null/undefined (auto).
   * @returns {Promise<boolean|null>} true si se generó fichero(s), null si no hubo registros.
   */
  function flush(type) {
    // Resetear debounce: cualquier flush consume los posts acumulados.
    flushCounter = 0;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }

    var t = type || 'auto';

    // Flujo 'single': exportar todos los registros en un fichero único.
    if (t === 'single') {
      var getAll = getAllFn();
      if (!getAll) return Promise.resolve(null);

      return getAll().then(function (records) {
        if (!records || records.length === 0) return null;

        // Si no hay API de descarga, no se puede generar fichero.
        if (typeof browser === 'undefined' || !browser || !browser.downloads) return null;

        var folder = cfg.folder || 'social-crawler';
        var includeNative = cfg.includeNative !== false;

        var now = new Date();
        var timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);

        var wrapper = {
          schema: 'social-crawler/export@1',
          generated_at: now.toISOString(),
          layout: 'single',
          count: records.length,
          records: records.map(function (rec) {
            var r = { key: rec.key, post: rec.post, delivery: rec.delivery };
            if (includeNative && rec.native) {
              r.native = rec.native;
            }
            return r;
          }),
        };

        var filename = folder + '/export-' + timestamp + '.json';
        _downloadFile(JSON.stringify(wrapper, null, 2), filename);
        return true;
      }).catch(function () {
        return null;
      });
    }

    // Flujo 'auto' (per-platform): agrupar por { platform, date }.
    var autoFn = getAllFn();
    if (!autoFn) return Promise.resolve(null);

    return autoFn().then(function (records) {
      if (!records || records.length === 0) return null;

      // Si no hay API de descarga, no se pueden generar ficheros.
      if (typeof browser === 'undefined' || !browser || !browser.downloads) {
        return null;
      }

      // Agrupar por { platform, date }.
      var groups = {};
      for (var i = 0; i < records.length; i++) {
        var rec = records[i];
        var platform = extractPlatform(rec.key || '');
        var date = extractDate(rec);
        var groupKey = platform + '|' + date;
        if (!groups[groupKey]) {
          groups[groupKey] = { platform: platform, date: date, records: [] };
        }
        groups[groupKey].records.push(rec);
      }

      var folder = cfg.folder || 'social-crawler';
      var includeNative = cfg.includeNative !== false;

      // Generar un fichero por grupo y descargarlo.
      for (var key in groups) {
        if (!Object.prototype.hasOwnProperty.call(groups, key)) continue;
        var group = groups[key];

        // Construir el wrapper export@1.
        var wrapper = {
          schema: 'social-crawler/export@1',
          generated_at: new Date().toISOString(),
          layout: 'per-platform',
          platform: group.platform,
          count: group.records.length,
          records: group.records.map(function (rec) {
            var r = { key: rec.key, post: rec.post, delivery: rec.delivery };
            if (includeNative && rec.native) {
              r.native = rec.native;
            }
            return r;
          }),
        };

        // Construir la ruta del fichero.
        var filename = folder + '/' + group.platform + '/' + group.date + '.json';

        _downloadFile(JSON.stringify(wrapper, null, 2), filename);
      }

      return true;
    }).catch(function () {
      return null;
    });
  }

  // ------------------------------------------------------------------
  // Registro
  // ------------------------------------------------------------------

  /**
   * Registra el sink en `SC.sinks` si el registro está disponible.
   *
   * Se registra SOLO si `SC.sinks.register` existe (tests pueden cargar el
   * archivo solo). Idempotente: evita "sink duplicado" si el archivo se carga
   * dos veces.
   */
  if (typeof SC !== 'undefined' && SC && SC.sinks && typeof SC.sinks.register === 'function') {
    try {
      SC.sinks.register({ id: 'local', init: init, accept: accept, flush: flush });
    } catch (_) {
      // Id duplicado (si el archivo se carga dos veces)
    }
  }

  // Export para tests
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      init: init,
      accept: accept,
      flush: flush,
      buildKey: buildKey,
      buildRecord: buildRecord,
      _scheduleFlush: _scheduleFlush,
      _doFlush: _doFlush,
      getFlushCounter: function () { return flushCounter; },
      getFlushTimer: function () { return flushTimer; },
      getFlushEveryN: function () { return FLUSH_EVERY_N; },
      getFlushEveryMs: function () { return FLUSH_EVERY_MS; },
      getFlushResult: function () { return _flushResult; },
    };
  }
})();
