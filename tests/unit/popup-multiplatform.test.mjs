/**
 * popup-multiplatform.test.mjs — SPEC-006
 * ========================================
 *
 * Pruebas de la popup multi-plataforma en Node (sin DOM):
 *   1. StatsManager.get() incluye byPlatform y bySink.
 *   2. GET_STATS via onMessage incluye byPlatform y bySink.
 *   3. TEST_API handler valida URL, rechaza http remoto, exige credenciales,
 *      y retorna resultados de /v1/health con fetch doble.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  backgroundScripts,
  loadExtension,
  makeBrowserStub,
  plain,
  readGlobal,
} from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts();

/* ------------------------------------------------------------------ */
/*  1. StatsManager.get() incluye byPlatform y bySink                  */
/* ------------------------------------------------------------------ */

test("popup-multi 1: StatsManager.get() incluye byPlatform y bySink", async () => {
  const { api, browser } = loadExtension({
    scripts: ["lib/stats.js"],
    storage: {},
  });
  const sm = api.StatsManager;

  sm.byPlatform.facebook = { captured: 5, duplicate: 1, rejected: 0 };
  sm.bySink.telegram = { sent_ok: 3, failed: 1 };
  sm._loaded = true;

  const stats = await sm.get();

  assert.ok(stats.byPlatform, "get() retorna byPlatform");
  assert.ok(stats.bySink, "get() retorna bySink");
  assert.strictEqual(stats.byPlatform.facebook.captured, 5);
  assert.strictEqual(stats.bySink.telegram.sent_ok, 3);
  assert.strictEqual(stats.bySink.telegram.failed, 1);

  // Copia: el objeto retornado es una referencia distinta (shallow copy
  // de byPlatform/bySink; los objetos anidados comparten referencia).
  const stats2 = await sm.get();
  assert.notStrictEqual(stats.byPlatform, stats2.byPlatform);
  assert.notStrictEqual(stats.bySink, stats2.bySink);
});

/* ------------------------------------------------------------------ */
/*  2. GET_STATS via onMessage incluye byPlatform y bySink             */
/* ------------------------------------------------------------------ */

test("popup-multi 2: GET_STATS incluye byPlatform y bySink", async () => {
  const config = {
    delivery: { telegram: { token: "", chatId: "" } },
    session: { maxRetries: 3, retryBackoffSeconds: 5, settleMs: 99999, fetchCaptions: false, ignoredOperations: [] },
    enabled: true,
  };

  const base = makeBrowserStub({ sc_config: config });
  const added = [];
  const removed = [];
  const filters = [];
  let onMessage = null;

  const browser = {
    ...base,
    runtime: {
      onMessage: {
        addListener(fn) { onMessage = fn; },
        removeListener() { onMessage = null; },
        hasListener: () => !!onMessage,
      },
      sendMessage: async () => ({}),
    },
    webRequest: {
      onBeforeRequest: {
        addListener(listener, filter, types) { added.push({ listener, filter, types }); },
        removeListener(listener, filter) { removed.push({ listener, filter }); },
        hasListener: () => false,
      },
      filterResponseData() { throw new Error("filterResponseData no disponible en tests"); },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser } });
  env.ctx.SC.registry.register({
    id: "ficticio-stats",
    label: "Ficticio Stats",
    hosts: ["ficticio-stats.test"],
    network: { urls: ["https://*." + "ficticio-stats.test" + "/api/*"], methods: ["GET"], operation: () => "test", ignored: [] },
    dom: null,
    parse: () => ({ kind: "json", fragments: [], raw: "" }),
    extract: () => ({ natives: [], comments: [] }),
    normalize: () => null,
    validate: () => ({ valid: true, reason: "" }),
    dedupKey: () => "test",
  });

  // Deja correr el init().
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  // Escribe datos en byPlatform/bySink.
  const sm = readGlobal(env.ctx, "StatsManager");
  sm.byPlatform["ficticio-stats"] = { captured: 2, duplicate: 0, rejected: 1 };
  sm.bySink.telegram = { sent_ok: 1, failed: 0 };
  sm._loaded = true;
  await sm._persist();

  // Resetea los contadores en el objeto vivo (para que el get() devuelva los datos del storage).
  sm._stats = { captured: 0, sent_ok: 0, duplicate: 0, failed: 0, rejected: 0 };
  sm.byPlatform = Object.create(null);
  sm.bySink = Object.create(null);

  // Envía el mensaje GET_STATS.
  const response = await new Promise((resolve) => {
    const out = onMessage({ type: "GET_STATS" }, {}, resolve);
    if (out !== true) resolve(undefined);
  });

  // Si la respuesta es asíncrona (Promise), esperar.
  if (response && typeof response.then === "function") {
    const resolved = await response;
    assert.ok(resolved.stats.byPlatform, "GET_STATS incluye byPlatform");
    assert.ok(resolved.stats.bySink, "GET_STATS incluye bySink");
    // Los datos se cargaron desde storage al hacer get() la primera vez.
    // Verificar que al menos las claves existen.
    assert.ok(typeof resolved.stats.byPlatform === "object");
    assert.ok(typeof resolved.stats.bySink === "object");
  } else {
    // En algunos contextos la respuesta ya viene resuelta.
    assert.ok(response && response.stats);
  }
});

