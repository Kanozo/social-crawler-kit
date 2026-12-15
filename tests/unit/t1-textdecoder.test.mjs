import test from "node:test";
import assert from "node:assert/strict";
import { backgroundScripts, loadExtension } from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts();

test("T1 B-01: _decodeStream reensambla un emoji cortado entre chunks (stream:true)", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  assert.equal(typeof api._decodeStream, "function", "falta _decodeStream en background.js");
  const emoji = "🎉";
  const bytes = new TextEncoder().encode(emoji);
  // Cortar el emoji UTF-8 (4 bytes) en dos pedazos arbitrarios.
  const resultado = api._decodeStream([bytes.slice(0, 1), bytes.slice(1)]);
  assert.equal(resultado, emoji, "el emoji cortado entre chunks no se reensambla");
});

test("T1 B-01: _decodeStream reensambla una 'ñ' cortada entre chunks", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  const texto = "cañón";
  const bytes = new TextEncoder().encode(texto);
  const resultado = api._decodeStream([bytes.slice(0, 2), bytes.slice(2)]);
  assert.equal(resultado, texto, "la ñ cortada entre chunks se corrompe");
});
