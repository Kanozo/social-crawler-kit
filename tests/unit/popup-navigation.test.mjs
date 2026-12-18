/**
 * popup-navigation.test.mjs — SPEC-032 (pestaña «Navegación»)
 * ===========================================================
 *   - CA-1: cuatro pestañas (lo cubre popup-panel.test.mjs actualizado).
 *   - CA-2: crear una tarea `search` con dos términos envía NAV_CREATE_TASK
 *     con el objeto esperado; términos vacíos no crean nada y muestran motivo.
 *   - CA-3: NAV_START con otra tarea activa muestra el error en línea y
 *     «Ver la tarea activa», sin diálogo.
 *   - CA-4: las siete píldoras con texto y aria-label; blocked sin «Reanudar».
 *   - CA-5: los botones envían el mensaje correcto; el progreso se actualiza
 *     en la MISMA fila (identidad de nodo preservada).
 *   - CA-6: límites recortados en el cliente a los topes; NAV_SET_DEFAULTS
 *     guarda los valores recortados.
 *   - CA-7: error stage "navigation" pinta la etiqueta «navegación».
 *   - CA-8: el popup abre el puerto "navigation-ui" y lo desconecta al cerrar.
 *   - CA-10: sin recursos externos en popup.html.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import {
  loadExtension,
  makeBrowserStub,
  repoRoot,
} from "../helpers/load-extension.mjs";

const tick = () => new Promise((r) => setImmediate(r));

function readSrc(file) {
  return fs.readFileSync(path.join(repoRoot, "src", file), "utf8");
}

function baseStats() {
  return {
    captured: 0, sent_ok: 0, duplicate: 0, failed: 0, rejected: 0,
    byPlatform: {}, bySink: {}, failedUrls: [], lastErrors: [],
  };
}

function baseConfig() {
  return {
    configVersion: 3, enabled: true,
    platforms: { mastodon: { enabled: true } },
    delivery: {
      telegram: { enabled: false, token: "", chatId: "" },
      local: { enabled: true, layout: "per-platform" },
      api: { enabled: false, baseUrl: "", apiKey: "", targets: [] },
    },
    session: { maxRetries: 3, settleMs: 6000, ignoredOperations: [] },
  };
}

const NAV_DEFAULTS = {
  minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 80, stallMs: 8000,
};
const NAV_BOUNDS = {
  minDelayMs: [1500, 3000], maxDelayMs: [1500, 3000],
  maxDurationMs: [60000, 600000], maxScrolls: [1, 80], stallMs: [3000, 15000],
};

function navListDefault(overrides = {}) {
  return {
    tasks: overrides.tasks || [],
    activeTaskId: overrides.activeTaskId || null,
    defaults: overrides.defaults || NAV_DEFAULTS,
    bounds: overrides.bounds || NAV_BOUNDS,
    platforms: overrides.platforms || [{ id: "mastodon", label: "Mastodon", entryUrl: "https://mastodon.social/" }],
    uiPresent: false,
  };
}

function navTask(overrides = {}) {
  const id = overrides.id || "nav-1";
  const state = overrides.state || "pending";
  return {
    id,
    platform: "mastodon",
    kind: overrides.kind || "search",
    terms: overrides.terms !== undefined ? overrides.terms : ["open source", "fediverso"],
    destinationId: null,
    state,
    pauseReasons: overrides.pauseReasons || [],
    progress: {
      termIndex: 0, phase: "scroll", planStep: 0, actions: 3, scrolls: 12,
      itemsSeen: 34, elapsedMs: 135000, pageLoads: 0, message: "En curso",
      ...(overrides.progress || {}),
    },
    limits: { minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 80 },
    lastError: overrides.lastError || null,
    createdAt: "2026-12-18T12:00:00.000Z",
    updatedAt: "2026-12-18T12:01:00.000Z",
  };
}

/** Popup con NAV_* dobles, puerto doble y registro de mensajes. */
function makeNavPopup(options = {}) {
  const dom = new JSDOM(readSrc("popup.html"), { url: "https://example.invalid/popup.html" });
  const browser = makeBrowserStub(options.storage || {});
  const calls = [];
  const handlers = options.handlers || {};

  browser.runtime.sendMessage = async (msg) => {
    calls.push({ ...msg });
    if (handlers[msg.type]) return handlers[msg.type](msg);
    if (msg.type === "GET_STATS") return { stats: baseStats() };
    if (msg.type === "GET_ERRORS") return { errors: options.errors || [] };
    if (msg.type === "GET_CONFIG") return { config: baseConfig() };
    if (msg.type === "NAV_LIST_TASKS") return options.navList || navListDefault();
    if (msg.type && msg.type.indexOf("NAV_") === 0) return { ok: true };
    return {};
  };

  const ports = [];
  browser.runtime.connect = (opts) => {
    const port = {
      name: opts && opts.name,
      disconnected: false,
      _handlers: [],
      onMessage: { addListener(fn) { port._handlers.push(fn); } },
      onDisconnect: { addListener() {} },
      disconnect() { port.disconnected = true; },
    };
    ports.push(port);
    return port;
  };

  const { api } = loadExtension({
    scripts: ["popup.js"],
    globals: {
      document: dom.window.document,
      browser,
      window: dom.window,
      setTimeout: () => 0,
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
    },
  });

  return { api, browser, calls, ports, document: dom.window.document, dom };
}

