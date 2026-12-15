/**
 * config-v3.test.mjs — contrato de configuracion v3 (SPEC-004 T1, CA-4/CA-5).
 *
 * Cubre la forma exacta de DEFAULT_CONFIG, la migracion v2 -> v3 (forma nueva
 * y plana heredada), el saneado de validateConfig y la ausencia de secretos.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  backgroundScripts,
  extensionRoot,
  loadExtension,
  plain,
} from "../helpers/load-extension.mjs";

// Solo los modulos (sin background.js): las funciones viven en lib/config.js.
const SCRIPTS = backgroundScripts({ includeBackground: false });

const cargar = () => loadExtension({ scripts: SCRIPTS });

test("DEFAULT_CONFIG cumple la forma v3 (SPEC-004 §4.3)", () => {
  const { api } = cargar();
  const cfg = api.DEFAULT_CONFIG;

  assert.equal(cfg.configVersion, 3);
  assert.equal(cfg.enabled, true);

  // Las redes del roadmap, con FB/IG activas y el resto apagadas.
  assert.deepEqual(Object.keys(cfg.platforms).sort(), [
    "bluesky", "facebook", "instagram", "mastodon", "pinterest", "threads", "x",
  ]);
  assert.equal(cfg.platforms.facebook.enabled, true);
  assert.equal(cfg.platforms.instagram.enabled, true);
  for (const red of ["bluesky", "x", "threads", "pinterest", "mastodon"]) {
    assert.equal(cfg.platforms[red].enabled, false, `${red} debe venir deshabilitada`);
  }

  // Los tres huecos de entrega, deshabilitados por defecto.
  assert.ok(cfg.delivery.telegram, "falta delivery.telegram");
  assert.ok(cfg.delivery.local, "falta delivery.local");
  assert.ok(cfg.delivery.api, "falta delivery.api");
  assert.equal(cfg.delivery.telegram.enabled, false);
  assert.equal(cfg.delivery.telegram.payload, "legacy");
  assert.equal(cfg.delivery.local.enabled, false);
  assert.equal(cfg.delivery.local.layout, "per-platform");
  assert.equal(cfg.delivery.local.includeNative, true);
  assert.equal(cfg.delivery.local.flush.everyN, 25);
  assert.equal(cfg.delivery.local.flush.everyMs, 30000);
  assert.equal(cfg.delivery.local.folder, "social-crawler");
  assert.equal(cfg.delivery.api.enabled, false);
  assert.equal(cfg.delivery.api.baseUrl, "http://127.0.0.1:8787");
  assert.deepEqual(plain(cfg.delivery.api.targets), []);
  assert.equal(cfg.delivery.api.batchSize, 100);
  assert.equal(cfg.delivery.api.timeoutMs, 15000);

  // La sesion conserva los valores actuales (settleMs NO baja a 2500).
  assert.equal(cfg.session.maxRetries, 3);
  assert.equal(cfg.session.retryBackoffSeconds, 5);
  assert.equal(cfg.session.settleMs, 6000);
  assert.equal(cfg.session.fetchCaptions, false);
  assert.deepEqual(plain(cfg.session.ignoredOperations), [
    "MAWVerifyThreadCutover_ContactCapabilities2Query",
    "OhaiWebClientMessengerConfigsQuery",
  ]);

  // CA-4: cero secretos en los defaults (Art. II).
  assert.equal(cfg.delivery.telegram.token, "");
  assert.equal(cfg.delivery.telegram.chatId, "");
  assert.equal(cfg.delivery.api.apiKey, "");
});

test("migracion v3: credenciales en la forma nueva habilitan Telegram", () => {
  const { api } = cargar();
  const stored = {
    delivery: { telegram: { token: "tok", chatId: "chat" } },
    enabled: true,
  };

  const { config, migrated } = api.migrateConfigV3(stored);

  assert.equal(migrated, true);
  assert.equal(config.configVersion, 3);
  assert.equal(config.delivery.telegram.enabled, true);
  assert.equal(config.delivery.telegram.token, "tok");
  assert.equal(config.delivery.telegram.chatId, "chat");
  // El resto de la config se rellena con defaults.
  assert.equal(config.session.settleMs, 6000);
  assert.equal(config.delivery.local.enabled, false);

  // No muta la config guardada ni los defaults.
  assert.equal(api.DEFAULT_CONFIG.delivery.telegram.enabled, false);
  assert.equal(stored.delivery.telegram.enabled, undefined);
});

test("migracion v3: forma plana heredada (telegram en la raiz) da el mismo resultado", () => {
  const { api } = cargar();
  const stored = {
    telegram: { token: "tok-viejo", chatId: "-100123" },
    session: { maxRetries: 2 },
  };

  const { config, migrated } = api.migrateConfigV3(stored);

  assert.equal(migrated, true);
  assert.equal(config.configVersion, 3);
  assert.equal(config.delivery.telegram.enabled, true);
  assert.equal(config.delivery.telegram.token, "tok-viejo");
  assert.equal(config.delivery.telegram.chatId, "-100123");
  assert.equal(config.session.maxRetries, 2);
  // La forma nueva tiene prioridad si existen ambas.
  const ambas = api.migrateConfigV3({
    telegram: { token: "viejo", chatId: "viejo-chat" },
    delivery: { telegram: { token: "nuevo", chatId: "nuevo-chat" } },
  });
  assert.equal(ambas.config.delivery.telegram.token, "nuevo");
  assert.equal(ambas.config.delivery.telegram.chatId, "nuevo-chat");
});

test("migracion v3 sin credenciales: todo deshabilitado y migrated=false", () => {
  const { api } = cargar();

  for (const stored of [
    {},
    { delivery: { telegram: { token: "", chatId: "" } } },
    { delivery: { telegram: { token: "solo-token", chatId: "" } } },
  ]) {
    const { config, migrated } = api.migrateConfigV3(stored);
    assert.equal(config.configVersion, 3);
    assert.equal(config.delivery.telegram.enabled, false, JSON.stringify(stored));
    assert.equal(migrated, false, JSON.stringify(stored));
  }
});

test("config ya en v3: migrated=false y no se altera", () => {
  const { api } = cargar();
  const stored = {
    configVersion: 3,
    enabled: false,
    platforms: { facebook: { enabled: false } },
    delivery: {
      telegram: { enabled: true, token: "t", chatId: "c", payload: "canonical" },
    },
    session: { settleMs: 1234 },
  };

  const { config, migrated } = api.migrateConfigV3(stored);

  assert.equal(migrated, false);
  // Se devuelve tal cual: ni fusion ni saneado sobre una config ya v3.
  assert.deepEqual(plain(config), stored);
});

test("migracion con entrada nula o basura: defaults, sin lanzar", () => {
  const { api } = cargar();

  for (const basura of [null, undefined, "x", [], 42]) {
    let resultado;
    assert.doesNotThrow(() => {
      resultado = api.migrateConfigV3(basura);
    }, `no debe lanzar con ${JSON.stringify(basura)}`);
    assert.equal(resultado.migrated, false);
    assert.equal(resultado.config.configVersion, 3);
    assert.equal(resultado.config.delivery.telegram.enabled, false);
    assert.equal(resultado.config.session.settleMs, 6000);
    // Es una copia: no la referencia viva de DEFAULT_CONFIG.
    assert.notStrictEqual(resultado.config, api.DEFAULT_CONFIG);
  }
});

test("validateConfig sanea payload, layout y numeros invalidos", () => {
  const { api } = cargar();

  const saneada = api.validateConfig({
    delivery: {
      telegram: { payload: "telepata" },
      local: { layout: "por-dia", flush: { everyN: -5, everyMs: "mucho" } },
      api: { batchSize: -1, timeoutMs: NaN },
    },
    session: { maxRetries: -3, retryBackoffSeconds: "cinco", settleMs: -100 },
  });

  assert.equal(saneada.delivery.telegram.payload, "legacy");
  assert.equal(saneada.delivery.local.layout, "per-platform");
  assert.equal(saneada.delivery.local.flush.everyN, 25);
  assert.equal(saneada.delivery.local.flush.everyMs, 30000);
  assert.equal(saneada.delivery.api.batchSize, 100);
  assert.equal(saneada.delivery.api.timeoutMs, 15000);
  assert.equal(saneada.session.maxRetries, 3);
  assert.equal(saneada.session.retryBackoffSeconds, 5);
  assert.equal(saneada.session.settleMs, 6000);

  // Los valores validos se respetan.
  const valida = api.validateConfig({
    delivery: { telegram: { payload: "canonical" }, local: { layout: "single" } },
    session: { maxRetries: 0, settleMs: 0 },
  });
  assert.equal(valida.delivery.telegram.payload, "canonical");
  assert.equal(valida.delivery.local.layout, "single");
  assert.equal(valida.session.maxRetries, 0);
  assert.equal(valida.session.settleMs, 0);

  // Nunca lanza con basura.
  assert.doesNotThrow(() => api.validateConfig(null));
  assert.doesNotThrow(() => api.validateConfig("x"));
});

test("migracion de config parcial conserva el resto de defaults", () => {
  const { api } = cargar();
  const { config } = api.migrateConfigV3({ session: { maxRetries: 1 } });

  assert.equal(config.session.maxRetries, 1);
  assert.equal(config.session.settleMs, 6000);
  assert.equal(config.session.retryBackoffSeconds, 5);
  assert.equal(config.configVersion, 3);
  assert.equal(config.enabled, true);
  assert.equal(config.delivery.telegram.enabled, false);
  assert.equal(config.delivery.local.enabled, false);
  assert.equal(config.platforms.facebook.enabled, true);
});

test("privacidad (CA-4): el token solo vive en la config migrada, nunca en defaults ni logs", () => {
  const { api } = cargar();
  const { config } = api.migrateConfigV3({
    delivery: { telegram: { token: "123:secreto", chatId: "42" } },
  });

  // La config del usuario conserva sus credenciales...
  assert.equal(config.delivery.telegram.token, "123:secreto");
  // ...pero los defaults no las llevan (Art. II).
  assert.equal(api.DEFAULT_CONFIG.delivery.telegram.token, "");
  assert.equal(api.DEFAULT_CONFIG.delivery.telegram.chatId, "");
  assert.equal(api.DEFAULT_CONFIG.delivery.api.apiKey, "");

  // Ningun console.log/info/debug del codigo imprime credenciales.
  const src = path.join(extensionRoot(), "src");
  const raiz = fs.existsSync(src) ? src : extensionRoot();
  const sospechosos = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".js")) continue;
      const code = fs.readFileSync(full, "utf8");
      for (const linea of code.split("\n")) {
        if (/console\.(log|info|debug)\s*\(/.test(linea) && /\b(token|chatId|apiKey)\b/i.test(linea)) {
          sospechosos.push(`${path.relative(raiz, full)}: ${linea.trim()}`);
        }
      }
    }
  };
  walk(raiz);
  assert.deepEqual(sospechosos, [], "ningun log debe imprimir credenciales");
});

test("init() de background persiste la config v3 migrada (sc_config_v3 = 1)", async () => {
  const { api, browser } = loadExtension({
    scripts: backgroundScripts(),
    storage: {
      sc_config: { delivery: { telegram: { token: "tok", chatId: "chat" } }, enabled: true },
    },
  });

  await api.init();

  const store = browser._store;
  assert.equal(store.sc_config_v3, 1, "debe marcarse la migracion v3");
  assert.equal(store.sc_config.configVersion, 3);
  assert.equal(store.sc_config.delivery.telegram.enabled, true);
  assert.equal(store.sc_config.delivery.telegram.token, "tok");
  // La config original no se borra: solo se reemplaza por la fusionada.
  assert.ok(store.sc_config);
});
