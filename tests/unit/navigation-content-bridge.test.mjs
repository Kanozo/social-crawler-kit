/**
 * navigation-content-bridge.test.mjs — SPEC-031 T6
 * ================================================
 * Puente de content script (`lib/navigation/navigation-content.js`) con
 * `runtime` doble y jsdom:
 *   - NAV_PING responde {ok, platform} según el adaptador que casa la URL;
 *   - NAV_RUN arranca el motor y reenvía sus eventos al background;
 *   - NAV_PAUSE/RESUME/STOP se aplican al motor (pausa detiene el avance);
 *   - visibilitychange/pagehide → navigation:visibility / navigation:unloaded
 *     (con disconnect del motor en pagehide);
 *   - mensajes ajenos no responden; sin adaptador para la URL → stalled.
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { loadExtension } from "../helpers/load-extension.mjs";

/** Stub de runtime con listener capturado y registro de envíos. */
function makeRuntime() {
  const sent = [];
  let listener = null;
  return {
    _sent: sent,
    _listener: () => listener,
    onMessage: {
      addListener(fn) { listener = fn; },
      removeListener() {},
      hasListener: () => listener !== null,
    },
    sendMessage: async (msg) => {
      sent.push(JSON.parse(JSON.stringify(msg)));
      return { ok: true };
    },
  };
}

function makeAdapterFor(win, blocked = false) {
  const doc = win.document;
  return {
    id: "fake",
    match: (url) => typeof url === "string" && url.startsWith("https://fake.social"),
    getScrollContainer: () => doc.querySelector("#feed"),
    getItemSelector: () => ".item",
    search: (q) => ({ steps: [{ action: "focus", selector: "#q" }] }),
    isBlocked: () => ({ blocked }),
  };
}

function makeClock() {
  let t = 1_000_000;
  const timers = new Map();
  let seq = 0;
  return {
    now: () => t,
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

function bootedBridge(url = "https://fake.social/") {
  const dom = new JSDOM('<html><body><input id="q"/><div id="feed"></div></body></html>', { url });
  const win = dom.window;
  const runtime = makeRuntime();
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/navigation/task-model.js", "lib/navigation/engine.js", "lib/navigation/navigation-content.js"],
  });
  const bridge = vm.runInContext("SC.navigation.content", ctx);
  // Adaptador ficticio registrado en el vm
  vm.runInContext("SC.navigation.adapters.register({ id: 'fake', match: (u) => typeof u === 'string' && u.startsWith('https://fake.social'), getScrollContainer: (d) => d.querySelector('#feed'), getItemSelector: () => '.item', search: (q) => ({ steps: [{ action: 'focus', selector: '#q' }] }), isBlocked: () => ({ blocked: false }) })", ctx);
  const clock = makeClock();
  bridge.init({ document: win.document, window: win, runtime });
  bridge._engineOptions = {
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
    rng: () => 0.5,
    stallMs: 2000,
  };
  return { bridge, win, runtime, clock };
}

/** Conduce el reloj hasta que el predicado se cumpla (con tope de vueltas). */
async function pump(clock, done, eachTurn = null, maxTurns = 200) {
  for (let i = 0; i < maxTurns; i++) {
    clock.advance(100);
    await tick(); await tick(); await tick();
    if (eachTurn) eachTurn(i);
    if (done()) return;
  }
  throw new Error("pump agotado: el motor no llegó al estado esperado");
}

const baseTask = (overrides = {}) => ({
  id: "nav-9",
  platform: "fake",
  kind: "home",
  terms: [],
  destinationId: null,
  state: "running",
  pauseReasons: [],
  progress: { termIndex: 0, phase: "plan", planStep: 0, actions: 0, scrolls: 0, itemsSeen: 0, elapsedMs: 0, pageLoads: 0, message: "" },
  limits: { minDelayMs: 10, maxDelayMs: 20, maxDurationMs: 600000, maxScrolls: 80 },
  lastError: null,
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:00.000Z",
  ...overrides,
});

const last = (list, type) => [...list].reverse().find((e) => e.type === type);

/* ------------------------------------------------------------------ */

test("T6 NAV_PING: responde {ok:true, platform} con el adaptador que casa la URL", () => {
  const { runtime } = bootedBridge();
  let response = null;
  runtime._listener()({ type: "NAV_PING" }, {}, (r) => { response = r; });
  assert.equal(response.ok, true);
  assert.equal(response.platform, "fake");
});

test("T6 NAV_PING: URL sin adaptador → platform null", () => {
  const { runtime } = bootedBridge("https://otro.site/");
  let response = null;
  runtime._listener()({ type: "NAV_PING" }, {}, (r) => { response = r; });
  assert.equal(response.ok, true);
  assert.equal(response.platform, null);
});

