import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

const { api } = loadExtension();
const P = api.GraphQLParser;

test("vacío o solo espacios → []", () => {
  assert.deepEqual(plain(P.parse("")), []);
  assert.deepEqual(plain(P.parse("   \n ")), []);
  assert.deepEqual(plain(P.parse(null)), []);
});

test("JSON simple → [obj]; array → tal cual", () => {
  assert.deepEqual(plain(P.parse('{"a":1}')), [{ a: 1 }]);
  assert.deepEqual(plain(P.parse('[{"a":1},{"b":2}]')), [{ a: 1 }, { b: 2 }]);
});

test("NDJSON: ignora líneas incompletas y conserva el resto", () => {
  const body = '{"data":{"x":1}}\n{"label":"y"}\n{"truncada":\n';
  assert.deepEqual(plain(P.parse(body)), [{ data: { x: 1 } }, { label: "y" }]);
});

test("acentos y emoji se conservan", () => {
  const out = P.parse('{"t":"ñandú 😀 áé"}');
  assert.equal(out[0].t, "ñandú 😀 áé");
});
