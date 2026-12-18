/**
 * navigation-manager.js — SPEC-031 §4.7: gestor de tareas de navegación
 * =====================================================================
 * Background: guarda las tareas (`sc_navigation_tasks`), aplica la política
 * de una sola tarea activa, resuelve la pestaña, controla los límites,
 * pausa/reanuda y registra errores. El motor (content script) ejecuta.
 *
 * T2 (esta entrega): la capa de store.
 *   - `init()`: carga `sc_navigation_tasks`, lo normaliza con el modelo puro
 *     (`SC.navigation.model`) y persiste de inmediato si la normalización
 *     cambió algo (p. ej. `running` → `paused` con `background_restart`:
 *     nunca se autoarranca tras reiniciar el background).
 *   - Guardado con *throttle* (≤ 1 vez/s) para el progreso; los CAMBIOS DE
 *     ESTADO se escriben sin esperar (`saveNow()`); `storage.local.set`
 *     nunca bloquea el bucle (promesas, sin await del llamante).
 *
 * Sin secretos: solo tareas (términos del usuario = datos, Art. III).
 */
/* global browser, SC */

const NavigationManager = {
  /** @type {object} store normalizado en memoria */
  _store: null,
  _dirty: false,
  _saveTimer: null,
  _lastWriteAt: 0,
  _throttleMs: 1000,
  /** inyectables para tests */
  _nowMs: () => Date.now(),
  _nowIso: () => new Date().toISOString(),
  _setTimeout: (...args) => setTimeout(...args),
  _clearTimeout: (...args) => clearTimeout(...args),

  // ---- estado de ejecución (T3) ----
  _browser: null,
  _model: null,
  /** pestaña asociada a la tarea activa (solo en memoria; §4.7) */
  _tabId: null,
  _watchdog: null,
  _taskSeq: 0,

  /**
   * Carga y normaliza el store. Devuelve `{ store, discarded, migrated }`
   * (`discarded`: tareas inválidas descartadas por el modelo; `migrated`:
   * true si la normalización cambió el estado guardado y se reescribió).
   * @param {object} [opts] { browser, model, throttleMs, nowMs, nowIso, timers }
   */
  async init(opts) {
    opts = opts || {};
    const b = opts.browser || (typeof browser !== "undefined" ? browser : null);
    if (!b || !b.storage || !b.storage.local) {
      throw new Error("navigation-manager: browser.storage.local no disponible");
    }
    this._browser = b;
    this._model = opts.model || SC.navigation.model;
    this._throttleMs = typeof opts.throttleMs === "number" ? opts.throttleMs : 1000;
    if (typeof opts.nowMs === "function") this._nowMs = opts.nowMs;
    if (typeof opts.nowIso === "function") this._nowIso = opts.nowIso;
    if (opts.timers && typeof opts.timers.setTimeout === "function") {
      this._setTimeout = opts.timers.setTimeout;
      this._clearTimeout = opts.timers.clearTimeout;
    }

    const key = this._model.NAVIGATION_STORE_KEY;
    const got = await b.storage.local.get(key);
    const raw = got ? got[key] : undefined;
    const { store, discarded } = this._model.normalizeStore(raw, this._nowIso());
    this._store = store;

    // Solo hay "migración" si HABÍA algo guardado y la normalización lo
    // cambió (running→paused, descartes, esquema desconocido, campos
    // extra podados). Comparación canónica (claves ordenadas) para no
    // reescribir por diferencias cosméticas del JSON guardado.
    const canonical = (v) => {
      if (Array.isArray(v)) return v.map(canonical);
      if (v && typeof v === "object") {
        const out = {};
        for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
        return out;
      }
      return v;
    };
    const migrated =
      raw !== undefined &&
      raw !== null &&
      JSON.stringify(canonical(raw)) !== JSON.stringify(canonical(store));
    if (migrated) {
      this._dirty = true;
      await this._commit(); // migración (running→paused, descartes) ya, sin throttle
    }
    return { store: this.getStore(), discarded, migrated };
  },

  /** Copia profunda del store en memoria: el llamante no puede mutarlo. */
  getStore() {
    return JSON.parse(JSON.stringify(this._store));
  },

  /**
   * Sustituye el store completo (solo con un store ya normalizado por el
   * modelo) y programa el guardado con throttle. Los CAMBIOS DE ESTADO deben
   * llamar después a `saveNow()` (§4.7: en cada cambio de estado se escribe).
   * @param {object} store
   */
  setStore(store) {
    this._store = store;
    this._scheduleSave();
  },

  /**
   * Cambio de estado (create/start/pause/stop/…): marca dirty y escribe YA,
   * sin esperar el throttle (§4.7: en cada cambio de estado se escribe).
   */
  async _commit() {
    this._dirty = true;
    await this.saveNow();
  },

  /** Programación con throttle: ≤ 1 escritura/s (progreso, §4.7). */
  _scheduleSave() {
    this._dirty = true;
    if (this._saveTimer) return;
    const wait = Math.max(0, this._lastWriteAt + this._throttleMs - this._nowMs());
    this._saveTimer = this._setTimeout(() => {
      this._saveTimer = null;
      this.saveNow();
    }, wait);
  },

  /**
   * Escribe ya (cambios de estado y migraciones) y cancela el timer
   * pendiente. Si storage falla, conserva `_dirty` para el próximo guardado
   * y NO lanza hacia el llamante (Art. V).
   */
  async saveNow() {
    if (this._saveTimer) {
      this._clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this._dirty) return;
    const payload = {};
    payload[this._model.NAVIGATION_STORE_KEY] = this._store;
    try {
      await this._browser.storage.local.set(payload);
      this._dirty = false;
      this._lastWriteAt = this._nowMs();
    } catch (e) {
      // storage no disponible: la tarea sigue en memoria; el próximo
      // _scheduleSave/saveNow reintenta. El error no tumba el background.
    }
  },

  /**
   * Cancela el timer pendiente (sin escribir). Solo para pruebas y para el
   * desmontaje del módulo; el estado no escrito se pierde con el background
   * y el siguiente init lo re-normaliza desde el último guardado.
   */
  dispose() {
    if (this._saveTimer) {
      this._clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    this._dirty = false;
  },

  // ------------------------------------------------------------------
  // T3: mensajes NAV_*, política de pestaña y vigilante de límites
  // ------------------------------------------------------------------

  // Tope de 5 s para el ping al content script (§4.7): 20 intentos × 250 ms.
  _PING_ATTEMPTS: 20,
  _PING_DELAY_MS: 250,

  /** Topes duros que la UI muestra y no puede superar (§4.3/§4.8). */
  BOUNDS: {
    minDelayMs: [1500, 3000],
    maxDelayMs: [1500, 3000],
    maxDurationMs: [60000, 600000],
    maxScrolls: [1, 80],
    stallMs: [3000, 15000],
  },

  /**
   * Punto de entrada de mensajes (background.js lo registra en T8 con
   * `sendResponse`+`return true`). Devuelve una respuesta o undefined para
   * los mensajes que no son de navegación. Nunca lanza hacia el llamante
   * (Art. V): los fallos van como `{ok:false, error}`.
   * @param {object} message
   * @param {object} [sender]
   * @returns {Promise<object|undefined>}
   */
  async handleMessage(message) {
    if (!message || typeof message !== "object" || typeof message.type !== "string") {
      return undefined;
    }
    try {
      switch (message.type) {
        case "NAV_LIST_TASKS": return await this._listTasks();
        case "NAV_CREATE_TASK": return await this._createTask(message);
        case "NAV_START": return await this._startTask(message.taskId);
        case "NAV_PAUSE": return await this._pauseTask(message.taskId);
        case "NAV_RESUME": return await this._resumeTask(message.taskId);
        case "NAV_STOP": return await this._stopTask(message.taskId);
        case "NAV_DELETE_TASK": return await this._deleteTask(message.taskId);
        case "NAV_SET_DEFAULTS": return await this._setDefaults(message.limits);
        default: return undefined;
      }
    } catch (e) {
      return { ok: false, error: "navigation_internal" };
    }
  },

  // ---- consultas ----

  async _listTasks() {
    return {
      tasks: this.getStore().tasks,
      activeTaskId: this._store.activeTaskId,
      defaults: await this._readNavDefaults(),
      bounds: this.BOUNDS,
      platforms: this._platformEntries(),
      uiPresent: false, // puertos del popup: SPEC-031 T7
    };
  },

  _platformEntries() {
    const out = [];
    for (const id of Object.keys(this._model.NAVIGATION_PLATFORMS)) {
      const p = this._model.NAVIGATION_PLATFORMS[id];
      out.push({ id: p.id, label: p.label, entryUrl: p.entryUrl });
    }
    return out;
  },

  async _readConfig() {
    try {
      const got = await this._browser.storage.local.get("sc_config");
      const cfg = got && got.sc_config;
      return typeof validateConfig === "function" ? validateConfig(cfg) : cfg || {};
    } catch (e) {
      return {};
    }
  },

  async _readNavDefaults() {
    const cfg = await this._readConfig();
    const nav = cfg && cfg.navigation;
    const d = this._model.DEFAULT_LIMITS;
    return {
      minDelayMs: nav && Number.isFinite(nav.minDelayMs) ? nav.minDelayMs : d.minDelayMs,
      maxDelayMs: nav && Number.isFinite(nav.maxDelayMs) ? nav.maxDelayMs : d.maxDelayMs,
      maxDurationMs: nav && Number.isFinite(nav.maxDurationMs) ? nav.maxDurationMs : d.maxDurationMs,
      maxScrolls: nav && Number.isFinite(nav.maxScrolls) ? nav.maxScrolls : d.maxScrolls,
      stallMs: nav && Number.isFinite(nav.stallMs) ? nav.stallMs : 8000,
    };
  },

  // ---- ciclo de vida de tareas ----

  async _createTask(message) {
    const task = this._model.newTask({
      platform: message.platform,
      kind: message.kind,
      terms: message.terms,
      destinationId: message.destinationId,
      limits: message.limits,
      nowMs: this._nowMs(),
      seq: ++this._taskSeq,
    });
    if (!task) return { ok: false, error: "invalid_task" };
    this._store.tasks.push(task);
    await this._commit(); // cambio de estado: sin throttle
    return { ok: true, task };
  },

  async _startTask(taskId) {
    const check = this._model.canStart(this._store, taskId);
    if (!check.ok) return { ok: false, error: check.reason };
    let task = this._store.tasks.find((t) => t.id === taskId);

    // URL de arranque: entryUrl de la plataforma o destino configurado
    // (excepción de URL del ADR-010 §1b, validada al guardarla).
    const start = await this._resolveStartUrl(task);
    if (start.error) {
      task = this._model.applyTransition(task, "error", this._nowIso(), {
        lastError: { code: start.error, message: null },
        progress: { ...task.progress, message: "Destino no disponible" },
      });
      this._replaceTask(task);
      await this._commit();
      return { ok: false, error: start.error };
    }

    // Pestaña: reutiliza la activa si casa; si no, crea una nueva (CA-5).
    const tabId = await this._resolveTab(task.platform, start.url);
    if (tabId == null) return { ok: false, error: "no_tab" };

    // El content script debe estar vivo antes de arrancar el motor.
    const ping = await this._pingContent(tabId);
    if (!ping.ok) {
      task = this._model.applyTransition(task, "error", this._nowIso(), {
        lastError: { code: "content_unavailable", message: null },
      });
      this._replaceTask(task);
      await this._commit();
      return { ok: false, error: "content_unavailable" };
    }

    task = this._model.applyTransition(task, "start", this._nowIso());
    this._replaceTask(task);
    this._store.activeTaskId = task.id;
    this._tabId = tabId;
    await this._commit();
    this._armWatchdog(task.limits.maxDurationMs);

    // Arranque del motor en el content script. Un fallo del envío no
    // deshace el estado: los eventos del motor (o el vigilante) cierran.
    try {
      await this._browser.tabs.sendMessage(tabId, {
        type: "NAV_RUN",
        task,
        limits: task.limits,
        adapterId: task.platform,
        resume: false,
      });
    } catch (e) { /* el motor reintentará al reanudar; sin excepción hacia fuera */ }
    return { ok: true, state: task.state };
  },

  /** @returns {Promise<{url?:string, error?:string}>} */
  async _resolveStartUrl(task) {
    const entry = this._model.NAVIGATION_PLATFORMS[task.platform];
    if (!entry) return { error: "invalid_platform" };
    if (task.kind !== "destination") return { url: entry.entryUrl };
    const cfg = await this._readConfig();
    const destinations = cfg && cfg.navigation && Array.isArray(cfg.navigation.destinations)
      ? cfg.navigation.destinations
      : [];
    const dest = destinations.find((d) => d && d.id === task.destinationId);
    if (!dest || typeof dest.url !== "string" || !dest.url) return { error: "destination_missing" };
    return { url: dest.url };
  },

  /**
   * Política de pestaña (ADR-010 §3 / SPEC-031 §4.7): reutiliza la pestaña
   * ACTIVA si su URL casa con la plataforma; si no (o si la URL no es
   * legible), crea una pestaña nueva en la URL de arranque. Nunca
   * `tabs.update` sobre una pestaña ajena.
   */
  async _resolveTab(platformId, url) {
    let tabs = [];
    try {
      tabs = await this._browser.tabs.query({ active: true, currentWindow: true });
    } catch (e) { /* sin permiso de tabs: se abre pestaña nueva */ }
    const active = Array.isArray(tabs) ? tabs[0] : null;
    if (active && active.id != null && this._matchesPlatform(active.url, platformId)) {
      return active.id;
    }
    try {
      const created = await this._browser.tabs.create({ url, active: true });
      return created && created.id != null ? created.id : null;
    } catch (e) {
      return null;
    }
  },

  /**
   * @param {string|undefined} url URL de la pestaña (puede no ser legible)
   * @param {string} platformId
   */
  _matchesPlatform(url, platformId) {
    const entry = this._model.NAVIGATION_PLATFORMS[platformId];
    if (!entry || typeof url !== "string") return false;
    try {
      const u = new URL(url);
      if (u.protocol !== "https:") return false;
      const base = new URL(entry.entryUrl).hostname;
      const domain = base.replace(/^www\./, "");
      return u.hostname === base || u.hostname === domain || u.hostname.endsWith("." + domain);
    } catch (e) {
      return false;
    }
  },

  /** Ping con reintentos acotados (≤ 5 s) mientras el content carga. */
  async _pingContent(tabId) {
    for (let i = 0; i < this._PING_ATTEMPTS; i++) {
      try {
        const res = await this._browser.tabs.sendMessage(tabId, { type: "NAV_PING" });
        if (res && res.ok) return { ok: true, platform: res.platform || null };
      } catch (e) { /* el content script aún no responde: reintentar */ }
      await this._delay(this._PING_DELAY_MS);
    }
    return { ok: false };
  },

  _delay(ms) {
    return new Promise((resolve) => this._setTimeout(resolve, ms));
  },

  async _pauseTask(taskId) {
    const task = this._store.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: "not_found" };
    if (task.state === "running") {
      const next = this._model.applyTransition(task, "pause", this._nowIso());
      next.pauseReasons = ["user"]; // pausa manual: no se reanuda sola (RF-8)
      this._replaceTask(next);
    } else if (task.state === "paused" && !task.pauseReasons.includes("user")) {
      task.pauseReasons.push("user");
      task.updatedAt = this._nowIso();
    }
    await this._commit();
    this._cancelWatchdog();
    if (this._tabId != null && task.state !== "pending") {
      try { await this._browser.tabs.sendMessage(this._tabId, { type: "NAV_PAUSE", taskId }); } catch (e) {}
    }
    return { ok: true, state: this._store.tasks.find((t) => t.id === taskId).state };
  },

  async _resumeTask(taskId) {
    const task = this._store.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: "not_found" };
    if (task.state !== "paused") return { ok: false, error: "not_paused" };
    // Reanudar quita SOLO "user"; las razones automáticas se quitan cuando
    // desaparece su causa (T7). Mientras queden razones, sigue en pausa.
    task.pauseReasons = task.pauseReasons.filter((r) => r !== "user");
    if (task.pauseReasons.length === 0) {
      const next = this._model.applyTransition(task, "resume", this._nowIso());
      this._replaceTask(next);
      this._armWatchdog(next.limits.maxDurationMs);
      if (this._tabId != null) {
        try {
          await this._browser.tabs.sendMessage(this._tabId, { type: "NAV_RESUME", taskId });
        } catch (e) {}
      }
    }
    await this._commit();
    return { ok: true, state: this._store.tasks.find((t) => t.id === taskId).state };
  },

  async _stopTask(taskId) {
    const task = this._store.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: "not_found" };
    let next = task;
    if (!this._model.TERMINAL_STATES.includes(task.state) && task.state !== "pending") {
      next = this._model.applyTransition(task, "stop", this._nowIso());
      this._replaceTask(next);
    }
    if (this._store.activeTaskId === taskId && this._model.TERMINAL_STATES.includes(next.state)) {
      this._store.activeTaskId = null;
    }
    this._cancelWatchdog();
    if (this._tabId != null) {
      try { await this._browser.tabs.sendMessage(this._tabId, { type: "NAV_STOP", taskId }); } catch (e) {}
    }
    this._tabId = null;
    await this._commit();
    return { ok: true, state: this._store.tasks.find((t) => t.id === taskId).state };
  },

  async _deleteTask(taskId) {
    const task = this._store.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: "not_found" };
    // Detiene antes si está activa (§4.7).
    if (task.state === "running" || task.state === "paused") await this._stopTask(taskId);
    this._store.tasks = this._store.tasks.filter((t) => t.id !== taskId);
    if (this._store.activeTaskId === taskId) this._store.activeTaskId = null;
    await this._commit();
    return { ok: true };
  },

  async _setDefaults(limits) {
    const cfg = await this._readConfig();
    const merged = { ...(cfg.navigation || {}), ...(limits && typeof limits === "object" ? limits : {}) };
    // validateConfig recorta a los topes (§4.8) y sanea la config completa.
    const sanitized = typeof validateConfig === "function"
      ? validateConfig({ ...cfg, navigation: merged })
      : { ...cfg, navigation: merged };
    try {
      await this._browser.storage.local.set({ sc_config: sanitized });
    } catch (e) {
      return { ok: false, error: "storage_unavailable" };
    }
    const nav = sanitized.navigation || {};
    return {
      ok: true,
      defaults: {
        minDelayMs: nav.minDelayMs, maxDelayMs: nav.maxDelayMs,
        maxDurationMs: nav.maxDurationMs, maxScrolls: nav.maxScrolls, stallMs: nav.stallMs,
      },
    };
  },

  // ---- vigilante de límites (§4.7) ----

  _armWatchdog(maxDurationMs) {
    this._cancelWatchdog();
    this._watchdog = this._setTimeout(() => { this._onWatchdogExpired(); }, maxDurationMs + 5000);
  },

  _cancelWatchdog() {
    if (this._watchdog) {
      this._clearTimeout(this._watchdog);
      this._watchdog = null;
    }
  },

  /**
   * Red de seguridad del gestor (p. ej. pestaña oculta con throttling): al
   * vencer el plazo envía NAV_STOP y marca done/limit_duration.
   */
  async _onWatchdogExpired() {
    this._watchdog = null;
    const task = this._store.tasks.find((t) => t.id === this._store.activeTaskId);
    if (!task || !["running", "paused"].includes(task.state)) return;
    const next = this._model.applyTransition(task, "done", this._nowIso(), {
      progress: { ...task.progress, message: "Límite de tiempo alcanzado" },
    });
    this._replaceTask(next);
    this._store.activeTaskId = null;
    if (this._tabId != null) {
      try { await this._browser.tabs.sendMessage(this._tabId, { type: "NAV_STOP", taskId: next.id }); } catch (e) {}
    }
    this._tabId = null;
    await this._commit();
  },

  // ---- utilidades internas ----

  _replaceTask(next) {
    if (!next || typeof next.id !== "string") return;
    const i = this._store.tasks.findIndex((t) => t.id === next.id);
    if (i >= 0) this._store.tasks[i] = next;
  },
};

SC.navigation.manager = NavigationManager;
