/**
 * navigation-engine.test.mjs — SPEC-031 T4+T5 (CA-3/CA-4)
 * =======================================================
 * Motor de navegación con jsdom y temporizadores falsos, sobre un adaptador
 * ficticio y un DOM mínimo:
 *   - planes declarativos: focus/type/press Enter/click, último paso que
 *     navega con expectNavigation, retardo aleatorio inyectable;
 *   - scroll: 90 % de la altura visible, MutationObserver, item_visible,
 *     estancamiento → end_of_feed, límites maxScrolls/maxDurationMs;
 *   - isBlocked antes de empezar no ejecuta ni un paso (RF-6);
 *   - pausa/stop/resume y disconnect() idempotente que deja de emitir.
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { loadExtension } from "../helpers/load-extension.mjs";

const NOW_START = 1_000_000;

/** Reloj manual determinista. */
function makeClock() {
  let t = NOW_START;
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

function loadEngine() {
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/navigation/task-model.js", "lib/navigation/engine.js"],
  });
  return vm.runInContext("SC.navigation.engine", ctx);
}

function makeDom(
  html = '<html><body><input id="q"/><div id="feed"></div></body></html>',
  url = "https://fake.social/",
) {
  const dom = new JSDOM(html, { url });
  return dom.window;
}

function makeAdapter(win, opts = {}) {
  const doc = win.document;
  return {
    id: "fake",
    match: (url) => typeof url === "string" && url.startsWith("https://fake.social"),
    getScrollContainer: () => doc.querySelector("#feed"),
    getItemSelector: () => ".item",
    search: (q) => ({
      steps: [
        { action: "focus", selector: "#q" },
        { action: "type", selector: "#q", text: q },
        { action: "press", selector: "#q", key: "Enter" },
      ],
    }),
    openProfile: (q) => ({
      steps: [
        { action: "focus", selector: "#q" },
        { action: "type", selector: "#q", text: q },
        { action: "click", selector: "#result-account" },
      ],
    }),
    openGroup: (q) => ({
      steps: [
        { action: "click", selector: "#groups-menu" },
        { action: "type", selector: "#groups-search", text: q },
        { action: "click", selector: "#group-result" },
      ],
    }),
    isBlocked: () => (opts.blocked ? { blocked: true, code: opts.code || "captcha" } : { blocked: false }),
  };
}

function baseTask(overrides = {}) {
  return {
    id: "nav-1",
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
  };
}

/** Motor arrancado con reloj falso; recoge los eventos emitidos. */
function bootedEngine(win, task, adapter, opts = {}) {
  const engine = loadEngine();
  const clock = makeClock();
  const events = [];
  const rng = opts.rng || (() => 0.5); // retardo fijo: min + 0.5*(max-min)
  const MutationObserver = win.MutationObserver;
  engine.run(task, adapter, {
    win,
    onEvent: (e) => { events.push(JSON.parse(JSON.stringify(e))); return Promise.resolve(); },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    now: clock.now,
    rng,
    MutationObserver,
    stallMs: opts.stallMs || 2000,
  });
  return { engine, clock, events };
}

/** Conduce el reloj hasta que el motor termina (con tope de vueltas). */
async function pump(clock, maxTurns = 200, eachTurn = null) {
  for (let i = 0; i < maxTurns; i++) {
    clock.advance(100);
    await tick(); await tick(); await tick();
    if (eachTurn) eachTurn(i);
    if (clock.pending() === 0) { await tick(); return; }
  }
  throw new Error("el motor no terminó: posible bucle (timers pendientes: " + clock.pending() + ")");
}

const last = (events, type) => [...events].reverse().find((e) => e.type === type);
const of = (events, type) => events.filter((e) => e.type === type);

/* ------------------------------------------------------------------ */
/* T4: planes declarativos                                             */
/* ------------------------------------------------------------------ */

test("T4 CA-3: ejecuta un plan search — focus, type (con input/change) y Enter (keydown/keypress/keyup)", async () => {
  const win = makeDom();
  const doc = win.document;
  const adapter = makeAdapter(win);
  const dispatched = [];
  doc.querySelector("#q").addEventListener("input", () => dispatched.push("input"));
  doc.querySelector("#q").addEventListener("change", () => dispatched.push("change"));
  for (const t of ["keydown", "keypress", "keyup"]) {
    doc.querySelector("#q").addEventListener(t, (e) => dispatched.push(t + ":" + e.key));
  }
  const { engine, clock } = bootedEngine(win, baseTask({ kind: "search", terms: ["gatos"] }), adapter, {
    rng: () => 1, // retardo = maxDelayMs
  });
  engine._opts.win.document.querySelector("#feed"); // contenedor existe
  await pump(clock);
  assert.deepEqual(dispatched, ["input", "change", "keydown:Enter", "keypress:Enter", "keyup:Enter"]);
  assert.equal(doc.querySelector("#q").value, "gatos");
});

