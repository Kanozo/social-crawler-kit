/**
 * Doble de IndexedDB — API sincrónica con Proxy para callbacks.
 *
 * Usa un Proxy en el objeto "request" para que, en cuanto el consumidor
 * asigna `request.onsuccess` o `request.onerror`, el callback se dispara
 * inmediatamente (sincrónicamente).
 *
 * Esto permite que la API real de IndexedDB (callback-based) funcione
 * de forma sincrónica en tests.
 */

/** Nombres de los stores. */
var STORE_POSTS = 'posts';
var STORE_META = 'meta';

/**
 * Crea un doble de IndexedDB sincrónico.
 *
 * @returns {{ open: (name: string) => object, _databases: Map, _schema: Map }}
 */
function createSyncIdb() {
  /** Mapa DB_NAME → Map(KEY → record). */
  var databases = new Map();
  /** Mapa DB_NAME → Set(storeNames). */
  var schemaMap = new Map();

  function ensureDb(name) {
    if (!databases.has(name)) {
      databases.set(name, new Map());
      schemaMap.set(name, new Set());
    }
  }

  /** Crea un IDBObjectStore sincrónico. */
  function makeStore(storeName, records) {
    function makeResult(result) {
      // Devuelve un objeto plano que funciona como request sincrónico.
      var obj = { result: result, onerror: null, onsuccess: null };
      return new Proxy(obj, {
        set: function (target, prop, value) {
          if (prop === 'onsuccess') {
            if (typeof value === 'function') {
              value({ target: target });
            }
          } else if (prop === 'onerror') {
            // onerror no se dispara al asignarse.
          }
          target[prop] = value;
          return true;
        },
        get: function (target, prop) {
          return target[prop];
        },
      });
    }

    return {
      put: function (record) {
        records.set(record.key, record);
        return makeResult(undefined);
      },
      get: function (key) {
        return makeResult(records.get(key) || null);
      },
      getAll: function () {
        var arr = [];
        records.forEach(function (v) { arr.push(v); });
        return makeResult(arr);
      },
      clear: function () {
        records.clear();
        return makeResult(undefined);
      },
    };
  }

  /** Construye un IDBDatabase sincrónico. */
  function makeDb(name) {
    ensureDb(name);
    var stores = schemaMap.get(name);
    var records = databases.get(name);

    var db = {
      objectStoreNames: {
        contains: function (storeName) {
          return stores.has(storeName);
        },
      },
      transaction: function (storeName, mode) {
        var store = makeStore(storeName, records);
        return {
          objectStore: function (n) {
            if (n === storeName) return store;
            return null;
          },
          oncomplete: null,
          onerror: null,
        };
      },
    };
    return db;
  }

  /**
   * Crea un "request" Proxy que dispara onsuccess inmediatamente
   * cuando el consumidor lo asigna. onerror no se dispara al asignarse
   * (solo en caso de fallo real).
   */
  function makeRequest(result) {
    return new Proxy(
      { result: result, _isRequest: true },
      {
        set: function (target, prop, value) {
          if (prop === 'onsuccess') {
            // onsuccess se dispara al asignarse (éxito).
            if (typeof value === 'function') {
              value({ target: target });
            }
          } else if (prop === 'onerror') {
            // onerror NO se dispara al asignarse (es un fallback).
            // Solo se dispara si la operación realmente falla.
          } else if (prop === 'onupgradeneeded') {
            // onupgradeneeded se asigna ANTES de open(); disparar inmediatamente.
            if (typeof value === 'function') {
              value({ target: { result: result } });
            }
          }
          target[prop] = value;
          return true;
        },
        get: function (target, prop) {
          return target[prop];
        },
      }
    );
  }

  function open(name) {
    var isNew = !schemaMap.has(name);

    if (isNew) {
      ensureDb(name);
      var stores = schemaMap.get(name);
      stores.add(STORE_POSTS);
      stores.add(STORE_META);
    }

    var db = makeDb(name);
    var request = makeRequest(db);
    return request;
  }

  var mock = {
    open: open,
    _databases: databases,
    _schema: schemaMap,
  };

  return mock;
}

export { createSyncIdb };
