/**
 * popup.js — Panel de Social Crawler (SPEC-017)
 * =============================================
 * Lógica del popup: cinta de captura, pestañas accesibles, configuración de
 * destinos y ajustes de sesión.
 *
 * Reglas:
 *   - Todo se pinta desde `stats` / `config`; no se inventan datos (Art. VIII).
 *   - Los campos de credenciales viven solo en `storage.local` (Art. II).
 *   - Ningún recurso remoto: logos empaquetados en `icons/platforms/` (Art. IV).
 */

// ------------------------------------------------------------------
// UTILIDADES DE DOM (tolerantes a documentos parciales en tests)
// ------------------------------------------------------------------

function byId(id) {
  return typeof document !== "undefined" && document.getElementById
    ? document.getElementById(id)
    : null;
}

function setText(id, value) {
  const el = byId(id);
  if (el) el.textContent = String(value);
}

function setHidden(id, hidden) {
  const el = byId(id);
  if (el) el.hidden = !!hidden;
}

/** Cifras con separador de miles; si el entorno no tiene ICU, cifra pelada. */
function formatNumber(value) {
  const n = Number(value) || 0;
  try {
    return n.toLocaleString("es-CU");
  } catch (_) {
    return String(n);
  }
}

/** Texto de la plataforma a partir del id del adaptador. */
const PLATFORM_LABELS = {
  facebook: "Facebook",
  instagram: "Instagram",
  bluesky: "Bluesky",
  x: "X",
  threads: "Threads",
  pinterest: "Pinterest",
  mastodon: "Mastodon",
};

/** Orden estable de las plataformas implementadas (las del roadmap van aparte). */
const PLATFORM_ORDER = [
  "facebook",
  "instagram",
  "bluesky",
  "x",
  "threads",
  "pinterest",
  "mastodon",
];

function platformLabel(id) {
  return PLATFORM_LABELS[id] || id;
}

// ------------------------------------------------------------------
// PESTAÑAS (patrón ARIA tablist)
// ------------------------------------------------------------------

let _tabs = [];
let _panels = [];

function setupTabs() {
  if (typeof document === "undefined" || !document.querySelectorAll) return;

  _tabs = Array.prototype.slice.call(document.querySelectorAll('[role="tab"]'));
  _panels = _tabs.map(function (tab) {
    return byId(tab.getAttribute("aria-controls"));
  });

  _tabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () {
      selectTab(index, false);
    });
    tab.addEventListener("keydown", function (event) {
      let next = null;
      if (event.key === "ArrowRight") next = (index + 1) % _tabs.length;
      if (event.key === "ArrowLeft") next = (index - 1 + _tabs.length) % _tabs.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = _tabs.length - 1;
      if (next !== null) {
        event.preventDefault();
        selectTab(next, true);
      }
    });
  });

  // Botones "configurar destino" que saltan a la pestaña Destinos.
  const jumpers = document.querySelectorAll("[data-goto]");
  Array.prototype.forEach.call(jumpers, function (btn) {
    btn.addEventListener("click", function () {
      const index = _tabs.findIndex(function (t) {
        return t.getAttribute("aria-controls") === "panel-" + btn.getAttribute("data-goto");
      });
      if (index >= 0) selectTab(index, true);
    });
  });
}

function selectTab(index, focus) {
  _tabs.forEach(function (tab, i) {
    const on = i === index;
    tab.setAttribute("aria-selected", on ? "true" : "false");
    tab.tabIndex = on ? 0 : -1;
    if (_panels[i]) _panels[i].setAttribute("data-active", on ? "true" : "false");
  });
  if (focus && _tabs[index]) _tabs[index].focus();
}

// ------------------------------------------------------------------
// CINTA DE CAPTURA
// ------------------------------------------------------------------

/**
 * Reparte `captured` en entregado, duplicado, rechazado, fallido y pendiente.
 * Si las cifras no cuadran (envíos parciales), el resto es "pendiente" (RF-2).
 *
 * @param {{captured:number, sent_ok:number, duplicate:number, rejected:number, failed:number}} stats
 */
function renderTape(stats) {
  const s = stats || {};
  const captured = Number(s.captured) || 0;
  const ok = Number(s.sent_ok) || 0;
  const dup = Number(s.duplicate) || 0;
  const reject = Number(s.rejected) || 0;
  const fail = Number(s.failed) || 0;
  const counted = ok + dup + reject + fail;
  const pending = Math.max(0, captured - counted);

  const tape = byId("tape");
  if (!tape) return;

  if (captured === 0) {
    tape.classList.add("is-empty");
    tape.setAttribute("aria-label", "Sin capturas todavía");
  } else {
    tape.classList.remove("is-empty");
    tape.setAttribute(
      "aria-label",
      captured + " capturados: " +
        ok + " entregados, " +
        dup + " duplicados, " +
        reject + " rechazados, " +
        fail + " fallidos, " +
        pending + " pendientes"
    );
  }

  const pct = function (n) {
    return captured === 0 ? 0 : (n / captured) * 100;
  };

  const segments = [
    ["t-ok", ok],
    ["t-dup", dup],
    ["t-reject", reject],
    ["t-fail", fail],
    ["t-pending", pending],
  ];
  segments.forEach(function (pair) {
    const el = tape.querySelector("." + pair[0]);
    if (el) el.style.width = pct(pair[1]).toFixed(2) + "%";
  });

  setText("tape-ok", formatNumber(ok));
  setText("tape-dup", formatNumber(dup));
  setText("tape-reject", formatNumber(reject));
  setText("tape-fail", formatNumber(fail));

  const note = byId("tape-note");
  if (note) {
    note.textContent = captured === 0
      ? "Aún no hay capturas"
      : formatNumber(pending) + " pendientes en cola · " +
        formatNumber(captured) + " capturados desde el último reseteo";
  }
}

// ------------------------------------------------------------------
// PLATAFORMAS
// ------------------------------------------------------------------

let _platformsSig = "";

/**
 * Dibuja una fila por plataforma implementada: activas primero y por cifra;
 * las inactivas al final con su interruptor. Las del roadmap no aparecen aquí.
 *
 * @param {object} config config activa
 * @param {object} stats stats del núcleo (con `byPlatform`)
 */
function renderPlatforms(config, stats) {
  const list = byId("plat-list");
  if (!list) return;

  const cfgPlatforms = (config && config.platforms) || {};
  const byPlatform = (stats && stats.byPlatform) || {};

  const rows = PLATFORM_ORDER.map(function (id, index) {
    const cfg = cfgPlatforms[id] || {};
    const data = byPlatform[id] || {};
    return {
      id: id,
      index: index,
      active: cfg.enabled === true,
      captured: Number(data.captured) || 0,
      sentOk: Number(data.sent_ok) || 0,
      failed: Number(data.failed) || 0,
    };
  });

  rows.sort(function (a, b) {
    if (a.active !== b.active) return a.active ? -1 : 1;
    if (a.captured !== b.captured) return b.captured - a.captured;
    return a.index - b.index;
  });

  // La estructura (orden y activación) solo se reconstruye cuando cambia.
  // Si solo cambian las cifras, se actualizan los nodos de texto en sitio para
  // no perder el foco de los interruptores durante el refresco en vivo.
  const structure = JSON.stringify(rows.map(function (r) {
    return [r.id, r.active];
  }));

  if (structure !== _platformsSig) {
    _platformsSig = structure;
    list.innerHTML = rows.map(platformRowHtml).join("");

    Array.prototype.forEach.call(
      list.querySelectorAll('input[type="checkbox"]'),
      function (input) {
        input.addEventListener("change", function () {
          setPlatformEnabled(input.getAttribute("data-platform"), input.checked);
        });
      }
    );
    return;
  }

  rows.forEach(function (row) {
    const el = list.querySelector('[data-platform="' + row.id + '"]');
    if (!el) return;
    const stateEl = el.querySelector(".state");
    if (stateEl) stateEl.innerHTML = platformStateHtml(row);
    const figEl = el.querySelector(".fig");
    if (figEl) figEl.innerHTML = platformFigureHtml(row);
  });
}

