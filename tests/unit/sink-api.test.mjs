/**
 * sink-api.test.mjs
 * ==================
 * Tests del sink API de ingesta (SPEC-008 §3.5, SPEC-004 §4.1).
 *
 * Sin red: `fetch` es un doble inyectado por `opts.globals`.
 * Los timers se neutralizan para que la suite no tarde.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { loadExtension, plain } from "../helpers/load-extension.mjs";

// ------------------------------------------------------------------
// Scripts mínimos: namespace → config → sinks → sink-api (orden del manifest).
// ------------------------------------------------------------------
var SCRIPTS = [
  "lib/core/namespace.js",
  "lib/config.js",
  "lib/sinks/sinks.js",
  "lib/sinks/sink-api.js",
];

// ------------------------------------------------------------------
// Credenciales ficticias (Art. II: nada real).
// ------------------------------------------------------------------
var CREDS = {
  baseUrl: "https://api.example.com",
  apiKey: "clave-de-prueba-abc123",
  timeoutMs: 10000,
};

var CONFIG = {
  configVersion: 3,
  delivery: {
    telegram: { enabled: false },
    local: { enabled: false },
    api: CREDS,
  },
};

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------

/**
 * Crea un fetch doble: guarda las llamadas y responde con
 * lo que devuelva `respond`.
 *
 * @param {(n: number, url: string, opts: object) => object | Promise<object>} respond
 * @returns {{fn: Function, calls: Array}}
 */
/**
 * Crea un fetch doble: guarda las llamadas y responde con
 * lo que devuelva `respond`.
 *
 * `respond` recibe (n, url, opts) y devuelve un Response.
 * La función devuelta es async para devolver una Promise (como fetch real).
 *
 * @param {(n: number, url: string, opts: object) => object | Promise<object>} respond
 * @returns {{fn: Function, calls: Array}}
 */
function makeFetch(respond) {
  var calls = [];
  var fn = async function (url, opts) {
    calls.push({ url: url, opts: opts });
    return respond(calls.length, url, opts);
  };
  fn.calls = calls;
  return { fn: fn, calls: calls };
}

/**
 * Construye un objeto Response mínimo compatible con el código del sink.
 */
function makeResponse(status, body, headers) {
  var headerMap = {};
  if (headers) {
    for (var k of Object.keys(headers)) {
      headerMap[k.toLowerCase()] = headers[k];
    }
  }
  return {
    status: status,
    ok: status >= 200 && status < 300,
    headers: {
      get: function (name) {
        return headerMap[name.toLowerCase()] || null;
      },
    },
    json: function () {
      return Promise.resolve(body ? JSON.parse(body) : {});
    },
    text: function () {
      return Promise.resolve(body || "");
    },
  };
}

/** Consola silenciosa para no saturar la salida de tests. */
var QUIET = {
  log: function () {},
  info: function () {},
  warn: function () {},
  error: function () {},
  debug: function () {},
};

/**
 * Carga el contexto con un fetch doble y la configuración dada.
 * Devuelve el sink registrado (SC.sinks.get("api")) para operar directamente.
 *
 * @param {object} [cfg] configuración (por defecto CONFIG)
 * @param {(n, url, opts) => object} respond
 * @returns {{ctx: object, fetchDouble: Function, fetchCalls: Array, sink: object, sinks: object}}
 */
