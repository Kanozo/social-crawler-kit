/**
 * popup-export-local.test.mjs — SPEC-014 CA-5
 * ===========================================
 *
 * Comprueba que la popup muestra el resultado REAL de `EXPORT_LOCAL`: mensaje
 * de éxito cuando el background confirma la generación del fichero y el error
 * devuelto cuando no hay registros, no hay API de descargas o falla el flush.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, makeBrowserStub } from "../helpers/load-extension.mjs";

function makeElement() {
  return {
    value: "",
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

function makeDocument() {
  const elements = new Map();
  return {
    addEventListener() {},
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement());
      return elements.get(id);
    },
    querySelectorAll() {
      return [];
    },
  };
}

/** Carga popup.js con un `sendMessage` que responde lo que indique el test. */
function makePopup(exportResponse) {
  const document = makeDocument();
  const browser = makeBrowserStub();
  browser.runtime.sendMessage = async (msg) => {
    if (msg.type === "EXPORT_LOCAL") {
      if (exportResponse instanceof Error) throw exportResponse;
      return exportResponse;
    }
    return {};
  };

  // setTimeout () => 0 evita dejar timers de limpieza pendientes: queremos
  // observar el mensaje tal como queda tras pulsar el botón.
  const { api } = loadExtension({
    scripts: ["popup.js"],
    globals: { document, browser, setTimeout: () => 0 },
  });
  api.setupEvents();

  return { document, browser };
}

/** Dispara el handler del botón "Exportar JSON local". */
async function clickExport(document) {
  const handlers = document.getElementById("btn-export-local").listeners.click;
  assert.equal(handlers.length, 1, "hay un handler de EXPORT_LOCAL");
  await handlers[0]();
  return document.getElementById("export-status");
}

test("CA-5: popup con EXPORT_LOCAL ok muestra 'Exportación JSON generada'", async () => {
  const { document } = makePopup({
    ok: true,
    result: "exported",
    message: "Exportación JSON generada",
  });

  const status = await clickExport(document);
  assert.equal(status.textContent, "Exportación JSON generada");
  assert.equal(status.className, "status-msg ok");
});

test("CA-5: popup con EXPORT_LOCAL ok sin message usa el texto por defecto", async () => {
  const { document } = makePopup({ ok: true, result: "exported" });

  const status = await clickExport(document);
  assert.equal(status.textContent, "Exportación JSON generada");
  assert.equal(status.className, "status-msg ok");
});

test("CA-5: popup con EXPORT_LOCAL ok:false muestra el error del background", async () => {
  const error = "Sin registros para exportar o la API de descargas no está disponible";
  const { document } = makePopup({ ok: false, error });

  const status = await clickExport(document);
  assert.equal(status.textContent, "Error: " + error);
  assert.equal(status.className, "status-msg error");
});

test("CA-5: popup con sendMessage que lanza muestra el error", async () => {
  const { document } = makePopup(new Error("background caído"));

  const status = await clickExport(document);
  assert.equal(status.textContent, "Error: background caído");
  assert.equal(status.className, "status-msg error");
});
