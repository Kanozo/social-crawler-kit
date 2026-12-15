import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

/**
 * Adaptador de Bluesky sobre el contrato de SPEC-003 (T1: estructura base).
 *
 * Solo carga namespace + registry (el adaptador se registra en el
 * bloque `SC.registry.register()` de `index.js`).
 */
const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/platforms/bluesky/index.js",
];

/** Carga el adaptador de Bluesky y devuelve el objeto registrado. */
function loadBluesky() {
  const { ctx } = loadExtension({ scripts: SCRIPTS });
  const adapter = ctx.SC.registry.get("bluesky");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'bluesky'");
  return adapter;
}

// ------------------------------------------------------------------
// 1. Registro
// ------------------------------------------------------------------

test("bluesky: se registra en SC.registry con id y label", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.id, "bluesky");
  assert.equal(adapter.label, "Bluesky");
});

test("bluesky: hosts es [\"bsky.app\"]", () => {
  const adapter = loadBluesky();
  assert.deepEqual([...adapter.hosts], ["bsky.app"]);
});

test("bluesky: network.methods es [\"GET\"]", () => {
  const adapter = loadBluesky();
  assert.deepEqual([...adapter.network.methods], ["GET"]);
});

test("bluesky: network.urls contiene las 5 URLs públicas de xrpc", () => {
  const adapter = loadBluesky();
  const urls = adapter.network.urls;
  assert.equal(urls.length, 5);
  assert.ok(urls.some((u) => u.indexOf("getFeed") !== -1));
  assert.ok(urls.some((u) => u.indexOf("getTimeline") !== -1));
  assert.ok(urls.some((u) => u.indexOf("getPostThread") !== -1));
  assert.ok(urls.some((u) => u.indexOf("getAuthorFeed") !== -1));
  assert.ok(urls.some((u) => u.indexOf("getProfile") !== -1));
});

test("bluesky: SC.registry.register() acepta el adaptador sin lanzar", () => {
  assert.doesNotThrow(() => loadBluesky());
});

// ------------------------------------------------------------------
// 2. network.operation
// ------------------------------------------------------------------

test("bluesky: network.operation extrae \"getFeed\" de URL correcta", () => {
  const adapter = loadBluesky();
  assert.equal(
    adapter.network.operation({
      url: "https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed?limit=10",
    }),
    "getFeed"
  );
});

test("bluesky: network.operation extrae \"getPostThread\" de URL correcta", () => {
  const adapter = loadBluesky();
  assert.equal(
    adapter.network.operation({
      url: "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=at%3A%2F%2F...",
    }),
    "getPostThread"
  );
});

test("bluesky: network.operation extrae \"getTimeline\"", () => {
  const adapter = loadBluesky();
  assert.equal(
    adapter.network.operation({
      url: "https://public.api.bsky.app/xrpc/app.bsky.feed.getTimeline",
    }),
    "getTimeline"
  );
});

test("bluesky: network.operation devuelve \"unknown\" sin datos", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.network.operation(null), "unknown");
  assert.equal(adapter.network.operation({}), "unknown");
  assert.equal(adapter.network.operation({ url: "x" }), "unknown");
  assert.equal(adapter.network.operation({ url: "https://otro.com/api" }), "unknown");
});

// ------------------------------------------------------------------
// 3. parse
// ------------------------------------------------------------------

test("bluesky: parse con JSON array → kind \"json\", fragments.length = 1", () => {
  const adapter = loadBluesky();
  const parsed = adapter.parse('[{"uri":"at://x/app.bsky.feed.post/1"}]');
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.deepEqual(plain(parsed.fragments[0]), {
    uri: "at://x/app.bsky.feed.post/1",
  });
  assert.equal(parsed.raw, '[{"uri":"at://x/app.bsky.feed.post/1"}]');
});

test("bluesky: parse con JSON no-array → kind \"json\", fragments.length = 1", () => {
  const adapter = loadBluesky();
  const parsed = adapter.parse('{"uri":"at://x/app.bsky.feed.post/1"}');
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.equal(parsed.fragments[0].uri, "at://x/app.bsky.feed.post/1");
});

test("bluesky: parse con texto inválido → kind \"json\", fragments: []", () => {
  const adapter = loadBluesky();
  const parsed = adapter.parse("no es json {{{");
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 0);
});

