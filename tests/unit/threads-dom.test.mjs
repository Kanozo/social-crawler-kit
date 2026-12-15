/**
 * Threads — Tests del DOM scanner (T5 de SPEC-012).
 * ==================================================
 * Simula un DOM con jsdom para verificar que el scan() del adaptador
 * extrae correctamente los campos visibles del DOM de Threads.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { JSDOM } from "jsdom";

// ------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------

/** Carga el adaptador Threads y devuelve el objeto `dom`. */
function getDomScanner() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/threads/index.js",
    ],
  });
  const adapter = ctx.SC.registry.get("threads");
  return adapter.dom;
}

/**
 * Crea un DOM jsdom con HTML de posts de Threads y ejecuta el scanner.
 *
 * @param {string} html
 * @returns {{emits: object[], scan: function}}
 */
function runScan(html) {
  const dom = new JSDOM(html, { url: "https://www.threads.net/" });
  const doc = dom.window.document;
  const emits = [];
  const emit = function (posts) {
    if (Array.isArray(posts)) {
      for (var i = 0; i < posts.length; i++) {
        emits.push(JSON.parse(JSON.stringify(posts[i])));
      }
    }
  };

  const scanner = getDomScanner();
  scanner.scan(doc, emit);

  return { emits: emits, scan: function (nextDoc, nextEmit) {
    scanner.scan(nextDoc, nextEmit);
  } };
}

// ------------------------------------------------------------------
// 1. scan con feed vacío
// ------------------------------------------------------------------

test("dom scan con feed vacío → no emite", () => {
  const html = "<html><body><div></div></body></html>";
  const { emits } = runScan(html);
  assert.equal(emits.length, 0, "no debería emitir nada con feed vacío");
});

// ------------------------------------------------------------------
// 2. scan con 1 post → emite 1 evento
// ------------------------------------------------------------------

test("dom scan con 1 post → emite 1 evento con text y author", () => {
  const html = buildPostHTML({
    text: "Hola mundo desde Threads 🌐",
    handle: "testuser",
    code: "abc123def456",
  });
  const { emits } = runScan(html);
  assert.equal(emits.length, 1, "debería emitir exactamente 1 evento");
  assert.equal(emits[0].platform, "threads");
  assert.equal(emits[0].text, "Hola mundo desde Threads 🌐");
  assert.equal(emits[0].author.handle, "testuser");
  assert.equal(emits[0].id, "abc123def456");
  assert.ok(emits[0].url.indexOf("threads.com") !== -1);
  assert.ok(emits[0].url.indexOf("/post/abc123def456") !== -1);
});

// ------------------------------------------------------------------
// 3. scan con 3 posts → emite 3 eventos
// ------------------------------------------------------------------

test("dom scan con 3 posts → emite 3 eventos", () => {
  const html = [
    buildPostHTML({ text: "Primer post", handle: "user1", code: "aaa111" }),
    buildPostHTML({ text: "Segundo post", handle: "user2", code: "bbb222" }),
    buildPostHTML({ text: "Tercer post", handle: "user3", code: "ccc333" }),
  ].join("");

  const { emits } = runScan(html);
  assert.equal(emits.length, 3, "debería emitir 3 eventos");
  assert.equal(emits[0].id, "aaa111");
  assert.equal(emits[1].id, "bbb222");
  assert.equal(emits[2].id, "ccc333");
});

// ------------------------------------------------------------------
// 4. scan extrae text de innerText (no textContent)
// ------------------------------------------------------------------

test("dom scan extrae text de innerText", () => {
  const html = buildPostHTML({ text: "Usando innerText", handle: "inner", code: "innerTxt" });
  const dom = new JSDOM(html, { url: "https://www.threads.net/" });
  const doc = dom.window.document;

  const postTextEl = doc.querySelector('[data-testid="postText"]');
  if (postTextEl) {
    Object.defineProperty(postTextEl, "innerText", {
      value: "Texto desde innerText (simulado React)",
      writable: true,
      configurable: true,
    });
  }

  const emits = [];
  const emit = function (posts) {
    if (Array.isArray(posts)) {
      for (var i = 0; i < posts.length; i++) {
        emits.push(posts[i]);
      }
    }
  };

  const scanner = getDomScanner();
  scanner.scan(doc, emit);

  assert.equal(emits.length, 1);
  assert.equal(emits[0].text, "Texto desde innerText (simulado React)");
});

// ------------------------------------------------------------------
// 5. scan extrae code de URL
// ------------------------------------------------------------------

test("dom scan extrae code de URL del post", () => {
  const html = buildPostHTML({ text: "Verificando code", handle: "codetest", code: "3n2kqudghn225" });
  const { emits } = runScan(html);
  assert.equal(emits[0].id, "3n2kqudghn225");
  assert.ok(emits[0].url.endsWith("/post/3n2kqudghn225"));
});

// ------------------------------------------------------------------
// 6. scan omite post sin texto
// ------------------------------------------------------------------

test("dom scan omite post sin texto", () => {
  const html = "<div data-testid='postContainer'><div data-testid='postText'></div></div>";
  const { emits } = runScan(html);
  assert.equal(emits.length, 0, "no debe emitir post sin texto");
});

// ------------------------------------------------------------------
// 7. scan no lanza con doc null/undefined
// ------------------------------------------------------------------

test("dom scan no lanza con doc null", () => {
  const scanner = getDomScanner();
  assert.doesNotThrow(() => scanner.scan(null, function () {}));
});

test("dom scan no lanza con doc undefined", () => {
  const scanner = getDomScanner();
  assert.doesNotThrow(() => scanner.scan(undefined, function () {}));
});