/** Línea de estado de una fila de plataforma. */
function platformStateHtml(row) {
  let state = "";
  if (!row.active) {
    state = "inactiva";
  } else if (row.captured === 0) {
    state = 'activa · <span class="idle">sin datos todavía</span>';
  } else {
    const pct = Math.round((row.sentOk / row.captured) * 100);
    state = "activa · " + pct + " % entregado";
  }
  if (row.failed > 0) {
    state += ' · <span class="bad">' + formatNumber(row.failed) +
      (row.failed === 1 ? " fallo" : " fallos") + "</span>";
  }
  return state;
}

/** Cifra y micro-barra de una fila de plataforma. */
function platformFigureHtml(row) {
  if (!row.active) return "";
  if (row.captured === 0) return '<div class="count">0</div>';
  const pct = Math.round((row.sentOk / row.captured) * 100);
  return (
    '<div class="count">' + formatNumber(row.captured) + "</div>" +
    '<div class="meter"><span class="bar"><i style="width:' + pct + '%"></i></span>' +
    '<span class="pct">' + pct + " %</span></div>"
  );
}

function platformRowHtml(row) {
  const label = platformLabel(row.id);
  const id = escapeHtml(row.id);
  const hue = "var(--h-" + id + ")";
  const extraClass = row.active ? "" : " is-off";

  const toggle =
    '<label class="switch sm" title="' + (row.active ? "Desactivar " : "Activar ") + escapeHtml(label) + '">' +
    '<input type="checkbox" data-platform="' + id + '"' + (row.active ? " checked" : "") +
    ' aria-label="' + (row.active ? "Desactivar " : "Activar ") + escapeHtml(label) + '">' +
    '<span class="track"></span>' +
    "</label>";

  return (
    '<div class="plat' + extraClass + '" data-platform="' + id + '">' +
    '<span class="edge" style="background:' + hue + '"></span>' +
    '<span class="mark" style="--h:' + hue + '">' +
    '<i class="logo" style="--m:url(\'icons/platforms/' + id + '.svg\')"></i>' +
    "</span>" +
    '<div class="who">' +
    '<div class="name">' + escapeHtml(label) + "</div>" +
    '<div class="state">' + platformStateHtml(row) + "</div>" +
    "</div>" +
    '<div class="fig">' + platformFigureHtml(row) + "</div>" +
    toggle +
    "</div>"
  );
}

/** Activa o desactiva una plataforma conservando el resto de la config. */
async function setPlatformEnabled(id, enabled) {
  try {
    const response = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
    const base = (response && response.config) || currentConfig || {};
    const platforms = Object.assign({}, base.platforms || {});
    platforms[id] = Object.assign({}, platforms[id] || {}, { enabled: !!enabled });

    await browser.runtime.sendMessage({
      type: "SET_CONFIG",
      config: Object.assign({}, base, { configVersion: 3, platforms: platforms }),
    });

    currentConfig = Object.assign({}, base, { platforms: platforms });
    renderPlatforms(currentConfig, currentStats || {});
    renderHeader(currentConfig, currentStats || {});
  } catch (err) {
    console.error("Error cambiando plataforma:", err);
  }
}

// ------------------------------------------------------------------
// DESTINOS
// ------------------------------------------------------------------

const SINK_ORDER = ["telegram", "local", "api"];
const SINK_LABELS = { telegram: "Telegram", local: "JSON local", api: "API de ingesta" };
const SINK_UNITS = { telegram: "enviados", local: "guardados", api: "enviados" };
const LAYOUT_LABELS = {
  "per-platform": "un archivo por plataforma y día",
  "per-post": "un archivo por post",
  single: "un único archivo (exportación manual)",
};

/** ¿Tiene el sink lo mínimo para funcionar (credenciales/URL)? */
function sinkConfigured(id, cfg) {
  if (id === "telegram") return !!(cfg.token && cfg.chatId);
  if (id === "api") return !!(cfg.baseUrl && cfg.apiKey);
  return true;
}

function sinkStateHtml(id, cfg) {
  if (!sinkConfigured(id, cfg)) {
    const falta = id === "telegram" ? "falta token o chat ID" : "falta la URL o la clave";
    return '<span class="bad">sin configurar</span> · ' + falta;
  }
  if (cfg.enabled !== true) return '<span class="off">desactivado</span>';
  if (id === "local") {
    return '<span class="on">activo</span> · ' + (LAYOUT_LABELS[cfg.layout] || LAYOUT_LABELS["per-platform"]);
  }
  if (id === "api") {
    const targets = Array.isArray(cfg.targets) ? cfg.targets.length : 0;
    return '<span class="on">activo</span> · ' + targets + (targets === 1 ? " destino" : " destinos");
  }
  return '<span class="on">activo</span> · bot y grupo configurados';
}

/**
 * Pinta las tres filas de destino con su estado, contadores y avisos.
 * Devuelve cuántos destinos están activos.
 *
 * @param {object} config
 * @param {object} stats
 * @returns {number}
 */
function renderSinks(config, stats) {
  const delivery = (config && config.delivery) || {};
  const bySink = (stats && stats.bySink) || {};
  let active = 0;

  SINK_ORDER.forEach(function (id) {
    const cfg = delivery[id] || {};
    const data = bySink[id] || {};
    const sent = Number(data.sent_ok) || 0;
    const failed = Number(data.failed) || 0;
    if (cfg.enabled === true) active++;

    const figures = byId("sink-" + id + "-figures");
    if (figures) {
      const failedHtml = failed > 0
        ? '<span class="bad">' + formatNumber(failed) +
          (failed === 1 ? " fallido" : " fallidos") + "</span>"
        : "<span>" + formatNumber(failed) + " fallidos</span>";
      figures.innerHTML = "<b>" + formatNumber(sent) + "</b> " + SINK_UNITS[id] + " · " + failedHtml;
    }

    const stateEl = byId("sink-" + id + "-state");
    if (stateEl) stateEl.innerHTML = sinkStateHtml(id, cfg);

    const toggle = byId("sink-" + id + "-toggle");
    if (toggle) {
      toggle.checked = cfg.enabled === true;
      if (!toggle._scBound) {
        toggle._scBound = true;
        toggle.addEventListener("change", function () {
          setSinkEnabled(id, toggle.checked);
        });
      }
    }
  });

  const notice = byId("destinos-notice");
  if (notice) {
    notice.hidden = false;
    notice.innerHTML = active > 0
      ? "<b>" + active + (active === 1 ? " destino activo." : " destinos activos.") +
        "</b> Si desactivas todos, la extensión deja de capturar " +
        "(el aviso aparece aquí y en Actividad)."
      : '<b>Sin destinos activos.</b> Mientras no habilites uno, la extensión no entrega nada ' +
        "(pero sigue sin romper ninguna página).";
  }

  setHidden("no-sinks-warning", active > 0);

  const noCaptures = (Number(stats && stats.captured) || 0) === 0;
  setHidden("empty-state", !(noCaptures && active === 0));

  return active;
}

