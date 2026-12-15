/**
 * Bluesky — Tests del DOM scanner (T5 de SPEC-010).
 * =================================================
 * Simula un DOM con jsdom para verificar que el scan() del adaptador
 * extrae correctamente los campos visibles del DOM de Bluesky.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { JSDOM } from "jsdom";

// ------------------------------------------------------------------
// Utilidades
// ------------------------------------------------------------------

/**
 * Carga el adaptador Bluesky y devuelve el objeto `dom`.
 */
function getDomScanner() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/bluesky/index.js",
    ],
  });
  const adapter = ctx.SC.registry.get("bluesky");
  return adapter.dom;
}

/**
 * Crea un DOM jsdom con HTML de posts de Bluesky y ejecuta el scanner.
 *
 * @param {string} html
 * @returns {{emits: object[], scan: function}}
 */
function runScan(html) {
  const dom = new JSDOM(html, { url: "https://bsky.app/" });
  const doc = dom.window.document;
  /** Array de posts planos emitidos (formato: emit(postsArray)) */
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
// Test 1: scan con feed vacío → no emite nada
// ------------------------------------------------------------------
test("dom scan con feed vacío → no emite", () => {
  const html = "<html><body><div></div></body></html>";
  const { emits } = runScan(html);
  assert.equal(emits.length, 0, "no debería emitir nada con feed vacío");
});

// ------------------------------------------------------------------
// Test 2: scan con 1 post → emite 1 evento con text y author
// ------------------------------------------------------------------
test("dom scan con 1 post → emite 1 evento con text y author", () => {
  const html = buildFeedItemHTML({
    authorName: "Test User",
    authorHandle: "test.bsky.social",
    text: "Hola mundo desde Bluesky 🌐",
    rkey: "abc123def456",
  });
  const { emits } = runScan(html);
  assert.equal(emits.length, 1, "debería emitir exactamente 1 evento");
  assert.equal(emits[0].platform, "bluesky");
  assert.equal(emits[0].text, "Hola mundo desde Bluesky 🌐");
  assert.equal(emits[0].author.name, "Test User");
  assert.equal(emits[0].author.handle, "test.bsky.social");
  assert.equal(emits[0].id, "abc123def456");
  assert.ok(emits[0].url.startsWith("https://bsky.app/profile/test.bsky.social/post/"));
});

// ------------------------------------------------------------------
// Test 3: scan con 3 posts → emite 3 eventos
// ------------------------------------------------------------------
test("dom scan con 3 posts → emite 3 eventos", () => {
  const html = [
    buildFeedItemHTML({ authorName: "User One", authorHandle: "one.bsky.social", text: "Primer post", rkey: "aaa111" }),
    buildFeedItemHTML({ authorName: "User Two", authorHandle: "two.bsky.social", text: "Segundo post", rkey: "bbb222" }),
    buildFeedItemHTML({ authorName: "User Three", authorHandle: "three.bsky.social", text: "Tercer post", rkey: "ccc333" }),
  ].join("");

  const { emits } = runScan(html);
  assert.equal(emits.length, 3, "debería emitir 3 eventos");
  assert.equal(emits[0].id, "aaa111");
  assert.equal(emits[1].id, "bbb222");
  assert.equal(emits[2].id, "ccc333");
});

// ------------------------------------------------------------------
// Test 4: scan extrae text de innerText (no textContent)
// ------------------------------------------------------------------
test("dom scan extrae text de innerText", () => {
  const html = buildFeedItemHTML({
    authorName: "innerText Test",
    authorHandle: "innert.bsky.social",
    text: "Usando innerText",
    rkey: "innerTxt1",
  });

  // Simular comportamiento de React: innerText != textContent
  const dom = new JSDOM(html, { url: "https://bsky.app/" });
  const doc = dom.window.document;

  // Sobrescribir innerText para forzar la diferencia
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
// Test 5: scan extrae author handle de la URL del link
// ------------------------------------------------------------------
test("dom scan extrae author handle de la URL del link", () => {
  const html = buildFeedItemHTML({
    authorName: "Handle Test",
    authorHandle: "handle-test.user.bsky.social",
    text: "Verificando handle",
    rkey: "handleTest",
  });
  const { emits } = runScan(html);
  assert.equal(emits[0].author.handle, "handle-test.user.bsky.social");
});

// ------------------------------------------------------------------
// Test 6: scan extrae rkey de URL del post
// ------------------------------------------------------------------
test("dom scan extrae rkey de URL del post", () => {
  const html = buildFeedItemHTML({
    authorName: "Rkey Test",
    authorHandle: "rkey.bsky.social",
    text: "Verificando rkey",
    rkey: "3n2kqudghn225",
  });
  const { emits } = runScan(html);
  assert.equal(emits[0].id, "3n2kqudghn225");
  assert.ok(emits[0].url.endsWith("/post/3n2kqudghn225"));
});

// ------------------------------------------------------------------
// Test 7: scan extrae like count con formato "1.2K"
// ------------------------------------------------------------------
test("dom scan extrae like count '1.2K' → 1200", () => {
  const html = buildFeedItemHTML({
    authorName: "Like Test",
    authorHandle: "like.bsky.social",
    text: "Verificando likes",
    rkey: "likeTest",
    likeText: "1.2K",
  });
  const { emits } = runScan(html);
  assert.equal(emits[0].metrics.likes, 1200);
});

// ------------------------------------------------------------------
// Test 8: scan extrae reply count con texto "1 respuesta"
// ------------------------------------------------------------------
test("dom scan extrae reply count '1 respuesta' → 1", () => {
  const html = buildFeedItemHTML({
    authorName: "Reply Test",
    authorHandle: "reply.bsky.social",
    text: "Verificando replies",
    rkey: "replyTest",
    likeText: "5",
    replyLabel: "1 respuesta",
  });
  const { emits } = runScan(html);
  assert.equal(emits[0].metrics.replies, 1);
});

// ------------------------------------------------------------------
// Test 9: scan con post sin datos → emite con valores null
// ------------------------------------------------------------------
test("dom scan con post sin author name → no emite", () => {
  const html = [
    '<div data-testid="feedItem-by-user1"><div data-testid="postText">Post con texto</div></div>',
  ].join("");
  const { emits } = runScan(html);
  // Sin authorName y con texto → debe emitir con text
  assert.equal(emits.length, 1);
  assert.equal(emits[0].text, "Post con texto");
  assert.equal(emits[0].author.name, null);
  assert.equal(emits[0].author.handle, null);
});

// ------------------------------------------------------------------
// Test 10: scan no lanza con doc null/undefined
// ------------------------------------------------------------------
test("dom scan no lanza con doc null", () => {
  const scanner = getDomScanner();
  assert.doesNotThrow(function () {
    scanner.scan(null, function () {});
  });
});

test("dom scan no lanza con doc undefined", () => {
  const scanner = getDomScanner();
  assert.doesNotThrow(function () {
    scanner.scan(undefined, function () {});
  });
});

// ------------------------------------------------------------------
// Test 11: scan extrae imágenes del post
// ------------------------------------------------------------------
test("dom scan extrae imágenes del post", () => {
  const html = buildFeedItemHTML({
    authorName: "Media Test",
    authorHandle: "media.bsky.social",
    text: "Post con imágenes",
    rkey: "mediaTest",
    images: [
      "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/abc123.jpg",
      "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/def456.jpg",
    ],
  });
  const { emits } = runScan(html);
  assert.equal(emits.length, 1);
  assert.equal(emits[0].images.length, 2);
  assert.equal(
    emits[0].images[0],
    "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/abc123.jpg"
  );
  assert.equal(
    emits[0].images[1],
    "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/def456.jpg"
  );
});

// ------------------------------------------------------------------
// Test 12: scan extrae repost count
// ------------------------------------------------------------------
test("dom scan extrae repost count '10' → 10", () => {
  const html = buildFeedItemHTML({
    authorName: "Repost Test",
    authorHandle: "repost.bsky.social",
    text: "Verificando reposts",
    rkey: "repostTest",
    likeText: "25",
    replyLabel: "3 respuestas",
    repostLabel: "10",
  });
  const { emits } = runScan(html);
  assert.equal(emits[0].metrics.likes, 25);
  assert.equal(emits[0].metrics.replies, 3);
  assert.equal(emits[0].metrics.reposts, 10);
});

// ------------------------------------------------------------------
// Test 13: scan no emite post sin author ni texto
// ------------------------------------------------------------------
test("dom scan omite post sin author name ni texto", () => {
  // Sin actorName div → authorName=null, sin postText → text=null
  const html = [
    '<div data-testid="feedItem-by-user1"></div>',
  ].join("");
  const { emits } = runScan(html);
  assert.equal(emits.length, 0, "no debe emitir post sin texto ni authorName");
});

// ------------------------------------------------------------------
// Helpers
// ------------------------------------------------------------------

/**
 * Construye el HTML de un item de feed de Bluesky para pruebas.
 */
function buildFeedItemHTML(opts) {
  var authorHandle = opts.authorHandle || "test.bsky.social";
  var authorName = opts.authorName || "Test User";
  var text = opts.text || "Texto del post de prueba";
  var rkey = opts.rkey || "abc123def";
  var likeText = opts.likeText || "0";
  var replyLabel = opts.replyLabel || "0 respuestas";
  var repostLabel = opts.repostLabel || "0";

  var imagesHTML = "";
  if (opts.images && opts.images.length) {
    var i;
    for (i = 0; i < opts.images.length; i++) {
      imagesHTML += '<img src="' + opts.images[i] + '" alt="Post image">';
    }
  }

  return [
    '<div data-testid="feedItem-by-' + authorHandle + '">',
    '  <div data-testid="actorName">',
    '    <a href="/profile/' + authorHandle + '">' + authorName + '</a>',
    "  </div>",
    '  <div data-testid="postText">',
    "    " + text,
    "    " + imagesHTML,
    "  </div>",
    '  <a href="/profile/' + authorHandle + '/post/' + rkey + '"></a>',
    '  <div data-testid="likeCount">' + likeText + '</div>',
    '  <div data-testid="replyBtn" aria-label="' + replyLabel + '"></div>',
    '  <div data-testid="repostBtn" aria-label="' + repostLabel + '"></div>',
    "</div>",
  ].join("\n");
}
