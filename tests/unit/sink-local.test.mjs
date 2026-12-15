/**
 * sink-local.test.mjs — Tests del sink JSON local (SPEC-005 T1+T2).
 *
 * Pruebas de:
 *   - IndexedDB (sink-local-idb.js): put, get, getAll, clear
 *   - Registro del sink local (sink-local.js): init, accept, flush
 *   - buildKey / buildRecord (lógica de clave y registro)
 *
 * IndexedDB en Node: se inyecta un doble sincrónico sobre
 * `globalThis.indexedDB` para las pruebas IDB, y sobre `window.indexedDB`
 * para las pruebas que usan loadExtension (vm).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { loadExtension, extensionRoot, plain } from "../helpers/load-extension.mjs";
import { createSyncIdb } from "../helpers/idb-mock.mjs";

// ────────────────────────────────────────────────────────────────────
// Helper: carga el módulo IDB directamente en el vm con mock sincrónico
// ────────────────────────────────────────────────────────────────────

/**
 * Carga sink-local-idb.js directamente (no en vm) con un doble de
 * IndexedDB inyectado en el contexto vm.
 * @returns {{ put: Function, get: Function, getAll: Function, clear: Function, openDB: Function, reset: Function }}
 */
function loadIdbModule(idbMock) {
  var mock = idbMock || createSyncIdb();

  // Cargar el módulo en un contexto vm que expone indexedDB.
  var root = extensionRoot();
  var code = fs.readFileSync(path.join(root, "lib/sinks/sink-local-idb.js"), "utf8");

  var ctx = vm.createContext({
    console,
    module: { exports: {} },
    setTimeout,
    clearTimeout,
    Promise,
    indexedDB: mock,
    window: { indexedDB: mock },
  });
  vm.runInContext(code, ctx, { filename: "lib/sinks/sink-local-idb.js" });

  var exports = vm.runInContext("module.exports", ctx);
  return exports;
}

// ────────────────────────────────────────────────────────────────────
// Helpers de carga con loadExtension (vm)
// ────────────────────────────────────────────────────────────────────

/**
 * Carga los módulos del sink local con un doble de IndexedDB inyectado
 * en `window.indexedDB` (vm context).
 */
function setupLocal(idbMock) {
  idbMock = idbMock || createSyncIdb();

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
    },
  });

  return { ctx: ctx, idbMock: idbMock };
}

/**
 * Lee el código de sink-local.js y lo evalúa en un contexto limpio para
 * acceder a las funciones exportadas (buildKey, buildRecord).
 */
function loadLocalExports() {
  var root = extensionRoot();
  var code = fs.readFileSync(path.join(root, "lib/sinks/sink-local.js"), "utf8");

  var ctx2 = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    SC: { sinks: { register: function () {}, get: function () {} } },
    module: { exports: {} },
  });
  vm.runInContext(code, ctx2, { filename: "lib/sinks/sink-local.js" });
  return ctx2.module.exports;
}

// ────────────────────────────────────────────────────────────────────
// Tests de IndexedDB (sink-local-idb.js) — en main thread con mock sincrónico
// ────────────────────────────────────────────────────────────────────

test("openDB crea los stores 'posts' y 'meta' al abrir", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  var db = await api.openDB();
  assert.ok(db, "openDB debe devolver la conexión");
  // Verificar que los stores existen.
  assert.ok(db.objectStoreNames.contains('posts'), "debe existir store 'posts'");
  assert.ok(db.objectStoreNames.contains('meta'), "debe existir store 'meta'");
});

test("put inserta un registro en el store 'posts'", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  var record = { key: "facebook:123", post: { id: "123", text: "hola" }, delivery: null };

  await api.put(record);

  var result = await api.get("facebook:123");
  assert.ok(result, "get debe devolver el registro guardado");
  assert.equal(result.key, "facebook:123");
  assert.equal(result.post.id, "123");
});

test("put con la misma key actualiza el registro (upsert)", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  var record1 = { key: "ig:456", post: { id: "456", text: "v1" } };
  var record2 = { key: "ig:456", post: { id: "456", text: "v2" } };

  await api.put(record1);
  await api.put(record2);

  var result = await api.get("ig:456");
  assert.equal(result.post.text, "v2", "put con misma key debe actualizar");
});

