import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { loadExtension, extensionRoot, plain } from "../helpers/load-extension.mjs";

/**
 * Sink de Telegram (`lib/sinks/sink-telegram.js`, SPEC-004 T3).
 *
 * Sin red: `fetch` es un doble inyectado por `opts.globals` que guarda cada
 * llamada y responde lo que diga el test. La cola serializada y las esperas de
 * 429 se neutralizan (`_interSendMs = 0`, `_sleep` instantáneo) para que la
 * suite no tarde; el resto del cliente se prueba tal cual.
 *
 * Caracterización (CA-1 parcial): `accept` debe enviar el MISMO cuerpo y el
 * mismo nombre de fichero que produce hoy `TelegramClient.sendPost`. Por eso el
 * test 2 compara las dos llamadas reales, no una copia a mano.
 */

const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/config.js",
  "lib/sinks/sinks.js",
  "lib/sinks/sink-telegram.js",
];

/** Credenciales ficticias (Art. II: nada que se parezca a un token real). */
const CREDS = { token: "token-de-prueba", chatId: "-100999" };

const CONFIG = {
  configVersion: 3,
  delivery: { telegram: { enabled: true, ...CREDS, payload: "legacy" } },
};

const POST = {
  id: "123",
  platform: "facebook",
  text: "hola mundo",
  author: { id: "1", name: "Autora" },
  permalink_url: "https://www.facebook.com/posts/123",
};
const POST_URL = "https://www.facebook.com/posts/123";

const QUIET_CONSOLE = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

/** Respuesta 200 de la Bot API. */
const okResponse = () => ({ status: 200, text: async () => '{"ok":true,"result":{}}' });

/** Respuesta de error de la Bot API con cuerpo JSON. */
const errorResponse = (status, payload) => ({ status, text: async () => JSON.stringify(payload) });

/**
 * Doble de `fetch`: guarda `{url, opts}` y delega la respuesta en `respond`.
 * @param {(n: number, url: string, opts: object) => object|Promise<object>} respond
 */
function makeFetch(respond) {
  const calls = [];
  const fetchDouble = async (url, opts) => {
    calls.push({ url, opts });
    return respond(calls.length, url, opts);
  };
  fetchDouble.calls = calls;
  return fetchDouble;
}

/**
 * Carga el sink con un `fetch` doble ya listo para usar.
 * @param {(n: number, url: string, opts: object) => object|Promise<object>} respond
 */
function setup(respond) {
  const fetchDouble = makeFetch(respond);
  const { ctx } = loadExtension({
    scripts: SCRIPTS,
    globals: { fetch: fetchDouble, console: QUIET_CONSOLE },
  });

  const TelegramClient = vm.runInContext("TelegramClient", ctx);
  // Sin esperas reales: la cola y el backoff de 429 no aportan nada al test.
  TelegramClient._interSendMs = 0;
  TelegramClient._sleep = async () => {};

  return { ctx, TelegramClient, fetchDouble, sinks: ctx.SC.sinks };
}

/**
 * Extrae de las llamadas a `fetch` lo observable del envío: endpoint, chat,
 * nombre de fichero y contenido. Es lo que se compara entre dos implementaciones.
 * @param {{url: string, opts: object}[]} calls
 */
async function readForms(calls) {
  const out = [];
  for (const call of calls) {
    const form = call.opts.body;
    const doc = form.get("document");
    out.push({
      url: call.url,
      chatId: form.get("chat_id"),
      fileName: doc && doc.name ? doc.name : null,
      body: doc ? await doc.text() : null,
    });
  }
  return out;
}

test("el sink queda registrado con id telegram al cargar el archivo", () => {
  const { sinks } = setup(okResponse);

  const sink = sinks.get("telegram");
  assert.ok(sink, "SC.sinks.get('telegram') debe existir");
  assert.equal(sink.id, "telegram");
  for (const fn of ["init", "accept", "flush"]) {
    assert.equal(typeof sink[fn], "function", `falta sink.${fn}`);
  }
  assert.deepEqual(
    plain(sinks.list().map((s) => s.id)),
    ["telegram"]
  );
});