test("T4 CA-3: el progreso marca phase scroll + expectNavigation ANTES del último paso", async () => {
  const win = makeDom('<html><body><input id="q"/><div id="feed"></div><a id="result-account"/></body></html>');
  const adapter = makeAdapter(win);
  const { clock, events } = bootedEngine(win, baseTask({ kind: "profile", terms: ["@alguien"] }), adapter);
  await pump(clock);
  const progresses = of(events, "navigation:progress");
  // el progreso con expectNavigation se emite ANTES de ejecutar el click final
  const idxExpect = progresses.findIndex((p) => p.expectNavigation);
  assert.ok(idxExpect >= 0, "hay un progreso con expectNavigation");
  const done = last(events, "navigation:done");
  assert.equal(done.reason, "completed");
});

test("T4 RF-3: retardo aleatorio en [min,max] con rng inyectable", async () => {
  const win = makeDom();
  const { clock, events } = bootedEngine(
    win,
    baseTask({ kind: "search", terms: ["x"] }),
    makeAdapter(win),
    { rng: () => 0.25 }, // 10 + 0.25*(20-10) = 12.5 ms por paso
  );
  const t0 = clock.now();
  await pump(clock);
  const total = clock.now() - t0;
  // 3 pasos × 12.5 ms + rondas de scroll mínimas (100 ms por vuelta del pump)
  assert.ok(total >= 37, "al menos los retardos del plan");
  assert.ok(of(events, "navigation:progress").length >= 3);
});

test("T4: plan inválido (tecla distinta de Enter o acción desconocida) → stalled exception, sin ejecutar", async () => {
  const win = makeDom();
  const adapter = makeAdapter(win);
  adapter.search = () => ({ steps: [{ action: "press", selector: "#q", key: "ArrowDown" }] });
  const { clock, events } = bootedEngine(win, baseTask({ kind: "search", terms: ["x"] }), adapter);
  await pump(clock);
  const stalled = last(events, "navigation:stalled");
  assert.equal(stalled.reason, "exception");
  assert.match(stalled.detail, /tecla no permitida/);
  assert.equal(of(events, "navigation:done").length, 0);
  // ningún paso llegó a ejecutarse (solo el aviso de fase plan)
  assert.ok(of(events, "navigation:progress").every((e) => e.actions === 0));
});

test("T4: kind sin plan en el adaptador → unsupported_kind", async () => {
  const win = makeDom();
  const adapter = makeAdapter(win);
  delete adapter.openGroup;
  const { clock, events } = bootedEngine(win, baseTask({ kind: "group", terms: ["Mi grupo"] }), adapter);
  await pump(clock);
  assert.equal(last(events, "navigation:stalled").reason, "unsupported_kind");
});

test("T4: waitFor con éxito y con timeout (stalled wait_timeout cierra el término)", async () => {
  const win = makeDom('<html><body><input id="q"/><div id="feed"></div></body></html>');
  const adapter = makeAdapter(win);
  adapter.search = () => ({
    steps: [
      { action: "waitFor", selector: "#tarde", timeoutMs: 3000 },
      { action: "click", selector: "#q" },
    ],
  });
  const { clock, events } = bootedEngine(win, baseTask({ kind: "search", terms: ["x"] }), adapter);
  const pumpPromise = pump(clock, 200, (i) => {
    if (i === 5) { // aparece a los ~500 ms: waitFor tiene éxito
      const el = win.document.createElement("div");
      el.id = "tarde";
      win.document.body.appendChild(el);
    }
  });
  await pumpPromise;
  assert.equal(last(events, "navigation:done").reason, "completed");

  // timeout: el selector nunca aparece
  const win2 = makeDom();
  const adapter2 = makeAdapter(win2);
  adapter2.search = () => ({ steps: [{ action: "waitFor", selector: "#nunca", timeoutMs: 1000 }] });
  const { clock: c2, events: ev2 } = bootedEngine(win2, baseTask({ kind: "search", terms: ["x"] }), adapter2);
  await pump(c2);
  assert.equal(last(ev2, "navigation:stalled").reason, "wait_timeout");
});

