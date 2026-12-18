/**
 * task-model.js — SPEC-031 §4.3/§4.4: modelo de tareas de navegación
 * =================================================================
 * Funciones PURAS (sin `browser.*`, sin DOM, sin red) para:
 *   - normalizar/migrar el store `social-crawler/navigation-tasks@1`
 *     (clave de storage: `sc_navigation_tasks`);
 *   - recortar los límites duros a los topes de ADR-010;
 *   - validar las transiciones de la máquina de estados §4.4.
 *
 * Orígenes por plataforma (ADR-010 §1b): kinds `search` (palabras clave/
 * etiquetas), `home` (feed del usuario), `profile` (vía buscador), `group`
 * (grupos de la cuenta) y `destination` (destino público configurado).
 *
 * Sin secretos: los términos y nombres de grupo son datos del usuario
 * (Art. III); viven solo en `storage.local` y se borran con la tarea.
 */
/* global SC */

(function () {
  "use strict";

  const NAVIGATION_SCHEMA = "social-crawler/navigation-tasks@1";
  const NAVIGATION_STORE_KEY = "sc_navigation_tasks";

  /**
   * Plataformas con navegación. La lista vive aquí (no en el registro de
   * content scripts) porque el gestor necesita la `entryUrl` ANTES de que
   * exista el content script de la red (SPEC-031 §4.3).
   * Fase 1: piloto Facebook (SPEC-034). Mastodon entra con SPEC-033.
   */
  const NAVIGATION_PLATFORMS = {
    facebook: { id: "facebook", label: "Facebook", entryUrl: "https://www.facebook.com/" },
  };

  /** Kinds válidos (orígenes de ADR-010 §1b). */
  const TASK_KINDS = ["search", "profile", "home", "group", "destination"];

  /** Kinds que exigen ≥ 1 término; `home` y `destination` lo normalizan a []. */
  const KINDS_WITH_TERMS = ["search", "profile", "group"];

  const TERMINAL_STATES = ["blocked", "done", "stopped", "error"];
  const ACTIVE_STATES = ["running", "paused"];
  const PAUSE_REASONS = [
    "user", "visibility", "popup", "tab_closed", "left_site", "page_load", "background_restart",
  ];
  const PROGRESS_PHASES = ["plan", "scroll"];

  /** Topes duros de ADR-010 (§1/§4.8); los valores son configurables DENTRO de ellos. */
  const DEFAULT_LIMITS = { minDelayMs: 1500, maxDelayMs: 3000, maxDurationMs: 600000, maxScrolls: 80 };

  const MAX_TERMS = 20;
  const MAX_TERM_CHARS = 200;

  // ------------------------------------------------------------------
  // Límites
  // ------------------------------------------------------------------

  function clampNumber(value, min, max, fallback) {
    const n = typeof value === "number" && Number.isFinite(value) ? value : fallback;
    return Math.min(max, Math.max(min, n));
  }

  /**
   * Recorta los límites a los topes de SPEC-031 §4.3. Valores inválidos →
   * defaults. `maxDelayMs` nunca queda por debajo de `minDelayMs`.
   * @param {object} [raw]
   * @returns {{minDelayMs:number, maxDelayMs:number, maxDurationMs:number, maxScrolls:number}}
   */
  function clampLimits(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const minDelayMs = clampNumber(r.minDelayMs, 1500, 3000, DEFAULT_LIMITS.minDelayMs);
    let maxDelayMs = clampNumber(r.maxDelayMs, 1500, 3000, DEFAULT_LIMITS.maxDelayMs);
    if (maxDelayMs < minDelayMs) maxDelayMs = minDelayMs;
    const maxDurationMs = clampNumber(r.maxDurationMs, 60000, 600000, DEFAULT_LIMITS.maxDurationMs);
    const maxScrolls = Math.round(clampNumber(r.maxScrolls, 1, 80, DEFAULT_LIMITS.maxScrolls));
    return { minDelayMs, maxDelayMs, maxDurationMs, maxScrolls };
  }

  // ------------------------------------------------------------------
  // Normalización de tareas
  // ------------------------------------------------------------------

  function isIsoString(s) {
    return typeof s === "string" && !Number.isNaN(Date.parse(s));
  }

  /**
   * Términos válidos: strings recortados, no vacíos, ≤ MAX_TERMS elementos y
   * ≤ MAX_TERM_CHARS caracteres cada uno. `home`/`destination` → [].
   * Devuelve `{ ok, terms }`; si `ok` es false, la tarea se descarta (nunca
   * se truncan datos del usuario en silencio).
   */
  function normalizeTerms(raw, kind) {
    if (!KINDS_WITH_TERMS.includes(kind)) return { ok: true, terms: [] };
    if (!Array.isArray(raw) || raw.length === 0) return { ok: false, terms: [] };
    if (raw.length > MAX_TERMS) return { ok: false, terms: [] };
    const terms = [];
    for (const t of raw) {
      if (typeof t !== "string") return { ok: false, terms: [] };
      const trimmed = t.trim();
      if (!trimmed || trimmed.length > MAX_TERM_CHARS) return { ok: false, terms: [] };
      terms.push(trimmed);
    }
    return { ok: true, terms };
  }

  function normalizeProgress(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const num = (v, fallback) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
    return {
      termIndex: num(r.termIndex, 0),
      phase: PROGRESS_PHASES.includes(r.phase) ? r.phase : "plan",
      planStep: num(r.planStep, 0),
      actions: num(r.actions, 0),
      scrolls: num(r.scrolls, 0),
      itemsSeen: num(r.itemsSeen, 0),
      elapsedMs: num(r.elapsedMs, 0),
      pageLoads: num(r.pageLoads, 0),
      message: typeof r.message === "string" ? r.message : "En espera",
    };
  }

  function normalizePauseReasons(raw, state) {
    if (TERMINAL_STATES.includes(state)) return [];
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    for (const reason of raw) {
      if (PAUSE_REASONS.includes(reason) && !seen.has(reason)) {
        seen.add(reason);
        out.push(reason);
      }
    }
    return out;
  }

  /**
   * Normaliza una tarea cruda. Devuelve `{ ok, task, reason }`; `reason`
   * explica el descarte cuando `ok` es false (SPEC-031 §4.3: "se descarta y
   * se anota el descarte").
   * @param {object} raw
   * @param {string} now ISO-8601 (reloj inyectable para tests)
   */
  function normalizeTask(raw, now) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, reason: "invalid_task" };
    }
    if (typeof raw.id !== "string" || !raw.id.trim()) return { ok: false, reason: "invalid_id" };
    const platform = NAVIGATION_PLATFORMS[raw.platform] ? raw.platform : null;
    if (!platform) return { ok: false, reason: "invalid_platform" };
    if (!TASK_KINDS.includes(raw.kind)) return { ok: false, reason: "invalid_kind" };

    const termsResult = normalizeTerms(raw.terms, raw.kind);
    if (!termsResult.ok) return { ok: false, reason: "invalid_terms" };

    // `destinationId` solo tiene sentido para `destination`; el gestor
    // valida al ARRANCAR que exista en config.navigation.destinations
    // (error `destination_missing`; la tarea no se borra aquí).
    const destinationId =
      raw.kind === "destination" && typeof raw.destinationId === "string" && raw.destinationId.trim()
        ? raw.destinationId
        : null;

    let state = typeof raw.state === "string" ? raw.state : null;
    let lastError =
      raw.lastError && typeof raw.lastError === "object" && !Array.isArray(raw.lastError)
        ? { code: String(raw.lastError.code || "unknown"), message: raw.lastError.message || null }
        : null;
    if (!["pending", "running", "paused", ...TERMINAL_STATES].includes(state)) {
      state = "stopped";
      lastError = { code: "migrated_unknown_state", message: null };
    }

    // Una tarea cargada en running nunca se autoarranca (SPEC-031 §4.3).
    const pauseReasons = normalizePauseReasons(raw.pauseReasons, state);
    if (state === "running") {
      state = "paused";
      if (!pauseReasons.includes("background_restart")) pauseReasons.push("background_restart");
    }

    return {
      ok: true,
      task: {
        id: raw.id,
        platform,
        kind: raw.kind,
        terms: termsResult.terms,
        destinationId,
        state,
        pauseReasons,
        progress: normalizeProgress(raw.progress),
        limits: clampLimits(raw.limits),
        lastError,
        createdAt: isIsoString(raw.createdAt) ? raw.createdAt : now,
        updatedAt: isIsoString(raw.updatedAt) ? raw.updatedAt : now,
      },
    };
  }

  // ------------------------------------------------------------------
  // Normalización del store
  // ------------------------------------------------------------------

  function emptyStore() {
    return { schema: NAVIGATION_SCHEMA, version: 1, activeTaskId: null, tasks: [] };
  }

  /**
   * Normaliza el store completo `sc_navigation_tasks`.
   * @param {*} raw lo que hubiera en storage (puede no existir).
   * @param {string} [now] ISO-8601; por defecto la hora actual.
   * @returns {{ store: object, discarded: Array<{id:string|null, reason:string}> }}
   */
  function normalizeStore(raw, now) {
    const nowIso = isIsoString(now) ? now : new Date().toISOString();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { store: emptyStore(), discarded: [] };
    }
    if (raw.schema !== NAVIGATION_SCHEMA || raw.version !== 1) {
      // Versión nueva futura → migración explícita (Art. VII); hoy: vacío.
      return { store: emptyStore(), discarded: [] };
    }

    const tasks = [];
    const discarded = [];
    const ids = new Set();
    if (Array.isArray(raw.tasks)) {
      for (const rawTask of raw.tasks) {
        const res = normalizeTask(rawTask, nowIso);
        if (!res.ok) {
          discarded.push({ id: rawTask && rawTask.id != null ? String(rawTask.id) : null, reason: res.reason });
          continue;
        }
        if (ids.has(res.task.id)) {
          discarded.push({ id: res.task.id, reason: "duplicate_id" });
          continue;
        }
        ids.add(res.task.id);
        tasks.push(res.task);
      }
    }

    // Una sola tarea no terminal (running/paused): la que apunte
    // activeTaskId (o la más reciente); las demás → stopped/orphaned_task.
    let activeTaskId =
      typeof raw.activeTaskId === "string" && ids.has(raw.activeTaskId) ? raw.activeTaskId : null;
    const nonTerminal = tasks.filter((t) => ACTIVE_STATES.includes(t.state));
    if (nonTerminal.length > 1) {
      let keep = nonTerminal.find((t) => t.id === activeTaskId);
      if (!keep) {
        keep = nonTerminal.reduce((a, b) => (a.updatedAt >= b.updatedAt ? a : b));
      }
      for (const t of nonTerminal) {
        if (t === keep) continue;
        t.state = "stopped";
        t.pauseReasons = [];
        t.lastError = { code: "orphaned_task", message: null };
        t.updatedAt = nowIso;
      }
      activeTaskId = keep.id;
    }

    // activeTaskId debe apuntar a una tarea running/paused; si no, null.
    if (activeTaskId) {
      const active = tasks.find((t) => t.id === activeTaskId);
      if (!active || !ACTIVE_STATES.includes(active.state)) activeTaskId = null;
    }

    tasks.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
    return { store: { schema: NAVIGATION_SCHEMA, version: 1, activeTaskId, tasks }, discarded };
  }

  // ------------------------------------------------------------------
  // Máquina de estados (§4.4)
  // ------------------------------------------------------------------

  const TRANSITIONS = {
    // pending→error: fallo al ARRANCAR (content_unavailable,
    // destination_missing, SPEC-031 §4.7); el usuario puede reiniciar.
    pending: { start: "running", error: "error" },
    running: { pause: "paused", stop: "stopped", blocked: "blocked", done: "done", error: "error" },
    paused: { resume: "running", stop: "stopped" },
    // `error` es terminal pero el usuario puede volver a INICIAR la misma
    // tarea desde el principio (nunca es un reintento automático).
    error: { start: "running" },
  };

  /**
   * Estado destino de `event` desde `state`, o null si la transición no
   * existe. `pause` sobre `paused` y `stop` sobre un estado terminal son
   * no-ops idempotentes (van por `applyTransition`).
   */
  function canTransition(state, event) {
    const row = TRANSITIONS[state];
    return row && row[event] ? row[event] : null;
  }

  /**
   * Aplica una transición a una tarea (pura: devuelve una copia).
   * No-ops idempotentes: `pause` en `paused`, `stop` en un terminal.
   * `start` desde `error` reinicia desde el principio (progreso a cero).
   * Devuelve la nueva tarea o null si la transición es inválida.
   * @param {object} task tarea normalizada
   * @param {string} event start|pause|resume|stop|blocked|done|error
   * @param {string} now ISO-8601
   * @param {object} [extra] campos a sobrescribir (p. ej. lastError)
   */
  function applyTransition(task, event, now, extra) {
    const target = canTransition(task.state, event);
    const isNoop =
      (event === "pause" && task.state === "paused") ||
      (event === "stop" && TERMINAL_STATES.includes(task.state));
    if (!target && !isNoop) return null;

    const next = {
      ...task,
      pauseReasons: task.pauseReasons.slice(),
      progress: { ...task.progress },
      ...(extra || {}),
      updatedAt: isIsoString(now) ? now : task.updatedAt,
    };

    if (isNoop) return next;
    next.state = target;
    if (TERMINAL_STATES.includes(target)) next.pauseReasons = [];
    if (event === "start") {
      // Arranque limpio (desde pending o reinicio desde error): desde el
      // principio, sin razones de pausa heredadas.
      next.pauseReasons = [];
      next.progress = normalizeProgress(null);
    }
    return next;
  }

  /**
   * ¿Puede arrancar `taskId`? Regla «una tarea activa» (RF-2).
   * @returns {{ok: boolean, reason?: string}}
   */
  function canStart(store, taskId) {
    const task = store.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, reason: "not_found" };
    if (ACTIVE_STATES.includes(task.state)) return { ok: false, reason: "already_active" };
    if (task.state === "blocked" || task.state === "done" || task.state === "stopped") {
      return { ok: false, reason: "not_startable" };
    }
    // pending o error (reinicio manual)
    if (store.activeTaskId && store.activeTaskId !== taskId) {
      const active = store.tasks.find((t) => t.id === store.activeTaskId);
      if (active && ACTIVE_STATES.includes(active.state)) return { ok: false, reason: "task_active" };
    }
    return { ok: true };
  }

  /**
   * Crea una tarea nueva normalizada (pending). Devuelve null si los datos
   * de entrada son inválidos (el gestor traduce eso a un error de UI).
   * @param {object} params { platform, kind, terms, destinationId?, limits?, nowMs, seq }
   */
  function newTask(params) {
    const p = params && typeof params === "object" ? params : {};
    if (!NAVIGATION_PLATFORMS[p.platform] || !TASK_KINDS.includes(p.kind)) return null;
    const termsResult = normalizeTerms(p.terms, p.kind);
    if (!termsResult.ok) return null;
    const nowMs = typeof p.nowMs === "number" && Number.isFinite(p.nowMs) ? p.nowMs : Date.now();
    const seq = typeof p.seq === "number" && Number.isFinite(p.seq) ? p.seq : 1;
    const createdAt = new Date(nowMs).toISOString();
    return {
      id: `nav-${nowMs}-${seq}`,
      platform: p.platform,
      kind: p.kind,
      terms: termsResult.terms,
      destinationId: p.kind === "destination" && typeof p.destinationId === "string" && p.destinationId.trim()
        ? p.destinationId
        : null,
      state: "pending",
      pauseReasons: [],
      progress: normalizeProgress(null),
      limits: clampLimits(p.limits),
      lastError: null,
      createdAt,
      updatedAt: createdAt,
    };
  }

  // ------------------------------------------------------------------
  // Exposición (namespace.js va antes en el manifest)
  // ------------------------------------------------------------------

  SC.navigation.model = {
    NAVIGATION_SCHEMA,
    NAVIGATION_STORE_KEY,
    NAVIGATION_PLATFORMS,
    TASK_KINDS,
    KINDS_WITH_TERMS,
    PAUSE_REASONS,
    TERMINAL_STATES,
    ACTIVE_STATES,
    DEFAULT_LIMITS,
    MAX_TERMS,
    MAX_TERM_CHARS,
    clampLimits,
    normalizeStore,
    normalizeTask,
    canTransition,
    applyTransition,
    canStart,
    newTask,
  };
})();
