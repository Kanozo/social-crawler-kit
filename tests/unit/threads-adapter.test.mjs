/**
 * Threads — Tests del registro y estructura base (T1 de SPEC-012).
 * ================================================================
 * Verifica que el adaptador se registra correctamente en SC.registry
 * con todos los campos obligatorios del contrato.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

// ------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------

/** Carga el adaptador Threads y devuelve el objeto registrado. */
function loadThreads() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/threads/index.js",
    ],
  });
  const adapter = ctx.SC.registry.get("threads");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'threads'");
  return adapter;
}

// ------------------------------------------------------------------
// 1. Registro
// ------------------------------------------------------------------

test("threads: se registra en SC.registry con id y label", () => {
  const adapter = loadThreads();
  assert.equal(adapter.id, "threads");
  assert.equal(adapter.label, "Threads");
});

test("threads: hosts incluye las 4 variantes", () => {
  const adapter = loadThreads();
  assert.ok(adapter.hosts.includes("threads.net"), "debe incluir threads.net");
  assert.ok(adapter.hosts.includes("www.threads.net"), "debe incluir www.threads.net");
  assert.ok(adapter.hosts.includes("threads.com"), "debe incluir threads.com");
  assert.ok(adapter.hosts.includes("www.threads.com"), "debe incluir www.threads.com");
});

test("threads: network.methods es [\"POST\"]", () => {
  const adapter = loadThreads();
  assert.deepEqual([...adapter.network.methods], ["POST"]);
});

test("threads: network.urls contiene api/graphql y graphql/query (evidencia real)", () => {
  const adapter = loadThreads();
  const urls = adapter.network.urls;
  // 4 variantes de api/graphql + 4 de graphql/query (perfil/búsqueda/replies).
  assert.equal(urls.length, 8);
  assert.ok(urls.some((u) => u.indexOf("threads.net/api/graphql") !== -1));
  assert.ok(urls.some((u) => u.indexOf("threads.com/api/graphql") !== -1));
  assert.ok(urls.some((u) => u.indexOf("threads.net/graphql/query") !== -1));
  assert.ok(urls.some((u) => u.indexOf("threads.com/graphql/query") !== -1));
});

test("threads: SC.registry.register() acepta el adaptador sin lanzar", () => {
  assert.doesNotThrow(() => loadThreads());
});

// ------------------------------------------------------------------
// 2. network.operation
// ------------------------------------------------------------------

test("threads: network.operation extrae operación del cuerpo (fb_api_req_friendly_name)", () => {
  const adapter = loadThreads();
  assert.equal(
    adapter.network.operation({
      url: "https://www.threads.net/api/graphql/abc123/HomeFeed",
      requestBody: {
        raw: [{ string: "fb_api_req_friendly_name=HomeFeed&foo=bar" }],
      },
    }),
    "HomeFeed"
  );
});

test("threads: network.operation extrae del path cuando no hay cuerpo", () => {
  const adapter = loadThreads();
  assert.equal(
    adapter.network.operation({
      url: "https://www.threads.net/api/graphql/xyz789/UserPosts",
    }),
    "UserPosts"
  );
});

test("threads: network.operation devuelve \"unknown\" sin datos", () => {
  const adapter = loadThreads();
  assert.equal(adapter.network.operation(null), "unknown");
  assert.equal(adapter.network.operation({}), "unknown");
  assert.equal(adapter.network.operation({ url: "x" }), "unknown");
  assert.equal(
    adapter.network.operation({ url: "https://otro.com/api" }),
    "unknown"
  );
});

// ------------------------------------------------------------------
// 3. parse (stub: JSON simple)
// ------------------------------------------------------------------

test("threads: parse con JSON → kind \"json\", fragments.length >= 1", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse('{"data":{"viewer":{"thread_items":{}}}}');
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.ok(parsed.fragments[0].data);
});

test("threads: parse con texto inválido → kind \"json\", fragments: []", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse("no es json {{{");
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 0);
});

test("threads: parse de cuerpo vacío no lanza", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse("", {});
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 0);
});

test("threads: parse con null → kind \"json\", fragments: []", () => {
  const adapter = loadThreads();
  const parsed = adapter.parse(null, {});
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 0);
});

// ------------------------------------------------------------------
// 4. extract (stub)
// ------------------------------------------------------------------

test("threads: extract retorna { natives: [], comments: [], diagnostics: {} }", () => {
  const adapter = loadThreads();
  const extracted = adapter.extract(
    { kind: "json", fragments: [], raw: "" },
    {}
  );
  assert.deepEqual(plain(extracted.natives), []);
  assert.deepEqual(plain(extracted.comments), []);
  assert.deepEqual(plain(extracted.diagnostics), {});
});

test("threads: extract no lanza con input nulo", () => {
  const adapter = loadThreads();
  assert.doesNotThrow(() => adapter.extract(null, {}));
  assert.doesNotThrow(() => adapter.extract(undefined, {}));
});

// ------------------------------------------------------------------
// 5. normalize (stub)
// ------------------------------------------------------------------

test("threads: normalize con null retorna null", () => {
  const adapter = loadThreads();
  assert.equal(adapter.normalize(null, {}), null);
});

test("threads: normalize con objeto sin pk retorna null", () => {
  const adapter = loadThreads();
  assert.equal(adapter.normalize({}, {}), null);
});

// ------------------------------------------------------------------
// 6. validate
// ------------------------------------------------------------------

test("threads: validate acepta post con id y url", () => {
  const adapter = loadThreads();
  assert.ok(
    adapter.validate({ id: "123", url: "https://www.threads.com/@u/post/abc" })
  );
});

test("threads: validate rechaza sin id", () => {
  const adapter = loadThreads();
  assert.ok(!adapter.validate({ url: "https://www.threads.com/@u/post/abc" }));
});

test("threads: validate rechaza sin url", () => {
  const adapter = loadThreads();
  assert.ok(!adapter.validate({ id: "123" }));
});

// ------------------------------------------------------------------
// 7. dedupKey
// ------------------------------------------------------------------

test("threads: dedupKey con id → \"th:<id>\"", () => {
  const adapter = loadThreads();
  assert.equal(adapter.dedupKey({ id: "12345" }), "th:12345");
});

test("threads: dedupKey con id numérico → \"th:<id>\"", () => {
  const adapter = loadThreads();
  assert.equal(adapter.dedupKey({ id: 67890 }), "th:67890");
});

test("threads: dedupKey sin id → null", () => {
  const adapter = loadThreads();
  assert.equal(adapter.dedupKey({}), null);
  assert.equal(adapter.dedupKey({ id: "" }), null);
});

// ------------------------------------------------------------------
// 8. filePrefix
// ------------------------------------------------------------------

test("threads: filePrefix es \"th\"", () => {
  const adapter = loadThreads();
  assert.equal(adapter.filePrefix, "th");
});
