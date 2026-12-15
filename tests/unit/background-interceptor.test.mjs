import test from "node:test";
import assert from "node:assert/strict";
import {
  backgroundScripts,
  loadExtension,
  makeBrowserStub,
  plain,
  readGlobal,
} from "../helpers/load-extension.mjs";

/**
 * Interceptor por plataforma de `background.js` — SPEC-003 §4.2, RF-2, RF-3,
 * RNF-1, B-03 y Art. V.
 *
 * Los adaptadores reales (Facebook e Instagram) se registran solos porque los
 * carga el manifest. Los adaptadores `ficticio*` son redes inventadas que se
 * registran a mano DESPUÉS de cargar los scripts: por eso, cuando el test los
 * necesita, vuelve a llamar a `registerNetworkListeners` (el mismo camino que
 * usan `SET_CONFIG`/`SET_ENABLED`).
 */

const SCRIPTS = backgroundScripts();

/** Config mínima de test: settle enorme para que la cola no se procese. */
function testConfig(overrides = {}) {
  return {
    delivery: { telegram: { token: "", chatId: "" } },
    session: {
      maxRetries: 3,
      retryBackoffSeconds: 5,
      settleMs: 99999,
      fetchCaptions: false,
      ignoredOperations: [],
    },
    enabled: true,
    platforms: {
      facebook: { enabled: true },
      instagram: { enabled: true },
      bluesky: { enabled: true },
      threads: { enabled: true },
      x: { enabled: true },
      pinterest: { enabled: true },
      mastodon: { enabled: true },
    },
    ...overrides,
  };
}

/** Doble del `filterResponseData` de Firefox. */
function makeFilterDouble(requestId) {
  const filter = {
    requestId,
    calls: { write: [], close: 0, disconnect: 0 },
    ondata: null,
    onstop: null,
    onerror: null,
  };
  filter.write = (data) => filter.calls.write.push(data);
  filter.close = () => {
    filter.calls.close++;
  };
  filter.disconnect = () => {
    filter.calls.disconnect++;
  };
  return filter;
}

/** Adaptador ficticio que cumple el contrato (§4.1). */
function makeAdapter(id, overrides = {}) {
  return {
    id,
    label: id,
    hosts: [id + ".test"],
    network: {
      urls: ["https://*." + id + ".test/api/*"],
      methods: ["GET"],
      operation: () => "operation-" + id,
      ignored: [],
    },
    dom: null,
    parse: (raw) => ({ kind: "json", fragments: [], raw: String(raw || "") }),
    extract: () => ({ natives: [], comments: [] }),
    normalize: () => null,
    validate: () => ({ valid: true, reason: "" }),
    dedupKey: () => id,
    ...overrides,
  };
}

/**
 * Carga la extensión con un `browser` espiado y devuelve los registros de
 * `addListener`/`removeListener` y de `filterResponseData`.
 */
function makeInterceptorEnv({ storage = { sc_config: testConfig() }, adapters = [] } = {}) {
  const base = makeBrowserStub(storage);
  const added = [];
  const removed = [];
  const filters = [];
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
        addListener(listener, filter, types) {
          added.push({ listener, filter, types });
        },
        removeListener(listener, filter) {
          removed.push({ listener, filter });
        },
        hasListener: () => false,
      },
      filterResponseData(requestId) {
        const filter = makeFilterDouble(requestId);
        filters.push(filter);
        return filter;
      },
    },
  };

  const env = loadExtension({ scripts: SCRIPTS, globals: { browser } });
  for (const adapter of adapters) env.ctx.SC.registry.register(adapter);

  /** Deja correr el `init()` asíncrono del arranque (solo promesas, sin timers). */
  const ready = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  /** Envía un mensaje al `runtime.onMessage` real de background.js. */
  const send = (message) =>
    new Promise((resolve) => {
      const out = onMessage(message, {}, resolve);
      if (out !== true) resolve(undefined);
    });

  /** Cancela los timers que dejan el proceso de test vivo. */
  const cleanup = () => {
    const d = env.api.PostDispatcher;
    if (d && d._settleTimer) clearTimeout(d._settleTimer);
    if (d && d._persistSeenTimer) clearTimeout(d._persistSeenTimer);
    if (d) {
      d._settleTimer = null;
      d._persistSeenTimer = null;
      d._queue.length = 0;
    }
    if (env.api.diagTimer) clearTimeout(env.api.diagTimer);
    if (env.api.opsSurfacesTimer) clearTimeout(env.api.opsSurfacesTimer);
    env.api.diagTimer = null;
    env.api.opsSurfacesTimer = null;
  };

  /** Busca el listener registrado para un adaptador por sus URLs. */
  const listenerFor = (adapter) => {
    const key = adapter.network.urls.join("|");
    return added.find((entry) => entry.filter.urls.join("|") === key);
  };

  return {
    ...env,
    browser,
    added,
    removed,
    filters,
    registry: env.ctx.SC.registry,
    ready,
    send,
    cleanup,
    listenerFor,
  };
}

