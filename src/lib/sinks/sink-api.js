/**
 * sink-api.js
 * ============
 * Sink de entrega a la API de ingesta (SPEC-008 §3.5, ADR-006).
 *
 * Envía posts individualmente a la API de ingesta con reintentos
 * automáticos (429, 5xx, errores de red).
 *
 * Contrato de SPEC-004 §4.1:
 *   {
 *     id: "api",
 *     init(config): Promise<void>,
 *     accept(item): Promise<{ok, retriable?, retryAfter?}>
 *   }
 *
 * Nunca lanza (Art. V): cualquier excepción se convierte en fallo.
 */
/* global SC, DEFAULT_CONFIG */

(function () {
  "use strict";

  /** Identificador del sink (clave de `config.delivery`). */
  var SINK_ID = "api";

  /** Configuración interna: baseUrl + apiKey + timeout. */
  var _config = { baseUrl: "", apiKey: "", timeoutMs: 10000 };

  /**
   * Extrae la configuración de la API de una config completa.
   * @param {*} config
   * @returns {object}
   */
  function apiConfig(config) {
    if (!config || typeof config !== "object") return {};
    var delivery = config.delivery;
    if (!delivery || typeof delivery !== "object") return {};
    var api = delivery.api;
    return api && typeof api === "object" ? api : {};
  }

  /**
   * Valida una URL de API: `http://` solo para localhost/127.0.0.1;
   * cualquier otro host exige `https://`.
   *
   * Esta función es pura y testeable en Node sin red (Art. VIII).
   * @param {string} url
   * @returns {{valid: boolean, error: string}}
   */
  function validateUrl(url) {
    if (!url || typeof url !== "string") {
      return { valid: false, error: "baseUrl es obligatorio" };
    }
    var trimmed = url.trim();
    if (!trimmed) {
      return { valid: false, error: "baseUrl no puede estar vacío" };
    }
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol === "http:" &&
          !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
        return { valid: false, error: "URL remota exige HTTPS" };
      }
    } catch (_) {
      return { valid: false, error: "baseUrl no es una URL válida" };
    }
    return { valid: true };
  }

  /**
   * Inicializa el sink: valida `baseUrl` y `apiKey`.
   * @param {object} [config] - Configuración completa (v3).
   * @returns {Promise<void>}
   */
  function init(config) {
    var cfg = apiConfig(config);

    var baseUrl = cfg.baseUrl || "";
    var apiKey = cfg.apiKey || "";
    var timeoutMs =
      typeof cfg.timeoutMs === "number" && cfg.timeoutMs > 0
        ? cfg.timeoutMs
        : 10000;

    // Validar URL (Art. IV: http solo para localhost).
    var urlCheck = validateUrl(baseUrl);
    if (!urlCheck.valid) {
      return Promise.reject(
        new Error("sink-api: " + urlCheck.error)
      );
    }

    // Validar apiKey (Art. II: sin key no hay envío).
    if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
      return Promise.reject(
        new Error("sink-api: apiKey es obligatorio")
      );
    }

    _config = {
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim(),
      timeoutMs: timeoutMs,
    };

    return Promise.resolve();
  }

  /**
   * Envía un post a la API de ingesta.
   *
   * Nunca lanza (Art. V): cualquier excepción se convierte en un
   * fallo reintentable.
   *
   * @param {{post?: object, platform?: string, native?: object, legacy?: object, url?: string, targets?: string[]}} item
   * @returns {Promise<{ok: boolean, retriable?: boolean, retryAfter?: number}>}
   */
  function accept(item) {
    // Sin configuración válida: no se puede enviar, no reintentar.
    if (!_config.baseUrl || !_config.apiKey) {
      return Promise.resolve({ ok: false, retriable: false });
    }

    // El registro a enviar: post@2 (item.post) preferido;
    // fallback a native, legacy o cualquier objeto en item.post.
    var record = null;
    if (item && item.post && typeof item.post === "object") {
      record = item.post;
    } else if (item && item.native && typeof item.native === "object") {
      record = item.native;
    } else if (item && item.legacy && typeof item.legacy === "object") {
      record = item.legacy;
    }

    if (!record) {
      return Promise.resolve({ ok: false, retriable: false });
    }

    // Targets: los que declare el item (el adaptador los decide).
    var targets =
      item && Array.isArray(item.targets) ? item.targets : [];

    var body = JSON.stringify({
      targets: targets,
      records: [record],
    });

    var url = _config.baseUrl + "/v1/posts";
    var timeoutMs = _config.timeoutMs;

    // Fetch con timeout configurable (Art. V: async, nunca bloquea).
    var controller = new AbortController();
    var timeoutId = setTimeout(function () {
      controller.abort();
    }, timeoutMs);

    return fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + _config.apiKey,
      },
      body: body,
      signal: controller.signal,
    })
      .then(function (response) {
        clearTimeout(timeoutId);

        // 200/201 → éxito.
        if (
          response.status === 200 ||
          response.status === 201
        ) {
          return { ok: true };
        }

        // 401/403 → credenciales inválidas, no reintentar.
        if (
          response.status === 401 ||
          response.status === 403
        ) {
          return { ok: false, retriable: false };
        }

        // 429 → rate limit, reintentar con retryAfter.
        if (response.status === 429) {
          var retryAfter = parseInt(
            response.headers.get("Retry-After"),
            10
          );
          if (
            isNaN(retryAfter) ||
            retryAfter < 0
          ) {
            retryAfter = 5;
          }
          return {
            ok: false,
            retriable: true,
            retryAfter: retryAfter,
          };
        }

        // Cualquier otro código (400, 5xx, …) → reintentable.
        return { ok: false, retriable: true };
      })
      .catch(function () {
        // Timeout, error de red, AbortError, etc. → reintentable.
        clearTimeout(timeoutId);
        return { ok: false, retriable: true };
      });
  }

  /**
   * Registra el sink en `SC.sinks` si el registro está disponible.
   * Idempotente: evita "sink duplicado" si el archivo se carga dos veces.
   * @returns {boolean} `true` si el sink queda registrado.
   */
  function registerSink() {
    if (typeof SC === "undefined" || !SC || !SC.sinks) return false;

    var sinks = SC.sinks;
    if (typeof sinks.register !== "function") return false;
    if (typeof sinks.get === "function" && sinks.get(SINK_ID)) return true;

    try {
      sinks.register({ id: SINK_ID, init: init, accept: accept });
      SC.sinks.api = sinks.get(SINK_ID);
    } catch (_) {
      return false;
    }
    return true;
  }

  registerSink();
})();
