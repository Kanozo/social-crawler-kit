import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

/**
 * Adaptador de X sobre el contrato de SPEC-003 (SPEC-011 T1: esqueleto).
 *
 * Solo se cargan `namespace.js` + `registry.js` + el adaptador: el registro
 * ocurre en el bloque final de `src/lib/platforms/x/index.js`.
 */
const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/platforms/x/index.js",
];

/** Carga el adaptador de X y devuelve el contexto completo del `vm`. */
function loadX() {
  const loaded = loadExtension({ scripts: SCRIPTS });
  const adapter = loaded.ctx.SC.registry.get("x");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'x'");
  return loaded;
}

// ------------------------------------------------------------------
// 1. Registro e identidad (SPEC-011 §4.1)
// ------------------------------------------------------------------

test("x: se registra en SC.registry con id, label y filePrefix", () => {
  const { ctx } = loadX();
  const adapter = ctx.SC.registry.get("x");
  assert.equal(adapter.id, "x");
  assert.equal(adapter.label, "X (Twitter)");
  assert.equal(adapter.filePrefix, "x");
});

test("x: el descriptor declara linkOnly:false y el registry lo normaliza a null", () => {
  const { ctx } = loadX();
  // SPEC-011 §4.1: X siempre entrega el JSON completo, no tiene política
  // "solo enlace". El registry (SPEC-004) guarda `null` cuando el adaptador
  // no aporta una función `linkOnly`.
  assert.equal(ctx.SC.platforms.x.linkOnly, false);
  assert.equal(ctx.SC.registry.get("x").linkOnly, null);
});

test("x: se exporta en SC.platforms.x para inspección", () => {
  const { ctx } = loadX();
  assert.ok(ctx.SC.platforms && ctx.SC.platforms.x, "debe existir SC.platforms.x");
  assert.equal(ctx.SC.platforms.x.id, "x");
});

test("x: hosts contiene x.com y twitter.com", () => {
  const { ctx } = loadX();
  const hosts = [...ctx.SC.registry.get("x").hosts];
  assert.deepEqual(hosts.sort(), ["twitter.com", "x.com"]);
});

// ------------------------------------------------------------------
// 2. Captura por red (SPEC-011 §4.2)
// ------------------------------------------------------------------

test("x: network.methods es [\"POST\"]", () => {
  const { ctx } = loadX();
  assert.deepEqual([...ctx.SC.registry.get("x").network.methods], ["POST"]);
});

test("x: network.urls cubre los dos patrones de i/api/graphql", () => {
  const { ctx } = loadX();
  const urls = [...ctx.SC.registry.get("x").network.urls];
  assert.equal(urls.length, 2);
  assert.ok(urls.includes("https://x.com/i/api/graphql/*"));
  assert.ok(urls.includes("https://twitter.com/i/api/graphql/*"));
});

test("x: network.ignored incluye viewer_context.json", () => {
  const { ctx } = loadX();
  const ignored = [...ctx.SC.registry.get("x").network.ignored];
  assert.equal(ignored.length, 1);
  assert.ok(ignored[0].indexOf("viewer_context.json") !== -1);
});

test("x: las operaciones conocidas del recon están declaradas", () => {
  const { ctx } = loadX();
  const ops = [...ctx.SC.platforms.x.KNOWN_OPERATIONS];
  const expected = [
    "HomeTimeline",
    "TweetDetail",
    "SearchTimeline",
    "UserOriginalsTimeline",
    "TweetResultByRestId",
    "UserByScreenName",
    "UsersByRestIds",
  ];
  for (const op of expected) {
    assert.ok(ops.includes(op), `falta la operación ${op}`);
  }
});

// ------------------------------------------------------------------
// 3. network.operation: nombre de operación desde el path
// ------------------------------------------------------------------

test("x: operation extrae HomeTimeline del path", () => {
  const { ctx } = loadX();
  const op = ctx.SC.platforms.x.network.operation;
  assert.equal(
    op({ url: "https://x.com/i/api/graphql/KmJCeZ__ef1fNos7tKN_fg/HomeTimeline" }),
    "HomeTimeline"
  );
});

test("x: operation extrae TweetDetail ignorando la query string", () => {
  const { ctx } = loadX();
  const op = ctx.SC.platforms.x.network.operation;
  assert.equal(
    op({ url: "https://x.com/i/api/graphql/dQDdKtt882nl-Km98FJGSQ/TweetDetail?foo=1" }),
    "TweetDetail"
  );
});

test("x: operation extrae UserOriginalsTimeline y tolera queryId volátil", () => {
  const { ctx } = loadX();
  const op = ctx.SC.platforms.x.network.operation;
  assert.equal(
    op({ url: "https://x.com/i/api/graphql/ZFKu1DFS63hgrkLzR3Hsdw/UserOriginalsTimeline" }),
    "UserOriginalsTimeline"
  );
  assert.equal(
    op({ url: "https://x.com/i/api/graphql/OTROqueryId123/SearchTimeline?x=1" }),
    "SearchTimeline"
  );
});

