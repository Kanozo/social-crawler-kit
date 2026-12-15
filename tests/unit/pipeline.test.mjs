import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

/**
 * Pipeline de adaptadores (`SC.pipeline`) — SPEC-003 §4.3 / RF-1 / CA-2.
 *
 * El adaptador `ficticio` de estos tests es el de CA-2: red inventada, método
 * GET y respuesta NDJSON. El núcleo no conoce plataformas, así que aquí no se
 * registra ni Facebook ni Instagram: todo el recorrido es genérico.
 */

/** Scripts mínimos para ejercitar el pipeline con el dispatcher real. */
const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/config.js",
  "lib/stats.js",
  "lib/post-dispatcher.js",
  "lib/core/pipeline.js",
];

function loadPipeline() {
  const env = loadExtension({ scripts: SCRIPTS });
  const pipeline = env.ctx.SC.pipeline;
  const registry = env.ctx.SC.registry;
  // `PostDispatcher` es un `const` de primer nivel: no cuelga del objeto global
  // del contexto `vm`, se recupera con el índice `api` que arma el helper.
  const dispatcher = env.api.PostDispatcher;
  return { pipeline, registry, dispatcher, ctx: env.ctx, api: env.api };
}

/** Adaptador ficticio de CA-2: GET + NDJSON, sin nada de red real. */
function makeFixtureAdapter(overrides = {}) {
  const adapter = {
    id: "ficticio",
    label: "Red Ficticia",
    hosts: ["ficticio.test"],
    network: {
      urls: ["https://*.ficticio.test/api/*"],
      methods: ["GET"],
      operation: () => "ficticio",
      ignored: [],
    },
    dom: null,
    /** NDJSON: una línea = un fragmento. */
    parse(raw) {
      const text = String(raw || "");
      const fragments = text
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line));
      return { kind: "ndjson", fragments, raw: text };
    },
    extract(parsed) {
      const natives = [];
      const comments = [];
      for (const fragment of parsed.fragments || []) {
        if (fragment.kind === "post") {
          natives.push({
            id: fragment.id,
            permalink_url: "https://ficticio.test/p/" + fragment.id,
            text: fragment.text || "",
          });
        } else if (fragment.kind === "comments") {
          comments.push({
            postId: fragment.postId,
            postUrl: "https://ficticio.test/p/" + fragment.postId,
            comments: fragment.comments || [],
          });
        }
      }
      return { natives, comments };
    },
    normalize(native) {
      if (!native || native.id === "sin-canonico") return null;
      return {
        schema: "social-crawler/post@2",
        platform: "ficticio",
        id: native.id,
        key: "ficticio:" + native.id,
        url: native.permalink_url,
        kind: "post",
      };
    },
    validate: () => ({ valid: true, reason: "" }),
    dedupKey: (post, url) => "ficticio:" + String((post && post.id) || url || ""),
    ...overrides,
  };
  return adapter;
}

/** Dos posts (uno con comentarios) en NDJSON. */
const RAW_NDJSON = [
  JSON.stringify({ kind: "post", id: "1", text: "primero" }),
  JSON.stringify({ kind: "comments", postId: "1", comments: [{ id: "c1", text: "hola" }] }),
  JSON.stringify({ kind: "post", id: "2", text: "segundo" }),
].join("\n");

/**
 * Sustituye `enqueue`/`bufferComments` por espías y apaga los timers del
 * dispatcher (settle de 6 s y persistencia de `_seen`) para que el test sea
 * determinista y rápido.
 */
function withSpies(dispatcher) {
  const calls = { enqueue: [], bufferComments: [] };
  dispatcher.enqueue = (post, postUrl, canonical, delivery) => {
    calls.enqueue.push({ post, postUrl, canonical, delivery });
  };
  dispatcher.bufferComments = (postId, comments, postUrl) => {
    calls.bufferComments.push({ postId, comments, postUrl });
  };
  return calls;
}

/** Apaga timers y vacía el estado del dispatcher (no toca el storage). */
function resetDispatcher(dispatcher) {
  if (dispatcher._settleTimer) clearTimeout(dispatcher._settleTimer);
  if (dispatcher._persistSeenTimer) clearTimeout(dispatcher._persistSeenTimer);
  dispatcher._settleTimer = null;
  dispatcher._persistSeenTimer = null;
  dispatcher._queue.length = 0;
  dispatcher._seen.clear();
  dispatcher._commentsBuffer.clear();
}

