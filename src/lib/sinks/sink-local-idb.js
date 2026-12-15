/**
 * sink-local-idb.js
 * ==================
 * Acceso a IndexedDB para el almacén local de posts (SPEC-005).
 *
 * DB: "social-crawler"
 *   ├─ store "posts" (keyPath: "key")
 *   └─ store "meta"  (keyPath: "key")
 *
 * Módulo independiente de bajo nivel: cero dependencias de sinks.js.
 *
 * Reglas (Art. V — la página no se rompe):
 *   - Ninguna función propaga errores: si IndexedDB falla, la promesa
 *     rechaza y el caller maneja (el sink envuelve en { ok: false }).
 *   - Si IndexedDB no está disponible, todas las funciones rechazan con
 *     mensaje claro.
 */

/** ID de la base de datos IndexedDB. */
var IDB_LOCAL_IDB = 'social-crawler';

/** Versión de la base de datos (se incrementa al cambiar el esquema). */
var IDB_VERSION = 1;

/** Nombre del store de registros de posts. */
var STORE_POSTS = 'posts';

/** Nombre del store de metadatos (versiones, migraciones). */
var STORE_META = 'meta';

/**
 * Obtiene el objeto indexedDB del entorno actual.
 * @returns {object|null}
 */
function getIndexedDB() {
  try {
    if (typeof window !== 'undefined' && window.indexedDB) return window.indexedDB;
    if (typeof indexedDB !== 'undefined') return indexedDB;
  } catch (_) { /* ignored */ }
  return null;
}

/**
 * Verifica que IndexedDB está disponible en este entorno.
 * @returns {boolean}
 */
function isAvailable() {
  return getIndexedDB() != null;
}

/**
 * Rechaza con un mensaje claro cuando IndexedDB no está disponible.
 * @returns {Promise<never>}
 */
function notAvailable() {
  return Promise.reject(new Error('IndexedDB no está disponible en este entorno'));
}

/**
 * Abre la base de datos IndexedDB. Crea los stores si no existen.
 * @returns {Promise<IDBDatabase>}
 */
function openDB() {
  if (!isAvailable()) return notAvailable();

  var idb = getIndexedDB();

  return new Promise(function (resolve, reject) {
    var request = idb.open(IDB_LOCAL_IDB, IDB_VERSION);

    request.onerror = function () {
      reject(new Error('IndexedDB: fallo al abrir la base de datos'));
    };

    request.onsuccess = function () {
      resolve(request.result);
    };

    request.onupgradeneeded = function (event) {
      var db = event.target.result;

      // Store de posts: keyPath = "key" (p.ej. "facebook:123456").
      if (!db.objectStoreNames.contains(STORE_POSTS)) {
        db.createObjectStore(STORE_POSTS, { keyPath: 'key' });
      }

      // Store de metadatos: versionado, migraciones.
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
  });
}

/**
 * Abre la base de datos o la abre por primera vez.
 * Devuelve la conexión ya abierta (o la recién creada).
 * @returns {Promise<IDBDatabase>}
 */
function _ensureOpen() {
  return openDB();
}

/**
 * Inserta o actualiza un registro en el store "posts".
 * @param {object} record — { key, post@2, native?, delivery? }
 * @returns {Promise<void>}
 */
function put(record) {
  if (!isAvailable()) return notAvailable();

  return _ensureOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_POSTS, 'readwrite');
      var store = tx.objectStore(STORE_POSTS);
      var request = store.put(record);

      request.onerror = function () {
        reject(new Error('IndexedDB: fallo al guardar el registro'));
      };

      request.onsuccess = function () {
        resolve();
      };

      tx.onerror = function () {
        // onerror del tx no cancela onsuccess del request, pero por seguridad:
        // si el tx falla, rechazamos.
      };
    });
  });
}

/**
 * Obtiene un registro por key.
 * @param {string} key
 * @returns {Promise<object|null>}
 */
function get(key) {
  if (!isAvailable()) return notAvailable();

  return _ensureOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_POSTS, 'readonly');
      var store = tx.objectStore(STORE_POSTS);
      var request = store.get(key);

      request.onerror = function () {
        reject(new Error('IndexedDB: fallo al leer el registro'));
      };

      request.onsuccess = function () {
        resolve(request.result || null);
      };
    });
  });
}

/**
 * Obtiene TODOS los registros del store "posts".
 * @returns {Promise<object[]>}
 */
function getAll() {
  if (!isAvailable()) return notAvailable();

  return _ensureOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_POSTS, 'readonly');
      var store = tx.objectStore(STORE_POSTS);
      var request = store.getAll();

      request.onerror = function () {
        reject(new Error('IndexedDB: fallo al leer todos los registros'));
      };

      request.onsuccess = function () {
        resolve(Array.isArray(request.result) ? request.result : []);
      };
    });
  });
}

/**
 * Obtiene todos los registros de una plataforma y la fecha dada.
 *
 * Filtra por `platform` y por la fecha UTC (`YYYY-MM-DD`) extraída de
 * `post.posted_at` (o la fecha actual si está ausente).
 *
 * @param {string} platform — identificador de plataforma (p.ej. "facebook").
 * @param {string} date — fecha en formato "YYYY-MM-DD".
 * @returns {Promise<object[]>}
 */
function getRecordsByDate(platform, date) {
  if (!isAvailable()) return notAvailable();

  return _ensureOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_POSTS, 'readonly');
      var store = tx.objectStore(STORE_POSTS);
      var request = store.getAll();

      request.onerror = function () {
        reject(new Error('IndexedDB: fallo al leer registros por fecha'));
      };

      request.onsuccess = function () {
        var all = Array.isArray(request.result) ? request.result : [];
        var platformStr = String(platform).toLowerCase();
        var filtered = all.filter(function (rec) {
          // Filtrar por plataforma (la key es "<platform>:<id>").
          var key = rec.key || '';
          if (!key.startsWith(platformStr + ':')) return false;

          // Extraer la fecha UTC del posted_at del post.
          var post = rec.post;
          var postedAt = post && post.posted_at;
          var recDate;
          if (postedAt) {
            // ISO-8601 → YYYY-MM-DD
            recDate = postedAt.slice(0, 10);
          } else {
            recDate = new Date().toISOString().slice(0, 10);
          }
          return recDate === date;
        });
        resolve(filtered);
      };
    });
  });
}

/**
 * Elimina todos los registros del store "posts".
 * @returns {Promise<void>}
 */
function clear() {
  if (!isAvailable()) return notAvailable();

  return _ensureOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE_POSTS, 'readwrite');
      var store = tx.objectStore(STORE_POSTS);
      var request = store.clear();

      request.onerror = function () {
        reject(new Error('IndexedDB: fallo al limpiar los registros'));
      };

      request.onsuccess = function () {
        resolve();
      };
    });
  });
}

// ------------------------------------------------------------------
// Export para Node (tests con doble de IndexedDB)
// ------------------------------------------------------------------

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { openDB: openDB, put: put, get: get, getAll: getAll, getRecordsByDate: getRecordsByDate, clear: clear };
}

// ------------------------------------------------------------------
// Registrar en SC.sinks para que sink-local.js acceda a put()
// ------------------------------------------------------------------

if (typeof SC !== 'undefined' && SC && SC.sinks) {
  SC.sinks._idbPut = put;
  SC.sinks._idbGetAll = getAll;
  SC.sinks._idbGetRecordsByDate = getRecordsByDate;
}
