/**
 * navigation-manager-messages.test.mjs — SPEC-031 T3 (CA-2/CA-5)
 * ==============================================================
 * Mensajes NAV_* y política de pestaña del gestor:
 *   - CA-2: una sola tarea activa; un segundo NAV_START se rechaza sin
 *     tocar la primera; pause/resume/stop con razones correctas.
 *   - CA-5: reutiliza la pestaña activa si casa; si no, crea una nueva en
 *     la entryUrl (o en el destino configurado); nunca tabs.update.
 *   - Vigilante de límites, ping al content (≤ 5 s) y NAV_SET_DEFAULTS.
 *
 * `browser.tabs` doble con registro de llamadas; timers falsos.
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
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { fn, at: t + ms });
      return id;
    },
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

/** Stub de tabs con registro; sendMessage configurable; update prohibido. */
function makeTabsStub(opts = {}) {
  const created = [];
  const sent = [];
  return {
    _created: created,
    _sent: sent,
    query: async () => (opts.activeTab ? [opts.activeTab] : []),
    create: async (props) => {
      created.push(props);
      return { id: 500 + created.length, ...props };
    },
    update: async () => { throw new Error("tabs.update prohibido (SPEC-031 §4.7)"); },
    sendMessage: async (tabId, msg) => {
      sent.push({ tabId, type: msg.type, msg });
      if (opts.sendMessageImpl) return opts.sendMessageImpl(tabId, msg);
      if (msg.type === "NAV_PING") return { ok: true, platform: "facebook" };
      return { ok: true };
    },
    onRemoved: { addListener() {}, removeListener() {}, hasListener: () => false },
    onUpdated: { addListener() {}, removeListener() {}, hasListener: () => false },
  };
}

function makeBrowser(initial, tabsOpts) {
  const browser = makeBrowserStub(initial);
  browser.tabs = makeTabsStub(tabsOpts);
  const writes = [];
  const originalSet = browser.storage.local.set.bind(browser.storage.local);
  browser.storage.local.set = async (obj) => {
    writes.push(JSON.parse(JSON.stringify(obj)));
    await originalSet(obj);
  };
  return { browser, writes };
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
  schema: "social-crawler/navigation-tasks@1",
  version: 1,
  activeTaskId,
  tasks,
});

/* ------------------------------------------------------------------ */
/* NAV_LIST_TASKS                                                      */
/* ------------------------------------------------------------------ */

test("T3 NAV_LIST_TASKS: tareas, defaults (de config o defaults), bounds y platforms", async () => {
  const { mgr } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "a" })]) },
    {},
  );
  const res = await mgr.handleMessage({ type: "NAV_LIST_TASKS" });
  assert.equal(res.tasks.length, 1);
  assert.deepEqual(plain(res.platforms), [
    { id: "facebook", label: "Facebook", entryUrl: "https://www.facebook.com/" },
  ]);
  assert.deepEqual(plain(res.defaults), {
    minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 80, stallMs: 8000,
  });
  assert.deepEqual(plain(res.bounds.maxScrolls), [1, 80]);
  assert.equal(res.uiPresent, false);
});

test("T3 NAV_LIST_TASKS: defaults leídos de sc_config.navigation si existen", async () => {
  const { mgr } = await bootedManager({
    sc_config: { configVersion: 3, navigation: { minDelayMs: 2000, maxScrolls: 40, stallMs: 9000 } },
  });
  const res = await mgr.handleMessage({ type: "NAV_LIST_TASKS" });
  assert.equal(res.defaults.minDelayMs, 2000);
  assert.equal(res.defaults.maxScrolls, 40);
  assert.equal(res.defaults.stallMs, 9000);
  assert.equal(res.defaults.maxDurationMs, 600000); // ausente → default
});

/* ------------------------------------------------------------------ */
/* NAV_CREATE_TASK                                                     */
/* ------------------------------------------------------------------ */

test("T3 NAV_CREATE_TASK: crea pending, persiste ya y recorta límites", async () => {
  const { mgr, writes } = await bootedManager();
  const res = await mgr.handleMessage({
    type: "NAV_CREATE_TASK", platform: "facebook", kind: "group",
    terms: ["Mi grupo"], limits: { maxScrolls: 9999 },
  });
  assert.equal(res.ok, true);
  assert.equal(res.task.state, "pending");
  assert.equal(res.task.limits.maxScrolls, 80);
  assert.ok(writes.some((w) => w[KEY].tasks.some((t) => t.id === res.task.id)));
});

test("T3 NAV_CREATE_TASK: datos inválidos → invalid_task sin tocar el store", async () => {
  const { mgr, writes } = await bootedManager();
  const res = await mgr.handleMessage({ type: "NAV_CREATE_TASK", platform: "tiktok", kind: "home" });
  assert.deepEqual(plain(res), { ok: false, error: "invalid_task" });
  assert.equal(writes.length, 0);
});

/* ------------------------------------------------------------------ */
/* NAV_START + política de pestaña (CA-5)                              */
/* ------------------------------------------------------------------ */