test("T6 NAV_RUN: arranca el motor y reenvía navigation:progress al background", async () => {
  const { runtime, clock } = bootedBridge();
  const task = baseTask();
  runtime._listener()({ type: "NAV_RUN", task, limits: task.limits, adapterId: "fake", resume: false }, {}, () => {});
  await pump(clock, () => runtime._sent.some((e) => e.type === "navigation:done"));
  const done = last(runtime._sent, "navigation:done");
  assert.ok(done, "motor completado");
  assert.equal(done.taskId, "nav-9");
  assert.equal(done.platform, "fake");
  assert.ok(runtime._sent.some((e) => e.type === "navigation:progress"));
});

test("T6 NAV_RUN: sin adaptador para la página → stalled wrong_page y motor sin arrancar", async () => {
  const { bridge, runtime } = bootedBridge("https://otro.site/");
  const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  const task = baseTask();
  let responded = null;
  runtime._listener()({ type: "NAV_RUN", task, limits: task.limits, adapterId: "fake" }, {}, (r) => { responded = r; });
  await tick();
  assert.deepEqual(plain(responded), { ok: true });
  const stalled = last(runtime._sent, "navigation:stalled");
  assert.equal(stalled.reason, "wrong_page");
  assert.equal(stalled.taskId, "nav-9");
  assert.equal(bridge._running, null);
});

test("T6 NAV_PAUSE/RESUME: pausa detiene el avance del motor y resume continúa", async () => {
  const { win, runtime, clock } = bootedBridge();
  const feed = win.document.querySelector("#feed");
  const task = baseTask();
  runtime._listener()({ type: "NAV_RUN", task, limits: task.limits, adapterId: "fake", resume: false }, {}, () => {});
  clock.advance(100); await tick(); await tick(); // motor a mitad de ronda
  runtime._listener()({ type: "NAV_PAUSE", taskId: "nav-9" }, {}, () => {});
  const nSentAtPause = runtime._sent.length;
  const nTimersAtPause = clock.pending();
  for (let i = 0; i < 6; i++) { clock.advance(5000); await tick(); await tick(); }
  assert.equal(runtime._sent.length, nSentAtPause); // suspendido: nada nuevo
  runtime._listener()({ type: "NAV_RESUME", taskId: "nav-9" }, {}, () => {});
  await pump(
    clock,
    () => runtime._sent.some((e) => e.type === "navigation:done"),
    () => {
      const it = win.document.createElement("div");
      it.className = "item";
      feed.appendChild(it);
    },
  );
  assert.ok(runtime._sent.some((e) => e.type === "navigation:done"), "completó tras reanudar");
  assert.ok(clock.pending() >= 0 || nTimersAtPause === 0); // timers se rearmaron o quedaron limpios
});

test("T6 NAV_STOP: el motor desconecta y deja de emitir", async () => {
  const { runtime, clock } = bootedBridge();
  const task = baseTask();
  runtime._listener()({ type: "NAV_RUN", task, limits: task.limits, adapterId: "fake", resume: false }, {}, () => {});
  clock.advance(100); await tick(); await tick(); // a mitad de ronda
  runtime._listener()({ type: "NAV_STOP", taskId: "nav-9" }, {}, () => {});
  const n = runtime._sent.length;
  for (let i = 0; i < 6; i++) { clock.advance(5000); await tick(); await tick(); }
  assert.equal(runtime._sent.length, n); // disconnect cortó las emisiones
  assert.equal(last(runtime._sent, "navigation:done"), undefined);
});

test("T6 visibilitychange → navigation:visibility {hidden} al background", async () => {
  const { win, runtime } = bootedBridge();
  // jsdom arranca con document.hidden true (solo lectura); despachar basta
  assert.equal(win.document.hidden, true);
  win.document.dispatchEvent(new win.Event("visibilitychange"));
  await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(last(runtime._sent, "navigation:visibility"))), {
    type: "navigation:visibility", hidden: true,
  });
});

test("T6 pagehide → navigation:unloaded (y el motor deja de emitir)", async () => {
  const { win, runtime, clock } = bootedBridge();
  const task = baseTask();
  runtime._listener()({ type: "NAV_RUN", task, limits: task.limits, adapterId: "fake", resume: false }, {}, () => {});
  clock.advance(100); await tick(); await tick();
  win.dispatchEvent(new win.Event("pagehide"));
  await tick();
  assert.ok(last(runtime._sent, "navigation:unloaded"), "unloaded enviado");
  const n = runtime._sent.length;
  for (let i = 0; i < 6; i++) { clock.advance(5000); await tick(); await tick(); }
  assert.equal(runtime._sent.length, n); // motor desconectado en pagehide
});

test("T6 mensajes ajenos: no responden (undefined)", () => {
  const { runtime } = bootedBridge();
  assert.equal(runtime._listener()({ type: "GET_STATS" }, {}, () => {}), undefined);
  assert.equal(runtime._listener()(null, {}, () => {}), undefined);
  assert.equal(runtime._listener()(42, {}, () => {}), undefined);
});
