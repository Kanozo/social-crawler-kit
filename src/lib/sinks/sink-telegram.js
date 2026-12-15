/**
 * sink-telegram.js
 * ================
 * Sink de entrega a un grupo de Telegram via Bot API (SPEC-004 §4.2).
 *
 * Antes era `lib/telegram-client.js` y sigue exponiendo el mismo global
 * `TelegramClient` (compatibilidad mientras dura la migracion al *dispatch* por
 * sinks). Ademas se registra en `SC.sinks` con id `"telegram"`, que es su clave
 * en `config.delivery` (SPEC-004 §4.1).
 *
 * Que se envia lo decide el ADAPTADOR de la plataforma y llega en `delivery`
 * (SPEC-004 §4.5):
 *
 *   - `delivery.linkOnly`: URL a enviar como mensaje de texto, cuando el
 *     adaptador sabe que el JSON del post no aporta nada;
 *   - `delivery.filePrefix`: acronimo con el que nombrar el fichero
 *     (`<filePrefix>-<id>.json`).
 *
 * Sin pistas, el sink publica siempre JSON con el prefijo generico `post`: no
 * adivina la red. Este archivo NO contiene ninguna cadena de plataforma (RF-3):
 * ni nombres de red, ni prefijos, ni reglas de que publicar.
 *
 * Endpoints:
 *   POST https://api.telegram.org/bot<TOKEN>/sendDocument  (posts)
 *   POST https://api.telegram.org/bot<TOKEN>/sendMessage   (enlaces y avisos)
 *
 * Manejo de rate limit:
 *   - Los envios se serializan en una cola con una separacion minima
 *     (Telegram limita ~1 msg/s por chat).
 *   - Ante HTTP 429 "Too Many Requests", se lee el campo retry_after
 *     de la respuesta y se reintenta esperando ese tiempo exacto.
 */
/* global SC */

/** Prefijo de fichero cuando el adaptador no declara ninguno (generico). */
const GENERIC_FILE_PREFIX = "post";

