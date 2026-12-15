/**
 * registry.js
 * ===========
 * Registro de adaptadores de plataforma.
 *
 * El núcleo no conoce ninguna red social: cada plataforma se registra aquí
 * mediante el contrato de adaptador (SPEC-003) y el pipeline la consume a
 * través de `SC.registry`. Registrar dos veces el mismo id es un error de
 * programación, no una recarga: los ids son únicos por sesión.
 *
 * Contrato mínimo de un adaptador:
 *
 *   {
 *     id, label, hosts: string[],
 *     network: null | { urls, methods, operation(details), ignored },
 *     dom: null | { matches, scan(doc, emit) },
 *     parse(raw, ctx): fragments[],
 *     extract(fragments, ctx): native[],
 *     normalize(native, ctx): post@2 | null,
 *     validate(post): { valid, reason },
 *     dedupKey(post): string,
 *     legacyPayload?(native, post): object,
 *     filePrefix?: string,                   // "fb", "ig", … (SPEC-004 §4.5)
 *     linkOnly?(native, post, url): string|null
 *   }
 *
 * Las funciones del adaptador deben ser puras (sin `browser.*` ni `fetch`) y
 * `extract`/`normalize` no pueden lanzar (SPEC-003, sección 4.1).
 */
(function () {
  'use strict';

  /** @type {string[]} Funciones que todo adaptador debe implementar. */
  var REQUIRED_FUNCTIONS = ['parse', 'extract', 'normalize', 'validate', 'dedupKey'];

  /** @type {Object<string, object>} Adaptadores registrados, indexados por id. */
  var adapters = Object.create(null);

  /**
   * Comprueba que el valor es un objeto no nulo (y no un array).
   * @param {*} value
   * @returns {boolean}
   */
  function isObject(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  /**
   * Registra un adaptador de plataforma.
   * @param {object} adapter - Adaptador que cumple el contrato de SPEC-003.
   * @throws {Error} Si el adaptador no es un objeto, le falta el id o alguna
   *   función obligatoria, o su id ya está registrado.
   */
  function register(adapter) {
    if (!isObject(adapter)) {
      throw new Error('SC.registry.register: adapter debe ser un objeto');
    }

    if (typeof adapter.id !== 'string' || adapter.id.trim() === '') {
      throw new Error('SC.registry.register: adapter.id debe ser un string no vacio');
    }

    var id = adapter.id;
    if (adapters[id]) {
      throw new Error('SC.registry.register: adaptador duplicado "' + id + '"');
    }

    for (var i = 0; i < REQUIRED_FUNCTIONS.length; i++) {
      var name = REQUIRED_FUNCTIONS[i];
      if (typeof adapter[name] !== 'function') {
        throw new Error('SC.registry.register: adapter.' + name + ' es obligatorio');
      }
    }

    adapters[id] = {
      id: id,
      label: adapter.label || id,
      hosts: adapter.hosts || [],
      network: adapter.network || null,
      dom: adapter.dom || null,
      parse: adapter.parse,
      extract: adapter.extract,
      normalize: adapter.normalize,
      normalizeDom: adapter.normalizeDom || null,
      validate: adapter.validate,
      dedupKey: adapter.dedupKey,
      legacyPayload: adapter.legacyPayload || null,
      // Contrato de entrega (SPEC-004 §4.5): el sink Telegram y el pipeline de
      // entrega los consumen a través del registro; el core no los interpreta.
      filePrefix:
        typeof adapter.filePrefix === 'string' && adapter.filePrefix
          ? adapter.filePrefix
          : null,
      linkOnly: typeof adapter.linkOnly === 'function' ? adapter.linkOnly : null,
      settleMs: adapter.settleMs || null,
      enabled: adapter.enabled !== false,
      // Funciones específicas de la plataforma (p. ej. parseXDate en X),
      // accesibles solo cuando el adaptador las declara.
      parseXDate: typeof adapter.parseXDate === 'function' ? adapter.parseXDate : null,
      // Funciones auxiliares de Pinterest (expuestas para tests).
      parsePinterestDate:
        typeof adapter.parsePinterestDate === 'function' ? adapter.parsePinterestDate : null,
      extractHashtags:
        typeof adapter.extractHashtags === 'function' ? adapter.extractHashtags : null,
      extractMentions:
        typeof adapter.extractMentions === 'function' ? adapter.extractMentions : null,
    };
  }

  /**
   * Devuelve el adaptador registrado con ese id.
   * @param {string} id
   * @returns {object|undefined}
   */
  function get(id) {
    return adapters[id];
  }

  /**
   * Devuelve todos los adaptadores registrados.
   * @returns {object[]}
   */
  function list() {
    var out = [];
    for (var id in adapters) out.push(adapters[id]);
    return out;
  }

  /**
   * Indica si una plataforma está activa. Lo desactivan, por este orden, la
   * ausencia del adaptador, su propio campo `enabled: false` o la config del
   * usuario (`config.platforms.<id>.enabled` falsy).
   * @param {string} id
   * @param {object} [config] - Configuración de la extensión.
   * @returns {boolean}
   */
  function enabled(id, config) {
    var adapter = adapters[id];
    if (!adapter) return false;
    if (adapter.enabled === false) return false;

    if (isObject(config) && isObject(config.platforms)) {
      var platformConfig = config.platforms[id];
      if (isObject(platformConfig) && !platformConfig.enabled) return false;
    }

    return true;
  }

  /** @namespace */
  SC.registry = {
    register: register,
    get: get,
    list: list,
    enabled: enabled,
  };
})();