test("x: operation devuelve \"unknown\" para el bundle .js trampa del recon", () => {
  const { ctx } = loadX();
  const op = ctx.SC.platforms.x.network.operation;
  assert.equal(
    op({
      url:
        "https://abs.twimg.com/responsive-web/client-web/shared~bundle.Compose~bundle.HomeTimeline~bundle.LoggedInMain.977c353abc5f3ca7a.js",
    }),
    "unknown"
  );
});

test("x: operation devuelve \"unknown\" sin datos o con host ajeno", () => {
  const { ctx } = loadX();
  const op = ctx.SC.platforms.x.network.operation;
  assert.equal(op(null), "unknown");
  assert.equal(op(undefined), "unknown");
  assert.equal(op({}), "unknown");
  assert.equal(op({ url: "" }), "unknown");
  assert.equal(op({ url: 42 }), "unknown");
  assert.equal(op({ url: "https://otro.com/i/api/graphql/abc/HomeTimeline" }), "unknown");
  assert.equal(op({ url: "https://x.com/i/api/1.1/graphql/viewer_context.json" }), "unknown");
});

// ------------------------------------------------------------------
// 4. parse (stub de T1)
// ------------------------------------------------------------------

test("x: parse con basura no lanza y devuelve kind json sin fragmentos", () => {
  const { ctx } = loadX();
  const parse = ctx.SC.platforms.x.parse;
  const cases = ["{no json", "", "   ", "null", "<html>500</html>"];
  for (const raw of cases) {
    let parsed;
    assert.doesNotThrow(() => {
      parsed = parse(raw, {});
    }, `parse no debe lanzar con ${JSON.stringify(raw)}`);
    assert.equal(parsed.kind, "json");
    assert.ok(Array.isArray(parsed.fragments));
    assert.equal(parsed.fragments.length, 0);
  }
});

test("x: parse tolera raw no-string sin lanzar", () => {
  const { ctx } = loadX();
  const parse = ctx.SC.platforms.x.parse;
  for (const raw of [null, undefined, 123, { a: 1 }, ["x"]]) {
    let parsed;
    assert.doesNotThrow(() => {
      parsed = parse(raw, {});
    });
    assert.equal(parsed.kind, "json");
    assert.equal(parsed.fragments.length, 0);
    assert.equal(typeof parsed.raw, "string");
  }
});

// ------------------------------------------------------------------
// 5. extract / normalize / validate (stubs de T1)
// ------------------------------------------------------------------

test("x: extract([], {}) devuelve natives/comments vacíos y diagnostics con contadores", () => {
  const { ctx } = loadX();
  const extracted = ctx.SC.platforms.x.extract([], {});
  assert.deepEqual(plain(extracted), {
    natives: [],
    comments: [],
    diagnostics: { tombstones: 0, malformed: 0, surfaces: {} },
  });
});

test("x: extract no lanza con entrada nula y diagnostics sigue vacío", () => {
  const { ctx } = loadX();
  for (const input of [null, undefined, {}, { kind: "json", fragments: [] }]) {
    let extracted;
    assert.doesNotThrow(() => {
      extracted = ctx.SC.platforms.x.extract(input, {});
    });
    assert.deepEqual(plain(extracted.natives), []);
    assert.deepEqual(plain(extracted.comments), []);
  }
});

test("x: normalize y validate son stubs seguros de T1", () => {
  const { ctx } = loadX();
  assert.equal(ctx.SC.platforms.x.normalize(null, {}), null);
  assert.equal(ctx.SC.platforms.x.normalize({ rest_id: "1" }, {}), null);
  assert.equal(ctx.SC.platforms.x.validate({ id: "1" }), false);
});

test("x: dom es el escáner DOM (T5) con los matches de X", () => {
  const { ctx } = loadX();
  const dom = ctx.SC.registry.get("x").dom;
  assert.ok(dom && typeof dom.scan === "function", "dom debe ser un escáner con scan()");
  assert.deepEqual(plain(dom.matches), [
    "https://x.com/*",
    "https://twitter.com/*",
  ]);
  assert.equal(ctx.SC.platforms.x.dom, dom);
});

// ------------------------------------------------------------------
// 6. dedupKey (SPEC-011 §4.9)
// ------------------------------------------------------------------

test("x: dedupKey con id → \"x:<id>\"", () => {
  const { ctx } = loadX();
  assert.equal(ctx.SC.platforms.x.dedupKey({ id: "123" }), "x:123");
  assert.equal(ctx.SC.platforms.x.dedupKey({ id: "1900" }), "x:1900");
});

test("x: dedupKey sin id → null (documentado)", () => {
  const { ctx } = loadX();
  // A diferencia de Bluesky (que usa "bluesky:unknown"), aquí se devuelve
  // null para que el pipeline descarte el registro en vez de agrupar basura
  // bajo una clave ficticia.
  assert.equal(ctx.SC.platforms.x.dedupKey({}), null);
  assert.equal(ctx.SC.platforms.x.dedupKey({ id: "" }), null);
  assert.equal(ctx.SC.platforms.x.dedupKey(null), null);
});