const TelegramClient = {
  /** Cadena de promesas: serializa los envios. */
  _queue: Promise.resolve(),

  /** Separacion minima entre envios consecutivos (ms). */
  _interSendMs: 1100,

  /** Maximo de reintentos ante error 429 (rate limit). */
  _max429Retries: 5,

  /**
   * Entrega un post capturado.
   *
   * Ejecuta la decision del adaptador: si `delivery.linkOnly` trae una URL se
   * envia como mensaje; en cualquier otro caso se publica el JSON del post. El
   * payload es `{ permalink, ...post }` con la indentacion de siempre (contrato
   * congelado con *reaper*: ADR-002).
   *
   * @param {object} post     - Payload a publicar (el `legacy` del adaptador).
   * @param {string} postUrl  - URL del post.
   * @param {{token: string, chatId: string}} telegram - Credenciales.
   * @param {{filePrefix?: string|null, linkOnly?: string|null}} [delivery]
   *   Pistas del adaptador (SPEC-004 §4.5). Opcional: sin ellas nunca se
   *   entrega solo el enlace y el fichero usa el prefijo generico.
   * @returns {Promise<{ok: boolean, status: number, description?: string}>}
   */
  async sendPost(post, postUrl, telegram, delivery) {
    const hints = delivery && typeof delivery === "object" ? delivery : {};

    // "Solo enlace": la decision es del adaptador; aqui solo se ejecuta.
    const linkOnly = typeof hints.linkOnly === "string" ? hints.linkOnly : "";
    if (linkOnly) {
      return this.sendLink(telegram.token, telegram.chatId, linkOnly);
    }

    const payload = { permalink: postUrl, ...post };
    const content = JSON.stringify(payload, null, 2);
    const fileName = this._fileNameForPost(post, postUrl, hints.filePrefix);
    return this.sendFile(telegram.token, telegram.chatId, fileName, content);
  },

  /**
   * Envia una URL como mensaje de texto (entrega "solo enlace").
   *
   * @param {string} token
   * @param {string} chatId
   * @param {string} url
   * @returns {Promise<{ok: boolean, status: number, description?: string}>}
   */
  async sendLink(token, chatId, url) {
    return this.sendMessage(token, chatId, url);
  },

  /**
   * Deriva el nombre del fichero: "<prefijo>-<id>.json".
   *
   * El prefijo lo declara el adaptador (`delivery.filePrefix`) y el sink NO
   * adivina la red; sin prefijo se usa el generico `post`. El id se sanea
   * (todo lo que no sea `[\\w.-]` pasa a `_`) y, si falta, se usa el ultimo
   * segmento de la URL.
   *
   * @param {object} post     - Post normalizado.
   * @param {string} postUrl  - URL del post (fallback del id).
   * @param {string|null} [filePrefix] - Acronimo declarado por el adaptador.
   * @returns {string}
   */
  _fileNameForPost(post, postUrl, filePrefix) {
    const postId =
      (post && post.id && post.id !== "unknown" && post.id) ||
      (post && post.post_id) ||
      "";
    const fallback = postUrl
      ? String(postUrl).split("/").filter(Boolean).slice(-1)[0] || "post"
      : "post";
    const id = String(postId || fallback).replace(/[^\w.-]/g, "_") || "post";
    const prefix = filePrefix ? String(filePrefix) : GENERIC_FILE_PREFIX;
    return `${prefix}-${id}.json`;
  },

  /**
   * Envia un fichero al grupo via sendDocument del Bot API.
   *
   * @param {string} token     - Bot token.
   * @param {string} chatId    - Chat ID del grupo.
   * @param {string} fileName  - Nombre del fichero (p.ej. "123.json").
   * @param {string} content   - Contenido del fichero.
   * @returns {Promise<{ok: boolean, status: number, description?: string}>}
   */
  sendFile(token, chatId, fileName, content) {
    const url = `https://api.telegram.org/bot${token}/sendDocument`;

    const build = () => {
      const form = new FormData();
      form.append("chat_id", chatId);
      form.append(
        "document",
        new Blob([content], { type: "application/json" }),
        fileName
      );
      return this._post(url, form);
    };

    return this._enqueue(async () => {
      const result = await this._sendWith429Retry(build);
      if (!result.ok) {
        console.error("[TelegramClient] sendFile error:", result.status, result.description);
      }
      return result;
    });
  },

  /**
   * Envia un mensaje de prueba al grupo.
   *
   * @param {string} token  - Bot token.
   * @param {string} chatId - Chat ID del grupo.
   * @returns {Promise<{ok: boolean, status: number, description?: string}>}
   */
  async test(token, chatId) {
    return this.sendMessage(token, chatId, "Social Crawler: conexion con Telegram correcta");
  },

  /**
   * Envia un mensaje via sendMessage del Bot API.
   *
   * @param {string} token
   * @param {string} chatId
   * @param {string} text
   * @returns {Promise<{ok: boolean, status: number, description?: string}>}
   */
  sendMessage(token, chatId, text) {
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const body = { chat_id: chatId, text };

    const build = () => this._post(url, body);

    return this._enqueue(async () => {
      const result = await this._sendWith429Retry(build);
      if (!result.ok) {
        console.error("[TelegramClient] sendMessage error:", result.status, result.description);
      }
      return result;
    });
  },

  // ------------------------------------------------------------------
  // COLA + REINTENTOS
  // ------------------------------------------------------------------

  /**
   * Serializa una llamada en la cola global respetando la separacion
   * minima entre envios (evita rate limit de Telegram).
   * @param {() => Promise<*>} fn
   * @returns {Promise<*>}
   */
  async _enqueue(fn) {
    const run = this._queue.then(async () => {
      await this._sleep(this._interSendMs);
      return fn();
    });
    // Mantener la cadena viva aunque fn falle (nunca rechazada).
    this._queue = run.catch(() => {});
    return run;
  },

  /**
   * Ejecuta un envio reintentando ante HTTP 429. Respeta retry_after.
   * @param {() => Promise<{status: number, rawText: string}>} build
   * @returns {Promise<{ok: boolean, status: number, description?: string}>}
   */
  async _sendWith429Retry(build) {
    let last = null;

    for (let attempt = 0; attempt <= this._max429Retries; attempt++) {
      let resp;
      try {
        resp = await build();
      } catch (err) {
        last = { ok: false, status: 0, description: err.message };
        break;
      }

      let data = null;
      try { data = JSON.parse(resp.rawText); } catch (_) { data = null; }

      if (resp.status === 200 && data && data.ok === true) {
        return { ok: true, status: resp.status };
      }

      last = {
        ok: false,
        status: resp.status,
        description: (data && data.description) || resp.rawText.slice(0, 200) || `http ${resp.status}`,
      };

      // Rate limit: esperar retry_after y reintentar
      if (resp.status === 429) {
        const retryAfter = this._parseRetryAfter(data, resp.rawText);
        // Se expone en el resultado (campo aditivo) para que el sink pueda
        // devolver `retryAfter` al pipeline cuando se agoten los reintentos.
        last.retryAfter = retryAfter;
        const waitMs = retryAfter > 0 ? retryAfter * 1000 + 250 : 2 * 1000;
        console.warn(`[TelegramClient] 429 rate limit, reintentando en ${Math.round(waitMs / 1000)}s`);
        await this._sleep(waitMs);
        continue;
      }

      // Otro error (400, 403, etc.): no tiene sentido reintentar
      return last;
    }

    return last || { ok: false, status: 0, description: "Unknown error" };
  },

  /**
   * Extrae retry_after de la respuesta 429 de Telegram.
   * @param {object|null} data
   * @param {string} rawText
   * @returns {number}
   */
  _parseRetryAfter(data, rawText) {
    if (data && data.parameters && Number.isFinite(data.parameters.retry_after)) {
      return data.parameters.retry_after;
    }
    const m = /retry after (\d+)/i.exec(rawText || "");
    return m ? parseInt(m[1], 10) : 0;
  },

  /**
   * Dormir (helper).
   * @param {number} ms
   * @returns {Promise<void>}
   */
  _sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  },

  // ------------------------------------------------------------------
  // FETCH (Firefox: directo desde el background)
  // ------------------------------------------------------------------

  /**
   * POST a la Bot API. Acepta objeto (JSON) o FormData (multipart).
   * @param {string} url
   * @param {object|FormData} body
   * @returns {Promise<{status: number, rawText: string}>}
   */
  async _post(url, body) {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const opts = { method: "POST" };
    if (isForm) {
      opts.body = body; // fetch fija el boundary y Content-Type
    } else {
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(body);
    }
    const resp = await fetch(url, opts);
    const rawText = await resp.text().catch(() => "");
    return { status: resp.status, rawText };
  },
};