test("pipeline: encola los nativos del adaptador y devuelve el resumen", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(makeFixtureAdapter());

  const summary = plain(pipeline.process("ficticio", RAW_NDJSON, { url: "https://ficticio.test/x" }));

  assert.deepEqual(summary, {
    platform: "ficticio",
    natives: 2,
    enqueued: 2,
    comments: 1,
    surfaces: {},
    diagnostics: { fragments: 3 },
  });
  assert.equal(calls.enqueue.length, 2);
  assert.equal(calls.enqueue[0].post.id, "1");
  assert.equal(calls.enqueue[0].postUrl, "https://ficticio.test/p/1");
  assert.equal(calls.enqueue[1].post.id, "2");
});

test("pipeline: los comentarios del adaptador llegan a bufferComments", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(makeFixtureAdapter());
  pipeline.process("ficticio", RAW_NDJSON, {});

  assert.equal(calls.bufferComments.length, 1);
  const [call] = calls.bufferComments;
  assert.equal(call.postId, "1");
  assert.equal(call.postUrl, "https://ficticio.test/p/1");
  assert.equal(call.comments.length, 1);
  assert.equal(call.comments[0].id, "c1");
});

test("pipeline: el post@2 normalizado llega a enqueue y queda en el item de la cola", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  t.after(() => resetDispatcher(dispatcher));

  registry.register(makeFixtureAdapter());
  const raw = JSON.stringify({ kind: "post", id: "7", text: "séptimo" });

  const summary = plain(pipeline.process("ficticio", raw, {}));
  assert.deepEqual(summary, {
    platform: "ficticio",
    natives: 1,
    enqueued: 1,
    comments: 0,
    surfaces: {},
    diagnostics: { fragments: 1 },
  });

  assert.equal(dispatcher.queueLength(), 1);
  const item = dispatcher._queue[0];
  assert.equal(item.post.id, "7");
  assert.equal(item.postUrl, "https://ficticio.test/p/7");
  assert.ok(item.canonical, "el item de la cola debe conservar el post@2");
  assert.equal(item.canonical.schema, "social-crawler/post@2");
  assert.equal(item.canonical.id, "7");
});

test("pipeline: un normalize nulo no impide encolar", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(makeFixtureAdapter());
  const raw = JSON.stringify({ kind: "post", id: "sin-canonico" });

  const summary = plain(pipeline.process("ficticio", raw, {}));
  assert.deepEqual(summary, {
    platform: "ficticio",
    natives: 1,
    enqueued: 1,
    comments: 0,
    surfaces: {},
    diagnostics: { fragments: 1 },
  });
  assert.equal(calls.enqueue.length, 1);
  assert.equal(calls.enqueue[0].canonical, null);
});

test("pipeline: enqueue sigue aceptando dos argumentos (retrocompatible)", () => {
  const { dispatcher } = loadPipeline();
  try {
    dispatcher.enqueue({ id: "9", permalink_url: "https://ficticio.test/p/9" }, "https://ficticio.test/p/9");
    assert.equal(dispatcher.queueLength(), 1);
    assert.equal(dispatcher._queue[0].canonical, null);
  } finally {
    resetDispatcher(dispatcher);
  }
});

test("pipeline: las pistas de entrega viajan a enqueue como 4.º argumento (SPEC-004 §4.5)", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(
    makeFixtureAdapter({
      filePrefix: "fi",
      linkOnly(native) {
        return native && native.text === "enlace" ? "https://ficticio.test/link" : null;
      },
    })
  );

  const raw = [
    JSON.stringify({ kind: "post", id: "1", text: "enlace" }),
    JSON.stringify({ kind: "post", id: "2", text: "normal" }),
  ].join("\n");

  pipeline.process("ficticio", raw, {});

  assert.equal(calls.enqueue.length, 2);
  assert.deepEqual(plain(calls.enqueue[0].delivery), {
    platform: "ficticio",
    filePrefix: "fi",
    linkOnly: "https://ficticio.test/link",
  });
  assert.deepEqual(plain(calls.enqueue[1].delivery), {
    platform: "ficticio",
    filePrefix: "fi",
    linkOnly: null,
  });
});

test("hintsFor: localiza el adaptador por hostname y calcula las pistas", () => {
  const { pipeline, registry } = loadPipeline();

  registry.register(
    makeFixtureAdapter({
      filePrefix: "fi",
      linkOnly: (native, _post, url) => (native && native.vacio ? url : null),
    })
  );

  assert.deepEqual(plain(pipeline.hintsFor({ vacio: true }, "https://ficticio.test/p/1")), {
    platform: "ficticio",
    filePrefix: "fi",
    linkOnly: "https://ficticio.test/p/1",
  });
  assert.deepEqual(plain(pipeline.hintsFor({}, "https://ficticio.test/p/1")), {
    platform: "ficticio",
    filePrefix: "fi",
    linkOnly: null,
  });
});