test("accept envía el mismo JSON, nombre de fichero y chat que sendPost", async () => {
  const { sinks, TelegramClient, fetchDouble } = setup(okResponse);

  // Pistas del adaptador (SPEC-004 §4.5): el sink ya no adivina la red.
  const delivery = { filePrefix: "fb", linkOnly: null };

  // Referencia: la llamada que hace hoy el dispatcher.
  await TelegramClient.sendPost(POST, POST_URL, CREDS, delivery);

  const sink = sinks.get("telegram");
  sink.init(CONFIG);
  const result = await sink.accept({
    platform: "facebook",
    legacy: POST,
    url: POST_URL,
    delivery,
  });

  assert.deepEqual(plain(result), { ok: true });

  const forms = await readForms(fetchDouble.calls);
  assert.equal(forms.length, 2);
  assert.deepEqual(forms[1], forms[0], "el sink debe enviar bytes idénticos a sendPost");
  assert.equal(forms[1].fileName, "fb-123.json");
  assert.equal(forms[1].chatId, CREDS.chatId);
  assert.match(forms[1].url, /\/sendDocument$/);
});

test("accept mapea 429 a reintentable con retryAfter en segundos", async () => {
  const { sinks, TelegramClient, fetchDouble } = setup(() =>
    errorResponse(429, {
      ok: false,
      description: "Too Many Requests: retry after 7",
      parameters: { retry_after: 7 },
    })
  );
  TelegramClient._max429Retries = 1; // 2 intentos, sin esperas reales

  const sink = sinks.get("telegram");
  sink.init(CONFIG);
  const result = await sink.accept({ legacy: POST, url: POST_URL });

  assert.equal(result.ok, false);
  assert.equal(result.retriable, true);
  assert.equal(result.retryAfter, 7);
  assert.equal(fetchDouble.calls.length, 2, "el cliente conserva sus reintentos de 429");
});

test("accept mapea 401 a fallo definitivo (token o chatId inválidos)", async () => {
  const { sinks } = setup(() => errorResponse(401, { ok: false, description: "Unauthorized" }));

  const sink = sinks.get("telegram");
  sink.init(CONFIG);
  const result = await sink.accept({ legacy: POST, url: POST_URL });

  assert.equal(result.ok, false);
  assert.equal(result.retriable, false);
  assert.match(result.error, /Unauthorized/);
});

test("accept convierte un error de red en fallo reintentable, sin lanzar", async () => {
  const { sinks } = setup(() => {
    throw new Error("NetworkError when attempting to fetch resource.");
  });

  const sink = sinks.get("telegram");
  sink.init(CONFIG);

  let result;
  await assert.doesNotReject(async () => {
    result = await sink.accept({ legacy: POST, url: POST_URL });
  });

  assert.equal(result.ok, false);
  assert.equal(result.retriable, true);
});

test("sin legacy, accept usa el payload nativo", async () => {
  const native = {
    id: "C1",
    platform: "instagram",
    caption: "foto",
    user: { pk: "9", username: "quien" },
    permalink_url: "https://www.instagram.com/p/C1/",
  };
  const { sinks, fetchDouble } = setup(okResponse);

  const sink = sinks.get("telegram");
  sink.init(CONFIG);
  const result = await sink.accept({
    platform: "instagram",
    native,
    url: "https://www.instagram.com/p/C1/",
    delivery: { filePrefix: "ig", linkOnly: null },
  });

  assert.deepEqual(plain(result), { ok: true });

  const [form] = await readForms(fetchDouble.calls);
  assert.equal(form.fileName, "ig-C1.json");
  assert.deepEqual(JSON.parse(form.body), {
    permalink: "https://www.instagram.com/p/C1/",
    ...native,
  });
});