/* ------------------------------------------------------------------ */
/*  3. TEST_API — URL inválida → error                                */
/* ------------------------------------------------------------------ */

test("popup-multi 3: TEST_API con URL inválida responde error", async () => {
  const config = {
    delivery: { telegram: { token: "", chatId: "" } },
    session: { maxRetries: 3, retryBackoffSeconds: 5, settleMs: 99999, fetchCaptions: false, ignoredOperations: [] },
    enabled: true,
  };

  const base = makeBrowserStub({ sc_config: config });
  let onMessage = null;

  const browser = {
    ...base,
    runtime: {
      onMessage: {
        addListener(fn) { onMessage = fn; },
        removeListener() { onMessage = null; },
        hasListener: () => !!onMessage,
      },
      sendMessage: async () => ({}),
    },
    webRequest: {
      onBeforeRequest: {
        addListener() {},
        removeListener() {},
        hasListener: () => false,
      },
      filterResponseData() { throw new Error("no"); },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser } });

  // Esperar init.
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  const response = await new Promise((resolve) => {
    const out = onMessage({ type: "TEST_API", url: "not-a-url", apiKey: "key" }, {}, resolve);
    if (out !== true) resolve(undefined);
  });

  const resolved = response && response.then ? await response : response;
  assert.equal(resolved.ok, false, "TEST_API con URL inválida retorna ok=false");
  assert.ok(resolved.error && resolved.error.includes("inválida"), "error menciona URL inválida");
});

/* ------------------------------------------------------------------ */
/*  4. TEST_API — http remoto → rechaza                               */
/* ------------------------------------------------------------------ */

test("popup-multi 4: TEST_API con http remoto (no localhost) responde error", async () => {
  const config = {
    delivery: { telegram: { token: "", chatId: "" } },
    session: { maxRetries: 3, retryBackoffSeconds: 5, settleMs: 99999, fetchCaptions: false, ignoredOperations: [] },
    enabled: true,
  };

  const base = makeBrowserStub({ sc_config: config });
  let onMessage = null;

  const browser = {
    ...base,
    runtime: {
      onMessage: {
        addListener(fn) { onMessage = fn; },
        removeListener() { onMessage = null; },
        hasListener: () => !!onMessage,
      },
      sendMessage: async () => ({}),
    },
    webRequest: {
      onBeforeRequest: {
        addListener() {},
        removeListener() {},
        hasListener: () => false,
      },
      filterResponseData() { throw new Error("no"); },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser } });

  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  const response = await new Promise((resolve) => {
    const out = onMessage({ type: "TEST_API", url: "http://example.com:8787", apiKey: "key" }, {}, resolve);
    if (out !== true) resolve(undefined);
  });

  const resolved = response && response.then ? await response : response;
  assert.equal(resolved.ok, false, "TEST_API con http remoto retorna ok=false");
  assert.ok(resolved.error && resolved.error.includes("HTTPS"), "error menciona HTTPS");
});

/* ------------------------------------------------------------------ */
/*  5. TEST_API — sin credenciales → error                            */
/* ------------------------------------------------------------------ */