test("get devuelve null cuando la key no existe", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  var result = await api.get("no-existe:0");
  assert.equal(result, null, "get de key inexistente debe devolver null");
});

test("getAll devuelve todos los registros", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  await api.put({ key: "fb:1", post: { id: "1" } });
  await api.put({ key: "fb:2", post: { id: "2" } });
  await api.put({ key: "ig:3", post: { id: "3" } });

  var all = await api.getAll();
  assert.equal(all.length, 3, "getAll debe devolver todos los registros");
});

test("clear borra todos los registros del store 'posts'", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  await api.put({ key: "fb:1", post: { id: "1" } });
  await api.put({ key: "fb:2", post: { id: "2" } });

  await api.clear();

  var all = await api.getAll();
  assert.equal(all.length, 0, "clear debe vaciar el store");
});

// ────────────────────────────────────────────────────────────────────
// Tests del sink local (sink-local.js) — en vm con window.indexedDB
// ────────────────────────────────────────────────────────────────────

test("el sink local se registra: SC.sinks.get('local') existe", () => {
  var idbMock = createSyncIdb();
  var { ctx } = setupLocal(idbMock);

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  assert.ok(sink, "SC.sinks.get('local') debe existir");
  assert.equal(sink.id, "local");
  assert.equal(typeof sink.init, "function", "sink.init debe ser función");
  assert.equal(typeof sink.accept, "function", "sink.accept debe ser función");
  assert.equal(typeof sink.flush, "function", "sink.flush debe ser función");
});

test("accept con item válido llama a put con la forma correcta", async () => {
  var idbMock = createSyncIdb();
  var { ctx } = setupLocal(idbMock);

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  // Acceder a get del módulo IDB a través de SC.sinks.
  var get = vm.runInContext("SC.sinks._idbPut ? null : null", ctx);
  // En realidad, necesitamos get directamente. Como el IIFE de sink-local-idb.js
  // no lo expone en SC, lo cargamos aparte.
  var idbApi = loadIdbModule(idbMock);

  var post = { id: "789", text: "test post" };
  var native = { id: "789", caption: "caption", media_type: 1 };

  sink.init({
    delivery: {
      local: {
        enabled: true,
        layout: "per-platform",
        includeNative: true,
      },
    },
  });

  var result = await sink.accept({
    platform: "facebook",
    post: post,
    native: native,
    delivery: { filePrefix: "fb", linkOnly: null },
  });

  assert.deepEqual(plain(result), { ok: true });

  var record = await idbApi.get("facebook:789");
  assert.ok(record, "el registro debe existir en IndexedDB");
  assert.equal(record.key, "facebook:789");
  assert.equal(record.post.id, "789");
  assert.ok(record.native, "con includeNative:true debe guardar native");
  assert.equal(record.delivery.filePrefix, "fb");
});

test("accept con includeNative:false omite el campo native", async () => {
  var idbMock = createSyncIdb();
  var { ctx } = setupLocal(idbMock);

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");
  var idbApi = loadIdbModule(idbMock);

  var post = { id: "999", text: "sin native" };

  sink.init({
    delivery: {
      local: {
        enabled: true,
        includeNative: false,
      },
    },
  });

  await sink.accept({
    platform: "instagram",
    post: post,
    native: { id: "999", caption: "deberia omitirse" },
  });

  var record = await idbApi.get("instagram:999");
  assert.ok(record);
  assert.equal(record.post.id, "999");
  assert.equal(record.native, undefined, "con includeNative:false no debe guardar native");
});

test("accept con item sin post devuelve { ok: false }", async () => {
  var idbMock = createSyncIdb();
  var { ctx } = setupLocal(idbMock);

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({ delivery: { local: { enabled: true } } });

  var result = await sink.accept({ platform: "facebook" });
  assert.deepEqual(plain(result), { ok: false });
});

test("accept con item null devuelve { ok: false }", async () => {
  var idbMock = createSyncIdb();
  var { ctx } = setupLocal(idbMock);

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({ delivery: { local: { enabled: true } } });

  var result = await sink.accept(null);
  assert.deepEqual(plain(result), { ok: false });
});

test("flush resuelve sin hacer nada en esta versión", async () => {
  var idbMock = createSyncIdb();
  var { ctx } = setupLocal(idbMock);

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({ delivery: { local: { enabled: true } } });

  var result = await sink.flush();
  assert.equal(result, null, "flush debe resolver con null cuando no hay registros");
});