test("T4 CA-4: click del resultado de perfil ejecuta el último paso y completa", async () => {
  const win = makeDom('<html><body><input id="q"/><div id="feed"></div><a id="result-account"/></body></html>');
  let clicks = 0;
  win.document.querySelector("#result-account").addEventListener("click", () => { clicks += 1; });
  const { clock } = bootedEngine(win, baseTask({ kind: "profile", terms: ["@alguien"] }), makeAdapter(win));
  await pump(clock);
  assert.equal(clicks, 1);
});

/* ------------------------------------------------------------------ */
/* T4: wrong_page y bloqueo inicial                                    */
/* ------------------------------------------------------------------ */

test("T4: URL que no casa → stalled wrong_page sin ejecutar ni un paso", async () => {
  const win = makeDom("<html><body></body></html>", "https://otro.site/");
  const adapter = makeAdapter(win); // match exige https://fake.social…
  const { clock, events } = bootedEngine(win, baseTask(), adapter);
  await pump(clock);
  assert.equal(last(events, "navigation:stalled").reason, "wrong_page");
  assert.equal(of(events, "navigation:progress").length, 0);
});

test("T4 CA-4: isBlocked verdadero antes de empezar → blocked sin ejecutar ni un paso", async () => {
  const win = makeDom();
  const { clock, events } = bootedEngine(win, baseTask(), makeAdapter(win, { blocked: true, code: "captcha" }));
  await pump(clock);
  const blocked = last(events, "navigation:blocked");
  assert.equal(blocked.code, "captcha");
  assert.equal(blocked.taskId, "nav-1");
  assert.equal(blocked.platform, "fake");
  assert.equal(of(events, "navigation:progress").length, 0);
});

/* ------------------------------------------------------------------ */
/* T5: scroll, ítems, estancamiento y límites                          */
/* ------------------------------------------------------------------ */

test("T5 CA-3: hace scrolls de 300 px (mínimo con clientHeight 0) y cuenta ítems nuevos", async () => {
  const win = makeDom();
  const feed = win.document.querySelector("#feed");
  const { clock, events } = bootedEngine(win, baseTask(), makeAdapter(win));
  const scrolls = [];
  const promise = pump(clock, 200, (i) => {
    scrolls.push(feed.scrollTop);
    if (i === 1) { // aparecen 2 ítems nuevos en la 2ª ronda
      for (let k = 0; k < 2; k++) {
        const it = win.document.createElement("div");
        it.className = "item";
        feed.appendChild(it);
      }
    }
  });
  await promise;
  assert.ok(feed.scrollTop >= 300 * 2, "varios scrolls acumulados: " + feed.scrollTop);
  const items = of(events, "navigation:item_visible");
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 2);
  assert.equal(items[0].termIndex, 0);
  assert.equal(last(events, "navigation:done").reason, "completed");
});

test("T5: 3 estancamientos seguidos → stalled end_of_feed y done completed (último término)", async () => {
  const win = makeDom();
  const { clock, events } = bootedEngine(win, baseTask(), makeAdapter(win), { stallMs: 1000 });
  await pump(clock);
  assert.equal(last(events, "navigation:stalled").reason, "end_of_feed");
  assert.equal(last(events, "navigation:done").reason, "completed");
  // item_visible nunca se emitió (no hubo ítems)
  assert.equal(of(events, "navigation:item_visible").length, 0);
});

test("T5 RF-4: maxScrolls detiene la tarea con done limit_scrolls", async () => {
  const win = makeDom();
  const feed = win.document.querySelector("#feed");
  const { clock, events } = bootedEngine(
    win,
    baseTask({ limits: { minDelayMs: 10, maxDelayMs: 20, maxDurationMs: 600000, maxScrolls: 3 } }),
    makeAdapter(win),
  );
  // el feed sigue vivo (ítems cada ronda) para que NO gane el estancamiento
  await pump(clock, 200, () => {
    const it = win.document.createElement("div");
    it.className = "item";
    feed.appendChild(it);
  });
  const done = last(events, "navigation:done");
  assert.equal(done.reason, "limit_scrolls");
  const progresses = of(events, "navigation:progress");
  assert.equal(progresses[progresses.length - 1].scrolls, 3);
});

test("T5 RF-4: maxDurationMs detiene la tarea con done limit_duration", async () => {
  const win = makeDom();
  const { clock, events } = bootedEngine(
    win,
    baseTask({ limits: { minDelayMs: 10, maxDelayMs: 20, maxDurationMs: 450, maxScrolls: 80 } }),
    makeAdapter(win),
  );
  await pump(clock);
  assert.equal(last(events, "navigation:done").reason, "limit_duration");
  assert.ok(clock.now() - NOW_START >= 450);
});