const of = (calls, type) => calls.filter((c) => c.type === type);
const rowOf = (document, taskId) => document.querySelector('[data-task-row="' + taskId + '"]');

/* ------------------------------------------------------------------ */
/* CA-2: crear tarea                                                   */
/* ------------------------------------------------------------------ */

test("CA-2: crear una tarea search con dos términos envía NAV_CREATE_TASK", async () => {
  const { api, calls, document } = makeNavPopup();
  api.setupNavigationEvents();
  api.renderNavigation(navListDefault());

  document.getElementById("nav-terms").value = " open source \n fediverso \n\n ";
  document.getElementById("nav-create").click();
  await tick(); await tick();

  const created = of(calls, "NAV_CREATE_TASK");
  assert.equal(created.length, 1);
  assert.equal(created[0].platform, "mastodon");
  assert.equal(created[0].kind, "search");
  assert.deepEqual(JSON.parse(JSON.stringify(created[0].terms)), ["open source", "fediverso"]);
  assert.equal(created[0].limits.minDelayMs, 1500);
  assert.equal(created[0].limits.maxScrolls, 80);
});

test("CA-2: términos vacíos no crean nada y muestran el motivo", async () => {
  const { api, calls, document } = makeNavPopup();
  api.setupNavigationEvents();
  api.renderNavigation(navListDefault());

  document.getElementById("nav-terms").value = "   \n  ";
  document.getElementById("nav-create").click();
  await tick(); await tick();

  assert.equal(of(calls, "NAV_CREATE_TASK").length, 0);
  assert.match(document.getElementById("nav-form-error").textContent, /término/i);
});

test("CA-2: kind home oculta el campo de términos y muestra la nota de timeline", () => {
  const { api, document, dom } = makeNavPopup();
  api.setupNavigationEvents();
  api.renderNavigation(navListDefault());

  const kind = document.getElementById("nav-kind");
  kind.value = "home";
  kind.dispatchEvent(new dom.window.Event("change", { bubbles: true }));

  assert.equal(document.getElementById("nav-terms-field").hidden, true);
  assert.equal(document.getElementById("nav-home-hint").hidden, false);
});

/* ------------------------------------------------------------------ */
/* CA-6: límites recortados                                            */
/* ------------------------------------------------------------------ */

test("CA-6: los límites fuera de rango se recortan en el cliente a los topes", async () => {
  const { api, calls, document } = makeNavPopup();
  api.setupNavigationEvents();
  api.renderNavigation(navListDefault());

  document.getElementById("nav-terms").value = "x";
  document.getElementById("nav-min-delay").value = "0.5";
  document.getElementById("nav-max-delay").value = "99";
  document.getElementById("nav-max-duration").value = "45";
  document.getElementById("nav-max-scrolls").value = "9999";
  document.getElementById("nav-create").click();
  await tick(); await tick();

  const limits = JSON.parse(JSON.stringify(of(calls, "NAV_CREATE_TASK")[0].limits));
  assert.deepEqual(limits, {
    minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 80,
  });
});

test("CA-6: NAV_SET_DEFAULTS guarda los valores recortados", async () => {
  const { api, calls, document } = makeNavPopup();
  api.setupNavigationEvents();
  api.renderNavigation(navListDefault());

  document.getElementById("nav-max-scrolls").value = "500";
  document.getElementById("nav-max-duration").value = "0.5";
  document.getElementById("nav-save-defaults").click();
  await tick(); await tick();

  const saved = of(calls, "NAV_SET_DEFAULTS");
  assert.equal(saved.length, 1);
  assert.equal(saved[0].limits.maxScrolls, 80);
  assert.equal(saved[0].limits.maxDurationMs, 60000); // 0.5 min → recorte al mínimo
});

/* ------------------------------------------------------------------ */
/* CA-4: píldoras y botones por estado                                 */
/* ------------------------------------------------------------------ */

const STATES = ["pending", "running", "paused", "blocked", "done", "stopped", "error"];