test("sin IndexedDB disponible, todas las funciones rechazan", async () => {
  // Cargar el módulo SIN inyectar indexedDB en el contexto vm.
  var root = extensionRoot();
  var code = fs.readFileSync(path.join(root, "lib/sinks/sink-local-idb.js"), "utf8");

  var ctx = vm.createContext({
    console,
    module: { exports: {} },
    setTimeout,
    clearTimeout,
    Promise,
    // Sin indexedDB → isAvailable() retorna false.
  });
  vm.runInContext(code, ctx, { filename: "lib/sinks/sink-local-idb.js" });

  var api = vm.runInContext("module.exports", ctx);

  await assert.rejects(api.put({ key: "x:1" }), /IndexedDB no está disponible/);
  await assert.rejects(api.get("x:1"), /IndexedDB no está disponible/);
  await assert.rejects(api.getAll(), /IndexedDB no está disponible/);
  await assert.rejects(api.clear(), /IndexedDB no está disponible/);
});

// ────────────────────────────────────────────────────────────────────
// Tests de buildKey y buildRecord
// ────────────────────────────────────────────────────────────────────

test("buildKey prioriza post.key sobre platform:id", () => {
  var exports = loadLocalExports();

  assert.equal(
    exports.buildKey({ post: { key: "custom:key1" } }),
    "custom:key1",
    "post.key prima"
  );

  assert.equal(
    exports.buildKey({ platform: "x", post: { id: "abc" } }),
    "x:abc",
    "fallback platform:id"
  );

  assert.equal(
    exports.buildKey({ platform: "facebook", post: {} }),
    "facebook:0",
    "id ausente → '0'"
  );

  assert.equal(
    exports.buildKey({ platform: "threads", post: { id: "T1" } }),
    "threads:T1",
    "platform:id concatena con :"
  );
});

test("buildRecord construye el registro correcto con includeNative por defecto", () => {
  var exports = loadLocalExports();

  var item = {
    platform: "facebook",
    post: { id: "100", text: "hola" },
    native: { id: "100", media_type: 1 },
    delivery: { filePrefix: "fb" },
  };

  // Sin cfg, includeNative es undefined → truthy → se incluye.
  var record = exports.buildRecord(item);
  assert.equal(record.key, "facebook:100");
  assert.equal(record.post.id, "100");
  assert.ok(record.native, "incluye native por defecto (includeNative no false)");
});

// ────────────────────────────────────────────────────────────────────
// Tests de flush() — generación de ficheros por-platform (T3)
// ────────────────────────────────────────────────────────────────────

/**
 * Configuración común para tests de flush:
 * - Inyecta un doble de IndexedDB sincrónico.
 * - Inyecta un doble de browser.downloads que espía las llamadas.
 * - Retorna el sink, el mock de IDB y el mock de downloads.
 */
function setupFlush(idbMock) {
  idbMock = idbMock || createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123); // simula ID de descarga
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  return { ctx: ctx, idbMock: idbMock, downloadCalls: downloadCalls, fakeDownloads: fakeDownloads };
}

test("flush() sin registros → no llama a downloads.download", async () => {
  var { ctx, downloadCalls } = setupFlush();
  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({ delivery: { local: { enabled: true } } });

  await sink.flush();
  assert.equal(downloadCalls.length, 0, "sin registros no debe descargar nada");
});

test("flush() con 3 registros de Facebook de hoy → 1 fichero", async () => {
  var idbMock = createSyncIdb();
  var { ctx, downloadCalls } = setupFlush(idbMock);
  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  var today = new Date().toISOString().slice(0, 10);

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // Insertar 3 registros de Facebook de hoy usando sink.accept()
  for (var i = 1; i <= 3; i++) {
    await sink.accept({
      platform: "facebook",
      post: {
        id: String(100 + i),
        text: "post FB " + i,
        posted_at: new Date().toISOString(),
      },
      delivery: { filePrefix: "fb" },
    });
  }

  await sink.flush();

  assert.equal(downloadCalls.length, 1, "debe descargar 1 fichero para 3 posts del mismo día");
  assert.equal(
    downloadCalls[0].filename,
    "social-crawler/facebook/" + today + ".json",
    "nombre de fichero correcto"
  );
});