/** Activa o desactiva un destino conservando el resto de la config. */
async function setSinkEnabled(id, enabled) {
  try {
    const response = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
    const base = (response && response.config) || currentConfig || {};
    const delivery = Object.assign({}, base.delivery || {});
    delivery[id] = Object.assign({}, delivery[id] || {}, { enabled: !!enabled });

    const config = Object.assign({}, base, { configVersion: 3, delivery: delivery });
    await browser.runtime.sendMessage({ type: "SET_CONFIG", config: config });

    currentConfig = config;
    renderSinks(config, currentStats || {});
    renderHeader(config, currentStats || {});
  } catch (err) {
    console.error("Error cambiando destino:", err);
  }
}

/** Guarda el formato del JSON local (RF-5: conserva el resto). */
async function saveLocalHandler() {
  try {
    const response = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
    const base = (response && response.config) || currentConfig || {};
    const delivery = Object.assign({}, base.delivery || {});
    delivery.local = Object.assign({}, delivery.local || {}, {
      layout: valueOf("cfg-local-layout") || "per-platform",
    });

    const config = Object.assign({}, base, { configVersion: 3, delivery: delivery });
    await browser.runtime.sendMessage({ type: "SET_CONFIG", config: config });
    currentConfig = config;
    showStatus("local-config-status", "Formato guardado", "ok");
    renderSinks(config, currentStats || {});
  } catch (err) {
    showStatus("local-config-status", "Error al guardar: " + err.message, "error");
  }
}

/** Guarda los ajustes de sesión (reintentos, espera, operaciones ignoradas). */
async function saveSessionHandler() {
  try {
    const response = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
    const base = (response && response.config) || currentConfig || {};
    const baseSession = base.session || {};

    const retries = Number(valueOf("cfg-max-retries"));
    const settle = Number(valueOf("cfg-settle"));
    const ignored = valueOf("cfg-ignored").split(",").map(function (s) {
      return s.trim();
    }).filter(function (s) { return s; });

    const session = Object.assign({}, baseSession, {
      maxRetries: Number.isFinite(retries) && retries > 0 ? retries : (baseSession.maxRetries || 3),
      settleMs: Number.isFinite(settle)
        ? Math.round(settle * 1000)
        : (baseSession.settleMs || 6000),
      ignoredOperations: ignored,
    });

    const config = Object.assign({}, base, { configVersion: 3, session: session });
    await browser.runtime.sendMessage({ type: "SET_CONFIG", config: config });
    currentConfig = config;
    showStatus("session-status", "Ajustes guardados", "ok");
  } catch (err) {
    showStatus("session-status", "Error al guardar: " + err.message, "error");
  }
}

// ------------------------------------------------------------------
// CABECERA
// ------------------------------------------------------------------

/** Resumen de una línea: plataformas activas, destinos y plataformas con fallos. */
function renderHeader(config, stats) {
  const platforms = (config && config.platforms) || {};
  const delivery = (config && config.delivery) || {};

  const activePlatforms = PLATFORM_ORDER.filter(function (id) {
    return platforms[id] && platforms[id].enabled === true;
  }).length;

  const activeSinks = ["telegram", "local", "api"].filter(function (id) {
    return delivery[id] && delivery[id].enabled === true;
  }).length;

  const byPlatform = (stats && stats.byPlatform) || {};
  const withErrors = PLATFORM_ORDER.filter(function (id) {
    return (byPlatform[id] || {}).failed > 0;
  }).length;

  let text = activePlatforms + " de " + PLATFORM_ORDER.length + " plataformas activas · " +
    activeSinks + (activeSinks === 1 ? " destino activo" : " destinos activos");

  if (withErrors > 0) {
    text += " · " + withErrors + (withErrors === 1 ? " plataforma con fallos" : " plataformas con fallos");
  }

  setText("header-summary", text);
}

// ------------------------------------------------------------------
// ERRORES
// ------------------------------------------------------------------

/** Etapas que reporta el núcleo, en castellano. */
const STAGE_LABELS = {
  parse: "parseo",
  delivery: "entrega",
  send: "envío",
  register: "registro",
  validate: "validación",
  exception: "excepción",
  navigation: "navegación",
};

/** Cuántos errores se ven sin desplegar la lista. */
const ERRORS_VISIBLE = 3;

let _allErrors = [];
let _errorsExpanded = false;
let _errorsSig = "";

/** Hora local HH:MM del error (los datos se guardan en epoch ms). */
function formatClock(time) {
  const date = new Date(Number(time));
  if (Number.isNaN(date.getTime())) return "--:--";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return hh + ":" + mm;
}

/**
 * Pinta la lista de errores: los más recientes primero y solo los primeros
 * visibles hasta que se pulsa «Ver todos» (CA-4).
 *
 * @param {Array<{time:number,stage:string,url:string,detail:string,platform?:string}>} errors
 */
function renderErrors(errors) {
  const list = byId("errors-list");
  const btn = byId("btn-all-errors");
  if (!list) return;

  const next = (Array.isArray(errors) ? errors : []).slice().reverse();
  const signature = next.map(function (err) {
    return [err.time, err.stage, err.url, err.detail, err.platform].join("|");
  }).join("§");

  // El refresco en vivo no debe colapsar «Ver todos»: solo se reinicia el
  // estado desplegado cuando el contenido de la lista cambia de verdad.
  if (signature !== _errorsSig) {
    _errorsSig = signature;
    _errorsExpanded = false;
  }
  _allErrors = next;

  if (_allErrors.length === 0) {
    list.innerHTML = '<div class="empty">Sin errores recientes.</div>';
    if (btn) {
      btn.hidden = true;
      btn.textContent = "Ver todos";
      btn.setAttribute("aria-expanded", "false");
    }
    return;
  }

  paintErrors();

  if (btn) {
    btn.hidden = _allErrors.length <= ERRORS_VISIBLE;
  }
}

/** Repinta visibilidad y contenido según el estado desplegado. */
function paintErrors() {
  const list = byId("errors-list");
  const btn = byId("btn-all-errors");
  if (!list) return;

  list.innerHTML = _allErrors.map(errorRowHtml).join("");

  Array.prototype.forEach.call(list.querySelectorAll(".err"), function (row, index) {
    const hidden = !_errorsExpanded && index >= ERRORS_VISIBLE;
    row.classList.toggle("is-hidden", hidden);
  });

  if (btn) {
    if (_allErrors.length > ERRORS_VISIBLE) {
      btn.textContent = _errorsExpanded ? "Ver menos" : "Ver los " + _allErrors.length;
      btn.setAttribute("aria-expanded", _errorsExpanded ? "true" : "false");
      btn.setAttribute("aria-controls", "errors-list");
    }
  }
}

function errorRowHtml(err) {
  const stage = (err && err.stage) || "";
  const chipLabel = STAGE_LABELS[stage] || (stage || "error");
  const platform = err && err.platform ? platformLabel(err.platform) : "—";
  const detail = (err && err.detail) || "";
  const rawUrl = (err && err.url) || "";
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : "";

  const link = url
    ? '<a class="go" href="' + escapeHtml(url) + '" target="_blank" ' +
      'rel="noopener noreferrer" aria-label="Abrir el post">↗</a>'
    : "";

  const date = new Date(Number(err && err.time));
  const iso = Number.isNaN(date.getTime()) ? "" : date.toISOString();

  return (
    '<div class="err">' +
    '<time datetime="' + iso + '">' + formatClock(err && err.time) + "</time>" +
    '<div class="body">' +
    '<div class="line"><span class="chip fail">' + escapeHtml(chipLabel) + "</span>" +
    '<span class="plat-name">' + escapeHtml(platform) + "</span></div>" +
    '<div class="msg">' + escapeHtml(detail) + "</div>" +
    "</div>" +
    link +
    "</div>"
  );
}

