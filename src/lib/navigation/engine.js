/**
 * engine.js — SPEC-031 §4.5/§4.6: motor de navegación acotada
 * ===========================================================
 * Content script: ejecuta planes declarativos sobre los CONTROLES DEL SITIO
 * y desplaza el contenedor de scroll. No extrae posts ni llama a los sinks:
 * la captura la hace el pipeline existente con lo que el sitio cargó
 * (ADR-004/ADR-010 §2).
 *
 * Contrato del adaptador (§4.5): match/getScrollContainer/getItemSelector/
 * search/openProfile/openGroup/isBlocked. Los planes son declarativos
 * (focus/type/press Enter/click/waitFor/wait); el ÚLTIMO paso es el que
 * provoca la navegación del sitio: el motor marca phase "scroll" y
 * expectNavigation ANTES de ejecutarlo.
 *
 * Sin peticiones propias a las APIs de las redes, sin URLs fabricadas, sin
 * recargas, sin teclas simuladas (salvo Enter en el buscador) y sin tocar
 * <video> (Art. I, ADR-010). Cualquier excepción se traga y se convierte en
 * evento `navigation:stalled` — jamás se propaga a la página (Art. V).
 */
/* global SC */

(function () {
  "use strict";

  const VALID_ACTIONS = ["focus", "type", "press", "click", "waitFor", "wait"];
  const STALL_LIMIT = 3; // estancamientos seguidos antes de end_of_feed
  const POLL_MS = 250; // sondeo de waitFor y de ítems nuevos

  // ------------------------------------------------------------------
  // Registro de adaptadores (solo content script, §4.5)
  // ------------------------------------------------------------------

  SC.navigation.adapters = SC.navigation.adapters || {
    _map: {},
    /** Registra o sustituye un adaptador por `id`. */
    register(adapter) {
      if (!adapter || typeof adapter !== "object" || typeof adapter.id !== "string") {
        return false;
      }
      this._map[adapter.id] = adapter;
      return true;
    },
    get(id) {
      return this._map[id] || null;
    },
    ids() {
      return Object.keys(this._map);
    },
  };

  // ------------------------------------------------------------------
  // Motor
  // ------------------------------------------------------------------

  const NavigationEngine = {
    _task: null,
    _adapter: null,
    _opts: null,
    _progress: null,
    _paused: false,
    _stopped: false,
    _disconnected: false,
    _failed: false,
    _expectNavigation: false,
    _observer: null,
    _pendingItems: 0,
    _stallCount: 0,
    _startedAt: 0,
    /** sleep cancelables: Map<resolve, timerId> */
    _sleeps: new Map(),
    _resumeResolver: null,

    /**
     * Arranca o reanuda una tarea. Nunca lanza (Art. V): devuelve cuando la
     * tarea termina, se bloquea, se estanca, se para o se desconecta.
     * @param {object} task tarea normalizada (task-model)
     * @param {object} adapter adaptador registrado de la plataforma
     * @param {object} options { win, onEvent, setTimeout, clearTimeout,
     *   now, rng, MutationObserver, stallMs }
     */
    async run(task, adapter, options) {
      const o = options && typeof options === "object" ? options : {};
      if (!o.win) return;
      this._opts = {
        win: o.win,
        onEvent: typeof o.onEvent === "function" ? o.onEvent : function () {},
        setTimeout: typeof o.setTimeout === "function" ? o.setTimeout : setTimeout,
        clearTimeout: typeof o.clearTimeout === "function" ? o.clearTimeout : clearTimeout,
        now: typeof o.now === "function" ? o.now : function () { return Date.now(); },
        rng: typeof o.rng === "function" ? o.rng : Math.random,
        MutationObserver: o.MutationObserver || o.win.MutationObserver,
        stallMs: typeof o.stallMs === "number" && Number.isFinite(o.stallMs) ? o.stallMs : 8000,
      };
      this._task = task;
      this._adapter = adapter;
      this._paused = false;
      this._stopped = false;
      this._disconnected = false;
      this._failed = false;
      this._expectNavigation = false;
      this._pendingItems = 0;
      this._stallCount = 0;
      this._startedAt = this._opts.now();
      this._progress = {
        termIndex: 0, phase: "plan", planStep: 0, actions: 0, scrolls: 0,
        itemsSeen: 0, elapsedMs: 0, pageLoads: 0, message: "En espera",
      };
      if (task && task.progress) {
        for (const k of Object.keys(this._progress)) {
          if (typeof task.progress[k] === "number") this._progress[k] = task.progress[k];
        }
      }
      try {
        await this._main();
      } catch (e) {
        this._emitStalled("exception", { detail: String((e && e.message) || e) });
        this.disconnect();
      }
    },

    // ---- control desde el puente (§4.6) ----

    /** Suspende sin perder progreso; cancela temporizadores (RNF-4). */
    pause() {
      if (this._stopped || this._disconnected || this._paused) return;
      this._paused = true;
      this._cancelSleeps();
      this._detachObserver();
      this._emitProgress();
    },

    /** Reanuda desde el progreso conservado. */
    resume() {
      if (!this._paused || this._stopped || this._disconnected) return;
      this._paused = false;
      const r = this._resumeResolver;
      this._resumeResolver = null;
      if (r) r();
    },

    /** Terminal: el puente lo usa ante NAV_STOP del gestor. */
    stop() {
      if (this._stopped) return;
      this._stopped = true;
      const r = this._resumeResolver;
      this._resumeResolver = null;
      if (r) r();
      this.disconnect();
    },

    /** Obligatorio e idempotente (RF-5): desconecta y deja de emitir. */
    disconnect() {
      this._detachObserver();
      this._cancelSleeps();
      this._disconnected = true;
    },

    // ---- bucle principal ----

    async _main() {
      const win = this._opts.win;
      if (!this._adapter || typeof this._adapter.match !== "function" ||
          !this._adapter.match(win.location.href)) {
        this._emitStalled("wrong_page");
        return;
      }
      const wall = this._safeIsBlocked();
      if (wall.blocked) {
        this._emit("navigation:blocked", { code: wall.code || "blocked" });
        this.disconnect(); // sin ejecutar ni un paso (RF-6)
        return;
      }

      // home/destination: un "término" virtual sin plan (directo a scroll).
      const terms = this._task.terms && this._task.terms.length
        ? this._task.terms.slice()
        : [null];
      for (let i = this._progress.termIndex; i < terms.length; i++) {
        if (this._stopped || this._disconnected) return;
        this._progress.termIndex = i;
        await this._runTerm(terms[i]);
        if (this._stopped || this._disconnected || this._failed) return;
      }
      this._emitDone("completed");
    },

    async _runTerm(term) {
      const kind = this._task.kind;
      // Reanudación tras una carga del propio sitio (NAV_RUN resume:true):
      // si el progreso quedó en fase "scroll", el plan NO se repite (§4.4) —
      // así el buscador no se vuelve a enviar al recargar la página.
      const resumingScroll = this._progress.phase === "scroll";
      if (!resumingScroll) {
        this._progress.phase = "plan";
        this._progress.planStep = 0;
      }
      this._stallCount = 0;
      this._pendingItems = 0;
      this._emitProgress();

      if (!resumingScroll && (kind === "search" || kind === "profile" || kind === "group")) {
        const fn = kind === "search"
          ? this._adapter.search
          : kind === "profile"
            ? this._adapter.openProfile
            : this._adapter.openGroup;
        if (typeof fn !== "function") {
          this._emitStalled("unsupported_kind");
          this._failed = true;
          return;
        }
        let plan = null;
        try {
          plan = fn(term);
        } catch (e) {
          this._emitStalled("exception", { detail: String((e && e.message) || e) });
          this._failed = true;
          return;
        }
        const problem = validatePlan(plan);
        if (problem) {
          this._emitStalled("exception", { detail: problem });
          this._failed = true;
          return;
        }
        const ok = await this._execPlan(plan.steps);
        if (!ok || this._stopped || this._disconnected) return;
      }
      await this._scrollPhase();
    },

    /**
     * Ejecuta los pasos del plan en orden. Antes de cada paso espera un
     * retardo aleatorio en [minDelayMs, maxDelayMs] (RF-3, inyectable).
     * Antes del ÚLTIMO paso marca phase "scroll" + expectNavigation (§4.5).
     */
    async _execPlan(steps) {
      for (let s = 0; s < steps.length; s++) {
        if (this._stopped || this._disconnected) return false;
        if (this._paused) {
          await this._awaitResume();
          if (this._stopped || this._disconnected) return false;
        }
        if (s === steps.length - 1) {
          this._progress.phase = "scroll";
          this._expectNavigation = true;
          this._emitProgress(); // ANTES de ejecutar el paso que navega
        }
        if (!(await this._delayRandom())) {
          if (this._paused) { s -= 1; continue; } // suspendido: repetir el paso al reanudar
          return false; // stop o disconnect
        }
        try {
          const stepOk = await this._execStep(steps[s]);
          if (stepOk === false) return false; // término abortado (wait_timeout)
        } catch (e) {
          this._emitStalled("exception", { detail: String((e && e.message) || e) });
          this._failed = true;
          this.disconnect();
          return false;
        }
        this._progress.planStep = s + 1;
        this._progress.actions += 1;
        this._emitProgress();
        const wall = this._safeIsBlocked();
        if (wall.blocked) {
          this._emit("navigation:blocked", { code: wall.code || "blocked" });
          this._failed = true;
          this.disconnect();
          return false;
        }
      }
      return true;
    },

    async _execStep(step) {
      const win = this._opts.win;
      const doc = win.document;
      switch (step.action) {
        case "focus": {
          const el = doc.querySelector(step.selector);
          if (!el) throw new Error("selector no encontrado (focus): " + step.selector);
          el.focus();
          return;
        }
        case "type": {
          const el = doc.querySelector(step.selector);
          if (!el) throw new Error("selector no encontrado (type): " + step.selector);
          el.value = step.text;
          el.dispatchEvent(new win.Event("input", { bubbles: true }));
          el.dispatchEvent(new win.Event("change", { bubbles: true }));
          return;
        }
        case "press": {
          if (step.key !== "Enter") throw new Error("tecla no permitida: " + step.key);
          const el = doc.querySelector(step.selector);
          if (!el) throw new Error("selector no encontrado (press): " + step.selector);
          for (const type of ["keydown", "keypress", "keyup"]) {
            el.dispatchEvent(new win.KeyboardEvent(type, { key: "Enter", bubbles: true }));
          }
          return;
        }
        case "click": {
          const el = doc.querySelector(step.selector);
          if (!el) throw new Error("selector no encontrado (click): " + step.selector);
          el.click();
          return;
        }
        case "waitFor": {
          const deadline = this._opts.now() + (step.timeoutMs || 5000);
          while (this._opts.now() < deadline) {
            if (this._stopped || this._disconnected) return;
            if (this._paused) await this._awaitResume();
            if (doc.querySelector(step.selector)) return;
            const gate = await this._sleep(POLL_MS);
            if (!gate) return; // pausa/stop: el bucle exterior re-evalúa
          }
          // wait_timeout cierra el TÉRMINO como aviso (no es un error de
          // entrega, §4.7); el plan se aborta sin marcar la tarea fallida.
          this._emitStalled("wait_timeout");
          return false;
        }
        case "wait": {
          await this._delayRandom(Math.max(0, step.ms | 0) || 0);
          return;
        }
        default:
          throw new Error("acción de plan desconocida: " + step.action);
      }
    },

    // ---- scroll y detección de contenido (§4.6.3/§4.6.4) ----

    async _scrollPhase() {
      const win = this._opts.win;
      const doc = win.document;
      const container = this._safeGetScrollContainer(doc);
      if (!container) {
        this._emitStalled("no_container");
        this._failed = true;
        return;
      }
      this._progress.phase = "scroll";
      this._emitProgress();
      this._attachObserver(container, doc);

      while (!this._stopped && !this._disconnected) {
        if (this._paused) {
          await this._awaitResume();
          if (this._stopped || this._disconnected) break;
        }
        // Límites duros antes de cada acción (RF-4).
        this._progress.elapsedMs = Math.max(0, this._opts.now() - this._startedAt);
        if (this._progress.elapsedMs >= this._task.limits.maxDurationMs) {
          this._emitDone("limit_duration");
          break;
        }
        if (this._progress.scrolls >= this._task.limits.maxScrolls) {
          this._emitDone("limit_scrolls");
          break;
        }
        const wall = this._safeIsBlocked();
        if (wall.blocked) {
          this._emit("navigation:blocked", { code: wall.code || "blocked" });
          this._failed = true;
          break;
        }
        if (!(await this._delayRandom())) {
          if (this._paused) continue; // suspendido: re-evaluar arriba
          break; // stop o disconnect
        }

        this._scrollTick(container, win);
        this._progress.scrolls += 1;

        const res = await this._awaitNewItems(this._opts.stallMs);
        if (res.aborted) {
          if (this._paused) continue; // suspendido: no cuenta estancamiento
          break; // stop o disconnect
        }
        if (res.count > 0) {
          this._stallCount = 0;
          this._progress.itemsSeen += res.count;
          this._emit("navigation:item_visible", { termIndex: this._progress.termIndex, count: res.count });
        } else {
          this._stallCount += 1;
          if (this._stallCount >= STALL_LIMIT) {
            this._emitStalled("end_of_feed");
            break;
          }
        }
        this._progress.elapsedMs = Math.max(0, this._opts.now() - this._startedAt);
        this._emitProgress();
      }
      this._detachObserver();
    },

    /** Avanza el 90 % de la altura visible (mín. 300 px) con scrollTop/scrollTo. */
    _scrollTick(container, win) {
      try {
        if (container === win || container === win.document.documentElement) {
          const viewport = win.innerHeight || 0;
          const stepPx = Math.max(300, Math.round(viewport * 0.9));
          win.scrollTo(0, (win.scrollY || 0) + stepPx);
        } else {
          const viewport = container.clientHeight || 0;
          const stepPx = Math.max(300, Math.round(viewport * 0.9));
          container.scrollTop = (container.scrollTop || 0) + stepPx;
        }
      } catch (e) { /* el sitio pudo desmontar el contenedor: la siguiente ronda decide */ }
    },

    _attachObserver(container, doc) {
      if (typeof this._opts.MutationObserver !== "function") return;
      const sel = this._adapter.getItemSelector();
      if (typeof sel !== "string" || !sel) return;
      try {
        this._observer = new this._opts.MutationObserver((mutations) => {
          let count = 0;
          for (const m of mutations) {
            for (const node of m.addedNodes) {
              if (node && node.nodeType === 1 && typeof node.matches === "function" && node.matches(sel)) {
                count += 1;
              }
            }
          }
          if (count > 0) this._pendingItems += count;
        });
        this._observer.observe(container, { childList: true, subtree: true });
      } catch (e) {
        this._observer = null;
      }
    },

    _detachObserver() {
      if (this._observer) {
        try { this._observer.disconnect(); } catch (e) { /* ya desconectado */ }
        this._observer = null;
      }
    },

    /**
     * Espera hasta `stallMs` a que el observer apunte nodos nuevos que casen
     * con getItemSelector(). Devuelve {count, aborted}; 3 estancamientos
     * seguidos cierran el término (lo decide el bucle principal).
     */
    async _awaitNewItems(stallMs) {
      const deadline = this._opts.now() + stallMs;
      while (true) {
        if (this._pendingItems > 0) {
          const count = this._pendingItems;
          this._pendingItems = 0;
          return { count, aborted: false };
        }
        if (this._opts.now() >= deadline) return { count: 0, aborted: false };
        if (this._stopped || this._disconnected) return { count: 0, aborted: true };
        if (this._paused) {
          await this._awaitResume();
          if (this._stopped || this._disconnected) return { count: 0, aborted: true };
        }
        const alive = await this._sleep(Math.min(POLL_MS, Math.max(1, deadline - this._opts.now())));
        if (!alive) return { count: 0, aborted: true }; // pausa: no cuenta estancamiento
      }
    },

    // ---- utilidades ----

    /**
     * Retardo aleatorio en [minDelayMs, maxDelayMs] antes de cada acción.
     * Devuelve false si la espera se cortó por pausa/stop.
     */
    async _delayRandom(fixedMs) {
      const limits = (this._task && this._task.limits) || { minDelayMs: 1500, maxDelayMs: 3000 };
      const min = Math.max(0, limits.minDelayMs);
      const max = Math.max(min, limits.maxDelayMs);
      const ms = typeof fixedMs === "number" ? fixedMs : min + this._opts.rng() * (max - min);
      return this._sleep(ms);
    },

    /** Duerme `ms`; devuelve false si pausa/stop canceló el sueño. */
    _sleep(ms) {
      return new Promise((resolve) => {
        const id = this._opts.setTimeout(() => {
          this._sleeps.delete(resolve);
          resolve(true);
        }, Math.max(0, ms));
        this._sleeps.set(resolve, id);
      });
    },

    _cancelSleeps() {
      for (const [resolve, id] of this._sleeps) {
        try { this._opts.clearTimeout(id); } catch (e) { /* id inválido */ }
        resolve(false);
      }
      this._sleeps.clear();
    },

    /** Espera bloqueada sin temporizadores hasta que resume() o stop() la abren. */
    _awaitResume() {
      return new Promise((resolve) => {
        this._resumeResolver = resolve;
      });
    },

    _safeIsBlocked() {
      try {
        const res = this._adapter.isBlocked(this._opts.win.document);
        if (res && typeof res === "object") return res;
        return { blocked: false };
      } catch (e) {
        return { blocked: false }; // isBlocked conservador: un fallo NO es un muro
      }
    },

    _safeGetScrollContainer(doc) {
      try {
        return this._adapter.getScrollContainer(doc);
      } catch (e) {
        return null;
      }
    },

    _emit(type, payload) {
      if (this._disconnected || !this._task) return;
      const event = {
        type,
        taskId: this._task.id,
        platform: this._task.platform,
        ...(payload || {}),
      };
      try {
        const res = this._opts.onEvent(event);
        if (res && typeof res.catch === "function") res.catch(function () {});
      } catch (e) { /* emitir jamás lanza hacia la página (Art. V) */ }
    },

    _emitProgress() {
      if (!this._progress) return;
      this._progress.elapsedMs = Math.max(0, this._opts.now() - this._startedAt);
      const payload = {
        termIndex: this._progress.termIndex,
        phase: this._progress.phase,
        planStep: this._progress.planStep,
        actions: this._progress.actions,
        scrolls: this._progress.scrolls,
        itemsSeen: this._progress.itemsSeen,
        elapsedMs: this._progress.elapsedMs,
        pageLoads: this._progress.pageLoads,
      };
      if (this._expectNavigation) payload.expectNavigation = true;
      this._emit("navigation:progress", payload);
    },

    _emitStalled(reason, extra) {
      this._emit("navigation:stalled", {
        termIndex: this._progress ? this._progress.termIndex : 0,
        reason,
        scrolls: this._progress ? this._progress.scrolls : 0,
        ...(extra || {}),
      });
    },

    _emitDone(reason) {
      this._expectNavigation = false;
      this._emit("navigation:done", { reason });
      this.disconnect(); // done/blocked/error/stop → disconnect (RF-5)
    },
  };

  /**
   * Valida un plan declarativo (§4.5): acciones conocidas, `press` solo
   * Enter, campos mínimos. Devuelve null si es válido o el motivo.
   */
  function validatePlan(plan) {
    if (!plan || typeof plan !== "object" || !Array.isArray(plan.steps)) {
      return "plan sin steps";
    }
    for (const step of plan.steps) {
      if (!step || typeof step !== "object" || !VALID_ACTIONS.includes(step.action)) {
        return "acción desconocida";
      }
      if (step.action === "press" && step.key !== "Enter") {
        return "tecla no permitida";
      }
      if (["focus", "type", "press", "click", "waitFor"].includes(step.action) &&
          typeof step.selector !== "string") {
        return "paso sin selector";
      }
    }
    return null;
  }

  SC.navigation.engine = NavigationEngine;
})();