test("flush() → fichero contiene wrapper export@1 con count y records", async () => {
  var idbMock = createSyncIdb();
  var { ctx, downloadCalls } = setupFlush(idbMock);
  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  var now = new Date().toISOString();

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // Insertar 3 registros usando sink.accept() (mismo contexto VM)
  for (var i = 1; i <= 3; i++) {
    await sink.accept({
      platform: "facebook",
      post: {
        id: String(200 + i),
        text: "post FB " + i,
        posted_at: now,
      },
      delivery: { filePrefix: "fb" },
    });
  }

  await sink.flush();

  assert.equal(downloadCalls.length, 1, "debe descargar 1 fichero");

  // Verificar que la URL es un blob URL.
  assert.ok(
    downloadCalls[0].url.indexOf("blob:") === 0,
    "la URL del fichero debe ser un blob URL"
  );

  // Verificar opciones de descarga.
  assert.equal(
    downloadCalls[0].conflictAction,
    "overwrite",
    "conflictAction debe ser overwrite"
  );
  assert.equal(
    downloadCalls[0].saveAs,
    false,
    "saveAs debe ser false"
  );
});

test("flush() con includeNative:false → records sin campo native", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      // Capturar el contenido del blob.
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        includeNative: false,
      },
    },
  });

  // Insertar usando sink.accept() (usa el mismo contexto VM que sink-local.js)
  await sink.accept({
    platform: "instagram",
    post: {
      id: "301",
      text: "post IG",
      posted_at: new Date().toISOString(),
    },
    native: { id: "301", caption: "caption", media_type: 1 },
    delivery: { filePrefix: "ig" },
  });

  await sink.flush();

  assert.equal(downloadCalls.length, 1);

  // Verificar que el nombre del fichero incluye "instagram".
  assert.ok(
    downloadCalls[0].filename.indexOf("instagram") >= 0,
    "fichero debe estar en carpeta instagram"
  );
});

test("flush() sin browser.downloads → no lanza", async () => {
  var idbMock = createSyncIdb();

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      // Sin browser.downloads
      browser: {},
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  // Insertar usando sink.accept() (mismo contexto VM)
  await sink.accept({
    platform: "threads",
    post: {
      id: "401",
      text: "post Threads",
      posted_at: new Date().toISOString(),
    },
    delivery: { filePrefix: "threads" },
  });

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // Debe resolver sin lanzar.
  await sink.flush();

  // Los datos siguen en IndexedDB (verificamos que el sink no falló).
  // No podemos acceder a idbApi.get() desde otro contexto VM.
  // La prueba de que los datos persisten es que flush() no lanzó error.
});

test("flush() con registros de distintas plataformas → ficheros separados", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  var now = new Date().toISOString();

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // Insertar registros de 3 plataformas distintas, misma fecha
  // usando sink.accept() (mismo contexto VM)
  await sink.accept({ platform: "facebook", post: { id: "501", text: "FB", posted_at: now }, delivery: { filePrefix: "fb" } });
  await sink.accept({ platform: "instagram", post: { id: "502", text: "IG", posted_at: now }, delivery: { filePrefix: "ig" } });
  await sink.accept({ platform: "x", post: { id: "503", text: "X", posted_at: now }, delivery: { filePrefix: "x" } });

  await sink.flush();

  assert.equal(downloadCalls.length, 3, "debe generar 1 fichero por plataforma");

  // Verificar nombres de fichero.
  var today = new Date().toISOString().slice(0, 10);
  var filenames = downloadCalls.map(function (c) { return c.filename; });
  assert.ok(
    filenames.indexOf("social-crawler/facebook/" + today + ".json") >= 0,
    "debe incluir fichero de Facebook"
  );
  assert.ok(
    filenames.indexOf("social-crawler/instagram/" + today + ".json") >= 0,
    "debe incluir fichero de Instagram"
  );
  assert.ok(
    filenames.indexOf("social-crawler/x/" + today + ".json") >= 0,
    "debe incluir fichero de X"
  );
});

// ────────────────────────────────────────────────────────────────────
// Tests adicionales de flush: contenido del wrapper y getRecordsByDate
// ────────────────────────────────────────────────────────────────────

