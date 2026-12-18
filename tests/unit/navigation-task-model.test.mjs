/**
 * navigation-task-model.test.mjs — SPEC-031 T1 (CA-1/CA-2)
 * ========================================================
 * Modelo puro de tareas de navegación (`lib/navigation/task-model.js`),
 * con reloj fijo inyectado:
 *   - CA-1: normalizeStore migra ausencias, recorta límites, descarta
 *     plataformas/kinds/estados desconocidos y garantiza una sola tarea
 *     no terminal.
 *   - CA-2: la máquina de estados respeta §4.4; pause/stop idempotentes.
 *
 * Sin `browser.*`, sin DOM: solo el módulo y namespace en un `vm`.
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

const NOW = "2026-12-18T12:00:00.000Z";

function loadModel() {
  const { ctx } = loadExtension({
    scripts: ["lib/core/namespace.js", "lib/navigation/task-model.js"],
  });
  return vm.runInContext("SC.navigation.model", ctx);
}

/** Tarea base válida para mutar en cada caso. */
function baseTask(overrides = {}) {
  return {
    id: "nav-1",
    platform: "facebook",
    kind: "home",
    terms: [],
    state: "pending",
    pauseReasons: [],
    progress: {},
    limits: {},
    lastError: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/* clampLimits (recorte a los topes de ADR-010)                        */
/* ------------------------------------------------------------------ */

test("CA-1 clampLimits: valores por defecto con ausencias e inválidos", () => {
  const m = loadModel();
  for (const empty of [undefined, null, {}, { minDelayMs: "x", maxScrolls: null }]) {
    assert.deepEqual(plain(m.clampLimits(empty)), {
      minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 80,
    });
  }
});

test("CA-1 clampLimits: recorta por arriba y por abajo a los topes", () => {
  const m = loadModel();
  const clamped = m.clampLimits({ minDelayMs: 100, maxDelayMs: 99999, maxDurationMs: 1, maxScrolls: 500 });
  assert.deepEqual(plain(clamped), {
    minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 60000, maxScrolls: 80,
  });
});

test("CA-1 clampLimits: maxDelayMs nunca baja de minDelayMs", () => {
  const m = loadModel();
  const clamped = m.clampLimits({ minDelayMs: 2500, maxDelayMs: 1600 });
  assert.equal(clamped.minDelayMs, 2500);
  assert.equal(clamped.maxDelayMs, 2500);
});

test("CA-1 clampLimits: valores válidos dentro del rango se respetan", () => {
  const m = loadModel();
  const clamped = m.clampLimits({ minDelayMs: 1800, maxDelayMs: 2200, maxDurationMs: 120000, maxScrolls: 30 });
  assert.deepEqual(plain(clamped), {
    minDelayMs: 1800, maxDelayMs: 2200, maxDurationMs: 120000, maxScrolls: 30,
  });
});

/* ------------------------------------------------------------------ */
/* normalizeStore: esquema, migraciones y descartes                    */
/* ------------------------------------------------------------------ */

test("CA-1 normalizeStore: ausencia, no-objeto o versión desconocida → store vacío", () => {
  const m = loadModel();
  for (const raw of [undefined, null, "x", [], { schema: "otro", version: 1 }, { schema: m.NAVIGATION_SCHEMA, version: 2 }]) {
    const { store, discarded } = m.normalizeStore(raw, NOW);
    assert.deepEqual(plain(store), {
      schema: "social-crawler/navigation-tasks@1",
      version: 1,
      activeTaskId: null,
      tasks: [],
    });
    assert.equal(discarded.length, 0);
  }
});

test("CA-1 normalizeStore: plataforma o kind desconocidos se descartan con motivo", () => {
  const m = loadModel();
  const { store, discarded } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      activeTaskId: null,
      tasks: [
        baseTask({ id: "a", platform: "tiktok" }),
        baseTask({ id: "b", kind: "reels" }),
        baseTask({ id: "c" }),
      ],
    },
    NOW,
  );
  assert.equal(store.tasks.length, 1);
  assert.equal(store.tasks[0].id, "c");
  assert.deepEqual(plain(discarded), [
    { id: "a", reason: "invalid_platform" },
    { id: "b", reason: "invalid_kind" },
  ]);
});

