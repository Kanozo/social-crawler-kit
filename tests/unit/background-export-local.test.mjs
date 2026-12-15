/**
 * background-export-local.test.mjs — SPEC-014 CA-5 (ADR-008)
 * ===========================================================
 *
 * Tests del handler `EXPORT_LOCAL` de `background.js`: debe esperar el resultado
 * real de `sinkLocal.flush('single')` y propagarlo a la popup, en vez de
 * responder `ok:true` inmediato. También comprueba que el manifest declara el
 * permiso `downloads` que exige `browser.downloads.download()`.
 *
 * Se reutiliza el arnés de `loadExtension` con un doble del sink local para
 * controlar los cuatro desenlaces (sin sink, éxito, sin registros y fallo).
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  backgroundScripts,
  loadExtension,
  makeBrowserStub,
  plain,
} from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts();

/** Config mínima de test: settle enorme para que la cola no se procese. */
function testConfig() {
  return {
    delivery: { telegram: { token: "", chatId: "" }, local: { enabled: true } },
    session: {
      maxRetries: 3,
      retryBackoffSeconds: 5,
      settleMs: 99999,
      fetchCaptions: false,
      ignoredOperations: [],
    },
    enabled: true,
  };
}

/**
 * Carga `background.js` con un `browser` mínimo y captura su listener
 * `runtime.onMessage`. El sink local se sustituye por un doble controlado.
 *
 * @param {{sink?: object|null, flush?: Function}} [opts]
 */
function makeExportEnv(opts = {}) {
  const flushCalls = [];
  const baseSink =
    opts.sink === undefined
      ? { id: "local", flush: () => Promise.resolve(true) }
      : opts.sink;
  // Envolver el flush para espiar el argumento sin cambiar su semántica
  // (un flush sincrónico que lanza debe seguir lanzando).
  const sink = baseSink
    ? {
        ...baseSink,
        flush(type) {
          flushCalls.push(type);
          return baseSink.flush(type);
        },
      }
    : null;

  const base = makeBrowserStub({ sc_config: testConfig() });
  let onMessage = null;

  const browser = {
    ...base,
    runtime: {
      onMessage: {
        addListener(fn) {
          onMessage = fn;
        },
        removeListener() {
          onMessage = null;
        },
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
      filterResponseData() {
        throw new Error("filterResponseData no disponible en tests");
      },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser } });
  env.ctx.SC.sinks.get = (id) => (id === "local" ? sink : undefined);

  /** Envía `EXPORT_LOCAL` al listener real y espera la `sendResponse`. */
  const send = () =>
    new Promise((resolve) => {
      const out = onMessage({ type: "EXPORT_LOCAL" }, {}, resolve);
      if (out !== true) resolve(undefined);
    });

  /** Cancela los timers que dejaría el `init()` del arranque. */
  const cleanup = () => {
    const d = env.api.PostDispatcher;
    if (d) {
      clearTimeout(d._settleTimer);
      clearTimeout(d._persistSeenTimer);
      d._settleTimer = null;
      d._persistSeenTimer = null;
      d._queue.length = 0;
    }
    if (env.api.diagTimer) clearTimeout(env.api.diagTimer);
    if (env.api.opsSurfacesTimer) clearTimeout(env.api.opsSurfacesTimer);
    env.api.diagTimer = null;
    env.api.opsSurfacesTimer = null;
  };

  return { ...env, browser, send, flushCalls, cleanup };
}

test("CA-5: el manifest declara el permiso downloads (ADR-008)", () => {
  const { manifest } = loadExtension({ scripts: backgroundScripts({ includeBackground: false }) });
  assert.ok(
    Array.isArray(manifest.permissions) && manifest.permissions.includes("downloads"),
    "browser.downloads exige el permiso downloads en MV2"
  );
});

test("CA-5: EXPORT_LOCAL sin sink local → ok:false con error claro", async (t) => {
  const env = makeExportEnv({ sink: null });
  t.after(env.cleanup);

  const response = await env.send();
  assert.deepEqual(plain(response), {
    ok: false,
    error: "Sink local no disponible",
  });
});

test("CA-5: EXPORT_LOCAL con flush('single') → true → ok/exported con mensaje", async (t) => {
  const env = makeExportEnv();
  t.after(env.cleanup);

  const response = await env.send();
  assert.deepEqual(plain(response), {
    ok: true,
    result: "exported",
    message: "Exportación JSON generada",
  });
  assert.deepEqual(plain(env.flushCalls), ["single"], "se llama a flush('single')");
});

test("CA-5: EXPORT_LOCAL con flush('single') → null → ok:false con error claro", async (t) => {
  const env = makeExportEnv({
    sink: { id: "local", flush: () => Promise.resolve(null) },
  });
  t.after(env.cleanup);

  const response = await env.send();
  assert.equal(response.ok, false);
  assert.match(
    response.error,
    /Sin registros para exportar o la API de descargas no está disponible/
  );
  assert.deepEqual(plain(env.flushCalls), ["single"]);
});

test("CA-5: EXPORT_LOCAL con flush que rechaza → ok:false con el error", async (t) => {
  const env = makeExportEnv({
    sink: { id: "local", flush: () => Promise.reject(new Error("IDB roto")) },
  });
  t.after(env.cleanup);

  const response = await env.send();
  assert.equal(response.ok, false);
  assert.match(response.error, /No se pudo exportar el JSON local: IDB roto/);
});

test("CA-5: EXPORT_LOCAL con flush sincrónico que lanza → ok:false sin propagar", async (t) => {
  const env = makeExportEnv({
    sink: {
      id: "local",
      flush() {
        throw new Error("fallo sincrónico");
      },
    },
  });
  t.after(env.cleanup);

  const response = await env.send();
  assert.equal(response.ok, false);
  assert.match(response.error, /No se pudo exportar el JSON local: fallo sincrónico/);
});

test("CA-5: EXPORT_LOCAL con resultado inesperado del flush → ok:false", async (t) => {
  const env = makeExportEnv({
    sink: { id: "local", flush: () => Promise.resolve("rarísimo") },
  });
  t.after(env.cleanup);

  const response = await env.send();
  assert.equal(response.ok, false);
  assert.match(response.error, /Resultado inesperado del flush/);
});