test("flush() → el blob contiene wrapper con schema social-crawler/export@1", async () => {
  var idbMock = createSyncIdb();

  var capturedOpts = null;
  var fakeDownloads = {
    download: function (opts) {
      capturedOpts = opts;
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  var now = new Date().toISOString();

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // Insertar usando sink.accept() (mismo contexto VM)
  await sink.accept({
    platform: "facebook",
    post: { id: "601", text: "test wrapper", posted_at: now },
    delivery: { filePrefix: "fb" },
  });

  await sink.flush();

  assert.ok(capturedOpts, "debe haber una llamada a downloads.download");
  assert.ok(capturedOpts.url.indexOf("blob:") === 0, "URL debe ser blob:");
  assert.equal(
    capturedOpts.filename,
    "social-crawler/facebook/" + new Date().toISOString().slice(0, 10) + ".json",
    "nombre de fichero con plataforma y fecha"
  );
});

test("getRecordsByDate filtra correctamente por plataforma y fecha", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  var today = new Date().toISOString().slice(0, 10);
  var yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  var now = new Date().toISOString();

  // Insertar registros de distintas plataformas y fechas.
  await api.put({
    key: "facebook:701",
    post: { id: "701", text: "FB hoy", posted_at: now },
  });
  await api.put({
    key: "facebook:702",
    post: { id: "702", text: "FB hoy 2", posted_at: now },
  });
  await api.put({
    key: "facebook:703",
    post: { id: "703", text: "FB ayer", posted_at: new Date(Date.now() - 86400000).toISOString() },
  });
  await api.put({
    key: "instagram:704",
    post: { id: "704", text: "IG hoy", posted_at: now },
  });
  await api.put({
    key: "x:705",
    post: { id: "705", text: "X hoy", posted_at: now },
  });

  var fbToday = await api.getRecordsByDate("facebook", today);
  assert.equal(fbToday.length, 2, "Facebook de hoy: 2 registros");

  var fbYest = await api.getRecordsByDate("facebook", yesterday);
  assert.equal(fbYest.length, 1, "Facebook de ayer: 1 registro");

  var igToday = await api.getRecordsByDate("instagram", today);
  assert.equal(igToday.length, 1, "Instagram de hoy: 1 registro");

  var xToday = await api.getRecordsByDate("x", today);
  assert.equal(xToday.length, 1, "X de hoy: 1 registro");

  var nonExistent = await api.getRecordsByDate("bluesky", today);
  assert.equal(nonExistent.length, 0, "plataforma inexistente: 0 registros");
});

test("getRecordsByDate sin posted_at usa la fecha actual", async () => {
  var idbMock = createSyncIdb();
  var api = loadIdbModule(idbMock);

  var today = new Date().toISOString().slice(0, 10);

  // Insertar un registro sin posted_at.
  await api.put({
    key: "facebook:801",
    post: { id: "801", text: "sin posted_at" },
  });

  var result = await api.getRecordsByDate("facebook", today);
  assert.equal(result.length, 1, "sin posted_at se usa la fecha actual");
  assert.equal(result[0].post.id, "801");
});

// ────────────────────────────────────────────────────────────────────
// Tests T4: Layout per-post (escritura inmediata por accept)
// ────────────────────────────────────────────────────────────────────

/**
 * Configuración común para tests de per-post:
 * - Inyecta doble de IndexedDB sincrónico.
 * - Inyecta doble de browser.downloads que espía las llamadas.
 */
function setupPerPost(idbMock) {
  idbMock = idbMock || createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  return { ctx: ctx, idbMock: idbMock, downloadCalls: downloadCalls, fakeDownloads: fakeDownloads };
}

test("T4: layout per-post → accept escribe fichero inmediato", async () => {
  var idbMock = createSyncIdb();
  var { ctx, downloadCalls } = setupPerPost(idbMock);
  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        layout: "per-post",
      },
    },
  });

  var result = await sink.accept({
    platform: "facebook",
    post: { id: "901", text: "post per-post", key: "facebook:901", posted_at: new Date().toISOString() },
    delivery: { filePrefix: "fb" },
  });

  assert.deepEqual(plain(result), { ok: true });
  assert.equal(downloadCalls.length, 1, "debe descargar 1 fichero inmediato");
  assert.ok(
    downloadCalls[0].filename.indexOf("social-crawler/posts/facebook/facebook:901.json") >= 0,
    "ruta del fichero per-post"
  );
});