/** Pide al background los últimos errores y los pinta. */
async function loadErrors() {
  try {
    const response = await browser.runtime.sendMessage({ type: "GET_ERRORS" });
    renderErrors((response && response.errors) || []);
  } catch (err) {
    console.error("Error cargando errores:", err);
  }
}

// ------------------------------------------------------------------
// NAVEGACIÓN (SPEC-032): pestaña de tareas del motor
// ------------------------------------------------------------------
// Habla SOLO con el gestor (NAV_*, SPEC-031 §4.7). Presencia por el puerto
// "navigation-ui": cerrar el popup lo desconecta y el gestor pausa (CA-8).
// El refresco de 2 s de Actividad sirve de respaldo (RF-8).

const NAV_STATE_LABELS = {
  pending: "pendiente",
  running: "en curso",
  paused: "en pausa",
  blocked: "bloqueada",
  done: "terminada",
  stopped: "detenida",
  error: "error",
};

const NAV_KIND_LABELS = {
  search: "Búsqueda",
  profile: "Perfil",
  group: "Grupo",
  home: "Inicio",
  destination: "Destino",
};

/** Tipos que el formulario ofrece hoy (los demás llegan con sus adaptadores). */
const NAV_FORM_KINDS = ["search", "profile", "home"];

/** Kinds que exigen al menos un término (igual que task-model). */
const NAV_KINDS_WITH_TERMS = ["search", "profile", "group"];

/** Texto humano del motivo de bloqueo (códigos de isBlocked). */
const NAV_BLOCKED_TEXT = {
  captcha: "captcha",
  checkpoint: "checkpoint",
  rate_limit: "rate limit",
  unusual: "actividad inusual",
  login: "inicio de sesión requerido",
};

const NAV_ACTIONS = {
  start: "NAV_START",
  pause: "NAV_PAUSE",
  resume: "NAV_RESUME",
  stop: "NAV_STOP",
  delete: "NAV_DELETE_TASK",
};

let navState = null;
let navPort = null;
let navDefaultsSig = "";
let navListSig = "";
let navPlatformsSig = "";

/** mm:ss para la línea de progreso. */
function formatElapsed(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return mm + ":" + ss;
}

/** Recorta unos límites (en ms/scrolls) a los topes del gestor (CA-6). */
function clampNavLimits(raw, bounds) {
  const b = bounds || {};
  const clamp = function (v, range, dflt) {
    const n = Number(v);
    if (!Array.isArray(range) || range.length !== 2 || !Number.isFinite(n)) return dflt;
    return Math.min(range[1], Math.max(range[0], n));
  };
  return {
    minDelayMs: Math.round(clamp(raw.minDelayMs, b.minDelayMs, 1500)),
    maxDelayMs: Math.round(clamp(raw.maxDelayMs, b.maxDelayMs, 3000)),
    maxDurationMs: Math.round(clamp(raw.maxDurationMs, b.maxDurationMs, 600000)),
    maxScrolls: Math.round(clamp(raw.maxScrolls, b.maxScrolls, 80)),
  };
}

/** Lee los cuatro campos del formulario (segundos/minutos → ms). */
function readNavLimitsForm(bounds) {
  return clampNavLimits({
    minDelayMs: Math.round(Number(valueOf("nav-min-delay")) * 1000),
    maxDelayMs: Math.round(Number(valueOf("nav-max-delay")) * 1000),
    maxDurationMs: Math.round(Number(valueOf("nav-max-duration")) * 60000),
    maxScrolls: Number(valueOf("nav-max-scrolls")),
  }, bounds);
}

/** Rellena el formulario con los defaults del gestor (y los rangos). */
function fillNavForm(data) {
  const dft = (data && data.defaults) || {};
  const bounds = (data && data.bounds) || {};
  const minS = (Number(dft.minDelayMs) || 1500) / 1000;
  const maxS = (Number(dft.maxDelayMs) || 3000) / 1000;
  const minM = Math.round((Number(dft.maxDurationMs) || 600000) / 60000);
  setNumField("nav-min-delay", minS);
  setNumField("nav-max-delay", maxS);
  setNumField("nav-max-duration", minM);
  setNumField("nav-max-scrolls", Number(dft.maxScrolls) || 80);

  const summary = byId("nav-limits-summary");
  if (summary) {
    summary.textContent = minS + "–" + maxS + " s · " + minM + " min · " +
      (Number(dft.maxScrolls) || 80) + " scrolls";
  }
  const hint = byId("nav-bounds-hint");
  if (hint && Array.isArray(bounds.minDelayMs)) {
    hint.textContent = "Topes: pausa " + bounds.minDelayMs[0] / 1000 + "–" +
      bounds.maxDelayMs[1] / 1000 + " s · duración " +
      bounds.maxDurationMs[0] / 60000 + "–" + bounds.maxDurationMs[1] / 60000 +
      " min · " + bounds.maxScrolls[0] + "–" + bounds.maxScrolls[1] + " scrolls.";
  }
}

function setNumField(id, value) {
  const el = byId(id);
  if (el) el.value = String(value);
}

/** Muestra/oculta el campo de términos según el tipo elegido. */
function updateNavTermsVisibility() {
  const kind = valueOf("nav-kind");
  setHidden("nav-terms-field", NAV_KINDS_WITH_TERMS.indexOf(kind) < 0);
  setHidden("nav-home-hint", kind !== "home");
}

function navigationPillHtml(state, isActive) {
  const label = NAV_STATE_LABELS[state] || String(state);
  const live = isActive ? ' aria-live="polite"' : "";
  return '<span class="nav-pill is-' + escapeHtml(state) + '" role="status"' + live +
    ' aria-label="Estado: ' + escapeHtml(label) + '">' + escapeHtml(label) + "</span>";
}

function navigationProgressText(task) {
  const p = (task && task.progress) || {};
  const terms = (task && task.terms || []).length;
  const parts = [];
  if (terms > 0) parts.push("término " + ((Number(p.termIndex) || 0) + 1) + " de " + terms);
  parts.push(formatNumber(p.itemsSeen || 0) + " vistos");
  parts.push(formatElapsed(p.elapsedMs || 0));
  parts.push(formatNumber(p.scrolls || 0) + " scrolls");
  return parts.join(" · ");
}

/** Botones por estado (SPEC-032 §4.2). `blocked` no ofrece Reanudar (RF-6). */
function navigationButtonsHtml(task) {
  let actions = [];
  switch (task.state) {
    case "pending":
      actions = [["start", "Iniciar"], ["delete", "Borrar"]];
      break;
    case "running":
      actions = [["pause", "Pausar"], ["stop", "Detener"]];
      break;
    case "paused":
      actions = [["resume", "Reanudar"], ["stop", "Detener"], ["delete", "Borrar"]];
      break;
    case "blocked":
      actions = [["delete", "Borrar"]];
      break;
    default:
      actions = [["start", "Iniciar de nuevo"], ["delete", "Borrar"]];
      break;
  }
  return actions.map(function (pair) {
    return '<button class="btn' + (pair[0] === "delete" ? " danger" : "") +
      '" type="button" data-action="' + pair[0] + '" data-task="' + escapeHtml(task.id) + '">' +
      pair[1] + "</button>";
  }).join("");
}

