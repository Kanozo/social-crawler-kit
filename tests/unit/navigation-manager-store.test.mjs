/**
 * navigation-manager-store.test.mjs — SPEC-031 T2
 * ===============================================
 * Capa de store del gestor (`lib/navigation/navigation-manager.js`):
 *   - init carga `sc_navigation_tasks`, normaliza con el modelo puro y
 *     reescribe ya si la normalización migró algo (running → paused con
 *     `background_restart`; nunca autoarranca tras reiniciar el background).
 *   - guardado con throttle (≤ 1 vez/s) para el progreso; `saveNow()` para
 *     cambios de estado; `dispose()` cancela el timer pendiente.
 *
 * Reloj y timers falsos inyectados; `browser.storage.local` doble.
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension, makeBrowserStub, plain } from "../helpers/load-extension.mjs";

const NOW_ISO = "2026-12-18T12:00:00.000Z";

/** Reloj manual: nowMs controlable y timers deterministas. */
function makeClock() {
  let t = 1_000_000;
  const timers = new Map();
  let seq = 0;
  return {
    nowMs: () => t,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { fn, at: t + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      t += ms;
      const due = [...timers.entries()]
        .filter(([, x]) => x.at <= t)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [id, x] of due) {
        timers.delete(id);
        x.fn();
      }
    },
    pending: () => timers.size,
  };
}

const tick = () => new Promise((r) => setImmediate(r));

function loadManager() {
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/navigation/task-model.js", "lib/navigation/navigation-manager.js"],
  });
  return vm.runInContext("SC.navigation.manager", ctx);
}

/** Stub de storage con registro de escrituras. */
function storageRecorder(initial = {}) {
  const browser = makeBrowserStub(initial);
  const writes = [];
  const originalSet = browser.storage.local.set.bind(browser.storage.local);
  browser.storage.local.set = async (obj) => {
    writes.push(JSON.parse(JSON.stringify(obj)));
    await originalSet(obj);
  };
  return { browser, writes };
}

const KEY = "sc_navigation_tasks";

function rawStore(tasks, activeTaskId = null) {
  return {
    schema: "social-crawler/navigation-tasks@1",
    version: 1,
    activeTaskId,
    tasks,
  };
}

function baseTask(overrides = {}) {
  return {
    id: "nav-1",
    platform: "facebook",
    kind: "home",
    terms: [],
    destinationId: null,
    state: "pending",
    pauseReasons: [],
    progress: { termIndex: 0, phase: "plan", planStep: 0, actions: 0, scrolls: 0, itemsSeen: 0, elapsedMs: 0, pageLoads: 0, message: "En espera" },
    limits: { minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 80 },
    lastError: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* init: carga y migración                                             */
/* ------------------------------------------------------------------ */

test("T2 init: sin store previo → store vacío y sin escrituras", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  const res = await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  assert.equal(res.migrated, false);
  assert.equal(res.store.tasks.length, 0);
  assert.equal(res.store.activeTaskId, null);
  assert.equal(writes.length, 0);
  assert.deepEqual(plain(res.discarded), []);
});

test("T2 init: store válido se carga tal cual, sin reescritura", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const task = baseTask({ id: "t1" });
  const { browser, writes } = storageRecorder({ [KEY]: rawStore([task]) });
  const res = await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  assert.equal(res.migrated, false);
  assert.equal(res.store.tasks.length, 1);
  assert.equal(res.store.tasks[0].id, "t1");
  assert.equal(writes.length, 0);
});

test("T2 init: running guardado → paused/background_restart y reescritura inmediata (no autoarranca)", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const task = baseTask({ id: "t1", state: "running" });
  const { browser, writes } = storageRecorder({ [KEY]: rawStore([task], "t1") });
  const res = await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  assert.equal(res.migrated, true);
  assert.equal(res.store.tasks[0].state, "paused");
  assert.deepEqual(plain(res.store.tasks[0].pauseReasons), ["background_restart"]);
  assert.equal(res.store.activeTaskId, "t1");
  // la migración se persistió de inmediato (cambio de estado, sin throttle)
  assert.equal(writes.length, 1);
  assert.equal(writes[0][KEY].tasks[0].state, "paused");
});

test("T2 init: tareas inválidas se descartan con motivo y la migración se persiste", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder({
    [KEY]: rawStore([baseTask({ id: "ok" }), { id: "mala", platform: "tiktok", kind: "home" }]),
  });
  const res = await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  assert.equal(res.store.tasks.length, 1);
  assert.deepEqual(plain(res.discarded), [{ id: "mala", reason: "invalid_platform" }]);
  assert.equal(res.migrated, true);
  assert.equal(writes.length, 1);
});

test("T2 init: esquema desconocido → store vacío (migración explícita pendiente, Art. VII)", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder({ [KEY]: { schema: "otro", version: 9, tasks: [1, 2] } });
  const res = await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  assert.equal(res.store.tasks.length, 0);
  assert.equal(res.migrated, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0][KEY].schema, "social-crawler/navigation-tasks@1");
});