test("CA-1 normalizeStore: kinds con términos — search/profile/group exigen ≥1; home/destination → []", () => {
  const m = loadModel();
  const { store, discarded } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      tasks: [
        baseTask({ id: "s", kind: "search", terms: ["  gatos  ", "perros"] }),
        baseTask({ id: "s0", kind: "search", terms: [] }),
        baseTask({ id: "g", kind: "group", terms: ["Mi grupo"] }),
        baseTask({ id: "h", kind: "home", terms: ["ignorado"] }),
        baseTask({ id: "d", kind: "destination", terms: ["ignorado"], destinationId: "dst-1" }),
      ],
    },
    NOW,
  );
  assert.equal(discarded.length, 1); // s0 sin términos
  const byId = Object.fromEntries(store.tasks.map((t) => [t.id, t]));
  assert.deepEqual(plain(byId.s.terms), ["gatos", "perros"]); // recortados
  assert.deepEqual(plain(byId.g.terms), ["Mi grupo"]);
  assert.deepEqual(plain(byId.h.terms), []); // home normaliza a []
  assert.deepEqual(plain(byId.d.terms), []);
  assert.equal(byId.d.destinationId, "dst-1");
});

test("CA-1 normalizeStore: términos inválidos se descartan (>20, >200 chars, no-string)", () => {
  const m = loadModel();
  const tooMany = Array.from({ length: 21 }, (_, i) => `t${i}`);
  const tooLong = ["x".repeat(201)];
  const { discarded } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      tasks: [
        baseTask({ id: "many", kind: "search", terms: tooMany }),
        baseTask({ id: "long", kind: "search", terms: tooLong }),
        baseTask({ id: "type", kind: "search", terms: [123] }),
      ],
    },
    NOW,
  );
  assert.deepEqual(plain(discarded.map((d) => d.reason)), [
    "invalid_terms", "invalid_terms", "invalid_terms",
  ]);
});

test("CA-1 normalizeStore: límites de cada tarea quedan recortados", () => {
  const m = loadModel();
  const { store } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      tasks: [baseTask({ id: "a", limits: { minDelayMs: 0, maxDurationMs: 99999999, maxScrolls: -5 } })],
    },
    NOW,
  );
  assert.deepEqual(plain(store.tasks[0].limits), {
    minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 1,
  });
});

test("CA-1 normalizeStore: estado desconocido → stopped + migrated_unknown_state (nunca autoarranca)", () => {
  const m = loadModel();
  const { store } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      tasks: [baseTask({ id: "a", state: "wat" })],
    },
    NOW,
  );
  assert.equal(store.tasks[0].state, "stopped");
  assert.equal(store.tasks[0].lastError.code, "migrated_unknown_state");
});

test("CA-1 normalizeStore: running → paused con background_restart", () => {
  const m = loadModel();
  const { store } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      activeTaskId: "a",
      tasks: [baseTask({ id: "a", state: "running" })],
    },
    NOW,
  );
  assert.equal(store.tasks[0].state, "paused");
  assert.deepEqual(plain(store.tasks[0].pauseReasons), ["background_restart"]);
  assert.equal(store.activeTaskId, "a");
});

test("CA-1 normalizeStore: varias no terminales → queda una (la activa), resto stopped/orphaned_task", () => {
  const m = loadModel();
  const { store } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      activeTaskId: "keep",
      tasks: [
        baseTask({ id: "keep", state: "running" }),
        baseTask({ id: "drop", state: "paused", pauseReasons: ["user"], updatedAt: "2026-12-18T11:00:00.000Z" }),
      ],
    },
    NOW,
  );
  const byId = Object.fromEntries(store.tasks.map((t) => [t.id, t]));
  assert.equal(byId.keep.state, "paused"); // running → paused/background_restart
  assert.equal(byId.drop.state, "stopped");
  assert.equal(byId.drop.lastError.code, "orphaned_task");
  assert.equal(store.activeTaskId, "keep");
});

