/**
 * navigation-manager-pauses.test.mjs — SPEC-031 T7 (CA-6)
 * =======================================================
 * Pausas automáticas y continuidad del gestor:
 *   - visibilidad (navigation:visibility), popup (puerto "navigation-ui"),
 *     pestaña cerrada y salida del sitio añaden/quitan SUS razones;
 *   - «user» no se quita sola (doble pausa no se pisa);
 *   - eventos con otro tabId/taskId se ignoran;
 *   - continuidad: page_load con expectNavigation → reconexión NAV_RUN
 *     resume:true; tope de 5 cargas → page_load_loop; carga manual → pausa
 *     sin auto-reanudación; left_site al cambiar de host.
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension, makeBrowserStub, plain } from "../helpers/load-extension.mjs";

const NOW_ISO = "2026-12-18T12:00:00.000Z";
const KEY = "sc_navigation_tasks";

function makeClock() {
  let t = 1_000_000;
  const timers = new Map();
  let seq = 0;
  return {
    nowMs: () => t,
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, at: t + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      t += ms;
      const due = [...timers.entries()].filter(([, x]) => x.at <= t).sort((a, b) => a[1].at - b[1].at);
      for (const [id, x] of due) { timers.delete(id); x.fn(); }
    },
    pending: () => timers.size,
  };
}

const tick = () => new Promise((r) => setImmediate(r));

/** Tabs con eventos registrables. */
function makeTabsStub(opts = {}) {
  const created = [];
  const sent = [];
  const removed = { fns: [] };
  const updated = { fns: [] };
  return {
    _created: created,
    _sent: sent,
    query: async () => (opts.activeTab ? [opts.activeTab] : []),
    create: async (props) => { created.push(props); return { id: 500 + created.length, ...props }; },
    update: async () => { throw new Error("tabs.update prohibido"); },
    sendMessage: async (tabId, msg) => {
      sent.push({ tabId, type: msg.type, msg });
      if (opts.sendMessageImpl) return opts.sendMessageImpl(tabId, msg);
      if (msg.type === "NAV_PING") return { ok: true, platform: "facebook" };
      return { ok: true };
    },
    onRemoved: { addListener: (f) => removed.fns.push(f), removeListener() {}, hasListener: () => false, _fns: removed.fns },
    onUpdated: { addListener: (f) => updated.fns.push(f), removeListener() {}, hasListener: () => false, _fns: updated.fns },
    _fireRemoved: (tabId) => removed.fns.forEach((f) => f(tabId)),
    _fireUpdated: (tabId, info) => updated.fns.forEach((f) => f(tabId, info)),
  };
}

function makeBrowser(initial, tabsOpts) {
  const browser = makeBrowserStub(initial);
  browser.tabs = makeTabsStub(tabsOpts);
  const ports = [];
  const connectFns = [];
  browser.runtime.onConnect = {
    addListener: (f) => connectFns.push(f),
    removeListener() {},
    hasListener: () => false,
  };
  const writes = [];
  const originalSet = browser.storage.local.set.bind(browser.storage.local);
  browser.storage.local.set = async (obj) => {
    writes.push(JSON.parse(JSON.stringify(obj)));
    await originalSet(obj);
  };
  return { browser, writes, _connect: (port) => connectFns.forEach((f) => f(port)) };
}

const baseTask = (overrides = {}) => ({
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
});

const rawStore = (tasks, activeTaskId = null) => ({
  schema: "social-crawler/navigation-tasks@1", version: 1, activeTaskId, tasks,
});

/** Gestor con tarea activa running en la pestaña 7 (estado listo para T7). */
async function bootedManager(initial = {}, tabsOpts = {}, timersOpts = null) {
  const mgr = loadManager();
  const clock = makeClock();
  const { browser, writes } = makeBrowser(initial, tabsOpts);
  await mgr.init({
    browser,
    nowMs: clock.nowMs,
    nowIso: () => NOW_ISO,
    timers: timersOpts || { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  });
  return { mgr, clock, browser, writes };
}

/** Prepara: crea tarea, arranca (pestaña casante 7) y marca expectNavigation. */
async function startedManager(opts = {}) {
  const { mgr, clock, browser, writes } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    { activeTab: { id: 7, url: "https://www.facebook.com/" } },
    opts.timersOpts,
  );
  await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  if (opts.expectNav !== false) {
    mgr.handleMessage({ type: "navigation:progress", expectNavigation: true, scrolls: 3, phase: "scroll" }, { tab: { id: 7 } });
  }
  return { mgr, clock, browser, writes };
}

function loadManager() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/navigation/task-model.js",
      "lib/config.js",
      "lib/navigation/navigation-manager.js",
    ],
  });
  return vm.runInContext("SC.navigation.manager", ctx);
}

/* ------------------------------------------------------------------ */
/* Visibilidad                                                         */
/* ------------------------------------------------------------------ */

