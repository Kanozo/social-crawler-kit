/**
 * stats-platforms.test.mjs — byPlatform y bySink (SPEC-004 T6).
 * =============================================================
 *
 * Prueba los nuevos campos y métodos de StatsManager:
 *   - byPlatform / bySink inicial vacíos
 *   - incrementByPlatform / incrementBySink crean y cuentan
 *   - null no incrementa y no lanza
 *   - reset() borra ambos
 *   - _persist / _load conservan ambos
 *   - get() devuelve copias
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension } from "../helpers/load-extension.mjs";

/* ------------------------------------------------------------------ */
/*  Helpers de carga                                                   */
/* ------------------------------------------------------------------ */

function loadStatsManager(storage = {}) {
  const { ctx, browser } = loadExtension({
    scripts: ["lib/stats.js"],
    storage: storage,
  });
  return { ctx, browser };
}

function getSM(ctx) {
  return vm.runInContext("StatsManager", ctx);
}

/* ------------------------------------------------------------------ */
/*  1. byPlatform inicial vacío                                        */
/* ------------------------------------------------------------------ */

test("stats-platforms 1: byPlatform inicial vacío", () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);
  assert.equal(Object.keys(sm.byPlatform).length, 0, "byPlatform sin claves");
});

/* ------------------------------------------------------------------ */
/*  2. incrementByPlatform crea y cuenta                               */
/* ------------------------------------------------------------------ */

test("stats-platforms 2: incrementByPlatform crea y cuenta", async () => {
  const { ctx, browser } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementByPlatform("facebook", "captured");
  assert.strictEqual(sm.byPlatform.facebook.captured, 1);
  assert.strictEqual(sm.byPlatform.facebook.duplicate, 0);
  assert.strictEqual(sm.byPlatform.facebook.rejected, 0);

  // Verificar que se persistió en el storage mock
  const stored = await browser.storage.local.get("fb_stats");
  assert.ok(stored.fb_stats);
  assert.strictEqual(stored.fb_stats.byPlatform.facebook.captured, 1);
});

/* ------------------------------------------------------------------ */
/*  3. incrementByPlatform dos veces → === 2                           */
/* ------------------------------------------------------------------ */

test("stats-platforms 3: incrementByPlatform dos veces → === 2", async () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementByPlatform("facebook", "captured");
  await sm.incrementByPlatform("facebook", "captured");
  assert.strictEqual(sm.byPlatform.facebook.captured, 2);
});

/* ------------------------------------------------------------------ */
/*  4. incrementByPlatform(null, ...) no lanza y no cambia             */
/* ------------------------------------------------------------------ */

test("stats-platforms 4: incrementByPlatform(null) no lanza y no cambia", async () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementByPlatform(null, "captured");
  assert.equal(Object.keys(sm.byPlatform).length, 0);

  await sm.incrementByPlatform(undefined, "captured");
  assert.equal(Object.keys(sm.byPlatform).length, 0);
});

/* ------------------------------------------------------------------ */
/*  5. bySink inicial vacío                                            */
/* ------------------------------------------------------------------ */

test("stats-platforms 5: bySink inicial vacío", () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);
  assert.equal(Object.keys(sm.bySink).length, 0);
});

/* ------------------------------------------------------------------ */
/*  6. incrementBySink("telegram", "sent_ok") → === 1                  */
/* ------------------------------------------------------------------ */

test("stats-platforms 6: incrementBySink telegram sent_ok → === 1", async () => {
  const { ctx, browser } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementBySink("telegram", "sent_ok");
  assert.strictEqual(sm.bySink.telegram.sent_ok, 1);
  assert.strictEqual(sm.bySink.telegram.failed, 0);

  const stored = await browser.storage.local.get("fb_stats");
  assert.ok(stored.fb_stats);
  assert.strictEqual(stored.fb_stats.bySink.telegram.sent_ok, 1);
});

/* ------------------------------------------------------------------ */
/*  7. reset() borra byPlatform y bySink                               */
/* ------------------------------------------------------------------ */

test("stats-platforms 7: reset() borra byPlatform y bySink", async () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);

  sm.byPlatform.facebook = { captured: 5, duplicate: 1, rejected: 0 };
  sm.bySink.telegram = { sent_ok: 3, failed: 1 };
  await sm.reset();

  assert.strictEqual(Object.keys(sm.byPlatform).length, 0);
  assert.strictEqual(Object.keys(sm.bySink).length, 0);
});