function navigationRowHtml(task, activeTaskId) {
  const isActive = task.id === activeTaskId;
  const terms = task.terms || [];
  const summary = terms.length === 0
    ? (task.kind === "home" ? "Timeline de inicio" : "—")
    : "«" + terms.join("», «") + "»";
  const logo = '<i class="logo" style="--m:url(\'icons/platforms/' + escapeHtml(task.platform) +
    '.svg\')" aria-hidden="true"></i>';

  let reason = "";
  if (task.state === "blocked" && task.lastError && task.lastError.code) {
    const txt = NAV_BLOCKED_TEXT[task.lastError.code] || task.lastError.code;
    reason = '<div class="nav-blocked-reason">La tarea quedó bloqueada: ' + escapeHtml(txt) +
      ". <button class=\"link-btn\" type=\"button\" data-goto-actividad=\"1\">Errores recientes</button></div>";
  }

  return (
    '<div class="nav-task' + (isActive ? " is-active" : "") +
    '" data-task-row="' + escapeHtml(task.id) + '">' +
    '<div class="nav-head">' + logo +
    '<div class="nav-title">' + escapeHtml(platformLabel(task.platform)) + " · " +
    escapeHtml(NAV_KIND_LABELS[task.kind] || task.kind) + "</div>" +
    navigationPillHtml(task.state, isActive) +
    "</div>" +
    '<div class="nav-terms" title="' + escapeHtml(summary) + '">' + escapeHtml(summary) + "</div>" +
    '<div class="nav-progress" data-progress>' + escapeHtml(navigationProgressText(task)) + "</div>" +
    reason +
    '<div class="nav-actions">' + navigationButtonsHtml(task) + "</div>" +
    "</div>"
  );
}

/**
 * Pinta la pestaña: formulario (plataformas/defaults, una vez) y lista de
 * tareas. La lista solo se reconstruye cuando cambia estructura o estado;
 * si solo cambia el progreso, se actualiza en sitio (CA-5, RNF-3).
 */
function renderNavigation(data) {
  navState = data || { tasks: [], activeTaskId: null };
  const tasks = Array.isArray(navState.tasks) ? navState.tasks : [];

  // Select de plataformas desde NAV_LIST_TASKS (no codificado aquí).
  const sel = byId("nav-platform");
  if (sel && Array.isArray(navState.platforms)) {
    const sig = navState.platforms.map(function (p) { return p.id; }).join("|");
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = navState.platforms.map(function (p) {
        return '<option value="' + escapeHtml(p.id) + '">' +
          escapeHtml(p.label || p.id) + "</option>";
      }).join("");
    }
  }

  // Defaults y rangos: solo se escriben cuando cambian de verdad.
  const dsig = JSON.stringify(navState.defaults || null) + JSON.stringify(navState.bounds || null);
  if (dsig !== navDefaultsSig) {
    navDefaultsSig = dsig;
    fillNavForm(navState);
  }

  // Lista: la activa primero, luego por updatedAt descendente.
  const sorted = tasks.slice().sort(function (a, b) {
    if ((a.id === navState.activeTaskId) !== (b.id === navState.activeTaskId)) {
      return a.id === navState.activeTaskId ? -1 : 1;
    }
    return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
  });

  setHidden("nav-empty", sorted.length > 0);

  const list = byId("nav-tasks");
  if (!list) return;
  const structure = sorted.map(function (t) {
    return t.id + ":" + t.state + ":" + (t.id === navState.activeTaskId ? 1 : 0);
  }).join("|");

  if (structure !== navListSig) {
    navListSig = structure;
    list.innerHTML = sorted.map(function (t) {
      return navigationRowHtml(t, navState.activeTaskId);
    }).join("");
    return;
  }

  // Progreso puro: mismos nodos, mismo foco.
  sorted.forEach(function (t) {
    const row = list.querySelector('[data-task-row="' + t.id + '"]');
    const prog = row && row.querySelector("[data-progress]");
    if (prog) prog.textContent = navigationProgressText(t);
  });
}

/** Pide el estado completo al gestor. */
async function loadNavigation() {
  try {
    const response = await browser.runtime.sendMessage({ type: "NAV_LIST_TASKS" });
    if (response && response.tasks !== undefined) renderNavigation(response);
  } catch (err) {
    console.error("Error cargando tareas de navegación:", err);
  }
}

function navErrorText(error) {
  const textos = {
    invalid_task: "La tarea no es válida: revisa el tipo y los términos.",
    task_active: "Ya hay una tarea en curso.",
    not_found: "La tarea ya no existe.",
    not_paused: "La tarea no está en pausa.",
    no_tab: "No se pudo abrir la pestaña del sitio.",
    content_unavailable: "La página no responde; vuelve a intentarlo.",
    destination_missing: "El destino configurado no existe o ya no está en Ajustes.",
    navigation_internal: "Error interno de navegación.",
  };
  return textos[error] || "No se pudo completar la acción.";
}

/** Muestra el error en línea; `task_active` ofrece saltar a la tarea activa. */
function showNavError(error) {
  const el = byId("nav-form-error");
  if (!el) return;
  if (error === "task_active") {
    el.className = "status-msg error";
    el.innerHTML = "Ya hay una tarea en curso. " +
      '<button class="link-btn" type="button" id="nav-see-active">Ver la tarea activa</button>';
    const btn = byId("nav-see-active");
    if (btn) btn.addEventListener("click", scrollToActiveTask);
    return;
  }
  el.className = "status-msg error";
  el.textContent = navErrorText(error);
}

function scrollToActiveTask() {
  const list = byId("nav-tasks");
  if (!list || !navState || !navState.activeTaskId) return;
  const row = list.querySelector('[data-task-row="' + navState.activeTaskId + '"]');
  if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
}

/** Envía la acción al gestor y refresca; los errores van en línea (CA-3). */
async function navAction(action, taskId) {
  const type = NAV_ACTIONS[action];
  if (!type) return;
  let response = null;
  try {
    response = await browser.runtime.sendMessage({ type: type, taskId: taskId });
  } catch (err) {
    showNavError("navigation_internal");
    await loadNavigation();
    return;
  }
  if (response && response.ok === false) showNavError(response.error);
  await loadNavigation();
}

/** Crea la tarea tras validar en el cliente (CA-2). */
async function navCreateHandler() {
  const el = byId("nav-form-error");
  const kind = valueOf("nav-kind");
  const platform = valueOf("nav-platform");
  const terms = valueOf("nav-terms").split("\n")
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s; });

  if (NAV_KINDS_WITH_TERMS.indexOf(kind) >= 0 && terms.length === 0) {
    if (el) {
      el.className = "status-msg error";
      el.textContent = "Escribe al menos un término.";
    }
    return;
  }

  const limits = readNavLimitsForm(navState && navState.bounds);
  try {
    const response = await browser.runtime.sendMessage({
      type: "NAV_CREATE_TASK", platform: platform, kind: kind, terms: terms, limits: limits,
    });
    if (response && response.ok) {
      if (el) {
        el.className = "status-msg ok";
        el.textContent = "Tarea creada";
      }
      const ta = byId("nav-terms");
      if (ta) ta.value = "";
      await loadNavigation();
    } else {
      showNavError((response && response.error) || "invalid_task");
    }
  } catch (err) {
    if (el) {
      el.className = "status-msg error";
      el.textContent = "Error: " + (err && err.message ? err.message : "desconocido");
    }
  }
}

/** Guarda los límites del formulario como predeterminados (RF-3). */
async function navSaveDefaultsHandler() {
  const el = byId("nav-form-error");
  try {
    const response = await browser.runtime.sendMessage({
      type: "NAV_SET_DEFAULTS",
      limits: readNavLimitsForm(navState && navState.bounds),
    });
    if (response && response.ok) {
      if (el) {
        el.className = "status-msg ok";
        el.textContent = "Límites guardados como predeterminados";
      }
      if (response.defaults) fillNavForm({ defaults: response.defaults, bounds: navState && navState.bounds });
    } else if (el) {
      el.className = "status-msg error";
      el.textContent = "No se pudieron guardar los límites.";
    }
  } catch (err) {
    if (el) {
      el.className = "status-msg error";
      el.textContent = "Error: " + (err && err.message ? err.message : "desconocido");
    }
  }
}