test("T6b: registra un listener por adaptador habilitado con red y sus propias URLs", async (t) => {
  const env = makeInterceptorEnv();
  t.after(env.cleanup);
  await env.ready();

  const conRed = env.registry.list().filter((a) => a.network);
  assert.ok(conRed.length >= 2, "el manifest carga Facebook e Instagram");
  assert.equal(env.added.length, conRed.length, "un listener por adaptador con red");

  for (const adapter of conRed) {
    const entry = env.listenerFor(adapter);
    assert.ok(entry, "falta el listener de " + adapter.id);
    assert.deepEqual(plain(entry.filter.urls), plain(adapter.network.urls));
  }
});

test("T6b: los listeners se registran con blocking y requestBody", async (t) => {
  const env = makeInterceptorEnv();
  t.after(env.cleanup);
  await env.ready();

  assert.ok(env.added.length > 0, "no se registró ningún listener");
  for (const entry of env.added) {
    assert.deepEqual(plain(entry.types), ["blocking", "requestBody"]);
  }
});

test("T6b / B-03 / RF-2: una petición GET de un adaptador GET se intercepta", async (t) => {
  const adapter = makeAdapter("ficticio-get");
  const env = makeInterceptorEnv({ adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  // El adaptador se registró después del arranque: re-registrar como SET_CONFIG.
  env.api.registerNetworkListeners(env.api.activeConfig);

  const entry = env.listenerFor(adapter);
  assert.ok(entry, "falta el listener del adaptador ficticio");

  entry.listener({
    requestId: 101,
    method: "GET",
    url: "https://www.ficticio-get.test/api/graphql",
  });

  assert.equal(env.filters.length, 1, "una petición GET debe abrir filterResponseData");
  assert.equal(env.filters[0].requestId, 101);
});

test("T6b: un método no declarado por el adaptador no se intercepta", async (t) => {
  const adapter = makeAdapter("ficticio-solo-get");
  const env = makeInterceptorEnv({ adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  env.api.registerNetworkListeners(env.api.activeConfig);
  const entry = env.listenerFor(adapter);

  entry.listener({
    requestId: 102,
    method: "POST",
    url: "https://www.ficticio-solo-get.test/api/graphql",
  });

  assert.equal(env.filters.length, 0, "POST no está en methods: no se intercepta");
});

test("T6b: una petición POST de un adaptador POST se intercepta", async (t) => {
  const adapter = makeAdapter("ficticio-post", {
    network: {
      urls: ["https://*.ficticio-post.test/api/*"],
      methods: ["POST"],
      operation: () => "PostQuery",
      ignored: [],
    },
  });
  const env = makeInterceptorEnv({ adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  env.api.registerNetworkListeners(env.api.activeConfig);
  const entry = env.listenerFor(adapter);

  entry.listener({
    requestId: 103,
    method: "POST",
    url: "https://www.ficticio-post.test/api/graphql",
  });

  assert.equal(env.filters.length, 1);
});

test("T6b: una operación en session.ignoredOperations no se intercepta", async (t) => {
  const config = testConfig();
  config.session.ignoredOperations = ["OperacionIgnorada"];

  const adapter = makeAdapter("ficticio-ignorada", {
    network: {
      urls: ["https://*.ficticio-ignorada.test/api/*"],
      methods: ["GET"],
      operation: () => "OperacionIgnorada",
      ignored: [],
    },
  });
  const env = makeInterceptorEnv({ storage: { sc_config: config }, adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  env.api.registerNetworkListeners(env.api.activeConfig);
  const entry = env.listenerFor(adapter);

  entry.listener({
    requestId: 104,
    method: "GET",
    url: "https://www.ficticio-ignorada.test/api/graphql",
  });

  assert.equal(env.filters.length, 0, "la operación ignorada no debe abrir el filtro");
});

test("T6b: una operación declarada en network.ignored del adaptador no se intercepta", async (t) => {
  const adapter = makeAdapter("ficticio-ignorada-por-adaptador", {
    network: {
      urls: ["https://*.ficticio-ignorada-por-adaptador.test/api/*"],
      methods: ["GET"],
      operation: () => "OperacionIgnorada",
      ignored: ["OperacionIgnorada"],
    },
  });
  const env = makeInterceptorEnv({ adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  env.api.registerNetworkListeners(env.api.activeConfig);
  const entry = env.listenerFor(adapter);

  entry.listener({
    requestId: 109,
    method: "GET",
    url: "https://www.ficticio-ignorada-por-adaptador.test/api/graphql",
  });

  assert.equal(env.filters.length, 0, "la lista `ignored` del adaptador también filtra");
});

test("T6b: SET_ENABLED a false detiene la captura sin desregistrar el listener", async (t) => {
  const env = makeInterceptorEnv();
  t.after(env.cleanup);
  await env.ready();

  const facebook = env.registry.get("facebook");
  const entry = env.listenerFor(facebook);
  assert.ok(entry, "falta el listener de Facebook");

  const respuesta = await env.send({ type: "SET_ENABLED", enabled: false });
  assert.equal(respuesta.enabled, false);

  entry.listener({
    requestId: 105,
    method: "POST",
    url: "https://www.facebook.com/api/graphql/",
  });

  assert.equal(env.filters.length, 0, "con la captura apagada no se abre el filtro");
});

test("T6b / RNF-1: desactivar una plataforma quita su listener; reconfigurar re-registra", async (t) => {
  const config = testConfig({
    platforms: { instagram: { enabled: false } },
  });
  const env = makeInterceptorEnv({ storage: { sc_config: config } });
  t.after(env.cleanup);
  await env.ready();

  const facebook = env.registry.get("facebook");
  const instagram = env.registry.get("instagram");

  assert.ok(env.listenerFor(facebook), "Facebook debe tener listener");
  assert.equal(env.listenerFor(instagram), undefined, "Instagram está desactivado");
  assert.equal(env.removed.length, 0, "en el arranque no había listeners previos que quitar");

  // Reconfigurar con Instagram activo.
  const activado = testConfig({ platforms: { instagram: { enabled: true } } });
  await env.send({ type: "SET_CONFIG", config: activado });

  assert.ok(env.removed.length >= 1, "al reconfigurar se quitan los listeners previos");
  assert.ok(env.listenerFor(facebook), "Facebook sigue con listener");
  assert.ok(env.listenerFor(instagram), "Instagram recupera su listener");
});

test("T6b / Art. V: filter.write recibe los mismos bytes y filter.close() se llama", async (t) => {
  const adapter = makeAdapter("ficticio-artv", {
    extract: () => ({
      natives: [{ id: "1", permalink_url: "https://ficticio-artv.test/p/1" }],
      comments: [],
    }),
  });
  const env = makeInterceptorEnv({ adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  env.api.registerNetworkListeners(env.api.activeConfig);
  const entry = env.listenerFor(adapter);

  entry.listener({
    requestId: 106,
    method: "GET",
    url: "https://www.ficticio-artv.test/api/graphql",
  });

  const filter = env.filters[0];
  const bytes = new TextEncoder().encode('{"hola":"mundo"}');

  filter.ondata({ data: bytes });
  filter.onstop();

  assert.equal(filter.calls.write.length, 1, "los datos deben reenviarse a la página");
  assert.equal(filter.calls.write[0], bytes, "se reenvían los MISMOS bytes");
  assert.equal(filter.calls.close, 1, "el filtro debe cerrarse");
});

test("T6b / Art. V: un pipeline que lanza no impide write ni close", async (t) => {
  const adapter = makeAdapter("ficticio-roto");
  const env = makeInterceptorEnv({ adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  env.api.registerNetworkListeners(env.api.activeConfig);
  const entry = env.listenerFor(adapter);

  // El pipeline lanza a propósito (peor caso: ni siquiera el núcleo es fiable).
  env.ctx.SC.pipeline.process = () => {
    throw new Error("pipeline roto a propósito");
  };

  entry.listener({
    requestId: 107,
    method: "GET",
    url: "https://www.ficticio-roto.test/api/graphql",
  });

  const filter = env.filters[0];
  const bytes = new TextEncoder().encode("cuerpo");

  assert.doesNotThrow(() => {
    filter.ondata({ data: bytes });
    filter.onstop();
  });
  assert.equal(filter.calls.write.length, 1, "la página recibe sus datos igualmente");
  assert.equal(filter.calls.write[0], bytes);
  assert.equal(filter.calls.close, 1, "el filtro se cierra igualmente");
});

test("T6b: el diagnóstico refleja operación, posts y superficies del pipeline", async (t) => {
  const adapter = makeAdapter("ficticio-diag", {
    network: {
      urls: ["https://*.ficticio-diag.test/api/*"],
      methods: ["GET"],
      operation: () => "DiagQuery",
      ignored: [],
    },
    extract: () => ({
      natives: [
        { id: "1", permalink_url: "https://ficticio-diag.test/p/1", surface: "ficticio feed" },
        { id: "2", permalink_url: "https://ficticio-diag.test/p/2", surface: "ficticio feed" },
      ],
      comments: [],
    }),
  });
  const env = makeInterceptorEnv({ adapters: [adapter] });
  t.after(env.cleanup);
  await env.ready();

  env.api.registerNetworkListeners(env.api.activeConfig);
  const entry = env.listenerFor(adapter);

  entry.listener({
    requestId: 108,
    method: "GET",
    url: "https://www.ficticio-diag.test/api/graphql",
  });

  const filter = env.filters[0];
  filter.ondata({ data: new TextEncoder().encode("cuerpo-de-prueba") });
  filter.onstop();

  assert.equal(env.api.diag.operations, 1);
  assert.equal(env.api.diag.posts, 2);
  assert.equal(env.api.diag.rawLen, "cuerpo-de-prueba".length);
  assert.equal(env.api.diag.lastOperation, "DiagQuery");
  assert.equal(env.api.diag.lastSample, "cuerpo-de-prueba");
  assert.equal(readGlobal(env.ctx, "operationsSeen").DiagQuery, 1);
  assert.equal(readGlobal(env.ctx, "surfacesSeen")["ficticio feed"], 2);
});

test("T6c: la vía de red de Facebook vuelve a llenar fragments/containers/directStories", async (t) => {
  const env = makeInterceptorEnv();
  t.after(env.cleanup);
  await env.ready();

  const facebook = env.registry.get("facebook");
  const entry = env.listenerFor(facebook);
  assert.ok(entry, "falta el listener de Facebook");

  entry.listener({
    requestId: 111,
    method: "POST",
    url: "https://www.facebook.com/api/graphql/",
  });

  const filter = env.filters[0];
  // Relay sintético: `data.node.edges[].node` es un `Story` directo, así que el
  // analizador del adaptador cuenta un contenedor y una story directa.
  const body = '{"data":{"node":{"edges":[{"node":{"__typename":"Story"}}]}}}';
  filter.ondata({ data: new TextEncoder().encode(body) });
  filter.onstop();

  const diag = env.api.diag;
  assert.equal(diag.operations, 1);
  assert.ok(diag.fragments >= 1, "fragments debe contar los fragmentos parseados");
  assert.equal(diag.fragments, 1);
  assert.equal(diag.containers, 1);
  assert.equal(diag.directStories, 1);
});
