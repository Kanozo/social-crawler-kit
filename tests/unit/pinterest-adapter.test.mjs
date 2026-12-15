/**
 * Pinterest — Tests de registro y estructura (T1).
 * =================================================
 * Verifica que el adaptador se registra correctamente en SC.registry,
 * que los hosts, network, operation y stubs funcionan.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

/* ------------------------------------------------------------------ */
/*  Ayuda: carga el adaptador Pinterest                                  */
/* ------------------------------------------------------------------ */

function loadPinterest() {
  var env = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/pinterest/index.js",
    ],
  });
  var adapter = env.ctx.SC.registry.get("pinterest");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'pinterest'");
  return adapter;
}

/* ------------------------------------------------------------------ */
/*  T1: Registro básico                                                 */
/* ------------------------------------------------------------------ */

test("pinterest T1: se registra en SC.registry con id 'pinterest'", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.id, "pinterest");
});

test("pinterest T1: label es 'Pinterest'", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.label, "Pinterest");
});

test("pinterest T1: HOSTS incluye pinterest.com y www.pinterest.com", () => {
  var adapter = loadPinterest();
  assert.ok(Array.isArray(adapter.hosts));
  assert.ok(adapter.hosts.indexOf("pinterest.com") !== -1);
  assert.ok(adapter.hosts.indexOf("www.pinterest.com") !== -1);
});

test("pinterest T1: network.urls tiene patrón resource API", () => {
  var adapter = loadPinterest();
  assert.ok(Array.isArray(adapter.network.urls));
  assert.equal(adapter.network.urls.length, 1);
  assert.ok(adapter.network.urls[0].indexOf("*Resource/get/*") !== -1);
});

test("pinterest T1: network.methods = ['GET']", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.network.methods.length, 1);
  assert.equal(adapter.network.methods[0], "GET");
});

test("pinterest T1: network.operation extrae nombre del path", () => {
  var adapter = loadPinterest();
  var op = adapter.network.operation({ url: "https://www.pinterest.com/resource/HomeFeedResource/get/" });
  assert.equal(op, "HomeFeed");
});

test("pinterest T1: operation extrae BoardPins del path", () => {
  var adapter = loadPinterest();
  var op = adapter.network.operation({ url: "https://www.pinterest.com/resource/BoardPinsResource/get/" });
  assert.equal(op, "BoardPins");
});

test("pinterest T1: operation devuelve 'unknown' para URL inválida", () => {
  var adapter = loadPinterest();
  var op = adapter.network.operation({ url: "https://example.com/invalid" });
  assert.equal(op, "unknown");
});

test("pinterest T1: operation devuelve 'unknown' sin url", () => {
  var adapter = loadPinterest();
  var op = adapter.network.operation({});
  assert.equal(op, "unknown");
});

test("pinterest T1: parse devuelve fragments vacío para string no-JSON", () => {
  var adapter = loadPinterest();
  var result = adapter.parse("not json at all");
  assert.equal(result.kind, "json");
  assert.equal(result.fragments.length, 0);
});

test("pinterest T1: parse devuelve fragments vacío para null", () => {
  var adapter = loadPinterest();
  var result = adapter.parse(null);
  assert.equal(result.kind, "json");
  assert.equal(result.fragments.length, 0);
});

test("pinterest T1: parse acepta JSON válido", () => {
  var adapter = loadPinterest();
  var result = adapter.parse('{"resource_response":{"status":"OK","data":[]}}');
  assert.equal(result.kind, "json");
  assert.equal(result.fragments.length, 1);
  assert.equal(result.fragments[0].resource_response.status, "OK");
});

test("pinterest T1: extract devuelve natives vacío para entrada vacía", () => {
  var adapter = loadPinterest();
  var result = adapter.extract({ kind: "json", fragments: [] });
  assert.equal(result.natives.length, 0);
  assert.equal(result.comments.length, 0);
});

test("pinterest T1: extract no lanza con entrada null", () => {
  var adapter = loadPinterest();
  var result = adapter.extract(null);
  assert.equal(result.natives.length, 0);
});

test("pinterest T1: normalize devuelve null para entrada nula", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.normalize(null, {}), null);
  assert.equal(adapter.normalize(undefined, {}), null);
  assert.equal(adapter.normalize({}, {}), null);
});

test("pinterest T1: validate acepta objeto con id y url", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.validate({ id: "123", url: "https://www.pinterest.com/pin/123/" }), true);
});

test("pinterest T1: validate rechaza objeto sin id", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.validate({ url: "https://www.pinterest.com/pin/123/" }), false);
});

test("pinterest T1: validate rechaza objeto sin url", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.validate({ id: "123" }), false);
});

test("pinterest T1: validate rechaza null", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.validate(null), false);
});

test("pinterest T1: dedupKey devuelve 'pin:<id>'", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.dedupKey({ id: "123" }), "pin:123");
});

test("pinterest T1: dedupKey con id vacío devuelve 'pin:'", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.dedupKey({}), "pin:");
  assert.equal(adapter.dedupKey({ id: "" }), "pin:");
});

test("pinterest T1: filePrefix es 'pin'", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.filePrefix, "pin");
});

test("pinterest T1: linkOnly es null", () => {
  var adapter = loadPinterest();
  assert.equal(adapter.linkOnly, null);
});

test("pinterest T1: dom existe (T5)", () => {
  var adapter = loadPinterest();
  assert.ok(adapter.dom, "DOM_SCANNER debe existir");
  assert.ok(Array.isArray(adapter.dom.matches));
  assert.equal(adapter.dom.matches.length, 2);
  assert.equal(typeof adapter.dom.scan, "function");
});

test("pinterest T1: parsePinterestDate expuesta y funciona", () => {
  var adapter = loadPinterest();
  var result = adapter.parsePinterestDate("Mon, 12 Aug 2024 10:01:00 +0000");
  assert.ok(typeof result === "string");
  assert.ok(result.indexOf("2024-08-12") !== -1);
  assert.ok(result.endsWith("Z"));
});

test("pinterest T1: extractHashtags expuesta y funciona", () => {
  var adapter = loadPinterest();
  var result = adapter.extractHashtags("#cocina #receta #cuba");
  assert.equal(result.length, 3);
  assert.equal(result[0].tag, "cocina");
  assert.equal(result[1].tag, "receta");
  assert.equal(result[2].tag, "cuba");
});

test("pinterest T1: extractMentions expuesta y funciona", () => {
  var adapter = loadPinterest();
  var result = adapter.extractMentions("Hola @usuario y @otro_usuario!");
  assert.equal(result.length, 2);
  assert.equal(result[0].handle, "usuario");
  assert.equal(result[1].handle, "otro_usuario");
  assert.ok(result[0].url.indexOf("/usuario/") !== -1);
});

test("pinterest T1: normalizeDom expuesta y funciona", () => {
  var adapter = loadPinterest();
  var domPost = { id: "123", text: "Hola", author: { handle: "user1" } };
  var result = adapter.normalizeDom(domPost, {});
  assert.ok(result);
  assert.equal(result.id, "123");
  assert.equal(result.key, "pin:123");
  assert.equal(result.platform, "pinterest");
});
