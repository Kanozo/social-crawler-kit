import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, makeBrowserStub } from "../helpers/load-extension.mjs";

// SPEC-007 T8 / S-02 enmendada el 2026-11-30 (SPEC-014 §8.3, opción 1):
// el borrador SÍ contiene token/chatId en storage.local para no perder los
// campos al cerrar la popup (CA-3), con TTL de 24 h y borrado al guardar.
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

function makeElement(value = "") {
  return {
    value,
    checked: false,
    style: {},
    placeholder: "",
    textContent: "",
    innerHTML: "",
    className: "",
    listeners: Object.create(null),
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    },
    classList: { add() {}, remove() {}, toggle() {} },
  };
}

function makeDocument(values = {}) {
  const elements = new Map();
  return {
    addEventListener() {},
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(values[id] || ""));
      return elements.get(id);
    },
    querySelectorAll() { return []; },
  };
}

function makeBrowser(draft, config) {
  const initial = draft ? { fb_config_draft: draft } : {};
  const browser = makeBrowserStub(initial);
  browser.runtime.sendMessage = async (msg) => {
    if (msg.type === "GET_CONFIG") return { config: config || {} };
    if (msg.type === "SET_CONFIG") return { ok: true };
    return {};
  };
  return browser;
}

test("T8 S-02 (enmienda): el draft guarda credenciales Telegram en storage.local para CA-3; no usa keys legacy", async () => {
  const document = makeDocument({
    "cfg-max-retries": "5",
    "cfg-ignored": "Op1",
    "cfg-tg-token": "123:token-local",
    "cfg-tg-chatid": "-100123",
  });
  const { api, browser } = loadExtension({
    scripts: ["popup.js"],
    globals: { document },
  });
  assert.equal(typeof api.scheduleDraftSave, "function");

  api.scheduleDraftSave();
  // scheduleDraftSave guarda tras 600 ms (setTimeout real).
  await new Promise((r) => setTimeout(r, 700));

  const draft = browser._store.fb_config_draft;
  assert.ok(draft, "se debe guardar un borrador");
  assert.equal(draft.token, "123:token-local", "el draft conserva el token para CA-3");
  assert.equal(draft.chatId, "-100123", "el draft conserva el chatId para CA-3");
  assert.equal(draft.tgToken, undefined, "el draft NO usa la key legacy tgToken (S-02)");
  assert.equal(draft.tgChatId, undefined, "el draft NO usa la key legacy tgChatId (S-02)");
  assert.equal(typeof draft.savedAt, "number", "el draft registra cuándo se guardó para aplicar el TTL");
  assert.ok(Math.abs(Date.now() - draft.savedAt) < 5000, "savedAt es reciente");
  assert.equal(draft.maxRetries, "5");
  assert.equal(draft.ignored, "Op1");
  assert.equal(draft.enabled, false);
});

test("T8 S-02: un draft con más de 24 h se ignora y se borra al cargar la config", async () => {
  const stale = {
    token: "123:viejo",
    chatId: "-100viejo",
    savedAt: Date.now() - DRAFT_TTL_MS - 60 * 1000,
    maxRetries: "9",
    ignored: "OpVieja",
    enabled: false,
  };
  const config = {
    enabled: true,
    delivery: { telegram: { token: "123:activo", chatId: "-100activo" } },
    session: { maxRetries: 3 },
  };
  const document = makeDocument();
  const browser = makeBrowser(stale, config);
  const { api } = loadExtension({
    scripts: ["popup.js"],
    globals: { document, browser },
  });

  await api.loadConfig();

  assert.equal(browser._store.fb_config_draft, undefined, "el borrador caducado se borra de storage.local");
  assert.equal(document.getElementById("cfg-tg-token").value, "123:activo", "no se restaura el token caducado");
  assert.equal(document.getElementById("cfg-tg-chatid").value, "-100activo", "no se restaura el chatId caducado");
  assert.equal(document.getElementById("cfg-max-retries").value, 3, "se usa la config activa, no el draft");
  assert.equal(document.getElementById("capture-toggle").checked, true);
});

test("T8 S-02: un draft fresco se restaura y se borra al pulsar Guardar", async () => {
  const fresh = {
    token: "123:borrador",
    chatId: "-100borrador",
    savedAt: Date.now() - 1000,
    maxRetries: "5",
    ignored: "Op1",
    enabled: false,
  };
  const document = makeDocument();
  const browser = makeBrowser(fresh, {
    delivery: { telegram: { token: "", chatId: "" } },
    session: { maxRetries: 3 },
  });
  const { api } = loadExtension({
    scripts: ["popup.js"],
    // showStatus usa setTimeout: se neutraliza para no dejar timers pendientes.
    globals: { document, browser, setTimeout: () => 0 },
  });
  api.setupEvents();
  await api.loadConfig();

  assert.equal(document.getElementById("cfg-tg-token").value, "123:borrador", "se restaura el token del draft fresco");
  assert.equal(document.getElementById("cfg-tg-chatid").value, "-100borrador", "se restaura el chatId del draft fresco");
  assert.ok(browser._store.fb_config_draft, "el draft fresco se conserva hasta Guardar");

  const saveHandlers = document.getElementById("btn-save-config").listeners.click;
  assert.equal(saveHandlers.length, 1, "hay un handler de Guardar");
  await saveHandlers[0]();

  assert.equal(browser._store.fb_config_draft, undefined, "al guardar se borra el borrador con credenciales");
});
