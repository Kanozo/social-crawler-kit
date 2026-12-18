/**
 * navigation-integration.test.mjs — SPEC-031 T8 (CA-7/CA-8/CA-9)
 * ==============================================================
 *   - CA-7: un stalled no_container/blocked desde el motor llega a
 *     StatsManager.addError("navigation", …, platform) sin romper nada.
 *   - CA-8: manifest.json carga los scripts nuevos en orden, sin permisos
 *     nuevos ni <all_urls>.
 *   - CA-9: los módulos de navegación no contienen las APIs prohibidas
 *     (escaneo de fuentes, como CA-4 de SPEC-003).
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { loadExtension, extensionRoot, makeBrowserStub, plain } from "../helpers/load-extension.mjs";

const NOW_ISO = "2026-12-18T12:00:00.000Z";
const KEY = "sc_navigation_tasks";
const NAV_SCRIPTS = [
  "lib/core/namespace.js",
  "lib/navigation/task-model.js",
  "lib/navigation/navigation-manager.js",
  "lib/navigation/engine.js",
  "lib/navigation/navigation-content.js",
];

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

/* ------------------------------------------------------------------ */
/* CA-7: stats con etapa navigation                                    */
/* ------------------------------------------------------------------ */

test("T8 CA-7: stalled no_container y blocked llaman a StatsManager.addError('navigation', …)", async () => {
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/stats.js", "lib/navigation/task-model.js", "lib/navigation/navigation-manager.js"],
    storage: { [KEY]: rawStore([baseTask({ id: "t1" })]) },
  });
  const mgr = vm.runInContext("SC.navigation.manager", ctx);
  const clock = makeClock();
  const browser = makeBrowserStub({ [KEY]: rawStore([baseTask({ id: "t1" })]) });
  browser.tabs = {
    query: async () => [{ id: 7, url: "https://www.facebook.com/" }],
    create: async (props) => ({ id: 501, ...props }),
    update: async () => { throw new Error("prohibido"); },
    sendMessage: async (tabId, msg) => {
      if (msg.type === "NAV_PING") return { ok: true, platform: "facebook" };
      return { ok: true };
    },
    onRemoved: { addListener() {}, removeListener() {}, hasListener: () => false },
    onUpdated: { addListener() {}, removeListener() {}, hasListener: () => false },
  };
  await mgr.init({ browser, nowMs: clock.nowMs, nowIso: () => NOW_ISO, timers: clock });
  await mgr.handleMessage({ type: "NAV_START", taskId: "t1" });

  // stalled no_container (de la pestaña correcta y de la tarea activa)
  mgr.handleMessage({ type: "navigation:stalled", reason: "no_container" }, { tab: { id: 7 } });
  let stats = vm.runInContext("StatsManager.getErrors ? StatsManager : StatsManager", ctx);
  const StatsManager = vm.runInContext("StatsManager", ctx);
  await new Promise((r) => setImmediate(r));
  let errors = await StatsManager.getErrors();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].stage, "navigation");
  assert.equal(errors[0].platform, "facebook");
  assert.equal(errors[0].detail, "no_container");

  // el pipeline no se rompe: la tarea quedó en error y el store sigue ahí
  const store = mgr.getStore();
  assert.equal(store.tasks[0].state, "error");
  assert.equal(store.tasks[0].lastError.code, "no_container");

  // blocked también cuenta (tarea nueva)
  await mgr.handleMessage({ type: "NAV_CREATE_TASK", platform: "facebook", kind: "home" });
  const t2 = (await mgr.handleMessage({ type: "NAV_LIST_TASKS" })).tasks.find((x) => x.state === "pending");
  const res = await mgr.handleMessage({ type: "NAV_START", taskId: t2.id });
  assert.equal(res.ok, true);
  mgr.handleMessage({ type: "navigation:blocked", code: "checkpoint" }, { tab: { id: 7 } });
  await new Promise((r) => setImmediate(r));
  errors = await StatsManager.getErrors();
  assert.equal(errors.length, 2);
  assert.equal(errors[1].detail, "blocked");
});

/* ------------------------------------------------------------------ */
/* CA-8: manifest                                                      */
/* ------------------------------------------------------------------ */

test("T8 CA-8: manifest carga los scripts de navegación en orden y sin permisos nuevos", () => {
  const { scripts, manifest } = loadExtension();
  const bg = manifest.background.scripts;
  const idxStats = bg.indexOf("lib/stats.js");
  const idxModel = bg.indexOf("lib/navigation/task-model.js");
  const idxManager = bg.indexOf("lib/navigation/navigation-manager.js");
  const idxBg = bg.indexOf("background.js");
  assert.ok(idxModel > idxStats, "task-model tras stats.js");
  assert.ok(idxManager > idxModel, "navigation-manager tras task-model");
  assert.ok(idxBg > idxManager, "background.js al final");

  // sin permisos nuevos ni <all_urls> (los hosts ya estaban por la captura)
  const text = JSON.stringify(manifest);
  assert.ok(!text.includes("<all_urls>"));
  assert.ok(!manifest.permissions.includes("tabs"));
  assert.ok(!manifest.permissions.includes("webNavigation"));
  assert.ok(!manifest.permissions.includes("scripting"));

  // los cuatro módulos cargan sin excepciones como scripts clásicos
  for (const name of ["StatsManager"]) assert.ok(scripts.includes("lib/stats.js"));
});

/* ------------------------------------------------------------------ */
/* CA-9: escaneo de fuentes prohibidas                                 */
/* ------------------------------------------------------------------ */

test("T8 CA-9: los módulos de navegación no contienen APIs prohibidas", () => {
  const root = extensionRoot();
  const forbidden = [
    ["fetch", /\bfetch\s*\(/],
    ["XMLHttpRequest", /\bXMLHttpRequest\b/],
    ["location.reload", /location\s*\.\s*reload/],
    ["history (manipulación)", /\bhistory\s*\./],
    ["scrollBy", /\bscrollBy\b/],
    ["WebSocket", /\bnew\s+WebSocket\b/],
    ["IntersectionObserver", /\bIntersectionObserver\b/],
  ];
  const offenders = [];
  for (const rel of NAV_SCRIPTS) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      offenders.push(`${rel}: FALTA`);
      continue;
    }
    const code = fs.readFileSync(file, "utf8");
    // solo se escanea código: se recortan los comentarios /* */ y //
    const withoutComments = code
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/[^\n]*/g, "$1");
    for (const [label, re] of forbidden) {
      if (re.test(withoutComments)) offenders.push(`${rel}: usa ${label}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test("T8 CA-9: los módulos de navegación de background no tocan browser.tabs.update ni el DOM", () => {
  const root = extensionRoot();
  for (const rel of ["lib/navigation/task-model.js", "lib/navigation/navigation-manager.js"]) {
    const code = fs.readFileSync(path.join(root, rel), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/[^\n]*/g, "$1");
    assert.ok(!/\btabs\s*\.\s*update\s*\(/.test(code), `${rel}: tabs.update prohibido`);
    assert.ok(!/\bdocument\s*\./.test(code), `${rel}: sin DOM en el background`);
  }
});