test("CA-4: las siete píldoras llevan texto y aria-label; blocked sin Reanudar", () => {
  const { api, document } = makeNavPopup();
  const tasks = STATES.map((state, i) => navTask({
    id: "t-" + state,
    state,
    lastError: state === "blocked" ? { code: "checkpoint", message: null } : null,
    updatedAt: "2026-12-18T12:0" + i + ":00.000Z",
  }));
  api.renderNavigation(navListDefault({ tasks, activeTaskId: "t-running" }));

  for (const state of STATES) {
    const row = rowOf(document, "t-" + state);
    assert.ok(row, "fila de " + state);
    const pill = row.querySelector(".nav-pill");
    assert.ok(pill.textContent.length > 0, state + ": texto en la píldora");
    assert.match(pill.getAttribute("aria-label"), /Estado:/);
    const labels = { pending: "pendiente", running: "en curso", paused: "en pausa",
      blocked: "bloqueada", done: "terminada", stopped: "detenida", error: "error" };
    assert.match(pill.getAttribute("aria-label"), new RegExp(labels[state]));
  }

  const blocked = rowOf(document, "t-blocked");
  assert.equal(blocked.querySelector('[data-action="resume"]'), null, "blocked no ofrece Reanudar");
  assert.ok(blocked.querySelector('[data-action="delete"]'), "blocked ofrece Borrar");
  assert.match(blocked.querySelector(".nav-blocked-reason").textContent, /checkpoint/i);

  const paused = rowOf(document, "t-paused");
  for (const action of ["resume", "stop", "delete"]) {
    assert.ok(paused.querySelector('[data-action="' + action + '"]'), "paused con " + action);
  }
  const done = rowOf(document, "t-done");
  assert.match(done.querySelector('[data-action="start"]').textContent, /Iniciar de nuevo/);
});

test("CA-4: sin tareas se muestra la invitación, no cifras a cero", () => {
  const { api, document } = makeNavPopup();
  api.renderNavigation(navListDefault({ tasks: [] }));
  const empty = document.getElementById("nav-empty");
  assert.equal(empty.hidden, false);
  assert.doesNotMatch(empty.textContent, /0/);

  api.renderNavigation(navListDefault({ tasks: [navTask()] }));
  assert.equal(document.getElementById("nav-empty").hidden, true);
});

/* ------------------------------------------------------------------ */
/* CA-3: segunda tarea activa rechazada                                */
/* ------------------------------------------------------------------ */

test("CA-3: NAV_START con tarea activa muestra el error en línea y «Ver la tarea activa»", async () => {
  const { api, calls, document } = makeNavPopup({
    handlers: { NAV_START: async () => ({ ok: false, error: "task_active" }) },
  });
  api.setupNavigationEvents();
  api.renderNavigation(navListDefault({ tasks: [navTask({ id: "t1" })] }));

  rowOf(document, "t1").querySelector('[data-action="start"]').click();
  await tick(); await tick(); await tick();

  assert.equal(of(calls, "NAV_START").length, 1);
  const err = document.getElementById("nav-form-error");
  assert.match(err.textContent, /Ya hay una tarea en curso/);
  const see = document.getElementById("nav-see-active");
  assert.ok(see, "enlace para ver la tarea activa");
  see.click(); // no debe lanzar
  await tick();
});

/* ------------------------------------------------------------------ */
/* CA-5: mensajes y actualización en sitio                             */
/* ------------------------------------------------------------------ */

test("CA-5: Pausar/Detener/Borrar(envía tras confirmar) emiten el mensaje correcto", async () => {
  const { api, calls, document } = makeNavPopup({
    // la recarga tras cada acción devuelve la misma lista (stub sin estado)
    navList: navListDefault({ tasks: [
      navTask({ id: "t-run", state: "running" }),
      navTask({ id: "t-pend", state: "pending" }),
    ] }),
  });
  api.setupNavigationEvents();
  api.renderNavigation(navListDefault({
    tasks: [navTask({ id: "t-run", state: "running" }), navTask({ id: "t-pend", state: "pending" })],
  }));

  rowOf(document, "t-run").querySelector('[data-action="pause"]').click();
  await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(of(calls, "NAV_PAUSE"))), [{ type: "NAV_PAUSE", taskId: "t-run" }]);

  rowOf(document, "t-run").querySelector('[data-action="stop"]').click();
  await tick(); await tick();
  assert.equal(of(calls, "NAV_STOP")[0].taskId, "t-run");

  // Borrar con confirmación en línea: el primer clic NO envía.
  const delBtn = rowOf(document, "t-pend").querySelector('[data-action="delete"]');
  delBtn.click();
  await tick();
  assert.equal(of(calls, "NAV_DELETE_TASK").length, 0);
  assert.match(delBtn.textContent, /Seguro/);
  delBtn.click();
  await tick(); await tick();
  assert.equal(of(calls, "NAV_DELETE_TASK")[0].taskId, "t-pend");
});

