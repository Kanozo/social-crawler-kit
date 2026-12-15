/**
 * sinks.js
 * ========
 * Registro de destinos de entrega y *dispatch* con estado POR sink
 * (SPEC-004 §4.1, RF-2, RNF-1).
 *
 * El núcleo no conoce destinos concretos: Telegram, el JSON local y la API se
 * registran aquí mediante un contrato mínimo y `SC.sinks.dispatch` los ejecuta
 * en paralelo. Un sink que falla no arrastra a los demás: cada uno conserva su
 * propio estado (`"ok"` / `"fail"` / `"off"`).
 *
 * Contrato de un sink:
 *
 *   {
 *     id: "telegram" | "local" | "api",  // coincide con su clave en config.delivery
 *     init?(cfg): Promise<void>,          // opcional; se llama la primera vez que se usa
 *     accept(item): Promise<{ ok, retriable?, retryAfter?, error? }>,
 *     flush?(): Promise<void>             // opcional; tras terminar, solo si quedó "ok"
 *   }
 *
 * `item` es `{ platform, post, native, legacy, url }` (SPEC-004 §4.1); el sink
 * decide qué parte usa. Este módulo no interpreta el item.
 *
 * Reglas (constitución Art. V y Art. VI):
 *   - `accept` NUNCA propaga errores: si lanza, cuenta como fallo reintentable.
 *   - Los sinks se esperan con `Promise.allSettled`: uno que reviente no
 *     cancela al otro ni hace que `dispatch` rechace.
 *   - Un sink deshabilitado no se llama: queda `"off"`.
 */
/* global SC, DEFAULT_CONFIG */

