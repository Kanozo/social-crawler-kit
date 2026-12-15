/**
 * stats-panel-fields.test.mjs — SPEC-017 T7 (CA-6)
 * =================================================
 *
 * Campos aditivos de `stats.js` para el panel:
 *   - `byPlatform[id].sent_ok/failed`
 *   - `lastErrors[].platform`
 * y su uso real desde el dispatcher (`_processItem`).
 *
 * Retrocompatibilidad: un `fb_stats` antiguo (sin los campos nuevos) se carga
 * sin migración y sin romper los contadores existentes.
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension } from "../helpers/load-extension.mjs";

function loadStats(storage = {}) {
  const { ctx } = loadExtension({ scripts: ["lib/stats.js"], storage });
  return { ctx, StatsManager: vm.runInContext("StatsManager", ctx) };
}

/* ------------------------------------------------------------------ */
/*  stats.js — incrementByPlatform con sent_ok/failed                   */
/* ------------------------------------------------------------------ */

test("T7 CA-6: incrementByPlatform acepta sent_ok y failed", async () => {
  const { StatsManager } = loadStats();

  await StatsManager.incrementByPlatform("x", "captured");
  await StatsManager.incrementByPlatform("x", "sent_ok");
  await StatsManager.incrementByPlatform("x", "sent_ok");
  await StatsManager.incrementByPlatform("x", "failed");

  const stats = await StatsManager.get();
  assert.deepEqual(
    JSON.parse(JSON.stringify(stats.byPlatform.x)),
    { captured: 1, duplicate: 0, rejected: 0, sent_ok: 2, failed: 1 }
  );
});

test("T7 CA-6: sent_ok/failed con plataforma nula no hacen nada", async () => {
  const { StatsManager } = loadStats();

  await StatsManager.incrementByPlatform(null, "sent_ok");
  await StatsManager.incrementByPlatform(undefined, "failed");

  const stats = await StatsManager.get();
  assert.deepEqual(JSON.parse(JSON.stringify(stats.byPlatform)), {});
});

/* ------------------------------------------------------------------ */
/*  stats.js — lastErrors con platform                                  */
/* ------------------------------------------------------------------ */

test("T7 CA-6: addError guarda la plataforma; sin ella queda null", async () => {
  const { StatsManager } = loadStats();

  await StatsManager.addError("delivery", "https://x.com/a/1", "429", "x");
  await StatsManager.addError("validate", "https://x.com/a/2", "sin autor");

  const errors = await StatsManager.getErrors();
  assert.equal(errors.length, 2);
  assert.equal(errors[0].platform, "x");
  assert.equal(errors[1].platform, null);
  assert.equal(errors[0].stage, "delivery");
  assert.equal(errors[0].detail, "429");
});

/* ------------------------------------------------------------------ */
/*  Retrocompatibilidad: fb_stats antiguo                              */
/* ------------------------------------------------------------------ */

test("T7 CA-6: un fb_stats antiguo se carga sin migración", async () => {
  const oldStats = {
    captured: 42,
    sent_ok: 30,
    duplicate: 8,
    failed: 2,
    rejected: 2,
    byPlatform: { facebook: { captured: 40, duplicate: 8, rejected: 1 } },
    bySink: { telegram: { sent_ok: 30, failed: 0 } },
    lastErrors: [{ time: 1, stage: "delivery", url: "https://www.facebook.com/p/1", detail: "429" }],
    failedUrls: [],
  };
  const { StatsManager } = loadStats({ fb_stats: oldStats });

  const stats = await StatsManager.get();
  assert.equal(stats.captured, 42, "los contadores antiguos se conservan");
  assert.equal(stats.byPlatform.facebook.captured, 40);
  assert.equal(stats.byPlatform.facebook.sent_ok, undefined, "campo nuevo ausente, no se inventa");

  const errors = await StatsManager.getErrors();
  assert.equal(errors[0].platform, undefined, "sin platform en errores antiguos");

  // Incrementar sobre una entrada antigua no rompe: arranca de 0.
  await StatsManager.incrementByPlatform("facebook", "sent_ok");
  const after = await StatsManager.get();
  assert.equal(after.byPlatform.facebook.sent_ok, 1);
  assert.equal(after.byPlatform.facebook.captured, 40, "no pisa lo anterior");
});

/* ------------------------------------------------------------------ */
/*  Dispatcher: alimenta sent_ok/failed por plataforma y platform       */
/* ------------------------------------------------------------------ */

const DISPATCHER_SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/config.js",
  "lib/post-dispatcher.js",
  "lib/core/pipeline.js",
  "lib/sinks/sinks.js",
  "lib/stats.js",
];

function loadDispatcher() {
  const { ctx } = loadExtension({ scripts: DISPATCHER_SCRIPTS });
  return {
    ctx,
    dispatcher: vm.runInContext("PostDispatcher", ctx),
    StatsManager: vm.runInContext("StatsManager", ctx),
  };
}

function doubleSink(id, ok) {
  return {
    id,
    accept() {
      return { ok };
    },
  };
}

async function processOne(dispatcher, { platform, url, ok }) {
  dispatcher.init({
    configVersion: 3,
    delivery: { local: { enabled: true } },
    session: { maxRetries: 1, retryBackoffSeconds: 0, settleMs: 5 },
  });
  dispatcher.enqueue(
    {
      id: url.slice(-1),
      platform,
      text: "hola",
      author: { id: "1", name: "Autora", url: "https://x.com/autora" },
      permalink_url: url,
    },
    url,
    null,
    { platform }
  );
  await new Promise((r) => setTimeout(r, 40));
  return dispatcher;
}

test("T7 CA-6: un envío correcto suma sent_ok a su plataforma", async () => {
  const { ctx, dispatcher, StatsManager } = loadDispatcher();
  ctx.SC.sinks.register(doubleSink("local", true));

  await processOne(dispatcher, {
    platform: "facebook",
    url: "https://www.facebook.com/posts/1",
    ok: true,
  });

  const stats = await StatsManager.get();
  assert.equal(stats.byPlatform.facebook.captured, 1);
  assert.equal(stats.byPlatform.facebook.sent_ok, 1);
  assert.equal(stats.byPlatform.facebook.failed, 0);
});

test("T7 CA-6: un fallo de entrega suma failed y etiqueta el error con su plataforma", async () => {
  const { ctx, dispatcher, StatsManager } = loadDispatcher();
  ctx.SC.sinks.register(doubleSink("local", false));

  await processOne(dispatcher, {
    platform: "instagram",
    url: "https://www.instagram.com/p/1",
    ok: false,
  });

  const stats = await StatsManager.get();
  assert.equal(stats.byPlatform.instagram.captured, 1);
  assert.equal(stats.byPlatform.instagram.failed, 1);

  const errors = await StatsManager.getErrors();
  assert.ok(errors.length >= 1);
  for (const err of errors) {
    assert.equal(err.platform, "instagram", "cada error lleva la plataforma del post");
  }
});
