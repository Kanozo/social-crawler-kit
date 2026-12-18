/**
 * stats.js
 * ========
 * Gestor de estadisticas de la sesion actual.
 *
 * Contadores:
 *   - captured:  posts detectados
 *   - sent_ok:   enviados exitosamente
 *   - duplicate: duplicados (ya registrados/procesados)
 *   - failed:    fallidos tras reintentos
 *   - rejected:  descartados por validacion (autor/fecha/dominio)
 *
 * Persistidos en browser.storage.local para sobrevivir reinicios
 * del background script.
 */
/* global browser */
const StatsManager = {
  /** @type {{captured: number, sent_ok: number, duplicate: number, failed: number, rejected: number}} */
  _stats: {
    captured: 0,
    sent_ok: 0,
    duplicate: 0,
    failed: 0,
    rejected: 0,
  },

  /** @type {Object<string, {captured:number, duplicate:number, rejected:number}>} Contadores por plataforma */
  byPlatform: Object.create(null),

  /** @type {Object<string, {sent_ok:number, failed:number}>} Contadores por sink */
  bySink: Object.create(null),

  /** @type {Array<{time:number, stage:string, url:string, detail:string}>} Ultimos errores */
  lastErrors: [],

  /** @type {Array<{time:number, url:string}>} Links de posts fallidos (dedup, max 100) */
  failedUrls: [],

  /** @type {boolean} */
  _loaded: false,

  /**
   * Incrementa un contador y persiste.
   * @param {string} key - Nombre del contador.
   */
  async increment(key) {
    if (!this._loaded) await this._load();
    if (this._stats[key] !== undefined) {
      this._stats[key]++;
      this._persist();
    }
  },

  /**
   * Incrementa un contador por plataforma.
   * @param {string|null} platform - Identificador de plataforma (p. ej. "facebook"). Null = ignora.
   * @param {string} counter - "captured" | "duplicate" | "rejected" | "sent_ok" | "failed"
   */
  async incrementByPlatform(platform, counter) {
    if (!this._loaded) await this._load();
    if (platform === null || platform === undefined) return;
    if (
      counter !== "captured" &&
      counter !== "duplicate" &&
      counter !== "rejected" &&
      counter !== "sent_ok" &&
      counter !== "failed"
    ) {
      return;
    }
    if (!this.byPlatform[platform]) {
      this.byPlatform[platform] = {
        captured: 0,
        duplicate: 0,
        rejected: 0,
        sent_ok: 0,
        failed: 0,
      };
    }
    this.byPlatform[platform][counter] = (this.byPlatform[platform][counter] || 0) + 1;
    await this._persist();
  },

  /**
   * Incrementa un contador por sink.
   * @param {string|null} sinkId - Identificador del sink (p. ej. "telegram"). Null = ignora.
   * @param {string} counter - "sent_ok" | "failed"
   */
  async incrementBySink(sinkId, counter) {
    if (!this._loaded) await this._load();
    if (sinkId === null || sinkId === undefined) return;
    if (counter !== "sent_ok" && counter !== "failed") return;
    if (!this.bySink[sinkId]) this.bySink[sinkId] = { sent_ok: 0, failed: 0 };
    this.bySink[sinkId][counter] = (this.bySink[sinkId][counter] || 0) + 1;
    await this._persist();
  },

  /**
   * Registra un fallo con detalle para diagnostico.
   * @param {string} stage - parse|validate|send|register|delivery|exception
   * @param {string} postUrl
   * @param {string} detail
   * @param {string|null} [platform] - Plataforma del post (panel SPEC-017)
   */
  /**
   * Registra un error. `stage` admite las etapas del pipeline y, desde
   * SPEC-031, la etapa "navigation" (errores del motor de navegacion:
   * no_container, exception, wrong_page, page_load_loop, blocked).
   * Los errores de navegacion no tumban la captura (Art. V).
   */
  async addError(stage, postUrl, detail, platform) {
    if (!this._loaded) await this._load();
    this.lastErrors.push({
      time: Date.now(),
      stage,
      url: postUrl || "",
      detail: String(detail || ""),
      platform: platform || null,
    });
    if (this.lastErrors.length > 10) {
      this.lastErrors = this.lastErrors.slice(-10);
    }
    await this._persist();
  },

  /**
   * Registra la URL completa de un post fallido (sin duplicados).
   * @param {string} postUrl
   */
  async addFailedUrl(postUrl) {
    if (!this._loaded) await this._load();
    if (!postUrl) return;
    if (!this.failedUrls.some((e) => e.url === postUrl)) {
      this.failedUrls.push({ time: Date.now(), url: postUrl });
      if (this.failedUrls.length > 100) {
        this.failedUrls = this.failedUrls.slice(-100);
      }
    }
    await this._persist();
  },

  /**
   * Retorna una copia de los stats actuales, incluyendo los links fallidos.
   * @returns {{captured: number, sent_ok: number, duplicate: number, failed: number, rejected: number, failedUrls: Array}}
   */
  async get() {
    if (!this._loaded) await this._load();
    return { ...this._stats, failedUrls: [...this.failedUrls], byPlatform: { ...this.byPlatform }, bySink: { ...this.bySink } };
  },

  /**
   * Retorna los ultimos errores registrados.
   * @returns {Array<{time:number, stage:string, url:string, detail:string}>}
   */
  async getErrors() {
    if (!this._loaded) await this._load();
    return [...this.lastErrors];
  },

  /**
   * Resetea todos los contadores a cero.
   */
  async reset() {
    this._stats = { captured: 0, sent_ok: 0, duplicate: 0, failed: 0, rejected: 0 };
    this.lastErrors = [];
    this.failedUrls = [];
    this.byPlatform = Object.create(null);
    this.bySink = Object.create(null);
    this._persist();
  },

  // ------------------------------------------------------------------
  // PERSISTENCIA
  // ------------------------------------------------------------------

  async _load() {
    try {
      const result = await browser.storage.local.get("fb_stats");
      if (result.fb_stats) {
        this._stats = {
          captured: result.fb_stats.captured || 0,
          sent_ok: result.fb_stats.sent_ok || 0,
          duplicate: result.fb_stats.duplicate || 0,
          failed: result.fb_stats.failed || 0,
          rejected: result.fb_stats.rejected || 0,
        };
        this.lastErrors = Array.isArray(result.fb_stats.lastErrors) ? result.fb_stats.lastErrors : [];
        this.failedUrls = Array.isArray(result.fb_stats.failedUrls) ? result.fb_stats.failedUrls : [];
        if (result.fb_stats.byPlatform) this.byPlatform = result.fb_stats.byPlatform;
        if (result.fb_stats.bySink) this.bySink = result.fb_stats.bySink;
      }
    } catch (_) {
      // Mantener valores por defecto
    }
    this._loaded = true;
  },

  async _persist() {
    try {
      await browser.storage.local.set({
        fb_stats: { ...this._stats, lastErrors: this.lastErrors, failedUrls: this.failedUrls, byPlatform: this.byPlatform, bySink: this.bySink },
      });
    } catch (_) {
      // Ignorar errores de storage
    }
  },
};
