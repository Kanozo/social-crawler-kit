/**
 * navigation-content.js — SPEC-031 §4.2: puente fino del content script
 * =====================================================================
 * Escucha NAV_RUN/NAV_PAUSE/NAV_RESUME/NAV_STOP del gestor, resuelve el
 * adaptador de la plataforma, arranca el motor y reenvía sus eventos al
 * background. Además reporta `navigation:visibility` (visibilitychange) y
 * `navigation:unloaded` (pagehide, con disconnect previo del motor).
 *
 * El motor es UNO por página: NAV_RUN nuevo sobre una tarea distinta termina
 * el anterior (el gestor solo envía NAV_RUN para la tarea activa de esta
 * pestaña). Sin extracción de datos: solo recuento y progreso (Art. V/VI).
 */
/* global browser, SC */

(function () {
  "use strict";

  const NavigationBridge = {
    /** opciones inyectables para el motor (tests); producción: defaults */
    _engineOptions: null,
    _document: null,
    _window: null,
    _runtime: null,
    _running: null, // taskId del motor activo
    _attached: false,

    /**
     * Registra los listeners. Inyectables para tests; en producción se llama
     * sin argumentos al final del archivo (document_idle).
     * @param {object} [inj] { document, window, runtime }
     */
    init(inj) {
      if (this._attached) return;
      this._attached = true;
      this._document = (inj && inj.document) || (typeof document !== "undefined" ? document : null);
      this._window = (inj && inj.window) || (typeof window !== "undefined" ? window : null);
      this._runtime = (inj && inj.runtime) || (typeof browser !== "undefined" ? browser.runtime : null);
      if (!this._document || !this._window || !this._runtime) return;

      this._runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (!message || typeof message.type !== "string") return undefined;
        if (message.type === "NAV_PING") {
          sendResponse({ ok: true, platform: this._platformForUrl() });
          return true;
        }
        if (message.type === "NAV_RUN") {
          this._run(message);
          sendResponse({ ok: true });
          return true;
        }
        if (message.type === "NAV_PAUSE") {
          SC.navigation.engine.pause();
          sendResponse({ ok: true });
          return true;
        }
        if (message.type === "NAV_RESUME") {
          SC.navigation.engine.resume();
          sendResponse({ ok: true });
          return true;
        }
        if (message.type === "NAV_STOP") {
          SC.navigation.engine.stop();
          this._running = null;
          sendResponse({ ok: true });
          return true;
        }
        return undefined; // mensajes ajenos: sin respuesta
      });

      this._document.addEventListener("visibilitychange", () => {
        this._send({ type: "navigation:visibility", hidden: this._document.hidden });
      });
      this._window.addEventListener("pagehide", () => {
        SC.navigation.engine.disconnect(); // antes de recargar (§4.6.8)
        this._running = null;
        this._send({ type: "navigation:unloaded" });
      });
    },

    /** Id del adaptador cuyo match() acepta la URL actual, o null. */
    _platformForUrl() {
      const registry = SC.navigation.adapters;
      for (const id of registry.ids()) {
        const adapter = registry.get(id);
        try {
          if (adapter && typeof adapter.match === "function" && adapter.match(this._window.location.href)) {
            return id;
          }
        } catch (e) { /* match conservador: probar el siguiente */ }
      }
      return null;
    },

    /** Arranca o reanuda el motor con la tarea del gestor (§4.6). */
    _run(message) {
      const task = message && message.task;
      if (!task || typeof task.id !== "string") return;
      const engine = SC.navigation.engine;
      const adapterId = message.adapterId || this._platformForUrl();
      let adapter = adapterId ? SC.navigation.adapters.get(adapterId) : null;
      // Defensa: aunque el gestor nombre el adaptador, este página solo
      // navega si su URL casa con el adaptador (nunca otra red).
      try {
        if (adapter && !adapter.match(this._window.location.href)) adapter = null;
      } catch (e) {
        adapter = null;
      }

      if (!adapter) {
        // Sin adaptador para esta página: stalled y fuera (sin excepciones).
        this._running = null;
        this._send({
          type: "navigation:stalled", reason: "wrong_page", taskId: task.id,
          platform: task.platform, termIndex: 0, scrolls: 0,
        });
        return;
      }

      this._running = task.id;
      engine.run(task, adapter, {
        win: this._window,
        onEvent: (event) => this._send(event),
        ...(this._engineOptions || {}),
      });
    },

    /** Reenvía al background; jamás lanza hacia la página (Art. V). */
    _send(event) {
      try {
        const res = this._runtime.sendMessage(event);
        if (res && typeof res.catch === "function") res.catch(function () {});
      } catch (e) { /* runtime no disponible (p. ej. recarga): silencio */ }
    },
  };

  SC.navigation.content = NavigationBridge;

  // Auto-arranque en el content script real (los tests llaman init(inj)).
  if (typeof document !== "undefined" && typeof browser !== "undefined" && document.addEventListener) {
    NavigationBridge.init();
  }
})();