(function () {
  'use strict';

  /** @type {Object<string, object>} Sinks registrados, indexados por id. */
  var sinks = Object.create(null);

  /**
   * @type {Object<string, Promise<void>>} Promesa del `init()` de cada sink.
   * Guardarla (en vez de un booleano) hace que dos dispatch concurrentes
   * esperen a la misma inicialización en lugar de saltársela.
   */
  var initialized = Object.create(null);

  /**
   * Comprueba que el valor es un objeto no nulo (y no un array).
   * @param {*} value
   * @returns {boolean}
   */
  function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /**
   * Devuelve un número finito no negativo o `null` si el valor no sirve.
   * Admite fracciones: los tests usan esperas de 0.01 s.
   * @param {*} value
   * @returns {number|null}
   */
  function nonNegativeNumber(value) {
    return typeof value === 'number' && isFinite(value) && value >= 0 ? value : null;
  }

  /**
   * Registra un sink de entrega.
   *
   * El `id` es a la vez clave del registro y clave de `config.delivery`: el
   * núcleo no mantiene una tabla de equivalencias.
   *
   * @param {object} sink - Sink que cumple el contrato de SPEC-004 §4.1.
   * @throws {Error} Si el sink no es un objeto, le falta `id` o `accept`, o su
   *   id ya está registrado.
   */
  function register(sink) {
    if (!isObject(sink)) {
      throw new Error('SC.sinks.register: sink debe ser un objeto');
    }

    if (typeof sink.id !== 'string' || sink.id.trim() === '') {
      throw new Error('SC.sinks.register: sink.id debe ser un string no vacio');
    }

    var id = sink.id;
    if (sinks[id]) {
      throw new Error('SC.sinks.register: sink duplicado "' + id + '"');
    }

    if (typeof sink.accept !== 'function') {
      throw new Error('SC.sinks.register: sink.accept es obligatorio');
    }

    sinks[id] = {
      id: id,
      init: typeof sink.init === 'function' ? sink.init : null,
      accept: sink.accept,
      flush: typeof sink.flush === 'function' ? sink.flush : null,
    };
  }

  /**
   * Devuelve el sink registrado con ese id.
   * @param {string} id
   * @returns {object|undefined}
   */
  function get(id) {
    return sinks[id];
  }

  /**
   * Devuelve todos los sinks registrados, en orden de registro.
   * @returns {object[]}
   */
  function list() {
    var out = [];
    for (var id in sinks) out.push(sinks[id]);
    return out;
  }

  /**
   * Indica si un sink está habilitado por la configuración del usuario.
   *
   * Lee `config.delivery[id].enabled`. Sin esa clave (o sin config) el sink
   * está apagado: el silencio es el valor por defecto seguro (Art. II).
   *
   * @param {string} id
   * @param {object} [config]
   * @returns {boolean}
   */
  function enabled(id, config) {
    if (!isObject(config) || !isObject(config.delivery)) return false;
    var sinkConfig = config.delivery[id];
    if (!isObject(sinkConfig)) return false;
    return sinkConfig.enabled === true;
  }

  /**
   * Resuelve la configuración a usar: la recibida o, si no hay, los defaults
   * del contrato (`DEFAULT_CONFIG`, si `config.js` se cargó antes).
   *
   * @param {object|null|undefined} config
   * @returns {object}
   */
  function resolveConfig(config) {
    if (isObject(config)) return config;
    if (typeof DEFAULT_CONFIG !== 'undefined' && isObject(DEFAULT_CONFIG)) {
      return DEFAULT_CONFIG;
    }
    return {};
  }

  /**
   * Lee los parámetros de reintento de `config.session`.
   *
   * `maxRetries` cuenta intentos TOTALES, no reintentos adicionales: 3 significa
   * "como mucho tres llamadas a `accept`". Siempre se hace al menos uno.
   *
   * @param {object} config
   * @returns {{attempts: number, backoffSeconds: number}}
   */
  function retrySettings(config) {
    var session = isObject(config.session) ? config.session : {};

    var maxRetries = nonNegativeNumber(session.maxRetries);
    var attempts = maxRetries === null ? 3 : Math.max(1, Math.floor(maxRetries));

    var backoff = nonNegativeNumber(session.retryBackoffSeconds);
    return { attempts: attempts, backoffSeconds: backoff === null ? 5 : backoff };
  }

  /**
   * Espera el número de segundos indicado (admite fracciones para los tests).
   * Un valor no positivo resuelve de inmediato sin programar un timer.
   *
   * @param {*} seconds
   * @returns {Promise<void>}
   */
  function waitSeconds(seconds) {
    var ms = nonNegativeNumber(seconds);
    if (ms === null || ms === 0) return Promise.resolve();
    return new Promise(function (resolve) {
      setTimeout(resolve, Math.round(ms * 1000));
    });
  }

  /**
   * Llama a `accept` una vez y normaliza el resultado. Ningún fallo escapa:
   * una excepción se convierte en `{ ok: false }` (reintentable).
   *
   * @param {object} sink
   * @param {object} item
   * @returns {Promise<object>} resultado normalizado del sink
   */
  function acceptOnce(sink, item) {
    var result;
    try {
      result = sink.accept(item);
    } catch (_) {
      return Promise.resolve({ ok: false });
    }
    return Promise.resolve(result).then(
      function (value) {
        return isObject(value) ? value : { ok: false };
      },
      function () {
        return { ok: false };
      }
    );
  }

  /**
   * Bucle de reintentos de un sink concreto.
   *
   *   - `{ ok: true }` → éxito.
   *   - `{ ok: false, retriable: false }` → fallo definitivo, sin reintentar.
   *   - `{ ok: false, retryAfter: <s> }` → espera `s` antes del siguiente intento.
   *   - cualquier otro fallo → espera `session.retryBackoffSeconds`.
   *
   * @param {object} sink
   * @param {object} item
   * @param {{attempts: number, backoffSeconds: number}} settings
   * @returns {Promise<'ok'|'fail'>}
   */
  function acceptWithRetries(sink, item, settings) {
    var tries = 0;

    function next() {
      tries += 1;
      return acceptOnce(sink, item).then(function (result) {
        if (result.ok === true) return 'ok';
        if (result.retriable === false) return 'fail';
        if (tries >= settings.attempts) return 'fail';

        var retryAfter = nonNegativeNumber(result.retryAfter);
        var delay = retryAfter === null ? settings.backoffSeconds : retryAfter;
        return waitSeconds(delay).then(next);
      });
    }

    return next();
  }

  /**
   * Garantiza que `init(config)` se llamó al menos una vez para ese sink.
   *
   * Decisión: `init` se invoca **una sola vez por sink**, la primera vez que se
   * usa dentro de la sesión (lo más simple frente a reinicializar en cada
   * dispatch). La re-inicialización al cambiar la config la hará quien guarde
   * la config si algún sink la necesita. Un `init` que lanza no se propaga: el
   * sink tendrá su oportunidad en `accept` y fallará por su cuenta.
   *
   * @param {object} sink
   * @param {object} config
   * @returns {Promise<void>}
   */
  function ensureInit(sink, config) {
    if (!sink.init) return Promise.resolve();

    var done = initialized[sink.id];
    if (done) return done;

    var pending;
    try {
      pending = sink.init(config);
    } catch (_) {
      pending = null;
    }

    done = Promise.resolve(pending).then(
      function () {},
      function () {}
    );
    initialized[sink.id] = done;
    return done;
  }

  /**
   * Ejecuta un sink completo (init + accept con reintentos). Nunca rechaza:
   * devuelve siempre `"ok"` o `"fail"`.
   *
   * @param {object} sink
   * @param {object} item
   * @param {object} config
   * @returns {Promise<'ok'|'fail'>}
   */
  function runSink(sink, item, config) {
    var settings = retrySettings(config);
    return ensureInit(sink, config)
      .then(function () {
        return acceptWithRetries(sink, item, settings);
      })
      .then(
        function (status) {
          return status === 'ok' ? 'ok' : 'fail';
        },
        function () {
          return 'fail';
        }
      );
  }

  /**
   * Llama a `flush()` en los sinks que quedaron en `"ok"`. Un `flush` que lanza
   * no cambia el resultado ya calculado (Art. V: el error no se propaga).
   *
   * @param {string[]} okIds
   * @returns {Promise<void>}
   */
  function flushAll(okIds) {
    var pending = [];
    for (var i = 0; i < okIds.length; i++) {
      var sink = sinks[okIds[i]];
      if (!sink || !sink.flush) continue;
      var result;
      try {
        result = sink.flush();
      } catch (_) {
        continue;
      }
      pending.push(Promise.resolve(result).catch(function () {}));
    }
    return Promise.all(pending).then(function () {});
  }

  /**
   * Entrega un post a todos los sinks habilitados y devuelve el estado por sink.
   *
   * Los sinks se ejecutan EN PARALELO (RNF-1): el reintento de uno no retrasa al
   * otro. Los deshabilitados quedan `"off"` sin ser llamados.
   *
   * @param {object} item - `{ platform, post, native, legacy, url }`.
   * @param {object} [config] - Configuración de la extensión (v3).
   * @returns {Promise<{results: Object<string, 'ok'|'fail'|'off'>, anyOk: boolean}>}
   */
  function dispatch(item, config) {
    var cfg = resolveConfig(config);

    /** @type {Object<string, 'ok'|'fail'|'off'>} Un estado por sink registrado. */
    var results = {};
    var taskIds = [];
    var tasks = [];

    for (var id in sinks) {
      if (!enabled(id, cfg)) {
        results[id] = 'off';
        continue;
      }
      taskIds.push(id);
      tasks.push(runSink(sinks[id], item, cfg));
    }

    return Promise.allSettled(tasks)
      .then(function (settled) {
        var okIds = [];
        var anyOk = false;

        for (var i = 0; i < settled.length; i++) {
          var entry = settled[i];
          var status = entry.status === 'fulfilled' ? entry.value : 'fail';
          var value = status === 'ok' ? 'ok' : 'fail';
          results[taskIds[i]] = value;
          if (value === 'ok') {
            anyOk = true;
            okIds.push(taskIds[i]);
          }
        }

        return flushAll(okIds).then(function () {
          return { results: results, anyOk: anyOk };
        });
      })
      .catch(function () {
        // Cinturón y tirantes: `dispatch` jamás rechaza.
        return { results: results, anyOk: false };
      });
  }

  /** @namespace */
  SC.sinks.register = register;
  SC.sinks.get = get;
  SC.sinks.list = list;
  SC.sinks.enabled = enabled;
  SC.sinks.dispatch = dispatch;
})();