test("CA-1 normalizeStore: activeTaskId apuntando a terminal o pending → null", () => {
  const m = loadModel();
  for (const state of ["done", "pending", "stopped"]) {
    const { store } = m.normalizeStore(
      {
        schema: m.NAVIGATION_SCHEMA,
        version: 1,
        activeTaskId: "a",
        tasks: [baseTask({ id: "a", state })],
      },
      NOW,
    );
    assert.equal(store.activeTaskId, null, `state=${state}`);
  }
});

test("CA-1 normalizeStore: ids duplicados se descartan; createdAt inválido → now", () => {
  const m = loadModel();
  const { store, discarded } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      tasks: [
        baseTask({ id: "a", createdAt: "no-fecha" }),
        baseTask({ id: "a" }),
      ],
    },
    NOW,
  );
  assert.equal(store.tasks.length, 1);
  assert.equal(store.tasks[0].createdAt, NOW);
  assert.deepEqual(plain(discarded), [{ id: "a", reason: "duplicate_id" }]);
});

test("CA-1 normalizeStore: destinationId solo vive en kind destination", () => {
  const m = loadModel();
  const { store } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      tasks: [
        baseTask({ id: "s", kind: "search", terms: ["x"], destinationId: "dst-1" }),
        baseTask({ id: "d", kind: "destination", destinationId: "dst-2" }),
      ],
    },
    NOW,
  );
  const byId = Object.fromEntries(store.tasks.map((t) => [t.id, t]));
  assert.equal(byId.s.destinationId, null);
  assert.equal(byId.d.destinationId, "dst-2");
});

/* ------------------------------------------------------------------ */
/* Máquina de estados (CA-2)                                           */
/* ------------------------------------------------------------------ */

test("CA-2 canTransition: tabla completa de §4.4", () => {
  const m = loadModel();
  const cases = [
    // [estado, evento, esperado (null = inválido)]
    ["pending", "start", "running"],
    ["pending", "pause", null],
    ["running", "pause", "paused"],
    ["running", "stop", "stopped"],
    ["running", "blocked", "blocked"],
    ["running", "done", "done"],
    ["running", "error", "error"],
    ["running", "start", null],
    ["paused", "resume", "running"],
    ["paused", "stop", "stopped"],
    ["paused", "start", null],
    ["error", "start", "running"], // reinicio manual
    ["error", "resume", null],
    ["done", "start", null],
    ["blocked", "resume", null],
    ["stopped", "resume", null],
  ];
  for (const [state, event, expected] of cases) {
    assert.equal(m.canTransition(state, event), expected, `${state} --${event}-->`);
  }
});

test("CA-2 applyTransition: start desde error reinicia el progreso desde el principio", () => {
  const m = loadModel();
  const task = baseTask({
    state: "error",
    lastError: { code: "x" },
    pauseReasons: [],
    progress: { termIndex: 2, scrolls: 40, itemsSeen: 12, phase: "scroll" },
  });
  const next = m.applyTransition(task, "start", NOW);
  assert.equal(next.state, "running");
  assert.deepEqual(plain(next.pauseReasons), []);
  assert.equal(next.progress.termIndex, 0);
  assert.equal(next.progress.scrolls, 0);
});

test("CA-2 applyTransition: pause/stop son idempotentes (no-op, sin error)", () => {
  const m = loadModel();
  const paused = m.applyTransition(baseTask({ state: "paused", pauseReasons: ["user"] }), "pause", NOW);
  assert.equal(paused.state, "paused");
  assert.deepEqual(plain(paused.pauseReasons), ["user"]);
  for (const terminal of ["done", "stopped", "blocked", "error"]) {
    const t = m.applyTransition(baseTask({ state: terminal }), "stop", NOW);
    assert.equal(t.state, terminal);
  }
  assert.equal(m.applyTransition(baseTask({ state: "running" }), "resume", NOW), null);
});