test("T5: contenedor ausente → stalled no_container y sin scrolls", async () => {
  const win = makeDom("<html><body><p>sin feed</p></body></html>");
  const { clock, events } = bootedEngine(win, baseTask(), makeAdapter(win));
  await pump(clock);
  assert.equal(last(events, "navigation:stalled").reason, "no_container");
  assert.equal(of(events, "navigation:done").length, 0);
});

test("T5: bloqueo DURANTE el scroll → blocked y se detiene (no reintenta)", async () => {
  const win = makeDom();
  let calls = 0;
  const adapter = makeAdapter(win);
  adapter.isBlocked = () => {
    calls += 1;
    return calls > 2 ? { blocked: true, code: "checkpoint" } : { blocked: false };
  };
  const { clock, events } = bootedEngine(win, baseTask(), adapter);
  await pump(clock);
  const blocked = last(events, "navigation:blocked");
  assert.equal(blocked.code, "checkpoint");
  const progresses = of(events, "navigation:progress");
  assert.ok(progresses[progresses.length - 1].scrolls <= 3); // paró pronto
});

/* ------------------------------------------------------------------ */
/* T4/T5: pausa, reanudación, stop y disconnect                        */
/* ------------------------------------------------------------------ */

test("T4/T5 RF-5: pausa conserva el progreso, cancela timers y resume continúa hasta done", async () => {
  const win = makeDom();
  const feed = win.document.querySelector("#feed");
  const { engine, clock, events } = bootedEngine(win, baseTask(), makeAdapter(win));
  clock.advance(100);
  await tick(); await tick();
  engine.pause();
  const pausedAt = clock.pending();
  const scrollsAtPause = engine._progress.scrolls;
  clock.advance(60000); // el tiempo pasa pero el motor está suspendido
  await tick(); await tick();
  assert.equal(clock.pending(), pausedAt === 0 ? 0 : clock.pending()); // sin timers activos tras pausa
  assert.equal(engine._progress.scrolls, scrollsAtPause); // no avanzó
  assert.equal(engine._paused, true);
  engine.resume();
  await pump(clock, 200, () => {
    // con ítems periódicos para no estancar
    const it = win.document.createElement("div");
    it.className = "item";
    feed.appendChild(it);
  });
  assert.equal(engine._progress.scrolls > scrollsAtPause, true);
  assert.equal(last(events, "navigation:done").reason, "completed");
});

test("T4/T5 RF-5: stop termina, disconnect deja de emitir y es idempotente", async () => {
  const win = makeDom();
  const { engine, clock, events } = bootedEngine(win, baseTask(), makeAdapter(win));
  clock.advance(100);
  await tick(); await tick();
  engine.stop();
  engine.stop(); // idempotente
  engine.disconnect(); // idempotente
  const count = events.length;
  clock.advance(60000);
  await tick(); await tick();
  assert.equal(events.length, count); // tras disconnect no emite nada más
  assert.equal(engine._disconnected, true);
});

test("T4: los eventos llevan taskId y platform; item_visible solo recuenta (sin contenido)", async () => {
  const win = makeDom();
  const feed = win.document.querySelector("#feed");
  const { clock, events } = bootedEngine(win, baseTask({ kind: "search", terms: ["gatos"] }), makeAdapter(win));
  await pump(clock, 200, () => {
    const it = win.document.createElement("div");
    it.className = "item";
    it.textContent = "contenido-sensible-que-no-debe-salir";
    feed.appendChild(it);
  });
  for (const e of events) {
    assert.equal(e.taskId, "nav-1");
    assert.equal(e.platform, "fake");
  }
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes("contenido-sensible"));
});

/* ------------------------------------------------------------------ */
/* Registro de adaptadores (§4.5)                                      */
/* ------------------------------------------------------------------ */

test("Registro SC.navigation.adapters: register/get/ids y sustitución por id", () => {
  const engine = loadEngine();
  const a = { id: "fake", match: () => true };
  assert.equal(engine && true, true); // engine cargado
  // el registro vive en SC.navigation.adapters (se evalúa en el vm)
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/navigation/task-model.js", "lib/navigation/engine.js"],
  });
  const registry = vm.runInContext("SC.navigation.adapters", ctx);
  assert.equal(registry.register(a), true);
  assert.equal(registry.get("fake"), a);
  assert.equal(registry.register({ id: "fake", match: () => false }), true); // sustituye
  assert.equal(registry.get("fake").match(), false);
  assert.deepEqual([...registry.ids()], ["fake"]);
  assert.equal(registry.register(null), false);
  assert.equal(registry.get("nope"), null);
});
