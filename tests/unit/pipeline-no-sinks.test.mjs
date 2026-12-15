import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

/**
 * TAREA 7 (SPEC-004): sin sinks → no capturar.
 *
 * Tests para `anySinkEnabled` y el early-return en `process()`:
 * 1. DEFAULT_CONFIG (todos sinks off) → false
 * 2. config con delivery.telegram.enabled = true → true
 * 3. process con ctx.config sin sinks → resumen vacío, no parsea
 * 4. process con ctx.config con telegram enabled → resumen normal
 * 5. SC.pipeline.anySinkEnabled es una función exportada
 */

/** Scripts mínimos para ejercitar el pipeline con el dispatcher real. */
const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/config.js",
  "lib/stats.js",
  "lib/post-dispatcher.js",
  "lib/sinks/sinks.js",
  "lib/core/pipeline.js",
];

function loadPipeline() {
  const env = loadExtension({ scripts: SCRIPTS });
  const pipeline = env.ctx.SC.pipeline;
  const registry = env.ctx.SC.registry;
  const sinks = env.ctx.SC.sinks;
  // Registrar sinks dummy para que `anySinkEnabled` pueda consultarlos.
  if (typeof sinks.register === "function") {
    sinks.register({ id: "telegram", accept() { return { ok: true }; } });
    sinks.register({ id: "local", accept() { return { ok: true }; } });
    sinks.register({ id: "api", accept() { return { ok: true }; } });
  }
  // Registrar un adaptador dummy con id "telegram" para que
  // `anySinkEnabled` lo encuentre en registry.list().
  if (typeof registry.register === "function") {
    registry.register({
      id: "telegram",
      label: "Dummy Telegram (adapter)",
      hosts: ["telegram.org"],
      network: { urls: [], methods: [] },
      dom: null,
      parse() { return { kind: "json", fragments: [], raw: "" }; },
      extract() { return { natives: [], comments: [] }; },
      normalize() { return null; },
      validate() { return { valid: true, reason: "" }; },
      dedupKey() { return "dummy"; },
    });
  }
  return { pipeline, registry, sinks, ctx: env.ctx };
}

/** Adaptador con id "local" para pruebas de local sink. */
function makeLocalAdapter() {
  return {
    id: "local",
    label: "Sink Local (adapter)",
    hosts: ["localhost"],
    network: { urls: [], methods: [] },
    dom: null,
    parse() { return { kind: "json", fragments: [], raw: "" }; },
    extract() { return { natives: [], comments: [] }; },
    normalize() { return null; },
    validate() { return { valid: true, reason: "" }; },
    dedupKey() { return "fake"; },
  };
}

/** Adaptador con id "api" para pruebas de api sink. */
function makeApiAdapter() {
  return {
    id: "api",
    label: "Sink API (adapter)",
    hosts: ["127.0.0.1"],
    network: { urls: [], methods: [] },
    dom: null,
    parse() { return { kind: "json", fragments: [], raw: "" }; },
    extract() { return { natives: [], comments: [] }; },
    normalize() { return null; },
    validate() { return { valid: true, reason: "" }; },
    dedupKey() { return "fake"; },
  };
}

test("CA-7: anySinkEnabled con DEFAULT_CONFIG (todos sinks off) → false", (t) => {
  const { pipeline, ctx } = loadPipeline();
  // loadPipeline ya registró el adapter "telegram" dummy.
  assert.equal(pipeline.anySinkEnabled(ctx.DEFAULT_CONFIG), false);
});

test("CA-7: anySinkEnabled con config delivery.telegram.enabled = true → true", (t) => {
  const { pipeline } = loadPipeline();
  const config = { delivery: { telegram: { enabled: true }, local: { enabled: false }, api: { enabled: false } } };
  assert.equal(pipeline.anySinkEnabled(config), true);
});

test("CA-7: anySinkEnabled con config delivery.local.enabled = true → true", (t) => {
  const { pipeline, registry } = loadPipeline();
  registry.register(makeLocalAdapter());
  const config = { delivery: { telegram: { enabled: false }, local: { enabled: true }, api: { enabled: false } } };
  assert.equal(pipeline.anySinkEnabled(config), true);
});

