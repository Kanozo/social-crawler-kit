import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

const SCRIPTS = ["lib/config.js", "lib/post-dispatcher.js"];

test("T4 B-02: DEFAULT_CONFIG usa session.settleMs (no solo commentSettleMs)", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  assert.equal(api.DEFAULT_CONFIG.session.settleMs, 6000, "settleMs por defecto es 6000");
});

test("T4 B-02: PostDispatcher.settleDelay() respeta session.settleMs y migra commentSettleMs", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  const D = api.PostDispatcher;
  assert.equal(typeof D.settleDelay, "function", "falta settleDelay() en PostDispatcher");

  // Nueva clave settleMs.
  assert.equal(D.settleDelay({ session: { settleMs: 9000 } }), 9000);
  // Migración: commentSettleMs sigue funcionando.
  assert.equal(D.settleDelay({ session: { commentSettleMs: 6000 } }), 6000);
  // Sin config: default 2500.
  assert.equal(D.settleDelay({}), 2500);
});