test("bluesky: parse con string NDJSON (múltiples líneas) → kind \"ndjson\", fragments.length >= 2",
  () => {
    const adapter = loadBluesky();
    const ndjson = '{"a":1}\n{"b":2}\n\n{"c":3}';
    const parsed = adapter.parse(ndjson);
    assert.equal(parsed.kind, "ndjson");
    assert.equal(parsed.fragments.length, 3);
    assert.deepEqual(plain(parsed.fragments[0]), { a: 1 });
    assert.deepEqual(plain(parsed.fragments[1]), { b: 2 });
    assert.deepEqual(plain(parsed.fragments[2]), { c: 3 });
  }
);

test("bluesky: parse de cuerpo vacío no lanza", () => {
  const adapter = loadBluesky();
  const parsed = adapter.parse("", {});
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 0);
});

// ------------------------------------------------------------------
// 4. extract (stub)
// ------------------------------------------------------------------

test("bluesky: extract retorna { natives: [], comments: [] }", () => {
  const adapter = loadBluesky();
  const extracted = adapter.extract(
    { kind: "json", fragments: [{ uri: "x" }], raw: "" },
    {}
  );
  assert.deepEqual(plain(extracted.natives), []);
  assert.deepEqual(plain(extracted.comments), []);
});

test("bluesky: extract no lanza con input nulo", () => {
  const adapter = loadBluesky();
  assert.doesNotThrow(() => adapter.extract(null, {}));
  assert.doesNotThrow(() => adapter.extract(undefined, {}));
});

// ------------------------------------------------------------------
// 5. normalize
// ------------------------------------------------------------------

test("bluesky: normalize con null retorna null", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.normalize(null, {}), null);
});

test("bluesky: normalize sin id retorna null", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.normalize({}, {}), null);
});

test("bluesky: normalize sin uri retorna null", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.normalize({ id: "x" }, {}), null);
});

test("bluesky: normalize con native válido retorna objeto post@2", () => {
  const adapter = loadBluesky();
  var post = adapter.normalize(
    {
      id: "abc123",
      uri: "at://did:plc:abc/app.bsky.feed.post/abc123",
      author: { handle: "u.bsky.social", did: "did:plc:abc" },
      record: { text: "hola", langs: ["en"], createdAt: "2026-01-01T00:00:00Z" },
      likeCount: 5,
    },
    { now: new Date("2026-01-01T10:00:00Z") }
  );
  assert.ok(post);
  assert.equal(post.schema, "social-crawler/post@2");
  assert.equal(post.id, "abc123");
  assert.equal(post.key, "bluesky:abc123");
});

// ------------------------------------------------------------------
// 6. validate
// ------------------------------------------------------------------

test("bluesky: validate acepta post con id y URI válida", () => {
  const adapter = loadBluesky();
  const result = adapter.validate(
    { uri: "at://did:plc:abc/app.bsky.feed.post/1", id: "1" },
    "https://bsky.app/"
  );
  assert.equal(result.valid, true);
});

test("bluesky: validate rechaza sin id", () => {
  const adapter = loadBluesky();
  const result = adapter.validate({ uri: "at://x" }, "https://bsky.app/");
  assert.equal(result.valid, false);
});

test("bluesky: validate rechaza URI sin app.bsky.feed.post", () => {
  const adapter = loadBluesky();
  const result = adapter.validate({ id: "1", uri: "at://x/y" }, "https://bsky.app/");
  assert.equal(result.valid, false);
});

// ------------------------------------------------------------------
// 7. dedupKey
// ------------------------------------------------------------------

test("bluesky: dedupKey con id → \"bluesky:<id>\"", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.dedupKey({ id: "3n2kqudghn225" }, "https://bsky.app/"), "bluesky:3n2kqudghn225");
});

test("bluesky: dedupKey sin id → \"bluesky:unknown\"", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.dedupKey({}, "https://bsky.app/"), "bluesky:unknown");
});

// ------------------------------------------------------------------
// 8. linkOnly (stub)
// ------------------------------------------------------------------

test("bluesky: linkOnly retorna null", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.linkOnly({ uri: "x" }, null, "https://bsky.app/"), null);
});

// ------------------------------------------------------------------
// 9. filePrefix
// ------------------------------------------------------------------

test("bluesky: filePrefix es \"bluesky\"", () => {
  const adapter = loadBluesky();
  assert.equal(adapter.filePrefix, "bluesky");
});