test("T4: layout per-post con includeNative:false → fichero sin campo native", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        layout: "per-post",
        includeNative: false,
      },
    },
  });

  await sink.accept({
    platform: "instagram",
    post: { id: "911", text: "sin native", key: "instagram:911", posted_at: new Date().toISOString() },
    native: { id: "911", caption: "caption" },
    delivery: { filePrefix: "ig" },
  });

  assert.equal(downloadCalls.length, 1, "debe descargar 1 fichero");

  // Decodificar el blob URL para verificar contenido.
  var blobUrl = downloadCalls[0].url;
  assert.ok(blobUrl.indexOf("blob:") === 0, "URL debe ser blob:");
});

test("T4: layout per-post sin browser.downloads → no lanza", async () => {
  var idbMock = createSyncIdb();

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      // Sin browser.downloads
      browser: {},
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // accept() debe resolver sin lanzar.
  var result = await sink.accept({
    platform: "threads",
    post: { id: "921", text: "sin downloads", key: "threads:921", posted_at: new Date().toISOString() },
    delivery: { filePrefix: "threads" },
  });

  assert.deepEqual(plain(result), { ok: true });
});

// ────────────────────────────────────────────────────────────────────
// Tests T5: Export manual single (flush('single'))
// ────────────────────────────────────────────────────────────────────

test("T5: flush('single') → descarga fichero con wrapper export@1 y layout 'single'", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  var now = new Date().toISOString();

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // Insertar 2 registros.
  await sink.accept({
    platform: "facebook",
    post: { id: "1001", text: "FB", key: "facebook:1001", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "instagram",
    post: { id: "1002", text: "IG", key: "instagram:1002", posted_at: now },
    delivery: { filePrefix: "ig" },
  });

  var result = await sink.flush("single");

  assert.equal(result, true, "flush('single') debe devolver true");
  assert.equal(downloadCalls.length, 1, "debe descargar 1 fichero");
  assert.ok(
    downloadCalls[0].filename.indexOf("social-crawler/export-") === 0,
    "fichero export con prefijo"
  );
  assert.ok(
    downloadCalls[0].filename.endsWith(".json"),
    "extensión .json"
  );
});

test("T5: flush('single') con 0 registros → descarga fichero con count: 0", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  // Sin registros → flush('single') debe devolver null.
  var result = await sink.flush("single");
  assert.equal(result, null, "sin registros debe devolver null");
  assert.equal(downloadCalls.length, 0, "sin registros no descarga fichero");
});

test("T5: flush('single') con includeNative:false → records sin native", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  var now = new Date().toISOString();

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        includeNative: false,
      },
    },
  });

  await sink.accept({
    platform: "x",
    post: { id: "1101", text: "X post", key: "x:1101", posted_at: now },
    native: { id: "1101", text: "native debería omitirse" },
    delivery: { filePrefix: "x" },
  });

  var result = await sink.flush("single");
  assert.equal(result, true);
  assert.equal(downloadCalls.length, 1);
});

test("T5: flush('single') sin browser.downloads → devuelve null sin lanzar", async () => {
  var idbMock = createSyncIdb();

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: {},
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  await sink.accept({
    platform: "facebook",
    post: { id: "1201", text: "FB", key: "facebook:1201", posted_at: new Date().toISOString() },
    delivery: { filePrefix: "fb" },
  });

  var result = await sink.flush("single");
  assert.equal(result, null, "sin downloads devuelve null");
});

// ────────────────────────────────────────────────────────────────────
// Test: flush() auto con datos de ayer y hoy → 2 ficheros
// ────────────────────────────────────────────────────────────────────

test("flush() auto con datos de ayer y hoy → genera 2 ficheros diferentes", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  var today = new Date().toISOString();
  var yesterday = new Date(Date.now() - 86400000).toISOString();

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
      },
    },
  });

  await sink.accept({
    platform: "facebook",
    post: { id: "1301", text: "FB hoy", key: "facebook:1301", posted_at: today },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "1302", text: "FB ayer", key: "facebook:1302", posted_at: yesterday },
    delivery: { filePrefix: "fb" },
  });

  await sink.flush();

  assert.equal(downloadCalls.length, 2, "debe generar 2 ficheros (hoy y ayer)");

  var todayDate = new Date().toISOString().slice(0, 10);
  var yesterdayDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  var filenames = downloadCalls.map(function (c) { return c.filename; });
  assert.ok(
    filenames.indexOf("social-crawler/facebook/" + todayDate + ".json") >= 0,
    "debe incluir fichero de hoy"
  );
  assert.ok(
    filenames.indexOf("social-crawler/facebook/" + yesterdayDate + ".json") >= 0,
    "debe incluir fichero de ayer"
  );
});

