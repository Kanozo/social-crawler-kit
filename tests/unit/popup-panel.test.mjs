/**
 * popup-panel.test.mjs — SPEC-017 (panel del popup)
 * ==================================================
 *
 * Pruebas del panel nuevo sobre el HTML real de `src/popup.html` (jsdom) y de
 * las funciones de render de `popup.js` cargadas en un contexto `vm`.
 *
 * Cada bloque corresponde a una tarea del plan de la spec:
 *   T1 armazón y pestañas accesibles
 *   T2 cinta de captura
 *   T3 plataformas y logos
 *   T4 errores
 *   T5 destinos
 *   T6 ajustes y estado vacío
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

/* ------------------------------------------------------------------ */
/*  Utilidades                                                         */
/* ------------------------------------------------------------------ */

function readSrc(file) {
  return fs.readFileSync(path.join(repoRoot, "src", file), "utf8");
}

/** Config de fábrica reducida, suficiente para renderizar el panel. */
function baseConfig(overrides = {}) {
  return {
    configVersion: 3,
    enabled: true,
    platforms: {
      facebook: { enabled: true },
      instagram: { enabled: true },
      bluesky: { enabled: false },
      x: { enabled: false },
      threads: { enabled: false },
      pinterest: { enabled: false },
      mastodon: { enabled: false },
      ...(overrides.platforms || {}),
    },
    delivery: {
      telegram: { enabled: true, token: "123:x", chatId: "-100", payload: "legacy" },
      local: { enabled: true, layout: "per-platform", includeNative: true, folder: "social-crawler" },
      api: { enabled: false, baseUrl: "http://127.0.0.1:8787", apiKey: "", targets: [] },
      ...(overrides.delivery || {}),
    },
    session: { maxRetries: 3, settleMs: 6000, ignoredOperations: [], ...(overrides.session || {}) },
  };
}

/** Stats con la forma que produce `StatsManager.get()` tras SPEC-017. */
function baseStats(overrides = {}) {
  return {
    captured: 0,
    sent_ok: 0,
    duplicate: 0,
    failed: 0,
    rejected: 0,
    byPlatform: {},
    bySink: {},
    failedUrls: [],
    lastErrors: [],
    ...overrides,
  };
}

/**
 * Carga `popup.html` en jsdom y ejecuta `popup.js` en un contexto `vm` con
 * ese documento como global. Devuelve el `api` (funciones de primer nivel) y
 * los dobles de `browser`.
 */
