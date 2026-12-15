/**
 * dispatcher-sinks.test.mjs — _processItem con SC.sinks.dispatch (SPEC-004 T5).
 * =============================================================================
 *
 * Prueba la interacción del dispatcher con el registro de sinks:
 *   - item entregado a los sinks con la forma exacta especificada,
 *   - estadísticas según el resultado de `SC.sinks.dispatch`,
 *   - _notifyFailed solo cuando hay al menos un fallo real (no cuando todos
 *     están "off"),
 *   - validación intacta (rechazo → rejected/failed, sin sinks).
 *
 * Se carga el dispatcher + sus dependencias (StatsManager, config defaults,
 * pipeline hintsFor) y se registran dos sinks dobles (`local` y `api`).
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

/* ------------------------------------------------------------------ */
/*  Helpers de carga                                                    */
/* ------------------------------------------------------------------ */

/**
 * Carga el dispatcher con sus dependencias mínimas (sin background.js ni
 * sink-telegram.js).
 *
 * @param {object} [extraGlobals] globales extra a inyectar
 * @returns {{ctx, api, dispatcher}}
 */
function loadDispatcher(extraGlobals = {}) {
  const SCRIPTS = [
    "lib/core/namespace.js",
    "lib/core/registry.js",
    "lib/config.js",
    "lib/post-dispatcher.js",
    "lib/core/pipeline.js",
    "lib/sinks/sinks.js",
    "lib/stats.js",
  ];

  const { ctx, api } = loadExtension({ scripts: SCRIPTS, globals: extraGlobals });
  const dispatcher = vm.runInContext("PostDispatcher", ctx);
  return { ctx, api, dispatcher };
}

/**
 * Lee el StatsManager vivo del contexto vm.
 * @param {object} ctx contexto de loadExtension
 * @returns {object} StatsManager
 */
function getStatsManager(ctx) {
  return vm.runInContext("StatsManager", ctx);
}

/** Apaga timers y vacía la cola (sin tocar storage). */
function resetDispatcher(dispatcher) {
  if (dispatcher._settleTimer) {
    clearTimeout(dispatcher._settleTimer);
    dispatcher._settleTimer = null;
  }
  if (dispatcher._persistSeenTimer) {
    clearTimeout(dispatcher._persistSeenTimer);
    dispatcher._persistSeenTimer = null;
  }
  dispatcher._queue.length = 0;
  dispatcher._seen.clear();
}

/**
 * Config mínima con los sinks indicados habilitados.
 * @param {string[]} enabledIds
 * @returns {object}
 */
function cfg(enabledIds) {
  const delivery = {};
  for (const id of enabledIds) delivery[id] = { enabled: true };
  return {
    configVersion: 3,
    delivery,
    session: { maxRetries: 1, retryBackoffSeconds: 0, settleMs: 10 },
  };
}

/**
 * Sink doble con `accept` espía.
 * @param {string} id
 * @param {(n, item) => object} respond
 * @returns {object}
 */
function doubleSink(id, respond) {
  const sink = {
    id,
    calls: [],
    accept(item) {
      sink.calls.push(item);
      return respond(sink.calls.length, item);
    },
  };
  return sink;
}

/* ------------------------------------------------------------------ */
/*  T1 — Dos sinks OK → sent_ok +1                                     */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T1: dos sinks OK → sent_ok +1", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: true }));
  const api = doubleSink("api", () => ({ ok: true }));
  sinks.register(local);
  sinks.register(api);

  await dispatcher.init(cfg(["local", "api"]));
  dispatcher.enqueue(
    {
      id: "1", platform: "facebook", text: "hola",
      author: { id: "100", name: "Autor", url: "https://www.facebook.com/autora" },
      permalink_url: "https://www.facebook.com/posts/1",
    },
    "https://www.facebook.com/posts/1"
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager._stats.captured, 1, "captured sube 1");
  assert.equal(StatsManager._stats.sent_ok, 1, "sent_ok sube 1");
  assert.equal(local.calls.length, 1);
  assert.equal(api.calls.length, 1);
});