/* ------------------------------------------------------------------ */
/*  8. _persist / _load conservan byPlatform y bySink                  */
/* ------------------------------------------------------------------ */

test("stats-platforms 8: _persist/_load conservan byPlatform y bySink", async () => {
  // Primer contexto: escribe datos
  const { ctx: ctx1, browser: browser1 } = loadStatsManager();
  const sm1 = getSM(ctx1);

  sm1.byPlatform.facebook = { captured: 5, duplicate: 1, rejected: 2 };
  sm1.bySink.telegram = { sent_ok: 3, failed: 1 };
  sm1._loaded = true;
  await sm1._persist();

  // Verificar en storage
  const stored = await browser1.storage.local.get("fb_stats");
  assert.strictEqual(stored.fb_stats.byPlatform.facebook.captured, 5);
  assert.strictEqual(stored.fb_stats.bySink.telegram.failed, 1);

  // Segundo contexto: lee del mismo storage
  const { ctx: ctx2, browser: browser2 } = loadStatsManager({ fb_stats: stored.fb_stats });
  const sm2 = getSM(ctx2);
  await sm2._load();

  assert.strictEqual(sm2.byPlatform.facebook.captured, 5);
  assert.strictEqual(sm2.byPlatform.facebook.rejected, 2);
  assert.strictEqual(sm2.bySink.telegram.sent_ok, 3);
  assert.strictEqual(sm2.bySink.telegram.failed, 1);
});

/* ------------------------------------------------------------------ */
/*  9. get() devuelve copias                                           */
/* ------------------------------------------------------------------ */

test("stats-platforms 9: get() devuelve copias", async () => {
  const { ctx, browser } = loadStatsManager();
  const sm = getSM(ctx);

  sm.byPlatform.facebook = { captured: 5, duplicate: 1, rejected: 0 };
  sm.bySink.telegram = { sent_ok: 3, failed: 1 };
  sm._loaded = true;

  const result = await sm.get();

  // Verificar estructura
  assert.ok(result.byPlatform);
  assert.ok(result.bySink);
  assert.strictEqual(result.byPlatform.facebook.captured, 5);
  assert.strictEqual(result.bySink.telegram.failed, 1);

  // Modificar la referencia devuelta no afecta al interno (shallow copy del top-level).
  // Nota: los objetos anidados comparten referencia (shallow copy),
  // pero el objeto returned por get es un nuevo objeto.
  const result3 = await sm.get();
  assert.notStrictEqual(result.byPlatform, result3.byPlatform);
  assert.notStrictEqual(result.bySink, result3.bySink);
});

/* ------------------------------------------------------------------ */
/*  10. incrementByPlatform con rejected                              */
/* ------------------------------------------------------------------ */

test("stats-platforms 10: incrementByPlatform rejected", async () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementByPlatform("x", "rejected");
  assert.strictEqual(sm.byPlatform.x.rejected, 1);
  assert.strictEqual(sm.byPlatform.x.captured, 0);
  assert.strictEqual(sm.byPlatform.x.duplicate, 0);
});

/* ------------------------------------------------------------------ */
/*  11. incrementBySink con failed                                    */
/* ------------------------------------------------------------------ */

test("stats-platforms 11: incrementBySink failed", async () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementBySink("api", "failed");
  assert.strictEqual(sm.bySink.api.failed, 1);
  assert.strictEqual(sm.bySink.api.sent_ok, 0);

  await sm.incrementBySink("api", "failed");
  assert.strictEqual(sm.bySink.api.failed, 2);
});

/* ------------------------------------------------------------------ */
/*  12. incrementByPlatform con counter invalid no lanza              */
/* ------------------------------------------------------------------ */

test("stats-platforms 12: counter invalid no lanza", async () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementByPlatform("fb", "invalid_counter");
  assert.strictEqual(Object.keys(sm.byPlatform).length, 0);
});

/* ------------------------------------------------------------------ */
/*  13. incrementBySink con counter invalid no lanza                  */
/* ------------------------------------------------------------------ */

test("stats-platforms 13: counter invalid no lanza", async () => {
  const { ctx } = loadStatsManager();
  const sm = getSM(ctx);

  await sm.incrementBySink("tg", "invalid_counter");
  assert.strictEqual(Object.keys(sm.bySink).length, 0);
});