test("T2 init: la migración es idempotente (segunda carga no reescribe)", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  // store "legacy" sin destinationId: la primera carga lo normaliza y escribe
  const legacy = rawStore([{ id: "t1", platform: "facebook", kind: "home", terms: [], state: "pending", pauseReasons: [], progress: {}, limits: {}, lastError: null, createdAt: NOW_ISO, updatedAt: NOW_ISO }]);
  const { browser, writes } = storageRecorder({ [KEY]: legacy });
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  assert.equal(writes.length, 1); // normalización inicial (añade destinationId, progreso, límites)

  // segunda carga sobre lo ya normalizado: nada que migrar
  const mgr2 = loadManager();
  const { browser: b2, writes: w2 } = storageRecorder({ [KEY]: rawStore([baseTask({ id: "t1" })]) });
  const res2 = await mgr2.init({ browser: b2, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  assert.equal(res2.migrated, false);
  assert.equal(w2.length, 0);
});

test("T2 init: sin browser.storage lanza error claro (fallo de configuración, no de datos)", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  await assert.rejects(() => mgr.init({ browser: {}, nowMs: clock.nowMs, timers: clock }), /storage/);
});

/* ------------------------------------------------------------------ */
/* Throttle y escrituras                                               */
/* ------------------------------------------------------------------ */

test("T2 throttle: dos markDirty en <1 s → una sola escritura al vencer el throttle", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });

  mgr.setStore(rawStore([baseTask({ id: "a" })])); // programación 1
  mgr.setStore(rawStore([baseTask({ id: "b" })])); // programación 2 (mismo timer)
  assert.equal(clock.pending(), 1);
  assert.equal(writes.length, 0); // aún no escribe (primera escritura aplazada)

  clock.advance(1000);
  await tick(); // el timer dispara saveNow (async)
  assert.equal(writes.length, 1);
  assert.equal(writes[0][KEY].tasks[0].id, "b"); // escribe el ÚLTIMO estado
  assert.equal(clock.pending(), 0);
});

test("T2 throttle: escrituras espaciadas ≥1 s salen sin espera (progreso fluido)", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });

  mgr.setStore(rawStore([baseTask({ id: "p1" })]));
  clock.advance(1000);
  await tick();
  assert.equal(writes.length, 1);

  // ≥1 s desde la última escritura: el siguiente markDirty espera 0 ms
  clock.advance(1000);
  mgr.setStore(rawStore([baseTask({ id: "p2" })]));
  assert.equal(clock.pending(), 1);
  clock.advance(0);
  await tick();
  assert.equal(writes.length, 2);
  assert.equal(writes[1][KEY].tasks[0].id, "p2");
});

test("T2 saveNow: escribe ya, cancela el timer pendiente y respeta el último estado", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });

  mgr.setStore(rawStore([baseTask({ id: "x", state: "paused" })]));
  assert.equal(clock.pending(), 1);
  await mgr.saveNow();
  assert.equal(writes.length, 1);
  assert.equal(writes[0][KEY].tasks[0].state, "paused");
  assert.equal(clock.pending(), 0); // timer cancelado

  clock.advance(5000);
  await tick();
  assert.equal(writes.length, 1); // nada pendiente tras saveNow
});

test("T2 saveNow sin cambios: no escribe nada", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  await mgr.saveNow();
  assert.equal(writes.length, 0);
});

test("T2 dispose: cancela el timer sin escribir", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });

  mgr.setStore(rawStore([baseTask({ id: "y" })]));
  mgr.dispose();
  assert.equal(clock.pending(), 0);
  clock.advance(5000);
  await tick();
  assert.equal(writes.length, 0);
});

test("T2 storage falla: no lanza (Art. V) y reintenta en el próximo guardado", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  let fails = 2;
  browser.storage.local.set = async () => {
    if (fails > 0) {
      fails -= 1;
      throw new Error("storage caído");
    }
    writes.push({ ok: true });
  };
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });

  mgr.setStore(rawStore([baseTask({ id: "z" })]));
  clock.advance(1000);
  await tick();
  assert.equal(writes.length, 0); // falló 1, sigue dirty

  mgr.setStore(rawStore([baseTask({ id: "z2" })]));
  clock.advance(1000);
  await tick();
  assert.equal(writes.length, 0); // falló 2, sigue dirty

  mgr.setStore(rawStore([baseTask({ id: "z3" })]));
  clock.advance(1000);
  await tick();
  assert.equal(writes.length, 1); // reintento triunfa
});

/* ------------------------------------------------------------------ */
/* Contrato                                                            */
/* ------------------------------------------------------------------ */

test("T2 getStore devuelve copia profunda (mutar no toca el estado interno)", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser } = storageRecorder();
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  mgr.setStore(rawStore([baseTask({ id: "copia" })]));

  const copy = mgr.getStore();
  copy.tasks[0].state = "running";
  copy.tasks.push(baseTask({ id: "inyectada" }));
  assert.equal(mgr.getStore().tasks.length, 1);
  assert.equal(mgr.getStore().tasks[0].state, "pending");
});

test("T2 la clave escrita es sc_navigation_tasks y no contiene campos de credenciales", async () => {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = storageRecorder();
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  mgr.setStore(rawStore([baseTask({ id: "k", kind: "search", terms: ["gatos"] })]));
  clock.advance(1000);
  await tick();

  assert.equal(writes.length, 1);
  const keys = Object.keys(writes[0]);
  assert.deepEqual(keys, [KEY]);
  const text = JSON.stringify(writes[0]);
  for (const forbidden of ["token", "cookie", "password", "secret", "authorization"]) {
    assert.ok(!text.toLowerCase().includes(forbidden), `campo prohibido: ${forbidden}`);
  }
});