/** Delegación de clics de la lista: acciones, borrar en dos pasos, saltos. */
function bindNavigationEvents() {
  const list = byId("nav-tasks");
  if (!list || list._navBound) return;
  list._navBound = true;

  list.addEventListener("click", async function (event) {
    const target = event.target;
    const btn = target && target.closest ? target.closest("button") : null;
    if (!btn) return;

    if (btn.id === "nav-see-active") {
      scrollToActiveTask();
      return;
    }
    if (btn.hasAttribute("data-goto-actividad")) {
      const idx = _tabs.findIndex(function (t) {
        return t.getAttribute("aria-controls") === "panel-actividad";
      });
      if (idx >= 0) selectTab(idx, true);
      return;
    }

    const action = btn.getAttribute("data-action");
    const taskId = btn.getAttribute("data-task");
    if (!action || !taskId) return;

    // Borrado con confirmación en línea (RF-9): primer clic arma.
    if (action === "delete" && btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.textContent = "¿Seguro?";
      setTimeout(function () {
        if (btn.isConnected) {
          btn.dataset.armed = "0";
          btn.textContent = "Borrar";
        }
      }, 4000);
      return;
    }

    try {
      await navAction(action, taskId);
    } catch (err) {
      console.error("Acción de navegación falló:", err);
    }
  });
}

/** Conecta los eventos de la pestaña (llamado desde setupEvents). */
function setupNavigationEvents() {
  bindNavigationEvents();
  const create = byId("nav-create");
  if (create) create.addEventListener("click", navCreateHandler);
  const saveDefaults = byId("nav-save-defaults");
  if (saveDefaults) saveDefaults.addEventListener("click", navSaveDefaultsHandler);
  const kind = byId("nav-kind");
  if (kind) kind.addEventListener("change", updateNavTermsVisibility);
  updateNavTermsVisibility();
}

/**
 * Puerto de presencia (CA-8): el gestor pausa al cerrar el popup y reanuda
 * al abrirlo (SPEC-031 §4.7). Empuja progreso/bloqueo/fin en vivo.
 */
function connectNavigationPort() {
  try {
    if (typeof browser === "undefined" || !browser.runtime ||
        typeof browser.runtime.connect !== "function") return;
    navPort = browser.runtime.connect({ name: "navigation-ui" });
    if (navPort && navPort.onMessage) {
      navPort.onMessage.addListener(handleNavigationPush);
    }
    if (navPort && navPort.onDisconnect) {
      navPort.onDisconnect.addListener(function () { navPort = null; });
    }
  } catch (_) {
    navPort = null; // contexto degradado: queda el refresco de 2 s
  }
}

function disconnectNavigationPort() {
  if (navPort) {
    try { navPort.disconnect(); } catch (_) { /* ya cortado */ }
    navPort = null;
  }
}

/** Eventos empujados por el gestor por el puerto. */
function handleNavigationPush(event) {
  if (!event || !navState || !Array.isArray(navState.tasks)) return;
  if (event.type === "navigation:progress" && event.taskId) {
    const task = navState.tasks.find(function (t) { return t.id === event.taskId; });
    if (!task) return;
    const p = task.progress || (task.progress = {});
    ["termIndex", "planStep", "actions", "scrolls", "itemsSeen", "elapsedMs", "pageLoads"].forEach(function (k) {
      if (typeof event[k] === "number") p[k] = event[k];
    });
    if (typeof event.phase === "string") p.phase = event.phase;
    renderNavigation(navState);
    return;
  }
  if (event.type === "navigation:blocked" || event.type === "navigation:done" ||
      event.type === "navigation:stalled") {
    loadNavigation(); // reconcilia con el gestor (fuente de verdad)
  }
}

// ------------------------------------------------------------------
// ESTADO EN VIVO
// ------------------------------------------------------------------

let liveRefreshTimer = null;
let currentConfig = null;
let currentStats = null;

const LIVE_STORAGE_KEYS = ["fb_stats", "sc_operations", "sc_surfaces", "sc_diag"];

function startLiveRefresh() {
  if (liveRefreshTimer) return;

  // Respaldo por si `onChanged` no dispara (escritura antes del listener).
  liveRefreshTimer = setInterval(function () {
    if (typeof document !== "undefined" && document.hidden) return; // RNF-1
    loadStats();
    loadErrors();
    loadNavigation(); // respaldo del puerto navigation-ui (RF-8)
  }, 2000);

  try {
    browser.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local") return;
      for (const key of LIVE_STORAGE_KEYS) {
        if (changes[key]) {
          loadStats();
          loadErrors();
          return;
        }
      }
    });
  } catch (_) { /* onChanged no disponible */ }
}

function markLiveStale(stale) {
  const el = byId("live-indicator");
  if (!el) return;
  el.classList.toggle("is-stale", !!stale);
  el.textContent = stale ? "sin datos" : "en vivo";
}

async function loadStats() {
  try {
    const response = await browser.runtime.sendMessage({ type: "GET_STATS" });
    const stats = (response && response.stats) || {};
    currentStats = stats;

    renderTape(stats);
    renderHeader(currentConfig || {}, stats);
    renderPlatforms(currentConfig || {}, stats);
    renderSinks(currentConfig || {}, stats);

    markLiveStale(false);
  } catch (err) {
    console.error("Error cargando stats:", err);
    markLiveStale(true);
  }
}

// ------------------------------------------------------------------
// CONFIGURACIÓN
// ------------------------------------------------------------------

async function loadConfig() {
  try {
    const response = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
    const cfg = (response && response.config) || {};
    currentConfig = cfg;

    // Borrador autoguardado: recupera lo escrito sin pulsar Guardar.
    // Puede contener token/chatId en storage.local (S-02, TTL 24 h).
    const stored = await browser.storage.local.get("fb_config_draft");
    let draft = stored.fb_config_draft || {};
    if (Number.isFinite(draft.savedAt) && Date.now() - draft.savedAt > DRAFT_TTL_MS) {
      draft = {};
      await browser.storage.local.remove("fb_config_draft").catch(function () {});
    }

    const delivery = cfg.delivery || {};
    const telegram = delivery.telegram || {};
    const session = cfg.session || {};

    const token = byId("cfg-tg-token");
    if (token) token.value = telegram.token || (draft && draft.token) || "";
    const chatId = byId("cfg-tg-chatid");
    if (chatId) chatId.value = telegram.chatId || (draft && draft.chatId) || "";

    const retries = byId("cfg-max-retries");
    if (retries) {
      retries.value = draft.maxRetries !== undefined ? draft.maxRetries : (session.maxRetries || 3);
    }
    const settle = byId("cfg-settle");
    if (settle) {
      const ms = Number(session.settleMs);
      settle.value = Number.isFinite(ms) ? ms / 1000 : 6;
    }
    const ignored = byId("cfg-ignored");
    if (ignored) {
      ignored.value = draft.ignored !== undefined
        ? draft.ignored
        : (session.ignoredOperations || []).join(", ");
    }

    const enabled = draft.enabled !== undefined ? draft.enabled : cfg.enabled !== false;
    const headerToggle = byId("capture-toggle");
    if (headerToggle) headerToggle.checked = enabled;
    const ajustesToggle = byId("capture-toggle-ajustes");
    if (ajustesToggle) ajustesToggle.checked = enabled;

    const layout = byId("cfg-local-layout");
    if (layout) layout.value = (delivery.local && delivery.local.layout) || "per-platform";

    const api = delivery.api || {};
    const apiUrl = byId("cfg-api-url");
    if (apiUrl) apiUrl.value = api.baseUrl || "";
    const apiKey = byId("cfg-api-key");
    if (apiKey) {
      apiKey.value = "";
      if (api.apiKey) apiKey.placeholder = "(configurada — " + String(api.apiKey).length + " chars)";
    }
    const apiTargets = byId("cfg-api-targets");
    if (apiTargets) {
      apiTargets.value = Array.isArray(api.targets) ? api.targets.join(", ") : "";
    }

    const version = byId("version-line");
    if (version && browser.runtime.getManifest) {
      const manifest = browser.runtime.getManifest();
      if (manifest && manifest.version) {
        version.textContent = "Social Crawler " + manifest.version + " · Firefox MV2 · sin telemetría";
      }
    }

    renderHeader(cfg, currentStats || {});
    renderPlatforms(cfg, currentStats || {});
    renderSinks(cfg, currentStats || {});
  } catch (err) {
    console.error("Error cargando config:", err);
  }
}