test("T3 NAV_START: sin pestaña casante crea una nueva en la entryUrl y envía NAV_RUN", async () => {
  const { mgr, browser, clock } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    { activeTab: { id: 9, url: "https://x.com/home" } },
  );
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  assert.deepEqual(plain(res), { ok: true, state: "running" });
  assert.equal(browser.tabs._created.length, 1);
  assert.equal(browser.tabs._created[0].url, "https://www.facebook.com/");
  const run = browser.tabs._sent.find((m) => m.type === "NAV_RUN");
  assert.ok(run, "NAV_RUN enviado");
  assert.equal(run.tabId, 501);
  assert.equal(run.msg.adapterId, "facebook");
  assert.equal(run.msg.resume, false);
  assert.equal(run.msg.task.id, "t1");
  assert.equal(mgr._tabId, 501);
  assert.equal(clock.pending(), 1); // vigilante armado
});

test("T3 NAV_START: reutiliza la pestaña activa si su URL casa (sin create)", async () => {
  const { mgr, browser } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    { activeTab: { id: 7, url: "https://www.facebook.com/" } },
  );
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  assert.equal(res.ok, true);
  assert.equal(browser.tabs._created.length, 0);
  assert.equal(mgr._tabId, 7);
});

test("T3 NAV_START: URL no legible se trata como «no casa» y abre pestaña nueva", async () => {
  const { mgr, browser } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    { activeTab: { id: 7, url: undefined } },
  );
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  assert.equal(res.ok, true);
  assert.equal(browser.tabs._created.length, 1);
});

test("T3 NAV_START: subdominio de facebook.com casa; otro dominio parecido no", async () => {
  const { mgr, browser } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    { activeTab: { id: 7, url: "https://m.facebook.com/home" } },
  );
  assert.equal((await mgr.handleMessage({ type: "NAV_START", taskId: "t1" })).ok, true);
  assert.equal(browser.tabs._created.length, 0); // m.facebook.com reutilizado

  const evil = mgr._matchesPlatform("https://evilfacebook.com/", "facebook");
  assert.equal(evil, false);
  assert.equal(mgr._matchesPlatform("http://www.facebook.com/", "facebook"), false); // solo https
});

test("T3 CA-2: un segundo NAV_START se rechaza con task_active y sin tocar la primera", async () => {
  const { mgr, browser } = await bootedManager(
    {
      [KEY]: rawStore([
        baseTask({ id: "activa", state: "paused", pauseReasons: ["user"] }),
        baseTask({ id: "segunda" }),
      ], "activa"),
    },
    {},
  );
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: "segunda" });
  assert.deepEqual(plain(res), { ok: false, error: "task_active" });
  const activa = mgr.getStore().tasks.find((t) => t.id === "activa");
  assert.equal(activa.state, "paused"); // intacta
  assert.deepEqual(plain(activa.pauseReasons), ["user"]);
  assert.equal(browser.tabs._created.length, 0);
});

test("T3 NAV_START: ping sin respuesta en 5 s → content_unavailable y task en error", async () => {
  const { mgr } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    { sendMessageImpl: async () => { throw new Error("no receiver"); } },
    // timers inmediatos: los 20 reintentos del ping (5 s) corren al instante
    { setTimeout: (fn) => { fn(); return 0; }, clearTimeout: () => {} },
  );
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  assert.deepEqual(plain(res), { ok: false, error: "content_unavailable" });
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "error");
  assert.equal(task.lastError.code, "content_unavailable");
  assert.equal(mgr._tabId, null);
});

test("T3 NAV_START destination: destino desconocido → destination_missing (la tarea no se borra)", async () => {
  const { mgr } = await bootedManager({
    [KEY]: rawStore([baseTask({ id: "d1", kind: "destination", destinationId: "no-existe" })]),
  });
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: "d1" });
  assert.deepEqual(plain(res), { ok: false, error: "destination_missing" });
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "error");
  assert.equal(task.lastError.code, "destination_missing");
  assert.ok(mgr.getStore().tasks.length === 1); // no se borra
});

test("T3 NAV_START destination: abre la URL configurada (excepción ADR-010 §1b)", async () => {
  const { mgr, browser } = await bootedManager({
    [KEY]: rawStore([baseTask({ id: "d1", kind: "destination", destinationId: "dst-1" })]),
    sc_config: {
      configVersion: 3,
      navigation: { destinations: [{ id: "dst-1", platform: "facebook", label: "Página", url: "https://www.facebook.com/PaginaPublica" }] },
    },
  });
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: "d1" });
  assert.equal(res.ok, true);
  assert.equal(browser.tabs._created[0].url, "https://www.facebook.com/PaginaPublica");
});

/* ------------------------------------------------------------------ */
/* PAUSE / RESUME / STOP / DELETE                                      */
/* ------------------------------------------------------------------ */