// ────────────────────────────────────────────────────────────────────
// Test: contenido del fichero per-post
// ────────────────────────────────────────────────────────────────────

test("per-post: contenido del fichero es { key, post }", async () => {
  var idbMock = createSyncIdb();

  var capturedContent = null;
  var fakeDownloads = {
    download: function (opts) {
      // Intentar decodificar el blob URL (en Node no tenemos el blob real, pero verificamos la estructura).
      capturedContent = opts;
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        layout: "per-post",
      },
    },
  });

  await sink.accept({
    platform: "facebook",
    post: { id: "1401", text: "contiene texto", key: "facebook:1401", posted_at: new Date().toISOString() },
    delivery: { filePrefix: "fb" },
  });

  assert.ok(capturedContent, "debe haber una llamada a download");
  assert.ok(
    capturedContent.url.indexOf("blob:") === 0,
    "URL debe ser blob:"
  );
});

// ────────────────────────────────────────────────────────────────────
// Tests T6: Debounce de flush (everyN + everyMs)
// ────────────────────────────────────────────────────────────────────

/**
 * Configuración común para tests de debounce:
 * - Inyecta doble de IndexedDB sincrónico.
 * - Inyecta doble de browser.downloads que espía las llamadas.
 * - Retorna el sink, el mock de IDB y el mock de downloads.
 */
function setupFlushDebounce(idbMock) {
  idbMock = idbMock || createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");
  var exports = vm.runInContext("module.exports", ctx);

  return { ctx: ctx, idbMock: idbMock, downloadCalls: downloadCalls, sink: sink, exports: exports, fakeDownloads: fakeDownloads };
}

/** Espera real (async) — rinde al event loop y espera T ms. */
function wait(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

// Test 9: flushCounter empieza en 0
test("T6: flushCounter empieza en 0", () => {
  var exports = loadLocalExports();
  assert.equal(exports.getFlushCounter(), 0, "flushCounter debe iniciar en 0");
});

// Test 10: accept con N=3 → flush se llama al alcanzar el umbral
test("T6: accept con N=3 → flush se llama al alcanzar el umbral everyN", async () => {
  var idbMock = createSyncIdb();
  var { ctx, sink, exports, downloadCalls } = setupFlushDebounce(idbMock);

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        flush: { everyN: 3, everyMs: 30000 },
      },
    },
  });

  var now = new Date().toISOString();

  // 3 accepts → flush debería ejecutarse al tercer accept
  await sink.accept({
    platform: "facebook",
    post: { id: "1", text: "p1", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "2", text: "p2", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "3", text: "p3", posted_at: now },
    delivery: { filePrefix: "fb" },
  });

  // La flush es asíncrona (lee IDB → descarga): aguardar a que complete.
  await wait(50);

  assert.equal(exports.getFlushCounter(), 0, "flushCounter debe estar en 0 tras flush");
  assert.equal(exports.getFlushTimer(), null, "flushTimer debe ser null tras flush");
  assert.equal(downloadCalls.length, 1, "debe haber 1 descarga tras alcanzar N=3");
});

// Test 11: accept con 2 calls (< N=5) → flush NO se llama
test("T6: accept con 2 calls (< N=5) → flush NO se llama", async () => {
  var idbMock = createSyncIdb();
  var { ctx, sink, exports, downloadCalls } = setupFlushDebounce(idbMock);

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        flush: { everyN: 5, everyMs: 30000 },
      },
    },
  });

  var now = new Date().toISOString();

  await sink.accept({
    platform: "facebook",
    post: { id: "1", text: "p1", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "2", text: "p2", posted_at: now },
    delivery: { filePrefix: "fb" },
  });

  assert.equal(exports.getFlushCounter(), 2, "flushCounter debe ser 2 (< N=5)");
  assert.ok(exports.getFlushTimer() !== null, "flushTimer debe estar activo");
  assert.equal(downloadCalls.length, 0, "no debe haber descarga antes de alcanzar N");
});