test("T7 CA-6: ocultar añade visibility y pausa; volver la quita y reanuda", async () => {
  const { mgr, browser } = await startedManager();
  mgr.handleMessage({ type: "navigation:visibility", hidden: true }, { tab: { id: 7 } });
  let task = mgr.getStore().tasks[0];
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["visibility"]);
  assert.ok(browser.tabs._sent.some((m) => m.type === "NAV_PAUSE")); // motor suspendido también

  mgr.handleMessage({ type: "navigation:visibility", hidden: false }, { tab: { id: 7 } });
  task = mgr.getStore().tasks[0];
  assert.equal(task.state, "running");
  assert.deepEqual(plain(task.pauseReasons), []);
  const run = browser.tabs._sent.filter((m) => m.type === "NAV_RUN").pop();
  assert.ok(run, "NAV_RUN resume:true al reanudar");
  assert.equal(run.msg.resume, true);
});

test("T7 CA-6: «user» no se quita sola — visible no reanuda una pausa manual", async () => {
  const { mgr, browser } = await startedManager();
  await mgr.handleMessage({ type: "NAV_PAUSE", taskId: "t1" }); // manual
  mgr.handleMessage({ type: "navigation:visibility", hidden: false }, { tab: { id: 7 } });
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["user"]);
  assert.equal(browser.tabs._sent.filter((m) => m.type === "NAV_RUN").length, 1); // solo la del start
});

/* ------------------------------------------------------------------ */
/* Popup por puerto                                                    */
/* ------------------------------------------------------------------ */

test("T7 CA-6: cerrar el popup pausa; reabrirlo reanuda; con user sigue en pausa", async () => {
  const { mgr, browser } = await startedManager();
  // puertos simulados (el background registra onConnect en T8)
  let portDisc = null;
  const port1 = { name: "navigation-ui", onDisconnect: { addListener(f) { portDisc = f; } } };
  mgr._onUiPort(port1);
  assert.equal(mgr.getStore().tasks[0].state, "running"); // abrir el popup no pausa
  portDisc(); // cerrar el popup
  let task = mgr.getStore().tasks[0];
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["popup"]);

  // popup + user: reabrir no reanuda
  await mgr.handleMessage({ type: "NAV_PAUSE", taskId: "t1" }); // añade user
  assert.deepEqual(plain(mgr.getStore().tasks[0].pauseReasons), ["popup", "user"]);
  const port2 = { name: "navigation-ui", onDisconnect: { addListener() {} } };
  mgr._onUiPort(port2);
  task = mgr.getStore().tasks[0];
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["user"]);
});

test("T7 NAV_LIST_TASKS: uiPresent refleja los puertos abiertos", async () => {
  const { mgr } = await startedManager();
  assert.equal((await mgr.handleMessage({ type: "NAV_LIST_TASKS" })).uiPresent, false);
  const port = { name: "navigation-ui", onDisconnect: { addListener() {} } };
  mgr._onUiPort(port);
  assert.equal((await mgr.handleMessage({ type: "NAV_LIST_TASKS" })).uiPresent, true);
});

/* ------------------------------------------------------------------ */
/* Eventos del motor: validación de sender                             */
/* ------------------------------------------------------------------ */

test("T7 CA-6: eventos de otra pestaña o de otra tarea se IGNORAN", async () => {
  const { mgr } = await startedManager();
  mgr.handleMessage({ type: "navigation:progress", scrolls: 99 }, { tab: { id: 999 } });
  assert.equal(mgr.getStore().tasks[0].progress.scrolls, 3); // intacto
  mgr.handleMessage({ type: "navigation:progress", scrolls: 77, taskId: "otra" }, { tab: { id: 7 } });
  assert.equal(mgr.getStore().tasks[0].progress.scrolls, 3); // taskId ajeno
  mgr.handleMessage({ type: "navigation:progress", scrolls: 10, taskId: "t1" }, { tab: { id: 7 } });
  assert.equal(mgr.getStore().tasks[0].progress.scrolls, 10); // válido
});

/* ------------------------------------------------------------------ */
/* Pestaña cerrada y salida del sitio                                  */
/* ------------------------------------------------------------------ */

test("T7 CA-6: pestaña cerrada → tab_closed y descarta page_load/expectNavigation", async () => {
  const { mgr, browser } = await startedManager();
  // estaba en pausa page_load (recarga en curso)
  mgr.handleMessage({ type: "navigation:unloaded" }, { tab: { id: 7 } });
  assert.deepEqual(plain(mgr.getStore().tasks[0].pauseReasons), ["page_load"]);
  browser.tabs._fireRemoved(7);
  const task = mgr.getStore().tasks[0];
  assert.equal(mgr._tabId, null);
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["tab_closed"]); // page_load descartado
  assert.equal(mgr._expectNav, false);
});

test("T7 CA-6: la pestaña pasa a otro host → left_site; vuelve a casar → se quita", async () => {
  const { mgr, browser } = await startedManager();
  mgr.handleMessage({ type: "navigation:visibility", hidden: true }, { tab: { id: 7 } }); // pausa previa
  mgr.handleMessage({ type: "navigation:visibility", hidden: false }, { tab: { id: 7 } }); // reanuda
  browser.tabs._fireUpdated(7, { url: "https://x.com/home" });
  let task = mgr.getStore().tasks[0];
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["left_site"]);
  browser.tabs._fireUpdated(7, { url: "https://www.facebook.com/" });
  task = mgr.getStore().tasks[0];
  assert.equal(task.state, "running");
  assert.deepEqual(plain(task.pauseReasons), []);
});