test("T3 PAUSE/RESUME: pausa manual añade user y no se reanuda sola; resume la quita", async () => {
  const { mgr } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    {},
  );
  await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  const p1 = await mgr.handleMessage({ type: "NAV_PAUSE", taskId: "t1" });
  assert.equal(p1.state, "paused");
  let task = mgr.getStore().tasks[0];
  assert.deepEqual(plain(task.pauseReasons), ["user"]);

  const r1 = await mgr.handleMessage({ type: "NAV_RESUME", taskId: "t1" });
  assert.equal(r1.state, "running");
  assert.deepEqual(plain(mgr.getStore().tasks[0].pauseReasons), []);
});

test("T3 RESUME con razón automática pendiente: quita user pero sigue en pausa (T7 la quitará)", async () => {
  const { mgr } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1", state: "paused", pauseReasons: ["visibility"] })]) },
    {},
  );
  const res = await mgr.handleMessage({ type: "NAV_RESUME", taskId: "t1" });
  assert.equal(res.state, "paused");
  assert.deepEqual(plain(mgr.getStore().tasks[0].pauseReasons), ["visibility"]);
});

test("T3 STOP: terminal, limpia pestaña/activeTaskId, envía NAV_STOP y es idempotente", async () => {
  const { mgr, browser } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    {},
  );
  await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  const s1 = await mgr.handleMessage({ type: "NAV_STOP", taskId: "t1" });
  assert.equal(s1.state, "stopped");
  assert.equal(mgr._tabId, null);
  assert.equal(mgr.getStore().activeTaskId, null);
  assert.ok(browser.tabs._sent.some((m) => m.type === "NAV_STOP"));
  const s2 = await mgr.handleMessage({ type: "NAV_STOP", taskId: "t1" });
  assert.equal(s2.ok, true); // idempotente
  assert.equal(mgr.getStore().tasks[0].state, "stopped");
});

test("T3 DELETE: detiene antes si está activa y elimina la tarea", async () => {
  const { mgr } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    {},
  );
  await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  const res = await mgr.handleMessage({ type: "NAV_DELETE_TASK", taskId: "t1" });
  assert.equal(res.ok, true);
  assert.deepEqual(plain(mgr.getStore().tasks), []);
  assert.equal(mgr.getStore().activeTaskId, null);
});

test("T3 mensajes desconocidos o malformados: undefined o error controlado, nunca excepción", async () => {
  const { mgr } = await bootedManager();
  assert.equal(await mgr.handleMessage({ type: "NO_EXISTE" }), undefined);
  assert.equal(await mgr.handleMessage(null), undefined);
  assert.equal(await mgr.handleMessage({ type: "NAV_START", taskId: "fantasma" }).then((r) => r.error), "not_found");
  assert.deepEqual(plain(await mgr.handleMessage({ type: "NAV_PAUSE", taskId: "fantasma" })), { ok: false, error: "not_found" });
});

/* ------------------------------------------------------------------ */
/* Vigilante de límites (§4.7)                                         */
/* ------------------------------------------------------------------ */

test("T3 vigilante: al vencer maxDurationMs+5s marca done/limit_duration y para", async () => {
  const { mgr, browser, clock } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    {},
  );
  await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  clock.advance(600000 + 5000);
  await tick();
  const task = mgr.getStore().tasks[0];
  assert.equal(task.state, "done");
  assert.equal(task.progress.message, "Límite de tiempo alcanzado");
  assert.equal(mgr.getStore().activeTaskId, null);
  assert.ok(browser.tabs._sent.some((m) => m.type === "NAV_STOP" && m.msg.taskId === "t1"));
});

test("T3 vigilante: se cancela al pausar (no vence una tarea en pausa)", async () => {
  const { mgr, clock } = await bootedManager(
    { [KEY]: rawStore([baseTask({ id: "t1" })]) },
    {},
  );
  await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });
  await mgr.handleMessage({ type: "NAV_PAUSE", taskId: "t1" });
  assert.equal(clock.pending(), 0);
  clock.advance(600000 + 5000);
  await tick();
  assert.equal(mgr.getStore().tasks[0].state, "paused"); // no venció
});

/* ------------------------------------------------------------------ */
/* NAV_SET_DEFAULTS (§4.8)                                             */
/* ------------------------------------------------------------------ */

test("T3 NAV_SET_DEFAULTS: recorta a los topes, persiste en sc_config y conserva lo demás", async () => {
  const { mgr } = await bootedManager({
    sc_config: {
      configVersion: 3,
      delivery: { telegram: { enabled: true, token: "abc", chatId: "123" } },
    },
  });
  const res = await mgr.handleMessage({
    type: "NAV_SET_DEFAULTS",
    limits: { minDelayMs: 50, maxDelayMs: 99999, maxScrolls: 5000, stallMs: 1 },
  });
  assert.equal(res.ok, true);
  assert.equal(res.defaults.minDelayMs, 1500);
  assert.equal(res.defaults.maxDelayMs, 3000);
  assert.equal(res.defaults.maxScrolls, 80);
  assert.equal(res.defaults.stallMs, 3000);
  // sc_config conservó la config de entrega del usuario
  const got = await mgr._browser.storage.local.get("sc_config");
  assert.equal(got.sc_config.delivery.telegram.token, "abc");
  assert.equal(got.sc_config.navigation.maxScrolls, 80);
});