// ------------------------------------------------------------------
// AUTOGUARDADO DEL FORMULARIO (DRAFT)
// ------------------------------------------------------------------

let draftTimer = null;

/** Caduca el borrador local (con credenciales Telegram) a las 24 h (SPEC-014 S-02). */
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Persiste los campos de configuración al escribir para que no se pierdan al
 * cerrar la popup. Solo se aplican al pulsar Guardar.
 * Incluye token/chatId en storage.local por UX (CA-3), con TTL de 24 h.
 */
function scheduleDraftSave() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(function () {
    draftTimer = null;
    const draft = {
      maxRetries: valueOf("cfg-max-retries"),
      ignored: valueOf("cfg-ignored"),
      enabled: checkedOf("capture-toggle"),
      token: valueOf("cfg-tg-token"),
      chatId: valueOf("cfg-tg-chatid"),
      savedAt: Date.now(),
    };
    browser.storage.local.set({ fb_config_draft: draft }).catch(function () {});
  }, 600);
}

function valueOf(id) {
  const el = byId(id);
  return el && el.value !== undefined ? el.value : "";
}

function checkedOf(id) {
  const el = byId(id);
  return !!(el && el.checked);
}

// ------------------------------------------------------------------
// EVENTOS
// ------------------------------------------------------------------

function setupEvents() {
  // «Ver todos» / «Ver menos» de la lista de errores.
  const allErrors = byId("btn-all-errors");
  if (allErrors) {
    allErrors.addEventListener("click", function () {
      _errorsExpanded = !_errorsExpanded;
      paintErrors();
    });
  }

  // Autoguardado del formulario al escribir.
  if (typeof document !== "undefined" && document.querySelectorAll) {
    const fields = document.querySelectorAll("#panel-destinos input, #panel-ajustes input, #panel-ajustes select");
    Array.prototype.forEach.call(fields, function (el) {
      el.addEventListener("input", scheduleDraftSave);
      el.addEventListener("change", scheduleDraftSave);
    });
  }
  const headerToggle = byId("capture-toggle");
  if (headerToggle) headerToggle.addEventListener("change", scheduleDraftSave);

  // Cambio de captura (cabecera y ajustes comparten estado).
  ["capture-toggle", "capture-toggle-ajustes"].forEach(function (id) {
    const el = byId(id);
    if (!el) return;
    el.addEventListener("change", async function (event) {
      const enabled = event.target.checked;
      const other = byId(id === "capture-toggle" ? "capture-toggle-ajustes" : "capture-toggle");
      if (other) other.checked = enabled;
      try {
        await browser.runtime.sendMessage({ type: "SET_ENABLED", enabled: enabled });
        if (currentConfig) currentConfig.enabled = enabled;
      } catch (err) {
        console.error("Error cambiando estado:", err);
      }
    });
  });

  // Guardar Telegram.
  const saveTelegram = byId("btn-save-config");
  if (saveTelegram) {
    saveTelegram.addEventListener("click", async function () {
      const token = valueOf("cfg-tg-token").trim();
      const chatId = valueOf("cfg-tg-chatid").trim();
      if (!token || !chatId) {
        showStatus("config-status", "Telegram requiere token y chat_id", "error");
        return;
      }
      try {
        const actual = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
        const base = (actual && actual.config) || {};
        const baseDelivery = base.delivery || {};
        const config = {
          ...base,
          configVersion: 3,
          delivery: {
            ...baseDelivery,
            telegram: {
              ...(baseDelivery.telegram || {}),
              token: token,
              chatId: chatId,
              enabled: true,
            },
          },
        };
        await browser.runtime.sendMessage({ type: "SET_CONFIG", config: config });
        await browser.storage.local.remove("fb_config_draft");
        showStatus("config-status", "Telegram guardado", "ok");
        await loadConfig();
      } catch (err) {
        showStatus("config-status", "Error al guardar: " + err.message, "error");
      }
    });
  }

  // Resetear contadores con confirmación en línea.
  confirmAction("btn-reset-stats", "Resetear contadores", async function () {
    await browser.runtime.sendMessage({ type: "RESET_STATS" });
    await loadStats();
  });

  // Limpiar historial de URLs vistas con confirmación en línea.
  confirmAction("btn-clear-seen", "Limpiar URLs vistas", async function () {
    await browser.runtime.sendMessage({ type: "CLEAR_SEEN" });
    showStatus("session-status", "Historial de URLs visto limpiado", "ok");
    await loadStats();
  });

  // Probar Telegram.
  const testTelegram = byId("btn-test-telegram");
  if (testTelegram) testTelegram.addEventListener("click", testTelegramHandler);

  // Probar API.
  const testApi = byId("btn-test-api");
  if (testApi) testApi.addEventListener("click", testApiHandler);

  // Guardar API.
  const saveApi = byId("btn-save-api-config");
  if (saveApi) saveApi.addEventListener("click", saveApiHandler);

  // Borrar la clave de API (con confirmación en línea).
  confirmAction(
    "btn-clear-api-key",
    "Borrar clave",
    clearApiKeyHandler,
    "api-config-status",
    ["cfg-api-key", "cfg-api-url", "cfg-api-targets"]
  );

  // Exportar JSON local.
  const exportLocal = byId("btn-export-local");
  if (exportLocal) exportLocal.addEventListener("click", exportLocalHandler);

  // Guardar formato del JSON local.
  const saveLocal = byId("btn-save-local");
  if (saveLocal) saveLocal.addEventListener("click", saveLocalHandler);

  // Guardar ajustes de sesión.
  const saveSession = byId("btn-save-session");
  if (saveSession) saveSession.addEventListener("click", saveSessionHandler);

  // Pestaña Navegación (SPEC-032).
  setupNavigationEvents();
}

/**
 * Pide confirmación en línea: el primer clic arma, el segundo ejecuta.
 *
 * @param {string} buttonId
 * @param {string} label etiqueta normal del botón
 * @param {Function} action
 * @param {string} [statusId] bloque donde mostrar el error (por defecto `session-status`)
 * @param {string[]} [disarmOn] ids de campos: escribir en ellos desarma el borrado
 */