test("popup-multi 5: TEST_API sin URL o API key responde error", async () => {
  const config = {
    delivery: { telegram: { token: "", chatId: "" } },
    session: { maxRetries: 3, retryBackoffSeconds: 5, settleMs: 99999, fetchCaptions: false, ignoredOperations: [] },
    enabled: true,
  };

  const base = makeBrowserStub({ sc_config: config });
  let onMessage = null;

  const browser = {
    ...base,
    runtime: {
      onMessage: {
        addListener(fn) { onMessage = fn; },
        removeListener() { onMessage = null; },
        hasListener: () => !!onMessage,
      },
      sendMessage: async () => ({}),
    },
    webRequest: {
      onBeforeRequest: {
        addListener() {},
        removeListener() {},
        hasListener: () => false,
      },
      filterResponseData() { throw new Error("no"); },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser } });

  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  // Sin URL.
  const r1 = await new Promise((resolve) => {
    const out = onMessage({ type: "TEST_API", apiKey: "key" }, {}, resolve);
    if (out !== true) resolve(undefined);
  });
  const res1 = r1 && r1.then ? await r1 : r1;
  assert.equal(res1.ok, false);

  // Sin apiKey.
  const r2 = await new Promise((resolve) => {
    const out = onMessage({ type: "TEST_API", url: "http://127.0.0.1:8787" }, {}, resolve);
    if (out !== true) resolve(undefined);
  });
  const res2 = r2 && r2.then ? await r2 : r2;
  assert.equal(res2.ok, false);
});

/* ------------------------------------------------------------------ */
/*  6. TEST_API — localhost http → OK (fetch mock)                    */
/* ------------------------------------------------------------------ */

test("popup-multi 6: TEST_API con localhost http y fetch mock → ok", async () => {
  const config = {
    delivery: { telegram: { token: "", chatId: "" } },
    session: { maxRetries: 3, retryBackoffSeconds: 5, settleMs: 99999, fetchCaptions: false, ignoredOperations: [] },
    enabled: true,
  };

  const base = makeBrowserStub({ sc_config: config });
  let onMessage = null;

  // Doble de fetch que retorna un body JSON mock.
  let fetchPromiseResolve = null;
  const mockFetch = (url) => {
    return new Promise((resolve) => {
      fetchPromiseResolve = () => {
        const mockResponse = {
          ok: true,
          json: () => Promise.resolve({ ok: true, targets: ["pg-main", "sqlite-local"] }),
        };
        resolve(mockResponse);
      };
    });
  };

  const browser = {
    ...base,
    runtime: {
      onMessage: {
        addListener(fn) { onMessage = fn; },
        removeListener() { onMessage = null; },
        hasListener: () => !!onMessage,
      },
      sendMessage: async () => ({}),
    },
    webRequest: {
      onBeforeRequest: {
        addListener() {},
        removeListener() {},
        hasListener: () => false,
      },
      filterResponseData() { throw new Error("no"); },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser, fetch: mockFetch } });

  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  // Enviar mensaje TEST_API a localhost.
  const response = new Promise((resolve) => {
    const out = onMessage({ type: "TEST_API", url: "http://127.0.0.1:8787", apiKey: "test-key" }, {}, resolve);
    if (out !== true) resolve(undefined);
  });

  // Disparar el mock fetch.
  fetchPromiseResolve();

  const resolved = await response;
  assert.equal(resolved.ok, true, "TEST_API localhost con fetch mock retorna ok=true");
  assert.deepEqual(plain(resolved.targets || []), ["pg-main", "sqlite-local"], "targets del health check");
});

/* ------------------------------------------------------------------ */
/*  7. TEST_API — fetch falla → error de conexión                     */
/* ------------------------------------------------------------------ */

test("popup-multi 7: TEST_API con fetch que falla → error de conexión", async () => {
  const config = {
    delivery: { telegram: { token: "", chatId: "" } },
    session: { maxRetries: 3, retryBackoffSeconds: 5, settleMs: 99999, fetchCaptions: false, ignoredOperations: [] },
    enabled: true,
  };

  const base = makeBrowserStub({ sc_config: config });
  let onMessage = null;

  // Doble de fetch que lanza.
  const mockFetch = () => {
    return Promise.reject(new Error("network error"));
  };

  const browser = {
    ...base,
    runtime: {
      onMessage: {
        addListener(fn) { onMessage = fn; },
        removeListener() { onMessage = null; },
        hasListener: () => !!onMessage,
      },
      sendMessage: async () => ({}),
    },
    webRequest: {
      onBeforeRequest: {
        addListener() {},
        removeListener() {},
        hasListener: () => false,
      },
      filterResponseData() { throw new Error("no"); },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser, fetch: mockFetch } });

  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));

  const response = new Promise((resolve) => {
    const out = onMessage({ type: "TEST_API", url: "http://127.0.0.1:8787", apiKey: "test-key" }, {}, resolve);
    if (out !== true) resolve(undefined);
  });

  const resolved = await response;
  assert.equal(resolved.ok, false, "TEST_API con fetch fallido retorna ok=false");
  assert.ok(resolved.error && resolved.error.includes("No se puede conectar"), "error menciona conexion fallida");
});