test("CA-7: anySinkEnabled con config delivery.api.enabled = true → true", (t) => {
  const { pipeline, registry } = loadPipeline();
  registry.register(makeApiAdapter());
  const config = { delivery: { telegram: { enabled: false }, local: { enabled: false }, api: { enabled: true } } };
  assert.equal(pipeline.anySinkEnabled(config), true);
});

test("CA-7: anySinkEnabled con config sin delivery → false", (t) => {
  const { pipeline } = loadPipeline();
  assert.equal(pipeline.anySinkEnabled({}), false);
  assert.equal(pipeline.anySinkEnabled(null), false);
  assert.equal(pipeline.anySinkEnabled(undefined), false);
});

test("CA-7: process con ctx.config sin sinks devuelve resumen vacío y no llama a parse/extract", (t) => {
  const { pipeline, registry } = loadPipeline();
  // Sobrescribir el adapter telegram para contar llamadas.
  var telegramAdapter = registry.get("telegram");
  assert.ok(telegramAdapter);
  var pc = 0, ec = 0;
  telegramAdapter.parse = function() { pc++; return { kind: "json", fragments: [], raw: "" }; };
  telegramAdapter.extract = function() { ec++; return { natives: [], comments: [] }; };

  const summary = plain(pipeline.process("telegram", "{}", { config: {} }));

  assert.deepEqual(summary, {
    platform: "telegram",
    natives: 0, enqueued: 0, comments: 0,
    surfaces: {}, diagnostics: {},
  });
  assert.equal(pc, 0, "parse no debió haberse llamado");
  assert.equal(ec, 0, "extract no debió haberse llamado");
});

test("CA-7: process con ctx.config con telegram enabled → resumen normal (adaptador se ejecuta)", (t) => {
  const { pipeline, registry } = loadPipeline();
  // Sobrescribir el adapter telegram para devolver nativos.
  var telegramAdapter = registry.get("telegram");
  assert.ok(telegramAdapter);
  telegramAdapter.parse = function() { return { kind: "json", fragments: [{ kind: "post", id: "1", text: "hola" }], raw: "" }; };
  telegramAdapter.extract = function() { return { natives: [{ id: "1", permalink_url: "https://telegram.test/p/1", text: "hola" }], comments: [] }; };

  const config = { delivery: { telegram: { enabled: true }, local: { enabled: false }, api: { enabled: false } } };
  const summary = plain(pipeline.process("telegram", "{}", { config, url: "https://telegram.test/x" }));

  assert.equal(summary.natives, 1, "debe extraer 1 nativo");
  assert.equal(summary.enqueued, 1, "debe encolar 1 post");
});

test("CA-7: anySinkEnabled es una función exportada en SC.pipeline", (t) => {
  const { pipeline } = loadPipeline();
  assert.equal(typeof pipeline.anySinkEnabled, "function", "SC.pipeline.anySinkEnabled debe ser función");
});

test("CA-7: process sin ctx.config usa DEFAULT_CONFIG → early return (sinks off por defecto)", (t) => {
  const { pipeline, registry } = loadPipeline();
  var telegramAdapter = registry.get("telegram");
  assert.ok(telegramAdapter);
  var pc = 0, ec = 0;
  telegramAdapter.parse = function() { pc++; return { kind: "json", fragments: [], raw: "" }; };
  telegramAdapter.extract = function() { ec++; return { natives: [], comments: [] }; };

  // Sin ctx.config, anySinkEnabled recurre a DEFAULT_CONFIG (todos sinks off).
  const summary = plain(pipeline.process("telegram", "{}", { url: "https://telegram.test/x" }));

  assert.deepEqual(summary, {
    platform: "telegram",
    natives: 0, enqueued: 0, comments: 0,
    surfaces: {}, diagnostics: {},
  });
  assert.equal(pc, 0, "parse no debió haberse llamado sin config");
  assert.equal(ec, 0, "extract no debió haberse llamado sin config");
});
