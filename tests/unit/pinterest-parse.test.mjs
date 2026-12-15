/**
 * Pinterest — Tests de `parse` y `extract` (T2).
 * ================================================
 * Cubre el parseo de respuestas JSON y la extracción de pins desde
 * `resource_response.data` (array y objeto con `results`).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";
import { loadPinterestFixture } from "../helpers/pinterest-fixtures.mjs";

function getAdapter() {
  var env = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/pinterest/index.js",
    ],
  });
  var adapter = env.ctx.SC.registry.get("pinterest");
  assert.ok(adapter, "adaptador pinterest debe estar registrado");
  return adapter;
}

/* ------------------------------------------------------------------ */
/*  T2: parse                                                          */
/* ------------------------------------------------------------------ */

test("pinterest T2: parse JSON simple → kind: 'json', 1 fragment", () => {
  var adapter = getAdapter();
  var result = adapter.parse('{"resource_response":{"status":"OK","data":[]}}');
  assert.equal(result.kind, "json");
  assert.equal(result.fragments.length, 1);
});

test("pinterest T2: parse array JSON → kind: 'json', N fragments", () => {
  var adapter = getAdapter();
  var result = adapter.parse('[{"a":1},{"b":2}]');
  assert.equal(result.kind, "json");
  assert.equal(result.fragments.length, 2);
});

test("pinterest T2: parse string vacío → fragments: []", () => {
  var adapter = getAdapter();
  var result = adapter.parse("");
  assert.equal(result.kind, "json");
  assert.deepEqual(plain(result.fragments), []);
});

test("pinterest T2: parse null → fragments: []", () => {
  var adapter = getAdapter();
  var result = adapter.parse(null);
  assert.equal(result.kind, "json");
  assert.deepEqual(plain(result.fragments), []);
});

test("pinterest T2: parse no-JSON → fragments: []", () => {
  var adapter = getAdapter();
  var result = adapter.parse("not json");
  assert.equal(result.kind, "json");
  assert.deepEqual(plain(result.fragments), []);
});

test("pinterest T2: parse NDJSON → kind: 'ndjson'", () => {
  var adapter = getAdapter();
  var result = adapter.parse('{"a":1}\n{"b":2}');
  assert.equal(result.kind, "ndjson");
  assert.equal(result.fragments.length, 2);
});

/* ------------------------------------------------------------------ */
/*  T2: extract — resource_response.data como array                    */
/* ------------------------------------------------------------------ */

test("pinterest T2: extract de home-feed → 3 natives", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives.length, 3);
  assert.equal(result.comments.length, 0);
  // Verificar campos básicos.
  assert.equal(result.natives[0].platform, "pinterest");
  assert.equal(result.natives[0].via, "network");
  assert.equal(result.natives[0].id, "123456789012345678");
});

test("pinterest T2: extract de board-pins → 2 natives (data.results)", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("board-pins");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives.length, 2);
  assert.equal(result.natives[0].id, "987654321098765432");
  assert.equal(result.natives[1].id, "987654321098765433");
});

test("pinterest T2: extract sin resource_response → natives: []", () => {
  var adapter = getAdapter();
  var result = adapter.extract({ kind: "json", fragments: [{ something: "else" }] });
  assert.deepEqual(plain(result.natives), []);
});

test("pinterest T2: extract con resource_response.data=null → natives: []", () => {
  var adapter = getAdapter();
  var result = adapter.extract({
    kind: "json",
    fragments: [{ resource_response: { data: null } }],
  });
  assert.deepEqual(plain(result.natives), []);
});

test("pinterest T2: extract con resource_response.data=[] → natives: []", () => {
  var adapter = getAdapter();
  var result = adapter.extract({
    kind: "json",
    fragments: [{ resource_response: { data: [] } }],
  });
  assert.deepEqual(plain(result.natives), []);
});

test("pinterest T2: extract con datos inválidos en array → skip pins sin id", () => {
  var adapter = getAdapter();
  var result = adapter.extract({
    kind: "json",
    fragments: [{ resource_response: { data: [{ noId: true }, { id: "123" }] } }],
  });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].id, "123");
});

test("pinterest T2: extract no lanza con entrada null", () => {
  var adapter = getAdapter();
  var result = adapter.extract(null);
  assert.deepEqual(plain(result.natives), []);
});

test("pinterest T2: extract no lanza con undefined", () => {
  var adapter = getAdapter();
  var result = adapter.extract(undefined);
  assert.deepEqual(plain(result.natives), []);
});

test("pinterest T2: extract pin-image → 1 native", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("pin-image");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].id, "111222333444555666");
});

test("pinterest T2: extract pin-video → 1 native con videos", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("pin-video");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].id, "777888999000111222");
  assert.ok(result.natives[0].videos);
});

test("pinterest T2: extract pin-promoted → 1 native con is_promoted=true", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("pin-promoted");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].is_promoted, true);
});

test("pinterest T2: extract con múltiples fragmentos → combina todos", () => {
  var adapter = getAdapter();
  var result = adapter.extract({
    kind: "json",
    fragments: [
      { resource_response: { data: [{ id: "111" }] } },
      { resource_response: { data: [{ id: "222" }] } },
    ],
  });
  assert.equal(result.natives.length, 2);
  assert.equal(result.natives[0].id, "111");
  assert.equal(result.natives[1].id, "222");
});

test("pinterest T2: extract con resource_response.data como pin directo (sin array/results)", () => {
  var adapter = getAdapter();
  var result = adapter.extract({
    kind: "json",
    fragments: [{ resource_response: { data: { id: "direct123" } } }],
  });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].id, "direct123");
});

test("pinterest T2: extract de board-pins → pinner.username presente", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("board-pins");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives[0].pinner.username, "cocina_cubana");
});

test("pinterest T2: extract de home-feed → board.name presente", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives[0].board.name, "Recetas dulces");
});

test("pinterest T2: extract de home-feed → reaction_counts.like presente", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives[0].reaction_counts.like, 42);
});

test("pinterest T2: extract de home-feed → aggregated_stats.saves presente", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives[0].aggregated_pin_data.aggregated_stats.saves, 150);
});

test("pinterest T2: extract de board-pins → images.orig.url presente", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("board-pins");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.ok(result.natives[0].images.orig.url.indexOf("pinimg") !== -1);
});

test("pinterest T2: extract de home-feed → created_at formato HTTP date", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var result = adapter.extract(parsed);

  assert.equal(result.natives[0].created_at, "Mon, 12 Aug 2024 10:01:00 +0000");
});