function setup(cfg, respond) {
  var fetchDouble = makeFetch(respond || function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  var opts = {
    scripts: SCRIPTS,
    globals: { fetch: fetchDouble.fn, console: QUIET },
  };
  if (cfg) {
    opts.storage = { sc_config: cfg };
  }
  var result = loadExtension(opts);
  return {
    ctx: result.ctx,
    fetchDouble: fetchDouble.fn,
    fetchCalls: fetchDouble.calls,
    sinks: result.ctx.SC.sinks,
    sink: result.ctx.SC.sinks.get("api"),
  };
}

// ------------------------------------------------------------------
// Tests: validateUrl (a través de init)
// ------------------------------------------------------------------

test("sink-api: validateUrl — localhost acepta http", async function () {
  var cfg = Object.assign({}, CONFIG, {
    delivery: Object.assign({}, CONFIG.delivery, {
      api: Object.assign({}, CONFIG.delivery.api, {
        baseUrl: "http://localhost:8787",
      }),
    }),
  });
  var { ctx, sink } = setup(cfg, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  // init con http://localhost → resuelve.
  await sink.init(cfg);
  assert.equal(sink.id, "api");
});

test("sink-api: validateUrl — 127.0.0.1 acepta http", async function () {
  var cfg = Object.assign({}, CONFIG, {
    delivery: Object.assign({}, CONFIG.delivery, {
      api: Object.assign({}, CONFIG.delivery.api, {
        baseUrl: "http://127.0.0.1:8787",
      }),
    }),
  });
  var { ctx, sink } = setup(cfg, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(cfg);
  assert.ok(true);
});

test("sink-api: validateUrl — remoto rechaza http", async function () {
  var cfg = Object.assign({}, CONFIG, {
    delivery: Object.assign({}, CONFIG.delivery, {
      api: Object.assign({}, CONFIG.delivery.api, {
        baseUrl: "http://api.example.com",
      }),
    }),
  });
  var { ctx, sink } = setup(cfg);
  try {
    await sink.init(cfg);
    assert.fail("debería rechazar http remoto");
  } catch (e) {
    assert.ok(
      e.message.indexOf("HTTPS") >= 0 ||
        e.message.indexOf("obligatorio") >= 0
    );
  }
});

test("sink-api: validateUrl — remoto acepta https", async function () {
  var cfg = Object.assign({}, CONFIG, {
    delivery: Object.assign({}, CONFIG.delivery, {
      api: Object.assign({}, CONFIG.delivery.api, {
        baseUrl: "https://api.example.com",
      }),
    }),
  });
  var { ctx, sink } = setup(cfg, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(cfg);
  assert.ok(true);
});

// ------------------------------------------------------------------
// Tests: init
// ------------------------------------------------------------------

test("sink-api: init — sin baseUrl rechaza", async function () {
  var noUrl = {
    configVersion: 3,
    delivery: {
      telegram: { enabled: false },
      local: { enabled: false },
      api: { apiKey: "key", baseUrl: "" },
    },
  };
  var { ctx, sink } = setup(noUrl);
  try {
    await sink.init(noUrl);
    assert.fail("debería rechazar sin baseUrl");
  } catch (e) {
    assert.ok(e.message.indexOf("baseUrl") >= 0);
  }
});

test("sink-api: init — sin apiKey rechaza", async function () {
  var noKey = {
    configVersion: 3,
    delivery: {
      telegram: { enabled: false },
      local: { enabled: false },
      api: { baseUrl: "https://api.example.com", apiKey: "" },
    },
  };
  var { ctx, sink } = setup(noKey);
  try {
    await sink.init(noKey);
    assert.fail("debería rechazar sin apiKey");
  } catch (e) {
    assert.ok(e.message.indexOf("apiKey") >= 0);
  }
});

test("sink-api: init — válido resuelve", async function () {
  var { ctx, sink } = setup(CONFIG, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(CONFIG);
  assert.equal(sink.id, "api");
});

test("sink-api: init — timeoutMs personalizado", async function () {
  var cfg = Object.assign({}, CONFIG, {
    delivery: Object.assign({}, CONFIG.delivery, {
      api: Object.assign({}, CONFIG.delivery.api, { timeoutMs: 500 }),
    }),
  });
  var { ctx, sink } = setup(cfg, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(cfg);
  assert.ok(true);
});

// ------------------------------------------------------------------
// Tests: accept
// ------------------------------------------------------------------

test("sink-api: accept — con config válido envía fetch", async function () {
  var { ctx, fetchCalls, sink } = setup(CONFIG, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(CONFIG);

  var item = {
    platform: "facebook",
    post: {
      kind: "social-crawler/post@2",
      id: "123",
      platform: "facebook",
      text: "hola",
    },
    url: "https://facebook.com/123",
    targets: ["pg-main"],
  };

  var result = await sink.accept(item);
  assert.equal(result.ok, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, "https://api.example.com/v1/posts");
  assert.equal(
    fetchCalls[0].opts.headers["Authorization"],
    "Bearer " + CREDS.apiKey
  );
  assert.equal(fetchCalls[0].opts.headers["Content-Type"], "application/json");
  var body = JSON.parse(fetchCalls[0].opts.body);
  assert.equal(body.records.length, 1);
  assert.equal(body.records[0].id, "123");
  assert.deepEqual(body.targets, ["pg-main"]);
});

test("sink-api: accept — 401 → retriable: false", async function () {
  var { ctx, sink } = setup(CONFIG, function () {
    return makeResponse(401, JSON.stringify({ ok: false, code: "E_AUTH" }));
  });
  await sink.init(CONFIG);

  var item = {
    post: { id: "456", platform: "instagram", text: "bye" },
    url: "https://instagram.com/456",
  };

  var result = await sink.accept(item);
  assert.equal(result.ok, false);
  assert.equal(result.retriable, false);
});

test("sink-api: accept — 403 → retriable: false", async function () {
  var { ctx, sink } = setup(CONFIG, function () {
    return makeResponse(403, JSON.stringify({ ok: false, code: "E_SCOPE" }));
  });
  await sink.init(CONFIG);

  var result = await sink.accept({
    post: { id: "789", platform: "facebook" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.retriable, false);
});

test("sink-api: accept — 429 → retryAfter", async function () {
  var { ctx, sink } = setup(CONFIG, function () {
    return makeResponse(429, JSON.stringify({ ok: false }), {
      "Retry-After": "30",
    });
  });
  await sink.init(CONFIG);

  var result = await sink.accept({
    post: { id: "100", platform: "facebook" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.retriable, true);
  assert.equal(result.retryAfter, 30);
});

test("sink-api: accept — 429 sin header Retry-After → default 5s", async function () {
  var { ctx, sink } = setup(CONFIG, function () {
    return makeResponse(429, JSON.stringify({ ok: false }), {});
  });
  await sink.init(CONFIG);

  var result = await sink.accept({ post: { id: "101" } });
  assert.equal(result.ok, false);
  assert.equal(result.retriable, true);
  assert.equal(result.retryAfter, 5);
});

test("sink-api: accept — error de red → retriable: true", async function () {
  var { ctx, sink } = setup(CONFIG, function () {
    throw new Error("Network error when attempting to fetch resource.");
  });
  await sink.init(CONFIG);

  var result = await sink.accept({ post: { id: "102" } });
  assert.equal(result.ok, false);
  assert.equal(result.retriable, true);
});

test("sink-api: accept — timeout simulado → retriable: true", async function () {
  var cfg = Object.assign({}, CONFIG, {
    delivery: Object.assign({}, CONFIG.delivery, {
      api: Object.assign({}, CONFIG.delivery.api, { timeoutMs: 50 }),
    }),
  });
  var { ctx, sink } = setup(cfg, function () {
    // Simular un timeout: el fetch lanza un error (no espera el timeout real).
    throw new Error("timeout");
  });
  await sink.init(cfg);

  var result = await sink.accept({ post: { id: "103" } });
  assert.equal(result.ok, false);
  assert.equal(result.retriable, true);
});

test("sink-api: accept — sin config → { ok: false, retriable: false }", async function () {
  // Sin init: _config está vacío.
  var { ctx, sink } = setup(null);

  var result = await sink.accept({ post: { id: "999" } });
  assert.equal(result.ok, false);
  assert.equal(result.retriable, false);
});

test("sink-api: accept — sin post en item → { ok: false, retriable: false }", async function () {
  var { ctx, fetchCalls, sink } = setup(CONFIG, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(CONFIG);

  // Item sin campo post: no hay qué enviar.
  var result = await sink.accept({ platform: "facebook" });
  assert.equal(result.ok, false);
  assert.equal(result.retriable, false);
});

test("sink-api: accept — fallback a native si no hay post", async function () {
  var { ctx, fetchCalls, sink } = setup(CONFIG, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(CONFIG);

  var result = await sink.accept({
    native: { pk: "555", media_type: 1, caption: "test" },
  });
  assert.equal(result.ok, true);
  var body = JSON.parse(fetchCalls[0].opts.body);
  assert.equal(body.records[0].pk, "555");
});

test("sink-api: accept — fallback a legacy si no hay post ni native", async function () {
  var { ctx, fetchCalls, sink } = setup(CONFIG, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  await sink.init(CONFIG);

  var result = await sink.accept({
    legacy: { id: "666", permalink_url: "https://fb.com/666" },
  });
  assert.equal(result.ok, true);
  var body = JSON.parse(fetchCalls[0].opts.body);
  assert.equal(body.records[0].id, "666");
});

// ------------------------------------------------------------------
// Tests: id
// ------------------------------------------------------------------

test("sink-api: id es 'api'", function () {
  var { sink } = setup(CONFIG, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  assert.equal(sink.id, "api");
});

test("sink-api: id está en la lista de sinks", function () {
  var { sinks } = setup(CONFIG, function () {
    return makeResponse(200, JSON.stringify({ ok: true }));
  });
  var list = sinks.list();
  var found = false;
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === "api") {
      found = true;
      break;
    }
  }
  assert.equal(found, true);
});