test("CA-2 applyTransition: terminal limpia pauseReasons y actualiza updatedAt", () => {
  const m = loadModel();
  const next = m.applyTransition(
    baseTask({ state: "running", pauseReasons: ["page_load"] }),
    "stop",
    NOW,
  );
  assert.equal(next.state, "stopped");
  assert.deepEqual(plain(next.pauseReasons), []);
  assert.equal(next.updatedAt, NOW);
});

/* ------------------------------------------------------------------ */
/* canStart: regla «una tarea activa» (RF-2)                           */
/* ------------------------------------------------------------------ */

test("CA-2 canStart: una sola tarea activa; un segundo arranque se rechaza sin tocar la primera", () => {
  const m = loadModel();
  const { store } = m.normalizeStore(
    {
      schema: m.NAVIGATION_SCHEMA,
      version: 1,
      activeTaskId: "active",
      tasks: [
        baseTask({ id: "active", state: "paused", pauseReasons: ["user"] }),
        baseTask({ id: "other" }),
      ],
    },
    NOW,
  );
  assert.deepEqual(plain(m.canStart(store, "no-existe")), { ok: false, reason: "not_found" });
  assert.deepEqual(plain(m.canStart(store, "active")), { ok: false, reason: "already_active" });
  assert.deepEqual(plain(m.canStart(store, "other")), { ok: false, reason: "task_active" });
  assert.deepEqual(plain(m.canStart(store, "a")), { ok: false, reason: "not_found" });
});

test("CA-2 canStart: pending y error (reinicio manual) arrancan; blocked/done/stopped no", () => {
  const m = loadModel();
  const build = (state) => m.normalizeStore(
    { schema: m.NAVIGATION_SCHEMA, version: 1, tasks: [baseTask({ id: "t", state })] },
    NOW,
  ).store;
  assert.equal(m.canStart(build("pending"), "t").ok, true);
  assert.equal(m.canStart(build("error"), "t").ok, true);
  for (const state of ["blocked", "done", "stopped"]) {
    assert.equal(m.canStart(build(state), "t").ok, false, state);
  }
});

/* ------------------------------------------------------------------ */
/* newTask                                                             */
/* ------------------------------------------------------------------ */

test("newTask: crea una tarea pending con id nav-<ms>-<seq> y límites recortados", () => {
  const m = loadModel();
  const task = m.newTask({
    platform: "facebook",
    kind: "group",
    terms: ["  Mi grupo "],
    nowMs: 1750000000000,
    seq: 3,
    limits: { maxScrolls: 999 },
  });
  assert.equal(task.id, "nav-1750000000000-3");
  assert.equal(task.state, "pending");
  assert.deepEqual(plain(task.terms), ["Mi grupo"]);
  assert.equal(task.limits.maxScrolls, 80);
  assert.equal(task.progress.message, "En espera");

  assert.equal(m.newTask({ platform: "no", kind: "home" }), null);
  assert.equal(m.newTask({ platform: "facebook", kind: "search", terms: [] }), null);
});

/* ------------------------------------------------------------------ */
/* Plataformas fase 1 (ADR-010 §1b)                                   */
/* ------------------------------------------------------------------ */

test("NAVIGATION_PLATFORMS fase 1: facebook con etiqueta y entryUrl (raíz del sitio)", () => {
  const m = loadModel();
  const platforms = plain(m.NAVIGATION_PLATFORMS);
  assert.deepEqual(Object.keys(platforms), ["facebook"]);
  assert.equal(platforms.facebook.entryUrl, "https://www.facebook.com/");
  assert.equal(platforms.facebook.label, "Facebook");
  assert.deepEqual(plain(m.TASK_KINDS), ["search", "profile", "home", "group", "destination"]);
});