/* ------------------------------------------------------------------ */
/*  T2 — Un sink fail + otro OK → sent_ok +1                            */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T2: un sink fail + otro OK → sent_ok +1", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: false, retriable: false }));
  const api = doubleSink("api", () => ({ ok: true }));
  sinks.register(local);
  sinks.register(api);

  await dispatcher.init(cfg(["local", "api"]));
  dispatcher.enqueue(
    {
      id: "2", platform: "facebook", text: "hola",
      author: { id: "101", name: "Autor2", url: "https://www.facebook.com/autor2" },
      permalink_url: "https://www.facebook.com/posts/2",
    },
    "https://www.facebook.com/posts/2"
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager._stats.sent_ok, 1, "sent_ok sube 1 (al menos un sink ok)");
  assert.equal(local.calls.length, 1);
  assert.equal(api.calls.length, 1);
});

/* ------------------------------------------------------------------ */
/*  T3 — Todos fallan → failed +1, addError, addFailedUrl, _notifyFailed */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T3: todos fallan → failed +1 y errores por sink", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: false, retriable: false }));
  const api = doubleSink("api", () => ({ ok: false, retriable: false }));
  sinks.register(local);
  sinks.register(api);

  await dispatcher.init(cfg(["local", "api"]));

  const postUrl = "https://www.facebook.com/posts/3";
  dispatcher.enqueue(
    {
      id: "3", platform: "facebook", text: "hola",
      author: { id: "103", name: "Autor3", url: "https://www.facebook.com/autor3" },
      permalink_url: postUrl,
    },
    postUrl
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager._stats.captured, 1);
  assert.equal(StatsManager._stats.failed, 1, "failed sube 1");

  const errors = await StatsManager.getErrors();
  const errorStages = errors.map((e) => e.stage);
  assert.ok(errorStages.includes("send"), "addError('send', …) para fallo de entrega");
  const details = errors.map((e) => e.detail).join(" ");
  assert.match(details, /local/, "el sink que falló va en el detalle");
  assert.match(details, /api/, "el sink que falló va en el detalle");
});

/* ------------------------------------------------------------------ */
/*  T4 — Ningún sink habilitado → failed +1, addError "Ningun destino", */
/*       _notifyFailed NO llamado                                        */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T4: ningun sink habilitado → failed +1 y addError", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: true }));
  const api = doubleSink("api", () => ({ ok: true }));
  sinks.register(local);
  sinks.register(api);

  // Sin ningun sink habilitado.
  await dispatcher.init(cfg([]));

  const postUrl = "https://www.facebook.com/posts/4";
  dispatcher.enqueue(
    {
      id: "4", platform: "facebook", text: "hola",
      author: { id: "104", name: "Autor4", url: "https://www.facebook.com/autor4" },
      permalink_url: postUrl,
    },
    postUrl
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager._stats.captured, 1);
  assert.equal(StatsManager._stats.failed, 1, "failed sube 1");

  const errors = await StatsManager.getErrors();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].stage, "delivery");
  assert.ok(
    String(errors[0].detail).includes("Ningun destino habilitado"),
    `detalle: "${errors[0].detail}"`
  );

  // _notifyFailed NO se llama: no hay fallo real, solo "off".
  assert.equal(local.calls.length, 0);
  assert.equal(api.calls.length, 0);
});

/* ------------------------------------------------------------------ */
/*  T5 — Item tiene forma exacta: platform, post, native, legacy, url,   */
/*       delivery                                                        */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T5: el item entregado a los sinks tiene la forma exacta", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;

  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(local);

  const canonical = {
    schema: "social-crawler/post@2",
    platform: "facebook",
    id: "5",
  };
  const native = {
    id: "5", text: "hola",
    author: { id: "105", name: "Autor5", url: "https://www.facebook.com/autor5" },
    permalink_url: "https://www.facebook.com/posts/5",
  };
  const postUrl = "https://www.facebook.com/posts/5";
  const delivery = { platform: "facebook", filePrefix: "fb", linkOnly: null };

  await dispatcher.init(cfg(["local"]));
  dispatcher.enqueue(native, postUrl, canonical, delivery);
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(local.calls.length, 1);
  const item = local.calls[0];

  assert.equal(item.platform, "facebook");
  assert.strictEqual(item.post, canonical);
  assert.strictEqual(item.native, native);
  assert.strictEqual(item.legacy, native);
  assert.equal(item.url, postUrl);
  assert.strictEqual(item.delivery, delivery);
});