test("CA-5: el progreso se actualiza en la misma fila sin recrearla", () => {
  const { api, document } = makeNavPopup();
  const data = navListDefault({ tasks: [navTask({ id: "t1", state: "running" })], activeTaskId: "t1" });
  api.setupNavigationEvents();
  api.renderNavigation(data);

  const rowBefore = rowOf(document, "t1");
  const progressBefore = rowBefore.querySelector("[data-progress]");

  const data2 = navListDefault({ tasks: [navTask({
    id: "t1", state: "running",
    progress: { termIndex: 0, phase: "scroll", planStep: 0, actions: 5, scrolls: 20, itemsSeen: 55, elapsedMs: 180000, pageLoads: 0, message: "En curso" },
  })], activeTaskId: "t1" });
  api.renderNavigation(data2);

  const rowAfter = rowOf(document, "t1");
  assert.equal(rowAfter, rowBefore, "misma fila (mismo nodo)");
  const progressAfter = rowAfter.querySelector("[data-progress]");
  assert.equal(progressAfter, progressBefore, "mismo nodo de progreso");
  assert.match(progressAfter.textContent, /55 vistos/);
  assert.match(progressAfter.textContent, /20 scrolls/);
  assert.match(progressAfter.textContent, /término 1 de 2/);
});

/* ------------------------------------------------------------------ */
/* CA-7: errores con etapa «navegación»                                */
/* ------------------------------------------------------------------ */

test("CA-7: un error stage navigation se pinta como «navegación» con su plataforma", () => {
  const { api, document } = makeNavPopup();
  const html = api.errorRowHtml({
    time: Date.parse("2026-12-18T12:00:00Z"),
    stage: "navigation",
    url: "",
    detail: "no_container",
    platform: "mastodon",
  });
  const dom = new JSDOM("<div>" + html + "</div>");
  assert.equal(dom.window.document.querySelector(".chip").textContent, "navegación");
  assert.equal(dom.window.document.querySelector(".plat-name").textContent, "Mastodon");
  // end_of_feed no es error, pero un detail lo muestra igual que el resto
  assert.match(dom.window.document.querySelector(".msg").textContent, /no_container/);
});

/* ------------------------------------------------------------------ */
/* CA-8: puerto de presencia                                           */
/* ------------------------------------------------------------------ */

test("CA-8: el popup abre el puerto navigation-ui y lo desconecta al cerrar", () => {
  const { api, ports } = makeNavPopup();
  api.connectNavigationPort();
  assert.equal(ports.length, 1);
  assert.equal(ports[0].name, "navigation-ui");

  api.disconnectNavigationPort();
  assert.equal(ports[0].disconnected, true);
});

test("CA-8: el progreso empujado por el puerto actualiza la fila; done reconcilia", async () => {
  const { api, calls, document, ports } = makeNavPopup();
  const data = navListDefault({ tasks: [navTask({ id: "t1", state: "running" })], activeTaskId: "t1" });
  api.renderNavigation(data);

  api.handleNavigationPush({
    type: "navigation:progress", taskId: "t1",
    termIndex: 0, phase: "scroll", planStep: 0, actions: 9, scrolls: 30,
    itemsSeen: 77, elapsedMs: 240000, pageLoads: 1,
  });

  assert.match(rowOf(document, "t1").querySelector("[data-progress]").textContent, /77 vistos/);

  // done → reconciliación vía NAV_LIST_TASKS
  const before = of(calls, "NAV_LIST_TASKS").length;
  api.handleNavigationPush({ type: "navigation:done", taskId: "t1", reason: "completed" });
  await tick(); await tick();
  assert.ok(of(calls, "NAV_LIST_TASKS").length > before);
  // el arranque del popup (DOMContentLoaded asíncrono en jsdom) conecta el
  // puerto de presencia: si hay puerto, es el de la UI de navegación
  assert.ok(ports.every((p) => p.name === "navigation-ui"));
});

/* ------------------------------------------------------------------ */
/* CA-10: sin recursos externos                                        */
/* ------------------------------------------------------------------ */

test("CA-10: popup.html no referencia recursos externos", () => {
  const html = readSrc("popup.html");
  assert.ok(!/src\s*=\s*["']https?:/i.test(html));
  assert.ok(!/href\s*=\s*["']https?:/i.test(html));
  assert.ok(!/@import/i.test(html));
  const panel = html.slice(html.indexOf('id="panel-navegacion"'), html.indexOf('id="panel-destinos"'));
  assert.ok(panel.includes("nav-note"), "la nota de pausa está al pie");
  assert.ok(panel.includes("nav-create"), "el formulario de nueva tarea existe");
});