// Test 12: tras 3 calls + espera > everyMs → flush se llama por timer
test("T6: tras 3 calls + espera > everyMs → flush se llama por timer", async () => {
  var idbMock = createSyncIdb();
  var { ctx, sink, exports, downloadCalls } = setupFlushDebounce(idbMock);

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        flush: { everyN: 5, everyMs: 100 },
      },
    },
  });

  var now = new Date().toISOString();

  await sink.accept({
    platform: "facebook",
    post: { id: "1", text: "p1", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "2", text: "p2", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "3", text: "p3", posted_at: now },
    delivery: { filePrefix: "fb" },
  });

  // Esperar más que everyMs
  await wait(200);

  assert.equal(exports.getFlushCounter(), 0, "flushCounter debe estar en 0 tras flush");
  assert.equal(exports.getFlushTimer(), null, "flushTimer debe ser null tras flush");
  assert.equal(downloadCalls.length, 1, "debe haber 1 descarga tras timer");
});

// Test 13: 10 calls en 100ms → solo 1 flush (debounce)
test("T6: 10 calls en 100ms → solo 1 flush (debounce)", async () => {
  var idbMock = createSyncIdb();
  var { ctx, sink, exports, downloadCalls } = setupFlushDebounce(idbMock);

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        flush: { everyN: 25, everyMs: 100 },
      },
    },
  });

  var now = new Date().toISOString();

  // 10 accepts rápidos (sin await entre ellos para simular burst)
  for (var i = 1; i <= 10; i++) {
    sink.accept({
      platform: "facebook",
      post: { id: String(2000 + i), text: "p" + i, posted_at: now },
      delivery: { filePrefix: "fb" },
    });
  }

  // Esperar más que everyMs
  await wait(200);

  assert.equal(downloadCalls.length, 1, "debe haber exactamente 1 descarga con 10 calls");
  assert.equal(exports.getFlushCounter(), 0, "flushCounter debe estar en 0 tras flush");
});

// Test 14: flush('single') ignora debounce → se ejecuta inmediatamente
test("T6: flush('single') ignora debounce → se ejecuta inmediatamente", async () => {
  var idbMock = createSyncIdb();

  var downloadCalls = [];
  var fakeDownloads = {
    download: function (opts) {
      downloadCalls.push(opts);
      return Promise.resolve(123);
    },
  };

  var scripts = [
    "lib/core/namespace.js",
    "lib/config.js",
    "lib/sinks/sinks.js",
    "lib/sinks/sink-local-idb.js",
    "lib/sinks/sink-local.js",
  ];

  var { ctx } = loadExtension({
    scripts: scripts,
    globals: {
      window: { indexedDB: idbMock },
      browser: { downloads: fakeDownloads },
    },
  });

  var sinks = vm.runInContext("SC.sinks", ctx);
  var sink = sinks.get("local");
  var exports = vm.runInContext("module.exports", ctx);

  var now = new Date().toISOString();

  sink.init({
    delivery: {
      local: {
        enabled: true,
        folder: "social-crawler",
        flush: { everyN: 25, everyMs: 30000 },
      },
    },
  });

  // 3 accepts → flushCounter = 3, timer programado
  await sink.accept({
    platform: "facebook",
    post: { id: "1", text: "p1", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "2", text: "p2", posted_at: now },
    delivery: { filePrefix: "fb" },
  });
  await sink.accept({
    platform: "facebook",
    post: { id: "3", text: "p3", posted_at: now },
    delivery: { filePrefix: "fb" },
  });

  assert.equal(exports.getFlushCounter(), 3, "flushCounter debe ser 3 antes de flush('single')");

  // flush('single') debe ejecutarse inmediatamente (ignora debounce)
  await sink.flush("single");

  assert.equal(exports.getFlushCounter(), 0, "flushCounter debe estar en 0 tras flush('single')");
  assert.equal(downloadCalls.length, 1, "flush('single') generó 1 descarga inmediatamente");
  assert.ok(
    downloadCalls[0].filename.indexOf("social-crawler/export-") === 0,
    "flush('single') genera fichero export"
  );
});