/* ------------------------------------------------------------------ */
/* Continuidad tras una carga del sitio                                */
/* ------------------------------------------------------------------ */

test("T7 RF-9: page_load con expectNavigation → reconexión y NAV_RUN resume:true", async () => {
  const { mgr, browser, clock } = await startedManager();
  mgr.handleMessage({ type: "navigation:unloaded" }, { tab: { id: 7 } });
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["page_load"]);
  assert.equal(task.progress.pageLoads, 1);
  clock.advance(300); await tick(); await tick(); await tick(); // el ping de reconexión responde
  const run = browser.tabs._sent.filter((m) => m.type === "NAV_RUN").pop();
  assert.ok(run, "NAV_RUN tras reconectar");
  assert.equal(run.msg.resume, true);
  const t = mgr.getStore().tasks[0];
  assert.equal(t.state, "running");
  assert.deepEqual(plain(t.pauseReasons), []);
  assert.equal(mgr._expectNav, false); // consumido
});

test("T7 RF-9: más de 5 cargas → page_load_loop y task error", async () => {
  const { mgr, browser, clock } = await startedManager();
  for (let i = 0; i < 5; i++) {
    // el motor marca expectNavigation antes del último paso de CADA término
    mgr.handleMessage({ type: "navigation:progress", expectNavigation: true, phase: "scroll" }, { tab: { id: 7 } });
    mgr.handleMessage({ type: "navigation:unloaded" }, { tab: { id: 7 } });
    clock.advance(300); await tick(); await tick(); await tick(); // reconecta y reanuda
  }
  assert.equal(mgr.getStore().tasks[0].state, "running");
  mgr.handleMessage({ type: "navigation:progress", expectNavigation: true, phase: "scroll" }, { tab: { id: 7 } });
  mgr.handleMessage({ type: "navigation:unloaded" }, { tab: { id: 7 } }); // la 6ª
  clock.advance(300); await tick(); await tick(); await tick();
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "error");
  assert.equal(task.lastError.code, "page_load_loop");
  assert.equal(mgr._tabId, null);
});

test("T7: carga NO provocada por el plan (usuario navega a mano) NO se auto-reanuda", async () => {
  const { mgr, browser, clock } = await startedManager({ expectNav: false });
  mgr.handleMessage({ type: "navigation:unloaded" }, { tab: { id: 7 } });
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "paused");
  assert.deepEqual(plain(task.pauseReasons), ["page_load"]);
  assert.equal(task.progress.pageLoads, 0); // sin expectNav no cuenta carga del plan
  for (let i = 0; i < 6; i++) { clock.advance(1000); await tick(); await tick(); }
  assert.equal(browser.tabs._sent.filter((m) => m.type === "NAV_RUN").length, 1); // solo el start
});

/* ------------------------------------------------------------------ */
/* stalled / blocked / done desde el motor                             */
/* ------------------------------------------------------------------ */

test("T7: stalled no_container/exception → task error; wait_timeout → aviso sin parar", async () => {
  const { mgr } = await startedManager();
  mgr.handleMessage({ type: "navigation:stalled", reason: "wait_timeout" }, { tab: { id: 7 } });
  let task = mgr.getStore().tasks[0];
  assert.equal(task.state, "running");
  assert.equal(task.lastError.code, "wait_timeout");

  mgr.handleMessage({ type: "navigation:stalled", reason: "no_container" }, { tab: { id: 7 } });
  task = mgr.getStore().tasks[0];
  assert.equal(task.state, "error");
  assert.equal(task.lastError.code, "no_container");
  assert.equal(mgr.getStore().activeTaskId, null);
});

test("T7 RF-6: blocked desde el motor → task blocked (terminal, sin reintento)", async () => {
  const { mgr } = await startedManager();
  mgr.handleMessage({ type: "navigation:blocked", code: "checkpoint" }, { tab: { id: 7 } });
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "blocked");
  assert.equal(task.lastError.code, "checkpoint");
  assert.equal(mgr.getStore().activeTaskId, null);
  assert.equal(mgr._tabId, null);
});

test("T7: done desde el motor → task done con el motivo", async () => {
  const { mgr } = await startedManager();
  mgr.handleMessage({ type: "navigation:done", reason: "limit_scrolls" }, { tab: { id: 7 } });
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "done");
  assert.equal(task.progress.message, "limit_scrolls");
  assert.equal(mgr.getStore().activeTaskId, null);
});

test("T7: end_of_feed NO termina la tarea (el motor sigue con el siguiente término)", async () => {
  const { mgr } = await startedManager();
  mgr.handleMessage({ type: "navigation:stalled", reason: "end_of_feed" }, { tab: { id: 7 } });
  assert.equal(mgr.getStore().tasks[0].state, "running");
  assert.equal(mgr.getStore().activeTaskId, "t1");
});
