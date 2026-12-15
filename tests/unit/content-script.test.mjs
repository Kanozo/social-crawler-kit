/**
 * content-script.test.mjs
 * =======================
 * Tests para el content script genérico (SPEC-003 T7):
 *
 *   1. detectPlatforms con SC.registry mock → detecta FB si hostname es
 *      facebook.com y detecta IG si es instagram.com.
 *   2. detectPlatforms → no devuelve nada cuando no hay adapters.
 *   3. emit → llama a runtime.sendMessage con el tipo correcto por plataforma
 *      y con campos mínimos de los posts.
 *   4. scanPlatforms → ejecuta adapter.dom.scan si existe y no hace nada
 *      cuando no hay plataformas detectadas.
 */
import { describe, it } from "node:test";
import assert from "node:assert";

// ------------------------------------------------------------------
// Copia fiel de las funciones del content-script.js para testing
// ------------------------------------------------------------------

/**
 * detectPlatforms: versión copiada del content script para testing.
 * @param {object} SC - Objeto global SC con SC.registry.
 * @param {string} hostname - Hostname actual de la página.
 * @returns {object[]} Plataformas detectadas.
 */
function detectPlatforms(SC, hostname) {
  var platforms = [];
  if (!SC || !SC.registry || typeof SC.registry.list !== "function") return platforms;

  var adapters;
  try {
    adapters = SC.registry.list();
  } catch (_) {
    return platforms;
  }
  for (var i = 0; i < adapters.length; i++) {
    var adapter = adapters[i];
    if (!adapter || !adapter.hosts || !Array.isArray(adapter.hosts)) continue;

    var bareHostname = hostname.toLowerCase().replace(/^www\./, "");
    for (var j = 0; j < adapter.hosts.length; j++) {
      var host = String(adapter.hosts[j]).toLowerCase().replace(/^www\./, "");
      if (host === bareHostname) {
        platforms.push(adapter);
        break;
      }
    }
  }
  return platforms;
}

/**
 * emit: versión copiada del content script para testing.
 * Los stories se pasan tal cual al background: los handlers
 * (processHtmlStories, processIgMedia) necesitan el formato crudo.
 * @param {object} runtime - Mock del runtime del navegador.
 * @param {object} adapter - Adaptador detectado.
 * @param {Array} posts - Posts emitidos por el scanner.
 * @param {string} url - URL de la página.
 * @returns {number} Cantidad de llamadas al runtime.
 */
function emit(runtime, adapter, posts, url) {
  var SC_DOM_TYPES = {
    "facebook": "HTML_STORIES",
    "instagram": "IG_MEDIA",
  };
  var type = SC_DOM_TYPES[adapter.id] || "SC_DOM";
  try {
    runtime.sendMessage({
      type: type,
      platform: adapter.id,
      url: url,
      stories: posts,
    });
  } catch (_) {
    /* Art. V: nunca lanza */
  }
}

/**
 * scanPlatforms: versión copiada del content script para testing.
 * @param {object} SC - Objeto global SC con SC.registry.
 * @param {string} hostname - Hostname actual.
 * @param {Document} doc - Documento simulado.
 * @param {Function} emitFn - Función emit para testing.
 * @returns {object[]} Plataformas procesadas.
 */
function scanPlatforms(SC, hostname, doc, emitFn, runtime) {
  var platforms = detectPlatforms(SC, hostname);
  if (platforms.length === 0) return [];

  var url = "https://" + hostname + "/";
  var results = [];
  for (var i = 0; i < platforms.length; i++) {
    var adapter = platforms[i];
    var dom = adapter && adapter.dom;
    if (!dom || typeof dom.scan !== "function") continue;

    try {
      var posts = dom.scan(doc, function (posts) {
        emitFn(runtime, adapter, posts, url);
      });
      if (Array.isArray(posts) && posts.length > 0) {
        emitFn(runtime, adapter, posts, url);
      }
      results.push({ adapter: adapter, posts: posts });
    } catch (_) {
      /* Art. V: nunca lanza */
    }
  }
  return results;
}

// ------------------------------------------------------------------
// Tests
// ------------------------------------------------------------------

describe("content-script: detectPlatforms", function () {
  it("detecta Facebook cuando el hostname es facebook.com", function () {
    var SC = { registry: { list: function () { return [
      { id: "facebook", hosts: ["facebook.com", "www.facebook.com", "fb.com"] },
      { id: "instagram", hosts: ["instagram.com"] },
    ]; }} };

    var platforms = detectPlatforms(SC, "facebook.com");
    var ids = platforms.map(function (p) { return p.id; });
    assert.ok(ids.indexOf("facebook") >= 0, "debería detectar Facebook");
    assert.ok(ids.indexOf("instagram") < 0, "no debería detectar Instagram");
  });

  it("detecta Instagram cuando el hostname es instagram.com", function () {
    var SC = { registry: { list: function () { return [
      { id: "facebook", hosts: ["facebook.com"] },
      { id: "instagram", hosts: ["instagram.com", "www.instagram.com", "instagr.am"] },
    ]; }} };

    var platforms = detectPlatforms(SC, "instagram.com");
    var ids = platforms.map(function (p) { return p.id; });
    assert.ok(ids.indexOf("instagram") >= 0, "debería detectar Instagram");
    assert.ok(ids.indexOf("facebook") < 0, "no debería detectar Facebook");
  });

  it("detecta www.facebook.com como facebook.com", function () {
    var SC = { registry: { list: function () { return [
      { id: "facebook", hosts: ["facebook.com", "www.facebook.com"] },
    ]; }} };

    var platforms = detectPlatforms(SC, "www.facebook.com");
    assert.equal(platforms.length, 1, "debería detectar exactamente 1 plataforma");
    assert.equal(platforms[0].id, "facebook");
  });

  it("no detecta nada cuando no hay adaptadores", function () {
    var SC = { registry: { list: function () { return []; }} };

    var platforms = detectPlatforms(SC, "facebook.com");
    assert.equal(platforms.length, 0);
  });

  it("no detecta nada cuando SC.registry.list lanza", function () {
    var SC = { registry: { list: function () { throw new Error("registry error"); }} };

    var platforms = detectPlatforms(SC, "facebook.com");
    assert.equal(platforms.length, 0, "debería devolver [] en vez de lanzar");
  });
});