function confirmAction(buttonId, label, action, statusId, disarmOn) {
  const btn = byId(buttonId);
  if (!btn) return;
  let armed = false;

  function disarm() {
    armed = false;
    btn.textContent = label;
    btn.setAttribute("aria-pressed", "false");
  }

  if (Array.isArray(disarmOn)) {
    disarmOn.forEach(function (fieldId) {
      const field = byId(fieldId);
      if (field) field.addEventListener("input", disarm);
    });
  }

  btn.addEventListener("click", async function () {
    if (!armed) {
      armed = true;
      btn.textContent = "¿Seguro?";
      btn.setAttribute("aria-pressed", "true");
      setTimeout(disarm, 4000);
      return;
    }
    disarm();
    try {
      await action();
    } catch (err) {
      console.error("Error en " + buttonId + ":", err);
      showStatus(
        statusId || "session-status",
        "Error: " + (err && err.message ? err.message : "desconocido"),
        "error"
      );
    }
  });
}

async function testTelegramHandler() {
  const el = byId("telegram-test-result");
  const token = valueOf("cfg-tg-token").trim();
  const chatId = valueOf("cfg-tg-chatid").trim();

  if (!token || !chatId) {
    if (el) {
      el.className = "result error";
      el.textContent = "Configura token y chat_id primero";
    }
    return;
  }

  if (el) {
    el.className = "result";
    el.textContent = "Enviando mensaje de prueba...";
  }
  try {
    const response = await browser.runtime.sendMessage({ type: "TEST_TELEGRAM", token: token, chatId: chatId });
    renderTelegramTest(response && response.result);
  } catch (err) {
    if (el) {
      el.className = "result error";
      el.textContent = "Error: " + (err && err.message ? err.message : "no se pudo conectar con el background");
    }
  }
}

function renderTelegramTest(result) {
  const el = byId("telegram-test-result");
  if (!el) return;
  if (result && result.ok) {
    el.className = "result ok";
    el.textContent = "Telegram: mensaje de prueba enviado al grupo";
  } else {
    el.className = "result error";
    el.textContent = "Telegram: fallo (HTTP " + ((result && result.status) || "?") + ") — " +
      ((result && result.description) || "error");
  }
}

async function testApiHandler() {
  const el = byId("api-test-result");
  const apiUrl = valueOf("cfg-api-url").trim();
  let apiKey = valueOf("cfg-api-key").trim();

  // La clave real no se repinta en el formulario: si el campo está vacío se
  // usa la guardada para probar sin obligar a reescribirla.
  if (apiUrl && !apiKey) {
    try {
      const actual = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
      const baseApi = ((actual && actual.config && actual.config.delivery) || {}).api || {};
      apiKey = baseApi.apiKey || "";
    } catch (err) {
      apiKey = "";
    }
  }

  if (!apiUrl || !apiKey) {
    if (el) {
      el.className = "result error";
      el.textContent = "Configura URL y clave primero";
    }
    return;
  }

  if (el) {
    el.className = "result";
    el.textContent = "Verificando...";
  }
  try {
    const response = await browser.runtime.sendMessage({ type: "TEST_API", url: apiUrl, apiKey: apiKey });
    if (el) {
      if (response && response.ok) {
        el.className = "result ok";
        el.textContent = "API: conexión exitosa — destinos: " + ((response.targets || []).join(", ") || "—");
      } else {
        el.className = "result error";
        el.textContent = "Error: " + ((response && response.error) || "desconocido");
      }
    }
  } catch (err) {
    if (el) {
      el.className = "result error";
      el.textContent = "Error: " + err.message;
    }
  }
}

async function saveApiHandler() {
  const apiUrl = valueOf("cfg-api-url").trim();
  const typedKey = valueOf("cfg-api-key").trim();
  const apiTargets = valueOf("cfg-api-targets").split(",").map(function (s) {
    return s.trim();
  }).filter(function (s) { return s; });

  try {
    const actual = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
    const base = (actual && actual.config) || {};
    const baseDelivery = base.delivery || {};
    const baseApi = baseDelivery.api || {};

    // El campo de clave se vacía al cargar (la clave real solo vive en
    // storage.local). Si el usuario no escribe una nueva, se conserva la
    // existente en vez de borrarla en silencio.
    const apiKey = typedKey || baseApi.apiKey || "";
    const enabled = typedKey
      ? !!apiKey && !!apiUrl
      : baseApi.enabled === true;

    const config = {
      ...base,
      configVersion: 3,
      delivery: {
        ...baseDelivery,
        api: {
          ...baseApi,
          baseUrl: apiUrl || "",
          apiKey: apiKey,
          targets: apiTargets,
          enabled: enabled,
        },
      },
    };
    await browser.runtime.sendMessage({ type: "SET_CONFIG", config: config });
    showStatus("api-config-status", "Configuración API guardada", "ok");
  } catch (err) {
    showStatus("api-config-status", "Error al guardar: " + err.message, "error");
  }
}

/**
 * Borra la clave de ingesta guardada y desactiva el destino API.
 * Es la contrapartida explícita de conservar la clave al guardar con el campo
 * vacío: el usuario puede revocarla localmente sin tocar el resto de la config.
 */
async function clearApiKeyHandler() {
  const actual = await browser.runtime.sendMessage({ type: "GET_CONFIG" });
  const base = (actual && actual.config) || {};
  const baseDelivery = base.delivery || {};
  const baseApi = baseDelivery.api || {};

  const config = {
    ...base,
    configVersion: 3,
    delivery: {
      ...baseDelivery,
      api: { ...baseApi, apiKey: "", enabled: false },
    },
  };

  const response = await browser.runtime.sendMessage({ type: "SET_CONFIG", config: config });
  if (response && response.ok === false) {
    throw new Error(response.error || "no se pudo guardar la configuración");
  }

  const keyField = byId("cfg-api-key");
  if (keyField) {
    keyField.value = "";
    keyField.placeholder = "Clave API (enmascarada)";
  }
  showStatus("api-config-status", "Clave de API borrada; el destino queda desactivado", "ok");
  await loadConfig();
  await loadStats();
}

async function exportLocalHandler() {
  const el = byId("export-status");
  if (el) {
    el.textContent = "Exportando...";
    el.className = "status-msg";
  }
  try {
    const response = await browser.runtime.sendMessage({ type: "EXPORT_LOCAL" });
    if (!el) return;
    if (response && response.ok) {
      // El background ya esperó al flush: "ok" significa fichero generado.
      el.textContent = response.message || "Exportación JSON generada";
      el.className = "status-msg ok";
      setTimeout(function () {
        el.textContent = "";
        el.className = "status-msg";
      }, 2500);
    } else {
      el.textContent = "Error: " + ((response && response.error) || "sink local no disponible");
      el.className = "status-msg error";
    }
  } catch (err) {
    if (el) {
      el.textContent = "Error: " + (err && err.message ? err.message : "no se pudo conectar con el background");
      el.className = "status-msg error";
    }
  }
}

// ------------------------------------------------------------------
// HELPERS
// ------------------------------------------------------------------

function showStatus(elementId, msg, type) {
  const el = byId(elementId);
  if (!el) return;
  el.textContent = msg;
  el.className = "status-msg " + type;
  setTimeout(function () {
    el.textContent = "";
    el.className = "status-msg";
  }, 2500);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

// ------------------------------------------------------------------
// ARRANQUE
// ------------------------------------------------------------------

document.addEventListener("DOMContentLoaded", async function () {
  setupTabs();
  await loadConfig();
  await loadStats();
  await loadErrors();
  setupEvents();
  connectNavigationPort(); // presencia: cerrar el popup pausa la tarea (CA-8)
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("unload", disconnectNavigationPort);
  }
  await loadNavigation();
  startLiveRefresh();
});