// ------------------------------------------------------------------
// SINK (SPEC-004 §4.1 y §4.2)
// ------------------------------------------------------------------

/**
 * Adaptador de `TelegramClient` al contrato de sink.
 *
 * Item de entrada: `{ platform, post, native, legacy, url, delivery? }`.
 *   - `payload`: `legacy` si existe (contrato congelado: ADR-002) y, si no,
 *     `native`.
 *   - `url`: el mismo permalink que recibe `sendPost`.
 *   - `delivery`: pistas del adaptador (`filePrefix`, `linkOnly`). Si el item no
 *     las trae, se piden a `SC.pipeline.hintsFor`, que es nucleo generico.
 *
 * Nota de orden de carga: este archivo se registra solo si `SC.sinks.register`
 * ya existe, es decir, si `lib/sinks/sinks.js` se cargó antes (así está en
 * `manifest.json`). Si se carga suelto (tests, orden distinto) no lanza: el
 * global `TelegramClient` sigue funcionando igual.
 */
(function () {
  "use strict";

  /** Id del sink: es a la vez su clave en `config.delivery` (SPEC-004 §4.1). */
  var SINK_ID = "telegram";

  /** Credenciales vigentes, fijadas por `init(cfg)`. Nunca se registran (Art. II). */
  var credentials = { token: "", chatId: "" };

  /**
   * Extrae `config.delivery.telegram` sin lanzar.
   * @param {*} config
   * @returns {object}
   */
  function telegramConfig(config) {
    if (!config || typeof config !== "object") return {};
    var delivery = config.delivery;
    if (!delivery || typeof delivery !== "object") return {};
    var telegram = delivery.telegram;
    return telegram && typeof telegram === "object" ? telegram : {};
  }

  /**
   * Guarda las credenciales de `config.delivery.telegram`.
   * @param {object} [config]
   */
  function init(config) {
    var cfg = telegramConfig(config);
    credentials = {
      token: cfg.token == null ? "" : String(cfg.token),
      chatId: cfg.chatId == null ? "" : String(cfg.chatId),
    };
  }

  /**
   * Payload a enviar: el legacy si existe, si no el nativo.
   * @param {object} item
   * @returns {object|null}
   */
  function payloadFor(item) {
    if (!item || typeof item !== "object") return null;
    if (item.legacy && typeof item.legacy === "object") return item.legacy;
    if (item.native && typeof item.native === "object") return item.native;
    return null;
  }

  /**
   * Pistas de entrega de un item.
   *
   * Se prefieren las que traiga el item (`item.delivery`), calculadas por el
   * adaptador. Si no vienen (mientras el *dispatch* por sinks no las propague,
   * tarea 5 de SPEC-004), se piden a `SC.pipeline.hintsFor`: es núcleo
   * genérico y localiza el adaptador por el host de la URL, así que el sink
   * sigue sin conocer ninguna red.
   *
   * @param {object} item
   * @returns {{filePrefix: string|null, linkOnly: string|null}|null}
   */
  function deliveryFor(item) {
    if (item && typeof item === "object") {
      if (item.delivery && typeof item.delivery === "object") return item.delivery;
    }
    try {
      if (
        typeof SC !== "undefined" &&
        SC &&
        SC.pipeline &&
        typeof SC.pipeline.hintsFor === "function"
      ) {
        return SC.pipeline.hintsFor(payloadFor(item), item && item.url);
      }
    } catch (_) {
      // Sin pistas se entrega con el comportamiento genérico (Art. V).
    }
    return null;
  }

  /**
   * Borra el token de un mensaje de error (Art. II: ni en logs ni en stats).
   * Cubre tanto la aparicion literal como la URL `.../bot<TOKEN>/...`.
   * @param {*} message
   * @param {string} token
   * @returns {string}
   */
  function redact(message, token) {
    var text = String(message == null ? "" : message);
    if (token) text = text.split(token).join("***");
    return text.replace(/bot[A-Za-z0-9:_-]+/g, "bot***");
  }

  /**
   * Traduce el resultado de `sendPost` al contrato del sink.
   *
   *   - éxito → `{ ok: true }`
   *   - 429 → reintentable, con `retry_after` (segundos)
   *   - sin estado (red) o 5xx → reintentable
   *   - otro 4xx (token/chatId inválidos) → definitivo
   *
   * @param {object} result - `{ ok, status, description, retryAfter? }`
   * @param {string} token
   * @returns {{ok: boolean, retriable?: boolean, retryAfter?: number, error?: string}}
   */
  function mapResult(result, token) {
    if (result && result.ok === true) return { ok: true };

    var status = result && typeof result.status === "number" ? result.status : 0;
    var description = result && result.description ? String(result.description) : "";
    var error = redact(description || (status ? "http " + status : "error de red"), token);

    if (status === 429) {
      var parsed =
        result && typeof result.retryAfter === "number" && isFinite(result.retryAfter) && result.retryAfter >= 0
          ? result.retryAfter
          : TelegramClient._parseRetryAfter(null, description);
      return { ok: false, retriable: true, retryAfter: parsed, error: error };
    }

    // status 0 = fetch rechazo o respuesta ilegible: puede ser transitorio.
    if (status === 0 || status >= 500) return { ok: false, retriable: true, error: error };

    return { ok: false, retriable: false, error: error };
  }

  /**
   * Entrega un item. Nunca lanza (Art. V): cualquier excepción se convierte en
   * un fallo reintentable.
   * @param {{platform?: string, post?: object, native?: object, legacy?: object, url?: string, delivery?: object}} item
   * @returns {Promise<{ok: boolean, retriable?: boolean, retryAfter?: number, error?: string}>}
   */
  async function accept(item) {
    var payload = payloadFor(item);
    if (!payload) {
      return { ok: false, retriable: false, error: "sink-telegram: item sin payload (ni legacy ni native)" };
    }

    var token = credentials.token;
    var chatId = credentials.chatId;
    if (!token || !chatId) {
      // La config puede cambiar; reintentar en el mismo instante no sirve.
      return { ok: false, retriable: false, error: "sink-telegram: faltan token o chatId" };
    }

    var url = item && typeof item.url === "string" ? item.url : "";

    var result;
    try {
      // Mismo payload, misma URL y mismas pistas que le pasa el dispatcher.
      result = await TelegramClient.sendPost(
        payload,
        url,
        { token: token, chatId: chatId },
        deliveryFor(item)
      );
    } catch (err) {
      var message = err && err.message ? err.message : String(err);
      return { ok: false, retriable: true, error: redact(message, token) };
    }

    return mapResult(result, token);
  }

  /**
   * Espera a que la cola serializada termine (los envíos ya encolados).
   * @returns {Promise<void>}
   */
  async function flush() {
    try {
      // Dos esperas: la segunda recoge lo que se encolará mientras la primera
      // terminaba. La cola nunca se rechaza (`_enqueue` la mantiene viva).
      await TelegramClient._queue;
      await TelegramClient._queue;
    } catch (_) {
      /* Art. V: un fallo al esperar la cola no se propaga */
    }
  }

  /**
   * Registra el sink si el registro ya está disponible y no estaba ya dado de
   * alta (idempotente: evita "sink duplicado" si el archivo se carga dos veces).
   * @returns {boolean} `true` si el sink queda registrado.
   */
  function registerSink() {
    if (typeof SC === "undefined" || !SC || !SC.sinks) return false;

    var sinks = SC.sinks;
    if (typeof sinks.register !== "function") return false;
    if (typeof sinks.get === "function" && sinks.get(SINK_ID)) return true;

    try {
      sinks.register({ id: SINK_ID, init: init, accept: accept, flush: flush });
    } catch (_) {
      return false;
    }
    return true;
  }

  registerSink();
})();