function makePopup(options = {}) {
  const dom = new JSDOM(readSrc("popup.html"), { url: "https://example.invalid/popup.html" });
  const browser = makeBrowserStub(options.storage || {});
  browser.runtime.sendMessage = async (msg) => {
    if (msg.type === "GET_STATS") return { stats: options.stats || baseStats() };
    if (msg.type === "GET_ERRORS") return { errors: options.errors || [] };
    if (msg.type === "GET_CONFIG") return { config: options.config || baseConfig() };
    if (msg.type === "GET_DIAG") return { diag: null, seenCount: 0 };
    if (msg.type === "SET_CONFIG") return { ok: true };
    if (msg.type === "SET_ENABLED") return { ok: true };
    return {};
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

  return { dom, api, browser, document: dom.window.document };
}

function fire(node, type, init = {}) {
  node.dispatchEvent(new node.ownerDocument.defaultView.KeyboardEvent(type, init));
}

function activeTab(document) {
  return [...document.querySelectorAll('[role="tab"]')].filter(
    (t) => t.getAttribute("aria-selected") === "true"
  );
}

function activePanel(document) {
  return [...document.querySelectorAll('[role="tabpanel"]')].filter(
    (p) => p.getAttribute("data-active") === "true"
  );
}

/* ------------------------------------------------------------------ */
/*  T1 — Armazón y pestañas accesibles (CA-1, CA-7, RF-7)              */
/* ------------------------------------------------------------------ */

test("T1 CA-1: cuatro pestañas con roles ARIA y sus paneles (SPEC-032)", () => {
  const dom = new JSDOM(readSrc("popup.html"));
  const document = dom.window.document;

  const tablist = document.querySelector('[role="tablist"]');
  assert.ok(tablist, "hay un tablist");

  const tabs = [...document.querySelectorAll('[role="tab"]')];
  assert.deepEqual(
    tabs.map((t) => t.id),
    // SPEC-032 §4.1: orden definitivo Actividad · Navegación · Destinos · Ajustes
    ["tab-actividad", "tab-navegacion", "tab-destinos", "tab-ajustes"],
    "las cuatro pestañas en orden"
  );

  for (const tab of tabs) {
    const panel = document.getElementById(tab.getAttribute("aria-controls"));
    assert.ok(panel, `la pestaña ${tab.id} controla un panel existente`);
    assert.equal(panel.getAttribute("role"), "tabpanel");
    assert.equal(panel.getAttribute("aria-labelledby"), tab.id);
    assert.ok(panel.hasAttribute("tabindex"), "el panel es enfocable");
  }

  // Solo una pestaña y un panel activos al abrir.
  assert.equal(
    tabs.filter((t) => t.getAttribute("aria-selected") === "true").length,
    1,
    "una sola pestaña seleccionada"
  );
  const active = tabs.find((t) => t.getAttribute("aria-selected") === "true");
  assert.equal(active.id, "tab-actividad", "arranca en Actividad");
});

test("T1 CA-1: las acciones previas siguen presentes en el HTML", () => {
  const dom = new JSDOM(readSrc("popup.html"));
  const document = dom.window.document;

  const ids = [
    "capture-toggle",
    "cfg-tg-token",
    "cfg-tg-chatid",
    "cfg-max-retries",
    "cfg-ignored",
    "btn-test-telegram",
    "btn-save-config",
    "btn-export-local",
    "cfg-api-url",
    "cfg-api-key",
    "cfg-api-targets",
    "btn-test-api",
    "btn-save-api-config",
    "btn-reset-stats",
    "btn-clear-seen",
  ];
  for (const id of ids) {
    assert.ok(document.getElementById(id), `existe #${id}`);
  }
});

test("T1 CA-7: flechas y Home/End cambian de pestaña y de panel", () => {
  const { api, document } = makePopup();
  api.setupTabs();

  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const first = document.getElementById("tab-actividad");

  assert.equal(activePanel(document)[0].id, "panel-actividad");

  fire(first, "keydown", { key: "ArrowRight" });
  assert.equal(activeTab(document)[0].id, "tab-navegacion");
  assert.equal(activePanel(document)[0].id, "panel-navegacion");

  fire(document.getElementById("tab-navegacion"), "keydown", { key: "End" });
  assert.equal(activeTab(document)[0].id, "tab-ajustes");
  assert.equal(activePanel(document)[0].id, "panel-ajustes");

  fire(document.getElementById("tab-ajustes"), "keydown", { key: "ArrowRight" });
  assert.equal(activeTab(document)[0].id, "tab-actividad", "ArrowRight da la vuelta");

  fire(document.getElementById("tab-actividad"), "keydown", { key: "Home" });
  assert.equal(activeTab(document)[0].id, "tab-actividad");

  // Roving tabindex: solo la pestaña activa está en el orden de tabulación.
  assert.equal(document.getElementById("tab-actividad").tabIndex, 0);
  assert.equal(document.getElementById("tab-navegacion").tabIndex, -1);
  assert.equal(document.getElementById("tab-destinos").tabIndex, -1);
});

test("T1 RF-7: la hoja de estilo fija la retícula de 420×600", () => {
  const css = readSrc("popup.css");
  assert.match(css, /--ink:/, "hay tokens de color");
  assert.match(css, /--signal:/, "hay token de acento");
  assert.match(css, /width:\s*420px/, "ancho de 420 px");
  assert.match(css, /height:\s*600px/, "alto de 600 px");
  assert.match(css, /prefers-reduced-motion/, "respeta prefers-reduced-motion");
});

test("T1 RF-6: ni el HTML ni el CSS cargan recursos externos", () => {
  for (const file of ["popup.html", "popup.css"]) {
    const text = readSrc(file);
    assert.doesNotMatch(text, /(?:src|href)\s*=\s*["']https?:/i, `${file}: sin src/href remotos`);
    assert.doesNotMatch(text, /url\(\s*["']?https?:/i, `${file}: sin url() remota`);
    assert.doesNotMatch(text, /@import/i, `${file}: sin @import`);
  }
});

/* ------------------------------------------------------------------ */
/*  T2 — Cinta de captura (CA-2, RF-2)                                 */
/* ------------------------------------------------------------------ */

test("T2 CA-2: la cinta reparte las cifras y el aria-label las contiene", () => {
  const { api, document } = makePopup();
  api.renderTape(
    baseStats({ captured: 386, sent_ok: 312, duplicate: 41, rejected: 12, failed: 5 })
  );

  const tape = document.getElementById("tape");
  assert.match(tape.getAttribute("aria-label"), /386 capturados/);
  assert.match(tape.getAttribute("aria-label"), /312 entregados/);
  assert.match(tape.getAttribute("aria-label"), /41 duplicados/);
  assert.match(tape.getAttribute("aria-label"), /12 rechazados/);
  assert.match(tape.getAttribute("aria-label"), /5 fallidos/);
  assert.match(tape.getAttribute("aria-label"), /16 pendientes/);

  const widthOf = (cls) => {
    const el = tape.querySelector("." + cls);
    assert.ok(el, `existe el segmento ${cls}`);
    return Number.parseFloat(el.style.width);
  };

  assert.equal(Math.round(widthOf("t-ok")), Math.round((312 / 386) * 100));
  assert.equal(Math.round(widthOf("t-dup")), Math.round((41 / 386) * 100));
  assert.equal(Math.round(widthOf("t-reject")), Math.round((12 / 386) * 100));
  assert.equal(Math.round(widthOf("t-fail")), Math.round((5 / 386) * 100));
  assert.ok(widthOf("t-pending") > 0, "el resto se pinta como pendiente");

  assert.equal(document.getElementById("tape-ok").textContent, "312");
  assert.equal(document.getElementById("tape-dup").textContent, "41");
  assert.equal(document.getElementById("tape-reject").textContent, "12");
  assert.equal(document.getElementById("tape-fail").textContent, "5");
  assert.match(document.getElementById("tape-note").textContent, /16 pendientes/);
});

test("T2 RF-2: si las cifras no cuadran, el resto es pendiente", () => {
  const { api, document } = makePopup();
  api.renderTape(baseStats({ captured: 10, sent_ok: 2, duplicate: 0, rejected: 0, failed: 0 }));

  const tape = document.getElementById("tape");
  assert.match(tape.getAttribute("aria-label"), /8 pendientes/);
  assert.equal(Number.parseFloat(tape.querySelector(".t-pending").style.width), 80);
});

test("T2 CA-5: sin capturas la cinta queda vacía y lo dice", () => {
  const { api, document } = makePopup();
  api.renderTape(baseStats());

  const tape = document.getElementById("tape");
  assert.ok(tape.classList.contains("is-empty"), "la cinta vacía se marca");
  assert.match(tape.getAttribute("aria-label"), /sin capturas/i);
  assert.match(document.getElementById("tape-note").textContent, /Aún no hay capturas/);
  assert.equal(document.getElementById("tape-ok").textContent, "0");
});

/* ------------------------------------------------------------------ */
/*  T3 — Plataformas y logos (CA-3, CA-10, RF-3)                       */
/* ------------------------------------------------------------------ */

test("T3 RF-3/CA-3: las siete plataformas aparecen, activas o no", () => {
  const stats = baseStats({
    captured: 3460,
    sent_ok: 3280,
    byPlatform: {
      facebook: { captured: 2140, duplicate: 10, rejected: 4, sent_ok: 1969, failed: 0 },
      instagram: { captured: 1002, duplicate: 3, rejected: 2, sent_ok: 712, failed: 0 },
      x: { captured: 318, duplicate: 5, rejected: 1, sent_ok: 280, failed: 3 },
      mastodon: { captured: 0, duplicate: 0, rejected: 0, sent_ok: 0, failed: 0 },
    },
  });
  const config = baseConfig({
    platforms: {
      facebook: { enabled: true },
      instagram: { enabled: true },
      bluesky: { enabled: false },
      x: { enabled: true },
      threads: { enabled: false },
      pinterest: { enabled: false },
      mastodon: { enabled: true },
    },
  });

  const { api, document } = makePopup({ config, stats });
  api.renderPlatforms(config, stats);

  const rows = [...document.querySelectorAll(".plat")];
  assert.deepEqual(
    rows.map((r) => r.getAttribute("data-platform")),
    ["facebook", "instagram", "x", "mastodon", "bluesky", "threads", "pinterest"],
    "siete filas: las activas primero, luego por cifra"
  );

  const testRow = (id) => rows.find((r) => r.getAttribute("data-platform") === id);

  const fb = testRow("facebook");
  assert.match(fb.querySelector(".count").textContent, /2[.,]?140/);
  assert.match(fb.querySelector(".state").textContent, /activa · 92 %/);
  assert.equal(fb.querySelector(".meter i").style.width, "92%");

  const x = testRow("x");
  assert.match(x.querySelector(".state").textContent, /3 fallos/);
  assert.ok(x.querySelector(".state .bad"), "los fallos se marcan en color de fallo");

  const mastodon = testRow("mastodon");
  assert.match(mastodon.querySelector(".state").textContent, /sin datos todavía/);
  assert.equal(mastodon.querySelector(".meter"), null, "sin micro-barra si no hay datos");

  const bluesky = testRow("bluesky");
  assert.match(bluesky.querySelector(".state").textContent, /inactiva/);
  assert.ok(bluesky.querySelector('input[type="checkbox"]'), "las inactivas llevan interruptor");
  assert.equal(bluesky.querySelector(".count"), null, "las inactivas no muestran cifra");
  assert.ok(bluesky.classList.contains("is-off"));

  const fbToggle = fb.querySelector('input[type="checkbox"]');
  assert.ok(fbToggle, "las activas también llevan interruptor (se pueden desactivar)");
  assert.equal(fbToggle.checked, true);
});

test("T3: el refresco de cifras actualiza sin recrear el interruptor", () => {
  const config = baseConfig({ platforms: { facebook: { enabled: true } } });
  const { api, document } = makePopup();

  api.renderPlatforms(config, baseStats({
    byPlatform: { facebook: { captured: 10, sent_ok: 5, failed: 0 } },
  }));
  const before = document.querySelector('[data-platform="facebook"] input[type="checkbox"]');
  assert.ok(before);

  api.renderPlatforms(config, baseStats({
    byPlatform: { facebook: { captured: 20, sent_ok: 15, failed: 1 } },
  }));
  const after = document.querySelector('[data-platform="facebook"] input[type="checkbox"]');

  assert.strictEqual(before, after, "mismo nodo: no se pierde el foco");
  assert.match(document.querySelector('[data-platform="facebook"] .count').textContent, /20/);
  assert.match(document.querySelector('[data-platform="facebook"] .state').textContent, /1 fallo/);
});

test("T3: PLATFORM_ORDER coincide con adaptadores, logos y tokens de color", () => {
  const { api } = makePopup();
  const ids = [...api.PLATFORM_ORDER];

  const adapters = fs
    .readdirSync(path.join(repoRoot, "src", "lib", "platforms"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  assert.deepEqual([...ids].sort(), adapters.sort(), "una fila por adaptador implementado");

  const icons = fs
    .readdirSync(path.join(repoRoot, "src", "icons", "platforms"))
    .filter((f) => f.endsWith(".svg"))
    .map((f) => f.replace(/\.svg$/, ""));
  assert.deepEqual([...ids].sort(), icons.sort(), "cada plataforma tiene su logo empaquetado");

  const css = readSrc("popup.css");
  for (const id of ids) {
    assert.match(css, new RegExp("--h-" + id + "\\s*:"), "token de color para " + id);
    assert.ok(api.PLATFORM_LABELS[id], "etiqueta visible para " + id);
  }
});

test("T3 CA-1: desactivar una plataforma activa envía SET_CONFIG", async () => {  const config = baseConfig({ platforms: { facebook: { enabled: true } } });
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    return { ok: true };
  };

  api.renderPlatforms(config, baseStats());
  const input = document.querySelector('[data-platform="facebook"] input[type="checkbox"]');
  assert.equal(input.checked, true);
  input.checked = false;
  input.dispatchEvent(new document.defaultView.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.ok(setConfig, "se envía SET_CONFIG al desactivar");
  assert.equal(setConfig.config.platforms.facebook.enabled, false);
});

test("T3: activar una plataforma envía SET_CONFIG con el cambio", async () => {
  const { api, document, browser } = makePopup();
  const config = baseConfig({
    platforms: { facebook: { enabled: true }, bluesky: { enabled: false } },
  });

  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    return { ok: true };
  };

  api.renderPlatforms(config, baseStats());
  const input = document.querySelector('[data-platform="bluesky"] input[type="checkbox"]');
  input.checked = true;
  input.dispatchEvent(new document.defaultView.Event("change", { bubbles: true }));

  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.ok(setConfig, "se envía SET_CONFIG al activar");
  assert.equal(setConfig.config.platforms.bluesky.enabled, true);
  assert.equal(setConfig.config.platforms.facebook.enabled, true, "el resto se conserva");
});

test("T3 CA-10: los siete logos están empaquetados y son SVG", () => {
  const ids = ["facebook", "instagram", "x", "bluesky", "threads", "pinterest", "mastodon"];
  for (const id of ids) {
    const file = path.join(repoRoot, "src", "icons", "platforms", id + ".svg");
    assert.ok(fs.existsSync(file), `existe icons/platforms/${id}.svg`);
    const svg = fs.readFileSync(file, "utf8");
    assert.match(svg, /<svg[\s>]/, `${id}.svg es un SVG`);
    assert.match(svg, /viewBox="0 0 24 24"/, `${id}.svg usa el viewBox de Simple Icons`);
  }

  const js = readSrc("popup.js");
  assert.match(js, /icons\/platforms\//, "popup.js referencia los logos locales");
  assert.doesNotMatch(js, /(?:src|href)\s*=\s*["']https?:/i, "popup.js no construye rutas remotas");
});

/* ------------------------------------------------------------------ */
/*  T4 — Errores (CA-4, RF-4)                                          */
/* ------------------------------------------------------------------ */

const NOW = Date.UTC(2026, 11, 8, 17, 4, 0);

test("T4 CA-4: un error muestra hora, etapa y plataforma", () => {
  const errors = [
    {
      time: NOW,
      stage: "delivery",
      url: "https://www.facebook.com/p/1",
      detail: "429 · reintento agotado",
      platform: "facebook",
    },
  ];
  const { api, document } = makePopup({ errors });
  api.renderErrors(errors);

  const rows = [...document.querySelectorAll("#errors-list .err")];
  assert.equal(rows.length, 1);
  assert.match(rows[0].querySelector("time").textContent, /^\d{1,2}:\d{2}/);
  assert.match(rows[0].querySelector(".chip").textContent, /entrega/);
  assert.equal(rows[0].querySelector(".plat-name").textContent, "Facebook");
  assert.match(rows[0].querySelector(".msg").textContent, /429/);

  const link = rows[0].querySelector("a.go");
  assert.ok(link, "hay enlace al post");
  assert.equal(link.getAttribute("href"), "https://www.facebook.com/p/1");
  assert.equal(link.getAttribute("target"), "_blank");
  assert.match(link.getAttribute("rel"), /noreferrer/);
});

test("T4 CA-4: un error sin plataforma muestra —", () => {
  const errors = [{ time: NOW, stage: "validate", url: "", detail: "sin autor", platform: null }];
  const { api, document } = makePopup({ errors });
  api.renderErrors(errors);

  const row = document.querySelector("#errors-list .err");
  assert.equal(row.querySelector(".plat-name").textContent, "—");
  assert.equal(row.querySelector("a.go"), null, "sin URL no hay enlace");
});

test("T4: se ven 3 errores y «Ver todos» abre el resto", () => {
  const errors = Array.from({ length: 5 }, (_, i) => ({
    time: NOW + i * 1000,
    stage: "delivery",
    url: "https://x.com/a/" + i,
    detail: "fallo " + i,
    platform: "x",
  }));
  const { api, document } = makePopup({ errors });
  api.renderErrors(errors);
  api.setupEvents();

  const visible = () => [...document.querySelectorAll("#errors-list .err")].filter((r) => !r.classList.contains("is-hidden"));
  assert.equal(visible().length, 3, "solo 3 visibles");
  assert.equal(visible()[0].querySelector(".msg").textContent, "fallo 4", "el más reciente primero");

  const btn = document.getElementById("btn-all-errors");
  assert.equal(btn.hidden, false);
  assert.match(btn.textContent, /Ver los 5/);

  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  assert.equal(visible().length, 5);
  assert.match(btn.textContent, /Ver menos/);

  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  assert.equal(visible().length, 3);
});

test("T4: el refresco en vivo no colapsa «Ver todos»", () => {
  const errors = Array.from({ length: 5 }, (_, i) => ({
    time: NOW + i * 1000,
    stage: "delivery",
    url: "https://x.com/a/" + i,
    detail: "fallo " + i,
    platform: "x",
  }));
  const { api, document } = makePopup({ errors });
  api.renderErrors(errors);
  api.setupEvents();

  const visible = () => [...document.querySelectorAll("#errors-list .err")].filter((r) => !r.classList.contains("is-hidden"));
  const btn = document.getElementById("btn-all-errors");
  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  assert.equal(visible().length, 5);

  // Mismo contenido: el refresco de 2 s no debe colapsar la lista.
  api.renderErrors(errors);
  assert.equal(visible().length, 5, "sigue desplegada");
  assert.match(btn.textContent, /Ver menos/);

  // Un error nuevo sí reinicia el estado plegado.
  api.renderErrors(errors.concat([{ time: NOW + 9000, stage: "send", url: "", detail: "nuevo", platform: "x" }]));
  assert.equal(visible().length, 3, "vuelve a 3 al cambiar el contenido");
});

test("T4: sin errores se muestra el estado vacío y no hay botón", () => {
  const { api, document } = makePopup();
  api.renderErrors([]);

  assert.match(document.getElementById("errors-list").textContent, /Sin errores/);
  assert.equal(document.getElementById("btn-all-errors").hidden, true);
});

/* ------------------------------------------------------------------ */
/*  T5 — Destinos (CA-1, CA-3, RF-5)                                   */
/* ------------------------------------------------------------------ */

function sinkStats(bySink) {
  return baseStats({ bySink });
}

test("T5: cada destino muestra su estado y sus contadores", () => {
  const stats = sinkStats({
    telegram: { sent_ok: 309, failed: 4 },
    local: { sent_ok: 312, failed: 0 },
    api: { sent_ok: 0, failed: 0 },
  });
  const config = baseConfig({
    delivery: {
      telegram: { enabled: true, token: "123:x", chatId: "-100", payload: "legacy" },
      local: { enabled: true, layout: "per-platform", folder: "social-crawler" },
      api: { enabled: false, baseUrl: "", apiKey: "", targets: [] },
    },
  });

  const { api, document } = makePopup({ config, stats });
  api.renderSinks(config, stats);

  const tgFigures = document.getElementById("sink-telegram-figures").textContent;
  assert.match(tgFigures, /309/);
  assert.match(tgFigures, /4/);
  assert.match(document.getElementById("sink-telegram-state").textContent, /activo/);
  assert.match(document.getElementById("sink-telegram-state").textContent, /bot y grupo/);

  const localState = document.getElementById("sink-local-state").textContent;
  assert.match(localState, /activo/);
  assert.match(localState, /un archivo por plataforma y día/);

  const apiState = document.getElementById("sink-api-state").textContent;
  assert.match(apiState, /sin configurar/, "sin URL ni clave no está configurada");

  const notice = document.getElementById("destinos-notice");
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /2 destinos activos/);
});

test("T5 CA-1: el interruptor de un destino envía SET_CONFIG conservando el resto", async () => {
  const config = baseConfig({
    delivery: {
      telegram: { enabled: true, token: "1:x", chatId: "-1", payload: "legacy" },
      local: { enabled: false, layout: "per-platform", folder: "social-crawler" },
      api: { enabled: false, baseUrl: "", apiKey: "", targets: [] },
    },
  });

  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    return { ok: true };
  };

  api.renderSinks(config, baseStats());

  const toggle = document.getElementById("sink-local-toggle");
  assert.ok(toggle, "el destino tiene interruptor");
  assert.equal(toggle.checked, false);

  toggle.checked = true;
  toggle.dispatchEvent(new document.defaultView.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.ok(setConfig, "se envía SET_CONFIG al activar");
  assert.equal(setConfig.config.delivery.local.enabled, true);
  assert.equal(setConfig.config.delivery.telegram.enabled, true, "el resto se conserva");
  assert.equal(setConfig.config.delivery.telegram.token, "1:x");
});

test("T5: sin destinos activos avisa en Destinos y en Actividad", () => {
  const config = baseConfig({
    delivery: {
      telegram: { enabled: false, token: "", chatId: "", payload: "legacy" },
      local: { enabled: false, layout: "per-platform", folder: "social-crawler" },
      api: { enabled: false, baseUrl: "", apiKey: "", targets: [] },
    },
  });
  const stats = baseStats({ captured: 0 });

  const { api, document } = makePopup({ config, stats });
  api.renderSinks(config, stats);

  assert.match(document.getElementById("destinos-notice").textContent, /Sin destinos activos/);
  assert.equal(document.getElementById("destinos-notice").hidden, false);
  assert.equal(document.getElementById("no-sinks-warning").hidden, false);
  assert.equal(document.getElementById("empty-state").hidden, false, "primer arranque sin capturas invita");
});

test("T5: con un destino activo y capturas no hay avisos de arranque", () => {
  const config = baseConfig();
  const stats = baseStats({ captured: 12 });

  const { api, document } = makePopup({ config, stats });
  api.renderSinks(config, stats);

  assert.equal(document.getElementById("no-sinks-warning").hidden, true);
  assert.equal(document.getElementById("empty-state").hidden, true);
});

/* ------------------------------------------------------------------ */
/*  T6 — Ajustes (CA-1, RF-5)                                          */
/* ------------------------------------------------------------------ */

test("T6: guardar el formato de JSON local conserva el resto de la config", async () => {
  const config = baseConfig();
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    return { ok: true };
  };

  api.setupEvents();
  const layout = document.getElementById("cfg-local-layout");
  layout.value = "per-post";
  document.getElementById("btn-save-local").dispatchEvent(
    new document.defaultView.MouseEvent("click", { bubbles: true })
  );
  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.ok(setConfig, "se guarda la config");
  assert.equal(setConfig.config.delivery.local.layout, "per-post");
  assert.equal(setConfig.config.delivery.telegram.token, "123:x", "las credenciales se conservan");
});

test("T6 RF-5: guardar ajustes de sesión respeta las claves existentes", async () => {
  const config = baseConfig();
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    return { ok: true };
  };

  api.setupEvents();
  document.getElementById("cfg-max-retries").value = "5";
  document.getElementById("cfg-settle").value = "3";
  document.getElementById("cfg-ignored").value = "foo, bar";
  document.getElementById("btn-save-session").dispatchEvent(
    new document.defaultView.MouseEvent("click", { bubbles: true })
  );
  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.ok(setConfig, "se guarda la sesión");
  assert.equal(setConfig.config.session.maxRetries, 5);
  assert.equal(setConfig.config.session.settleMs, 3000);
  assert.deepEqual([...setConfig.config.session.ignoredOperations], ["foo", "bar"]);
  assert.equal(setConfig.config.delivery.telegram.enabled, true, "no se pisa la entrega");
});

test("T6 RF-5: guardar la API sin reescribir la clave la conserva", async () => {
  const config = baseConfig({
    delivery: {
      api: { enabled: true, baseUrl: "http://127.0.0.1:8787", apiKey: "clave-existente", targets: ["pg-main"] },
    },
  });
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    return { ok: true };
  };

  api.setupEvents();
  document.getElementById("cfg-api-url").value = "http://127.0.0.1:8787";
  document.getElementById("cfg-api-key").value = "";
  document.getElementById("cfg-api-targets").value = "pg-main, sqlite-local";
  document.getElementById("btn-save-api-config").dispatchEvent(
    new document.defaultView.MouseEvent("click", { bubbles: true })
  );
  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.ok(setConfig, "se guarda la API");
  assert.equal(setConfig.config.delivery.api.apiKey, "clave-existente", "no borra la clave guardada");
  assert.equal(setConfig.config.delivery.api.enabled, true, "mantiene el sink activo");
  assert.deepEqual([...setConfig.config.delivery.api.targets], ["pg-main", "sqlite-local"]);
});

test("T6: escribir una clave nueva la reemplaza y activa la API", async () => {
  const config = baseConfig({
    delivery: {
      api: { enabled: false, baseUrl: "http://127.0.0.1:8787", apiKey: "vieja", targets: [] },
    },
  });
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    return { ok: true };
  };

  api.setupEvents();
  document.getElementById("cfg-api-url").value = "http://127.0.0.1:8787";
  document.getElementById("cfg-api-key").value = "nueva";
  document.getElementById("btn-save-api-config").dispatchEvent(
    new document.defaultView.MouseEvent("click", { bubbles: true })
  );
  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.equal(setConfig.config.delivery.api.apiKey, "nueva");
  assert.equal(setConfig.config.delivery.api.enabled, true);
});

test("T6 RF-5: borrar la clave de API la elimina y desactiva el sink", async () => {
  const config = baseConfig({
    delivery: {
      api: { enabled: true, baseUrl: "http://127.0.0.1:8787", apiKey: "clave-existente", targets: ["pg-main"] },
    },
  });
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    if (msg.type === "GET_STATS") return { stats: baseStats() };
    return { ok: true };
  };

  api.setupEvents();
  const btn = document.getElementById("btn-clear-api-key");
  assert.ok(btn, "existe una acción explícita para borrar la clave");

  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(sent.some((m) => m.type === "SET_CONFIG"), false, "el primer clic solo arma");

  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));

  const setConfig = sent.find((m) => m.type === "SET_CONFIG");
  assert.ok(setConfig, "el segundo clic guarda");
  assert.equal(setConfig.config.delivery.api.apiKey, "");
  assert.equal(setConfig.config.delivery.api.enabled, false, "sin clave, la API queda desactivada");
  assert.equal(setConfig.config.delivery.api.baseUrl, "http://127.0.0.1:8787", "conserva la URL");
  assert.deepEqual([...setConfig.config.delivery.api.targets], ["pg-main"], "conserva los destinos");
});

test("T6 RF-5: probar la API usa la clave guardada si el campo está vacío", async () => {
  const config = baseConfig({
    delivery: {
      api: { enabled: true, baseUrl: "http://127.0.0.1:8787", apiKey: "clave-existente", targets: [] },
    },
  });
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    if (msg.type === "TEST_API") return { ok: true, targets: ["sqlite-local"] };
    return { ok: true };
  };

  api.setupEvents();
  document.getElementById("cfg-api-url").value = "http://127.0.0.1:8787";
  document.getElementById("cfg-api-key").value = "";
  document.getElementById("btn-test-api").dispatchEvent(
    new document.defaultView.MouseEvent("click", { bubbles: true })
  );
  await new Promise((r) => setTimeout(r, 0));

  const test = sent.find((m) => m.type === "TEST_API");
  assert.ok(test, "se envía TEST_API sin reescribir la clave");
  assert.equal(test.apiKey, "clave-existente");
  assert.match(document.getElementById("api-test-result").textContent, /exitosa/);
});

test("T6 RF-5: escribir en los campos desarma «Borrar clave»", async () => {
  const config = baseConfig({
    delivery: {
      api: { enabled: true, baseUrl: "http://127.0.0.1:8787", apiKey: "clave-existente", targets: [] },
    },
  });
  const { api, document, browser } = makePopup({ config });
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_CONFIG") return { config };
    if (msg.type === "GET_STATS") return { stats: baseStats() };
    return { ok: true };
  };

  api.setupEvents();
  const btn = document.getElementById("btn-clear-api-key");
  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  assert.match(btn.textContent, /Seguro/);

  // Si el usuario teclea una clave nueva, el borrado pendiente se desarma.
  const key = document.getElementById("cfg-api-key");
  key.value = "nueva";
  key.dispatchEvent(new document.defaultView.Event("input", { bubbles: true }));
  assert.equal(btn.textContent, "Borrar clave", "el botón vuelve a su etiqueta");

  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(
    sent.some((m) => m.type === "SET_CONFIG"),
    false,
    "un clic tras teclear vuelve a armar, no borra"
  );
});

test("T6 CA-1: resetear contadores pide confirmación en línea", async () => {
  const { api, document, browser } = makePopup();
  const sent = [];
  browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === "GET_STATS") return { stats: baseStats() };
    if (msg.type === "GET_CONFIG") return { config: baseConfig() };
    return { ok: true };
  };

  api.setupEvents();
  const btn = document.getElementById("btn-reset-stats");

  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  assert.match(btn.textContent, /Seguro/);
  assert.equal(sent.some((m) => m.type === "RESET_STATS"), false, "el primer clic solo arma");

  btn.dispatchEvent(new document.defaultView.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(sent.some((m) => m.type === "RESET_STATS"), "el segundo clic ejecuta");
});