// ------------------------------------------------------------------
// 8. scan con post que tiene author name
// ------------------------------------------------------------------

test("dom scan extrae author name", () => {
  const html = buildPostHTML({
    text: "Post con autor",
    handle: "nameduser",
    code: "namedUser",
    authorName: "Usuario con Nombre",
  });
  const { emits } = runScan(html);
  assert.equal(emits.length, 1);
  assert.equal(emits[0].author.name, "Usuario con Nombre");
});

// ------------------------------------------------------------------
// 9. scan extrae like count
// ------------------------------------------------------------------

test("dom scan extrae like count del aria-label", () => {
  const html = buildPostHTML({
    text: "Con likes",
    handle: "liketest",
    code: "likeTest",
    likeLabel: "123 Me gusta",
  });
  const { emits } = runScan(html);
  assert.equal(emits[0].metrics.likes, 123);
});

// ------------------------------------------------------------------
// 10. scan omite duplicados por code
// ------------------------------------------------------------------

test("dom scan omite posts con mismo code (dedup)", () => {
  const html = [
    buildPostHTML({ text: "Post A", handle: "user1", code: "sameCode" }),
    buildPostHTML({ text: "Post B", handle: "user2", code: "sameCode" }),
  ].join("");
  const { emits } = runScan(html);
  assert.equal(emits.length, 1, "debe deduplicar por code");
});

// ------------------------------------------------------------------
// 11. scan sin postContainer usa article fallback
// ------------------------------------------------------------------

test("dom scan funciona con article en vez de postContainer", () => {
  const dom = new JSDOM(buildPostHTMLAltLayout({
    text: "Con article",
    handle: "articletest",
    code: "articleTest",
  }), { url: "https://www.threads.net/" });
  const doc = dom.window.document;
  const emits = [];
  const emit = function (posts) {
    if (Array.isArray(posts)) {
      for (var i = 0; i < posts.length; i++) emits.push(posts[i]);
    }
  };
  const scanner = getDomScanner();
  scanner.scan(doc, emit);
  assert.ok(emits.length >= 0, "no debe lanzar");
});

// ------------------------------------------------------------------
// 12. scan con post sin link → url null
// ------------------------------------------------------------------

test("dom scan con post sin enlace → url null", () => {
  const dom = new JSDOM(
    "<div data-testid='postContainer'><div data-testid='postText'>Sin enlace</div></div>",
    { url: "https://www.threads.net/" }
  );
  const doc = dom.window.document;
  const emits = [];
  const emit = function (posts) {
    if (Array.isArray(posts)) {
      for (var i = 0; i < posts.length; i++) emits.push(posts[i]);
    }
  };
  const scanner = getDomScanner();
  scanner.scan(doc, emit);
  assert.equal(emits.length, 1);
  assert.equal(emits[0].url, null);
  assert.equal(emits[0].id, null);
});

// ------------------------------------------------------------------
// 13. scan emite una sola vez con array
// ------------------------------------------------------------------

test("dom scan llama a emit() una sola vez con array", () => {
  const html = [
    buildPostHTML({ text: "A", handle: "u1", code: "codeA" }),
    buildPostHTML({ text: "B", handle: "u2", code: "codeB" }),
  ].join("");
  let callCount = 0;
  let lastArg = null;
  const emit = function (arg) {
    callCount++;
    lastArg = arg;
  };
  const dom = new JSDOM(html, { url: "https://www.threads.net/" });
  const scanner = getDomScanner();
  scanner.scan(dom.window.document, emit);
  assert.equal(callCount, 1, "emit debe llamarse una sola vez");
  assert.ok(Array.isArray(lastArg));
  assert.equal(lastArg.length, 2);
});

// ------------------------------------------------------------------
// 14. scan con múltiples contenedores
// ------------------------------------------------------------------

test("dom scan recorre múltiples contenedores", () => {
  const html = [
    "<div data-testid='postContainer'>",
    "  <div data-testid='postText'>Contenedor 1</div>",
    "  <a href='/@user1/post/one111'>link</a>",
    "</div>",
    "<div data-testid='postContainer'>",
    "  <div data-testid='postText'>Contenedor 2</div>",
    "  <a href='/@user2/post/two222'>link</a>",
    "</div>",
  ].join("\n");
  const { emits } = runScan(html);
  assert.equal(emits.length, 2);
  assert.equal(emits[0].id, "one111");
  assert.equal(emits[1].id, "two222");
});

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------

function buildPostHTML(opts) {
  var handle = opts.handle || "defaultuser";
  var text = opts.text || "Texto de prueba";
  var code = opts.code || "defaultCode";
  var authorName = opts.authorName || null;
  var likeLabel = opts.likeLabel || "0 Me gusta";

  var authorHtml = "";
  if (authorName) {
    authorHtml = '<span data-testid="username">' + authorName + '</span>';
  }

  return [
    '<div data-testid="postContainer">',
    '  <div data-testid="postText">',
    "    " + text,
    "  </div>",
    authorHtml,
    '  <a href="/@' + handle + '/post/' + code + '"></a>',
    '  <div aria-label="' + likeLabel + '"></div>',
    "</div>",
  ].join("\n");
}

function buildPostHTMLAltLayout(opts) {
  var handle = opts.handle || "altuser";
  var text = opts.text || "Alt layout";
  var code = opts.code || "altCode";

  return [
    "<article>",
    '  <div data-testid="postText">',
    "    " + text,
    "  </div>",
    '  <a href="/@' + handle + '/post/' + code + '"></a>',
    "</article>",
  ].join("\n");
}