describe("content-script: emit", function () {
  it("usa tipo HTML_STORIES para Facebook", function () {
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };

    var adapter = { id: "facebook" };
    var posts = [
      { post_id: "123", message: "Hello world" },
      { post_id: "456", creation_story: { id: "s456" } },
    ];
    emit(runtime, adapter, posts, "https://facebook.com/post/123");

    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, "HTML_STORIES");
    assert.equal(calls[0].platform, "facebook");
    assert.equal(calls[0].url, "https://facebook.com/post/123");
    assert.equal(calls[0].stories.length, 2);
    assert.equal(calls[0].stories[0].post_id, "123");
    assert.equal(calls[0].stories[1].post_id, "456");
  });

  it("usa tipo IG_MEDIA para Instagram", function () {
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };

    var adapter = { id: "instagram" };
    var posts = [
      { pk: "abc", caption: { text: "Look at this" } },
    ];
    emit(runtime, adapter, posts, "https://instagram.com/p/abc/");

    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, "IG_MEDIA");
    assert.equal(calls[0].platform, "instagram");
    assert.equal(calls[0].stories.length, 1);
    assert.equal(calls[0].stories[0].pk, "abc");
  });

  it("usa tipo SC_DOM para plataforma desconocida", function () {
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };

    var adapter = { id: "bluesky" };
    var posts = [{ id: "abc123" }];
    emit(runtime, adapter, posts, "https://bsky.app/post/abc123");

    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, "SC_DOM");
  });

  it("no lanza cuando runtime.sendMessage falla", function () {
    var runtime = {
      sendMessage: function () { throw new Error("runtime error simulado"); },
    };

    var adapter = { id: "facebook" };
    var posts = [{ post_id: "123" }];

    // No debería lanzar
    emit(runtime, adapter, posts, "https://facebook.com/post/123");
    assert.ok(true, "emit no lanzó a pesar del error en sendMessage");
  });
});

describe("content-script: scanPlatforms", function () {
  it("ejecuta adapter.dom.scan cuando existe", function () {
    var scanCalled = false;
    var scanDoc = null;
    var scanEmit = null;
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };
    var SC = { registry: { list: function () { return [
      {
        id: "facebook",
        hosts: ["facebook.com"],
        dom: {
          scan: function (doc, emitCb) {
            scanCalled = true;
            scanDoc = doc;
            scanEmit = emitCb;
            return [{ post_id: "s1" }, { post_id: "s2" }];
          },
        },
      },
    ]; }} };

    var doc = {};
    var results = scanPlatforms(SC, "facebook.com", doc, emit, runtime);

    assert.equal(scanCalled, true, "dom.scan debería haberse ejecutado");
    assert.equal(scanDoc, doc, "dom.scan recibió el documento");
    assert.equal(typeof scanEmit, "function", "dom.scan recibió el emit");
  });

  it("omite adaptadores sin dom.scan", function () {
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };
    var SC = { registry: { list: function () { return [
      { id: "facebook", hosts: ["facebook.com"], dom: null },
    ]; }} };

    var doc = {};
    var results = scanPlatforms(SC, "facebook.com", doc, emit, runtime);

    assert.equal(results.length, 0, "no debería procesar sin dom.scan");
  });

  it("no hace nada cuando no hay plataformas detectadas", function () {
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };
    var SC = { registry: { list: function () { return [
      { id: "facebook", hosts: ["facebook.com"] },
    ]; }} };

    var doc = {};
    var results = scanPlatforms(SC, "twitter.com", doc, emit, runtime);

    assert.equal(results.length, 0, "no debería hacer nada sin plataformas");
  });

  it("maneja error en dom.scan sin propagar", function () {
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };
    var SC = { registry: { list: function () { return [
      {
        id: "facebook",
        hosts: ["facebook.com"],
        dom: {
          scan: function () { throw new Error("scan error simulado"); },
        },
      },
    ]; }} };

    var doc = {};
    // No debería lanzar
    var results = scanPlatforms(SC, "facebook.com", doc, emit, runtime);
    assert.ok(true, "scanPlatforms no lanzó a pesar del error en dom.scan");
  });

  it("envía posts al emit cuando el scanner devuelve un array", function () {
    var calls = [];
    var runtime = {
      sendMessage: function (msg) { calls.push(msg); },
    };
    var SC = { registry: { list: function () { return [
      {
        id: "facebook",
        hosts: ["facebook.com"],
        dom: {
          scan: function (doc, emitCb) {
            return [
              { post_id: "111", message: "First story" },
              { post_id: "222", message: "Second story" },
            ];
          },
        },
      },
    ]; }} };

    var doc = {};
    scanPlatforms(SC, "facebook.com", doc, emit, runtime);

    assert.equal(calls.length, 1);
    assert.equal(calls[0].type, "HTML_STORIES");
    assert.equal(calls[0].stories.length, 2);
    assert.equal(calls[0].stories[0].post_id, "111");
    assert.equal(calls[0].stories[1].post_id, "222");
  });
});
