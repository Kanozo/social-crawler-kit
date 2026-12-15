/**
 * Threads — Tests de parse y extract (T2 de SPEC-012).
 * =====================================================
 * Verifica que parse() devuelve la estructura correcta y que extract()
 * extrae posts de las diferentes estructuras Relay posibles.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";
import { loadThreadsFixture } from "../helpers/threads-fixtures.mjs";

function loadThreads() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/threads/index.js",
    ],
  });
  return ctx.SC.registry.get("threads");
}

// ------------------------------------------------------------------
// 1. parse
// ------------------------------------------------------------------

test("parse: JSON objeto → kind \"json\", 1 fragmento", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse('{"data":{"viewer":{"thread_items":{"edges":[{"node":{"pk":"x","code":"y"}}]}}}}');
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.ok(parsed.fragments[0].data);
});

test("parse: JSON array → kind \"json\", fragments = array", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse('[{"a":1},{"b":2}]');
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 2);
});

test("parse: texto inválido → fragments vacíos", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse("{{{no json}}}");
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 0);
});

// ------------------------------------------------------------------
// 2. extract — estructura Relay: viewer.thread_items.edges
// ------------------------------------------------------------------

test("extract: viewer.thread_items.edges → extrae posts", async () => {
  const adapter = loadThreads();
  const { body } = await loadThreadsFixture("home-feed");
  const parsed = adapter.parse(body);
  const result = adapter.extract(parsed);

  assert.ok(result.natives.length >= 3, "debe extraer al menos 3 posts del home-feed");
  assert.equal(result.comments.length, 0);

  // Verificar estructura de cada nativo
  for (const native of result.natives) {
    assert.equal(native.platform, "threads");
    assert.equal(native.via, "network");
    assert.ok(native.pk || native.id, "cada nativo debe tener pk/id");
  }
});

test("extract: user.thread_items.edges → extrae posts", async () => {
  const adapter = loadThreads();
  const { body } = await loadThreadsFixture("user-posts");
  const parsed = adapter.parse(body);
  const result = adapter.extract(parsed);

  assert.equal(result.natives.length, 2, "debe extraer 2 posts del user-posts");
});

// ------------------------------------------------------------------
// 3. extract — estructura directa
// ------------------------------------------------------------------

test("extract: thread_items array directo → extrae posts", () => {
  const adapter = loadThreads();
  const direct = {
    thread_items: [
      { pk: "111", code: "AAA", caption: { text: "direct 1" }, user: { pk: "u1", username: "u1" } },
      { pk: "222", code: "BBB", caption: { text: "direct 2" }, user: { pk: "u2", username: "u2" } },
    ],
  };
  const result = adapter.extract({ kind: "json", fragments: [direct] });
  assert.equal(result.natives.length, 2);
  assert.equal(result.natives[0].pk, "111");
  assert.equal(result.natives[1].pk, "222");
});

test("extract: edges array directo → extrae posts", () => {
  const adapter = loadThreads();
  const direct = {
    edges: [
      { node: { pk: "333", code: "CCC", caption: { text: "edge 1" } } },
      { node: { pk: "444", code: "DDD", caption: { text: "edge 2" } } },
    ],
  };
  const result = adapter.extract({ kind: "json", fragments: [direct] });
  assert.equal(result.natives.length, 2);
  assert.equal(result.natives[0].pk, "333");
  assert.equal(result.natives[1].pk, "444");
});

// ------------------------------------------------------------------
// 4. extract — caso sin datos
// ------------------------------------------------------------------

test("extract: objeto vacío → natives vacíos", () => {
  const adapter = loadThreads();
  const result = adapter.extract({});
  assert.equal(result.natives.length, 0);
});

test("extract: objeto sin thread_items ni edges → natives vacíos", () => {
  const adapter = loadThreads();
  const result = adapter.extract({ data: {} });
  assert.equal(result.natives.length, 0);
});

test("extract: fragment null → no lanza", () => {
  const adapter = loadThreads();
  const result = adapter.extract({ kind: "json", fragments: [null, undefined, {}], raw: "" });
  assert.equal(result.natives.length, 0);
});

// ------------------------------------------------------------------
// 5. extract — nativo tiene los campos esperados
// ------------------------------------------------------------------

test("extract: nativo tiene pk, code, caption, user, taken_at", async () => {
  const adapter = loadThreads();
  const { body } = await loadThreadsFixture("home-feed");
  const parsed = adapter.parse(body);
  const result = adapter.extract(parsed);

  const first = result.natives[0];
  assert.ok(first.pk, "debe tener pk");
  assert.ok(first.code, "debe tener code");
  assert.ok(first.caption !== undefined, "debe tener caption");
  assert.ok(first.user, "debe tener user");
  assert.ok(first.taken_at !== undefined, "debe tener taken_at");
  assert.ok(first.like_count !== undefined, "debe tener like_count");
  assert.ok(first.text_post_app_info, "debe tener text_post_app_info");
});

// ------------------------------------------------------------------
// 6. extract — sin ctx no falla
// ------------------------------------------------------------------

test("extract: sin ctx → funciona igual", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse('{"data":{"viewer":{"thread_items":{"edges":[{"node":{"pk":"x","code":"y"}}]}}}}');
  const result = adapter.extract(parsed);
  assert.equal(result.natives.length, 1);
});