test("hintsFor: el prefijo cae al id del adaptador si no declara filePrefix", () => {
  const { pipeline, registry } = loadPipeline();
  registry.register(makeFixtureAdapter());

  assert.deepEqual(plain(pipeline.hintsFor({}, "https://ficticio.test/p/1")), {
    platform: "ficticio",
    filePrefix: "ficticio",
    linkOnly: null,
  });
});

test("hintsFor: compara hostnames completos y tolera el prefijo www.", () => {
  const { pipeline, registry } = loadPipeline();
  registry.register(makeFixtureAdapter());

  // www. a ambos lados.
  assert.equal(pipeline.hintsFor({}, "https://www.ficticio.test/p/1").filePrefix, "ficticio");

  // No es substring: otro dominio que acaba igual no casa.
  assert.equal(pipeline.hintsFor({}, "https://noesficticio.test/p/1").filePrefix, null);
  assert.equal(pipeline.hintsFor({}, "https://ficticio.test.evil.example/p/1").filePrefix, null);

  // Subdominios que no son el www. tampoco.
  assert.equal(pipeline.hintsFor({}, "https://m.ficticio.test/p/1").filePrefix, null);
});

test("hintsFor: sin adaptador, URL inválida o linkOnly que lanza → pistas nulas sin lanzar", () => {
  const { pipeline, registry } = loadPipeline();

  assert.deepEqual(plain(pipeline.hintsFor({}, "")), {
    platform: null,
    filePrefix: null,
    linkOnly: null,
  });
  assert.deepEqual(plain(pipeline.hintsFor({}, "no es una url")), {
    platform: null,
    filePrefix: null,
    linkOnly: null,
  });
  assert.deepEqual(plain(pipeline.hintsFor({}, "https://otra.test/p/1")), {
    platform: null,
    filePrefix: null,
    linkOnly: null,
  });
  assert.deepEqual(plain(pipeline.hintsFor(null, "https://otra.test/p/1")), {
    platform: null,
    filePrefix: null,
    linkOnly: null,
  });

  registry.register(
    makeFixtureAdapter({
      filePrefix: "fi",
      linkOnly() {
        throw new Error("linkOnly roto a propósito");
      },
    })
  );

  assert.doesNotThrow(() => pipeline.hintsFor({}, "https://ficticio.test/p/1"));
  assert.deepEqual(plain(pipeline.hintsFor({}, "https://ficticio.test/p/1")), {
    platform: "ficticio",
    filePrefix: "fi",
    linkOnly: null,
  });
});

test("pipeline: plataforma desconocida devuelve ceros sin lanzar", () => {
  const { pipeline } = loadPipeline();
  const summary = plain(pipeline.process("noexiste", "{}", {}));
  assert.deepEqual(summary, {
    platform: "noexiste",
    natives: 0,
    enqueued: 0,
    comments: 0,
    surfaces: {},
    diagnostics: {},
  });
});

test("pipeline: un parse que lanza no propaga y devuelve ceros (RF-3)", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(
    makeFixtureAdapter({
      parse() {
        throw new Error("parse roto a propósito");
      },
    })
  );

  assert.doesNotThrow(() => pipeline.process("ficticio", RAW_NDJSON, {}));
  const summary = plain(pipeline.process("ficticio", RAW_NDJSON, {}));
  assert.deepEqual(summary, {
    platform: "ficticio",
    natives: 0,
    enqueued: 0,
    comments: 0,
    surfaces: {},
    diagnostics: {},
  });
  assert.equal(calls.enqueue.length, 0);
  assert.equal(calls.bufferComments.length, 0);
});

test("pipeline: un extract que lanza no propaga y devuelve ceros (RF-3)", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(
    makeFixtureAdapter({
      extract() {
        throw new Error("extract roto a propósito");
      },
    })
  );

  assert.doesNotThrow(() => pipeline.process("ficticio", RAW_NDJSON, {}));
  const summary = plain(pipeline.process("ficticio", RAW_NDJSON, {}));
  assert.deepEqual(summary, {
    platform: "ficticio",
    natives: 0,
    enqueued: 0,
    comments: 0,
    surfaces: {},
    diagnostics: {},
  });
  assert.equal(calls.enqueue.length, 0);
});

test("pipeline: un nativo sin URL no se encola", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(
    makeFixtureAdapter({
      extract() {
        return { natives: [{ id: "sin-url" }, { id: "con-url", permalink_url: "https://ficticio.test/p/ok" }], comments: [] };
      },
    })
  );

  const summary = plain(pipeline.process("ficticio", "{}", {}));
  assert.deepEqual(summary, {
    platform: "ficticio",
    natives: 2,
    enqueued: 1,
    comments: 0,
    surfaces: {},
    diagnostics: { fragments: 1 },
  });
  assert.equal(calls.enqueue.length, 1);
  assert.equal(calls.enqueue[0].post.id, "con-url");
});

