/**
 * delivery-sink-agnostic.test.mjs — el sink no conoce plataformas (SPEC-004 T4).
 * ============================================================================
 * RF-3 / CA-6: `lib/sinks/sink-telegram.js` decide *cómo* se entrega, nunca
 * *qué* se entrega. Aquí se comprueba de dos formas:
 *
 *   1. Estática: el archivo no contiene ninguna cadena de plataforma ni los
 *      nombres de las funciones de política que se movieron a los adaptadores.
 *   2. Dinámica: sin `item.delivery`, el sink pide las pistas a
 *      `SC.pipeline.hintsFor` (núcleo genérico) y entrega el JSON correcto.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { loadExtension, extensionRoot, plain } from "../helpers/load-extension.mjs";

/** Ruta del sink bajo prueba. */
const SINK_PATH = path.join(extensionRoot(), "lib", "sinks", "sink-telegram.js");

/** Cadenas de plataforma prohibidas en el sink (RF-3), copiadas de CA-6. */
const FORBIDDEN = /facebook|instagram|fb-|ig-|reel/i;

const QUIET_CONSOLE = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

/** Credenciales ficticias (Art. II). */
const CREDS = { token: "token-de-prueba", chatId: "-100777" };

/**
 * Carga los scripts del manifest (sin `background.js`) con un `fetch` doble.
 * @returns {{ctx: object, calls: Array<object>, TelegramClient: object}}
 */
function setup() {
  const calls = [];
  const fetchDouble = async (url, opts) => {
    calls.push({ url, opts });
    return { status: 200, text: async () => '{"ok":true,"result":{}}' };
  };

  const root = extensionRoot();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const scripts = manifest.background.scripts.filter(
    (rel) => path.basename(rel) !== "background.js"
  );

  const { ctx } = loadExtension({
    scripts,
    globals: { fetch: fetchDouble, console: QUIET_CONSOLE },
  });

  const TelegramClient = vm.runInContext("TelegramClient", ctx);
  TelegramClient._interSendMs = 0;
  TelegramClient._sleep = async () => {};

  return { ctx, calls, TelegramClient };
}

test("CA-6: el sink no contiene cadenas de plataforma ni la política movida", () => {
  const code = fs.readFileSync(SINK_PATH, "utf8");

  assert.doesNotMatch(code, FORBIDDEN, "RF-3: el sink menciona una plataforma concreta");

  for (const fn of ["_reelUrlFor", "_isEmptyShell", "_esMeta", "_isUselessReel", "_platformPrefix"]) {
    assert.equal(
      code.includes(fn),
      false,
      `${fn} debe vivir en el adaptador, no en el sink (SPEC-004 §4.5)`
    );
  }
});

test("CA-6: el sink solo ejecuta las decisiones que recibe (delivery)", () => {
  const code = fs.readFileSync(SINK_PATH, "utf8");

  assert.match(code, /delivery/, "el sink debe aceptar las pistas de entrega");
  assert.match(code, /filePrefix/, "el nombre de fichero sale de filePrefix");
  assert.match(code, /linkOnly/, "la política solo-enlace llega decidida");
});

test("el sink se registra con id \"telegram\" (clave de config.delivery)", () => {
  const { ctx } = setup();
  const sinks = ctx.SC.sinks;

  const sink = sinks.get("telegram");
  assert.ok(sink, "SC.sinks.get('telegram') debe existir");
  assert.equal(sink.id, "telegram");
  for (const fn of ["init", "accept", "flush"]) {
    assert.equal(typeof sink[fn], "function", `falta sink.${fn}`);
  }
});

test("sin item.delivery, el sink pide las pistas al pipeline (genérico, sin conocer la red)", async () => {
  const { ctx, calls } = setup();
  const sink = ctx.SC.sinks.get("telegram");
  sink.init({ delivery: { telegram: { enabled: true, ...CREDS, payload: "legacy" } } });

  const native = {
    platform: "instagram",
    id: "C1",
    caption: "foto",
    user: { pk: "9", username: "quien" },
    permalink_url: "https://www.instagram.com/p/C1/",
  };

  const result = await sink.accept({
    platform: "instagram",
    native,
    url: "https://www.instagram.com/p/C1/",
  });

  assert.deepEqual(plain(result), { ok: true });
  assert.equal(calls.length, 1);

  const doc = calls[0].opts.body.get("document");
  assert.equal(doc.name, "ig-C1.json", "el prefijo lo aporta el adaptador vía hintsFor");
});

test("sin pistas para el host, el sink usa el prefijo genérico y nunca inventa una red", async () => {
  const { ctx, calls } = setup();
  const sink = ctx.SC.sinks.get("telegram");
  sink.init({ delivery: { telegram: { enabled: true, ...CREDS, payload: "legacy" } } });

  const result = await sink.accept({
    legacy: { id: "77", text: "hola" },
    url: "https://otra-red.test/p/77",
  });

  assert.deepEqual(plain(result), { ok: true });
  const doc = calls[0].opts.body.get("document");
  assert.equal(doc.name, "post-77.json");
});
