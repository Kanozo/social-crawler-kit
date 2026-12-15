import test from "node:test";
import assert from "node:assert/strict";
import { backgroundScripts, loadExtension } from "../helpers/load-extension.mjs";

const SCRIPTS = backgroundScripts();

test("DEFAULT_CONFIG de Telegram viene vacía (sin token ni chatId hardcodeados)", () => {
  const { api } = loadExtension({ scripts: SCRIPTS });
  const tg = api.DEFAULT_CONFIG.delivery.telegram;
  assert.equal(tg.token, "", "el token por defecto debe estar vacío");
  assert.equal(tg.chatId, "", "el chatId por defecto debe estar vacío");
});

test("migración one-shot: fb_* -> sc_* con sc_migrated=1, conservando fb_*", async () => {
  const { api, browser } = loadExtension({
    scripts: SCRIPTS,
    storage: {
      fb_config: { delivery: { telegram: { token: "t", chatId: "c" } }, enabled: true },
      fb_operations: { X: 1 },
      fb_surfaces: { feed: 2 },
      fb_diag: { posts: 3 },
    },
  });
  // Forzar una segunda corrida de init() para ejercitar la migración sobre datos ya cargados.
  await api.init();

  const store = browser._store;
  assert.ok(store.sc_config, "debe existir sc_config tras la migración");
  assert.ok(store.sc_operations, "debe existir sc_operations tras la migración");
  assert.ok(store.sc_surfaces, "debe existir sc_surfaces tras la migración");
  assert.ok(store.sc_diag, "debe existir sc_diag tras la migración");
  assert.equal(store.sc_migrated, 1, "se debe marcar la migración como realizada");
  // Los datos originales fb_* NO se borran en esta versión.
  assert.ok(store.fb_config, "fb_config debe conservarse");
  assert.ok(store.fb_operations, "fb_operations debe conservarse");
  assert.ok(store.fb_surfaces, "fb_surfaces debe conservarse");
  assert.ok(store.fb_diag, "fb_diag debe conservarse");
});