test("el mensaje de error no contiene el token", async () => {
  const leaky = setup(() =>
    errorResponse(401, {
      ok: false,
      description: `Unauthorized: token ${CREDS.token} revocado`,
    })
  );

  const sink = leaky.sinks.get("telegram");
  sink.init(CONFIG);
  const unauthorized = await sink.accept({ legacy: POST, url: POST_URL });

  assert.equal(unauthorized.ok, false);
  assert.ok(!unauthorized.error.includes(CREDS.token), `filtra el token: ${unauthorized.error}`);
  assert.match(unauthorized.error, /\*\*\*/);

  const network = setup(() => {
    throw new Error(`fallo al conectar con https://api.telegram.org/bot${CREDS.token}/sendDocument`);
  });

  const sink2 = network.sinks.get("telegram");
  sink2.init(CONFIG);
  const offline = await sink2.accept({ legacy: POST, url: POST_URL });

  assert.equal(offline.retriable, true);
  assert.ok(!offline.error.includes(CREDS.token), `filtra el token: ${offline.error}`);
});

test("cargar el archivo dos veces no lanza por sink duplicado", () => {
  const { ctx, sinks } = setup(okResponse);
  const code = fs.readFileSync(path.join(extensionRoot(), "lib/sinks/sink-telegram.js"), "utf8");

  // Segundo contexto que comparte el MISMO registro `SC.sinks`: es el caso real
  // de un archivo evaluado dos veces (recarga/otro script que lo incluya).
  const ctx2 = vm.createContext({
    console: QUIET_CONSOLE,
    SC: ctx.SC,
    setTimeout,
    clearTimeout,
    Blob,
    FormData,
    fetch: async () => okResponse(),
  });

  assert.doesNotThrow(() => vm.runInContext(code, ctx2, { filename: "lib/sinks/sink-telegram.js" }));
  assert.ok(sinks.get("telegram"));
  assert.equal(sinks.list().filter((s) => s.id === "telegram").length, 1, "un solo sink telegram");
});

test("accept sin payload es un fallo definitivo, no una excepción", async () => {
  const { sinks } = setup(okResponse);

  const sink = sinks.get("telegram");
  sink.init(CONFIG);
  const result = await sink.accept({ url: POST_URL });

  assert.equal(result.ok, false);
  assert.equal(result.retriable, false);
  assert.match(result.error, /payload/);
});

test("delivery.linkOnly: el sink solo ejecuta la decisión y manda el texto", async () => {
  const { sinks, fetchDouble } = setup(okResponse);

  const sink = sinks.get("telegram");
  sink.init(CONFIG);
  const result = await sink.accept({
    legacy: POST,
    url: POST_URL,
    delivery: { filePrefix: "fb", linkOnly: "https://example.test/algun-sitio" },
  });

  assert.deepEqual(plain(result), { ok: true });

  const [call] = fetchDouble.calls;
  assert.match(call.url, /\/sendMessage$/, "el enlace va por sendMessage");
  assert.deepEqual(JSON.parse(call.opts.body), {
    chat_id: CREDS.chatId,
    text: "https://example.test/algun-sitio",
  });
});

test("sin delivery: nunca solo-enlace y prefijo genérico (documentado)", async () => {
  const { TelegramClient } = setup(okResponse);

  const sinPrefijo = TelegramClient._fileNameForPost({ id: "42" }, "https://x.test/p/42");
  assert.equal(sinPrefijo, "post-42.json");

  const conPrefijo = TelegramClient._fileNameForPost({ id: "42" }, "", "zz");
  assert.equal(conPrefijo, "zz-42.json");

  // El nombre de fichero conserva el saneado y el respaldo por URL.
  assert.equal(TelegramClient._fileNameForPost({ id: "A/b:c" }, "", "zz"), "zz-A_b_c.json");
  assert.equal(TelegramClient._fileNameForPost({}, "https://x.test/slug/"), "post-slug.json");
});

test("_parseRetryAfter lee parameters.retry_after y el texto", () => {
  const { TelegramClient } = setup(okResponse);
  assert.equal(TelegramClient._parseRetryAfter({ parameters: { retry_after: 7 } }, ""), 7);
  assert.equal(TelegramClient._parseRetryAfter(null, "Too Many Requests: retry after 12"), 12);
  assert.equal(TelegramClient._parseRetryAfter(null, ""), 0);
});