test("pipeline: cuenta los nativos por superficie declarada (res.surfaces)", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(
    makeFixtureAdapter({
      extract() {
        return {
          natives: [
            { id: "1", permalink_url: "https://ficticio.test/p/1", surface: "feed" },
            { id: "2", permalink_url: "https://ficticio.test/p/2", surface: "feed" },
            { id: "3", permalink_url: "https://ficticio.test/p/3", surface: "perfil" },
            { id: "4", permalink_url: "https://ficticio.test/p/4" },
            { id: "5", permalink_url: "https://ficticio.test/p/5", surface: "   " },
          ],
          comments: [],
        };
      },
    })
  );

  const summary = plain(pipeline.process("ficticio", "{}", {}));

  // Solo las superficies con texto: ni la ausente ni la blanca se cuentan.
  assert.deepEqual(summary.surfaces, { feed: 2, perfil: 1 });
  assert.equal(summary.natives, 5);
  assert.equal(calls.enqueue.length, 5);
});

test("pipeline: el diagnóstico del adaptador se fusiona con los fragmentos contados (T6c)", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  const calls = withSpies(dispatcher);
  t.after(() => resetDispatcher(dispatcher));

  registry.register(
    makeFixtureAdapter({
      extract(parsed) {
        return {
          natives: [],
          comments: [],
          // Bolsa libre: el núcleo la copia sin interpretarla.
          diagnostics: { containers: 2, directStories: 1 },
        };
      },
    })
  );

  const summary = plain(pipeline.process("ficticio", RAW_NDJSON, {}));

  // `fragments` sale del parseo real (3 líneas NDJSON); el resto, del adaptador.
  assert.deepEqual(summary.diagnostics, { fragments: 3, containers: 2, directStories: 1 });
  assert.equal(calls.enqueue.length, 0);
});

test("pipeline: un diagnostics que no es objeto se ignora sin romper (T6c)", (t) => {
  const { pipeline, registry, dispatcher } = loadPipeline();
  t.after(() => resetDispatcher(dispatcher));

  registry.register(
    makeFixtureAdapter({
      extract() {
        return { natives: [], comments: [], diagnostics: "no-soy-un-objeto" };
      },
    })
  );

  const summary = plain(pipeline.process("ficticio", RAW_NDJSON, {}));
  assert.deepEqual(summary.diagnostics, { fragments: 3 });
});

test("pipeline: funciona sin PostDispatcher en el contexto (no lanza)", () => {
  const env = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/core/registry.js", "lib/core/pipeline.js"],
  });
  env.ctx.SC.registry.register(makeFixtureAdapter());

  assert.doesNotThrow(() => env.ctx.SC.pipeline.process("ficticio", RAW_NDJSON, {}));
  const summary = plain(env.ctx.SC.pipeline.process("ficticio", RAW_NDJSON, {}));
  assert.deepEqual(summary, {
    platform: "ficticio",
    natives: 2,
    enqueued: 0,
    comments: 0,
    surfaces: {},
    diagnostics: { fragments: 3 },
  });
});

test("pipeline: el manifest carga pipeline.js tras el dispatcher y antes de las plataformas", () => {
  const { root } = loadExtension({ scripts: [] });
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const scripts = manifest.background.scripts;
  const pipelineAt = scripts.indexOf("lib/core/pipeline.js");
  const dispatcherAt = scripts.indexOf("lib/post-dispatcher.js");
  const firstPlatformAt = scripts.indexOf("lib/platforms/facebook/index.js");

  assert.ok(pipelineAt > -1, "manifest.json debe cargar lib/core/pipeline.js");
  assert.ok(dispatcherAt > -1, "manifest.json debe cargar lib/post-dispatcher.js");
  assert.ok(pipelineAt > dispatcherAt, "pipeline.js va después del dispatcher");
  assert.ok(firstPlatformAt > pipelineAt, "pipeline.js va antes de los adaptadores");
});

test("CA-4: lib/core no contiene cadenas de plataformas concretas", () => {
  const { root } = loadExtension({ scripts: [] });
  const dir = path.join(root, "lib", "core");
  const forbidden = /facebook|instagram|fb-|ig-/i;

  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".js"));
  assert.ok(files.length > 0, "lib/core debe tener scripts");

  for (const file of files) {
    const code = fs.readFileSync(path.join(dir, file), "utf8");
    assert.doesNotMatch(code, forbidden, `lib/core/${file} menciona una plataforma concreta`);
  }
});