/* ------------------------------------------------------------------ */
/*  T6a — _deliveryFor: sin delivery, hintsFor localiza adapter por     */
/*       hostname y devuelve {platform, filePrefix, linkOnly}           */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T6a: _deliveryFor sin delivery → hintsFor localiza adapter", async () => {
  const { ctx, dispatcher } = loadDispatcher();

  // Registrar un adaptador ficticio para test.test.
  ctx.SC.registry.register({
    id: "ficticio",
    label: "Red Ficticia",
    hosts: ["ficticio.test"],
    filePrefix: "fi",
    parse() { return { fragments: [] }; },
    extract() { return { natives: [], comments: [] }; },
    normalize() { return null; },
    validate() { return { valid: true, reason: "" }; },
    dedupKey() { return "ficticio"; },
  });

  const delivery = dispatcher._deliveryFor(
    { permalink_url: "https://ficticio.test/p/6" },
    "https://ficticio.test/p/6",
    null
  );

  assert.ok(delivery, "_deliveryFor no debe devolver null cuando hay adaptador");
  assert.equal(delivery.platform, "ficticio");
  assert.equal(delivery.filePrefix, "fi");
  assert.ok(typeof delivery.linkOnly === "undefined" || delivery.linkOnly === null);
});

/* ------------------------------------------------------------------ */
/*  T6b — _deliveryFor: con delivery explícito → lo devuelve tal cual   */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T6b: _deliveryFor con delivery → lo devuelve tal cual", async () => {
  const { dispatcher } = loadDispatcher();

  const explicit = { platform: "custom", filePrefix: "cu", linkOnly: "https://custom.test/link" };
  const result = dispatcher._deliveryFor({}, "", explicit);

  assert.strictEqual(result, explicit);
});

/* ------------------------------------------------------------------ */
/*  T6c — enqueue sin delivery (2 argumentos) → cola conserva hintsFor  */
/*       y el item de cola tiene delivery relleno                        */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T6c: enqueue sin delivery → _deliveryFor rellena en la cola", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;

  // Registrar adaptador para que hintsFor lo localice por host.
  ctx.SC.registry.register({
    id: "ficticio",
    label: "Ficticio",
    hosts: ["ficticio.test"],
    filePrefix: "fi",
    parse() { return { fragments: [] }; },
    extract() { return { natives: [], comments: [] }; },
    normalize() { return null; },
    validate() { return { valid: true, reason: "" }; },
    dedupKey() { return "ficticio"; },
  });

  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(local);

  const native = { id: "6", permalink_url: "https://ficticio.test/p/6" };

  await dispatcher.init(cfg(["local"]));
  // enqueue con SOLO dos argumentos (retrocompatible).
  dispatcher.enqueue(native, "https://ficticio.test/p/6");

  // Verificar que el item de la cola tiene delivery relleno.
  assert.equal(dispatcher.queueLength(), 1);
  const queueItem = dispatcher._queue[0];
  assert.ok(queueItem.delivery, "el item de la cola debe tener delivery no null");
  assert.equal(queueItem.delivery.platform, "ficticio");
  assert.equal(queueItem.delivery.filePrefix, "fi");
});

/* ------------------------------------------------------------------ */
/*  T7 — Sin SC.sinks → no lanza, failed +1                             */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T7: sin SC.sinks → no lanza, failed +1", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const StatsManager = getStatsManager(ctx);

  // Eliminar SC.sinks del contexto para simular que no existe.
  delete ctx.SC.sinks;

  const postUrl = "https://www.facebook.com/posts/7";
  await dispatcher.init(cfg([]));
  dispatcher.enqueue(
    {
      id: "7", platform: "facebook", text: "hola",
      author: { id: "107", name: "Autor7", url: "https://www.facebook.com/autor7" },
      permalink_url: postUrl,
    },
    postUrl
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  // El procesado ya terminó (await setTimeout arriba).
  assert.equal(StatsManager._stats.failed, 1, "failed sube 1 cuando no hay SC.sinks");
});

/* ------------------------------------------------------------------ */
/*  T8 — Validación intacta: post inválido → rejected/failed, no llega  */
/*       a los sinks                                                     */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T8: validación intacta (post inválido → rejected +1)", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(local);

  await dispatcher.init(cfg(["local"]));

  // Post sin ID válido → validatePost lo rechaza (dominio facebook.com sí permitido).
  dispatcher.enqueue(
    { text: "sin id", permalink_url: "https://www.facebook.com/posts/8" },
    "https://www.facebook.com/posts/8"
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager._stats.rejected, 1, "rejected sube 1");
  assert.equal(StatsManager._stats.failed, 1, "failed sube 1 por validación fallida");
  assert.equal(StatsManager._stats.captured, 0, "captured no sube (no pasa validación)");
  assert.equal(local.calls.length, 0, "los sinks no se llaman para post inválido");
});

