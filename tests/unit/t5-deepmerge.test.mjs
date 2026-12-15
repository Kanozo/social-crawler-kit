import test from "node:test";
import assert from "node:assert/strict";
import { backgroundScripts, loadExtension } from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts();

test("T5 B-07: deepMergeConfig fusiona config parcial con defaults (no reemplazo)", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  assert.equal(typeof api.deepMergeConfig, "function", "falta deepMergeConfig en background.js");

  const parcial = { delivery: { telegram: { token: "tok", chatId: "chat" } } };
  const resultado = api.deepMergeConfig(parcial, api.DEFAULT_CONFIG);

  // Los valores parciales se aplican.
  assert.equal(resultado.delivery.telegram.token, "tok");
  assert.equal(resultado.delivery.telegram.chatId, "chat");
  // Los valores no enviados se conservan de los defaults.
  assert.equal(resultado.session.maxRetries, api.DEFAULT_CONFIG.session.maxRetries);
  assert.equal(resultado.session.retryBackoffSeconds, 5);
  assert.equal(resultado.enabled, true);
  // No mutar los defaults.
  assert.equal(api.DEFAULT_CONFIG.delivery.telegram.token, "");
});

test("T5 B-07: deepMergeConfig con config vacia devuelve copia de defaults", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  const resultado = api.deepMergeConfig({}, api.DEFAULT_CONFIG);
  assert.equal(resultado.session.maxRetries, api.DEFAULT_CONFIG.session.maxRetries);
  assert.notStrictEqual(resultado, api.DEFAULT_CONFIG, "debe ser una copia, no la misma referencia");
});