/* ------------------------------------------------------------------ */
/*  T9 — Post válido capture_failed IG → pasa validación y llega a      */
/*       los sinks                                                       */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T9: post válido (captura fallida) → llega a sinks", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(local);

  await dispatcher.init(cfg(["local"]));

  const postUrl = "https://www.instagram.com/p/CXX/";
  const native = {
    platform: "instagram",
    id: "99",
    capture_failed: true,
    permalink_url: postUrl,
  };
  dispatcher.enqueue(native, postUrl);
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager._stats.captured, 1, "captura pasa validación capture_failed");
  assert.equal(StatsManager._stats.sent_ok, 1);
  assert.equal(local.calls.length, 1);
  // La plataforma viene de hintsFor; sin adaptador IG registrado es null, pero
  // el nativo viaja intacto en el item.
  assert.equal(local.calls[0].native.platform, "instagram");
  assert.equal(local.calls[0].native.capture_failed, true);
});

/* ------------------------------------------------------------------ */
/*  T10 — Validación de dominio ajeno → rejected                        */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T10: dominio ajeno → rejected, no llega a sinks", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(local);

  await dispatcher.init(cfg(["local"]));

  const postUrl = "https://evil-site.com/x";
  dispatcher.enqueue(
    { id: "10", text: "hola", permalink_url: postUrl },
    postUrl
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager._stats.rejected, 1);
  assert.equal(local.calls.length, 0);
});

/* ------------------------------------------------------------------ */
/*  Limpieza                                                           */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks: cleanup (resetDispatcher limpia cola)", () => {
  const { dispatcher } = loadDispatcher();
  dispatcher.enqueue({ id: "x" }, "https://x/x");
  dispatcher.enqueue({ id: "y" }, "https://y/y");
  assert.equal(dispatcher.queueLength(), 2);

  resetDispatcher(dispatcher);
  assert.equal(dispatcher.queueLength(), 0);
  assert.equal(dispatcher._seen.size, 0);
});

/* ------------------------------------------------------------------ */
/*  T11 — Post válido con dos sinks OK → byPlatform.captured +1 y      */
/*       bySink[telegram].sent_ok +1                                    */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T11: post válido con dos sinks OK → byPlatform.captured +1 y bySink.sent_ok +1", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: true }));
  const api = doubleSink("api", () => ({ ok: true }));
  sinks.register(local);
  sinks.register(api);

  await dispatcher.init(cfg(["local", "api"]));
  dispatcher.enqueue(
    {
      id: "11", platform: "facebook", text: "hola",
      author: { id: "111", name: "Autor11", url: "https://www.facebook.com/autor11" },
      permalink_url: "https://www.facebook.com/posts/11",
    },
    "https://www.facebook.com/posts/11",
    null,  // canonical
    { platform: "facebook", filePrefix: "fb" }  // delivery explícito
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager.byPlatform.facebook.captured, 1, "byPlatform[facebook].captured === 1");
  assert.equal(StatsManager.bySink.local.sent_ok, 1, "bySink[local].sent_ok === 1");
  assert.equal(StatsManager.bySink.api.sent_ok, 1, "bySink[api].sent_ok === 1");
});

/* ------------------------------------------------------------------ */
/*  T12 — Post inválido (rechazado) → byPlatform[platform].rejected =1  */
/* ------------------------------------------------------------------ */

test("dispatcher-sinks T12: post inválido → byPlatform[platform].rejected = 1", async () => {
  const { ctx, dispatcher } = loadDispatcher();
  const sinks = ctx.SC.sinks;
  const StatsManager = getStatsManager(ctx);

  const local = doubleSink("local", () => ({ ok: true }));
  sinks.register(local);

  await dispatcher.init(cfg(["local"]));

  // Post sin ID válido → validatePost lo rechaza.
  // Se pasa delivery explícito para que delivery.platform esté disponible.
  dispatcher.enqueue(
    { text: "sin id", permalink_url: "https://www.facebook.com/posts/12" },
    "https://www.facebook.com/posts/12",
    null,  // canonical
    { platform: "facebook", filePrefix: "fb" }  // delivery explícito
  );
  dispatcher._settleTimer = null;
  dispatcher._scheduleSettle();
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(StatsManager.byPlatform.facebook.rejected, 1, "byPlatform[facebook].rejected === 1");
  assert.equal(local.calls.length, 0, "los sinks no se llaman para post inválido");
});
