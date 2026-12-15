/**
 * X (Twitter) — Tests del escáner DOM (SPEC-011 T5).
 * ==================================================
 * Verifica `dom.scan` sobre HTML de tweets con jsdom: texto, autor, permalink,
 * fecha (datetime ISO) y contadores por `aria-label` en español.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { JSDOM } from "jsdom";

function getScanner() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/x/index.js",
    ],
  });
  const adapter = ctx.SC.registry.get("x");
  assert.ok(adapter, "el adaptador x debe estar registrado");
  assert.ok(adapter.dom, "adapter.dom debe existir (T5)");
  return adapter.dom;
}

/**
 * Ejecuta el scan y devuelve el payload de cada llamada a emit.
 * El scanner emite UNA vez con el array de posts.
 */
function runScan(html, url = "https://x.com/home") {
  const dom = new JSDOM(html, { url });
  const emits = [];
  const scanner = getScanner();
  scanner.scan(dom.window.document, function (posts) {
    emits.push(JSON.parse(JSON.stringify(posts)));
  });
  return emits;
}

/** Posts emitidos (array del primer emit). */
function postsOf(html) {
  const emits = runScan(html);
  assert.equal(emits.length, 1, "el scanner emite exactamente una vez");
  return emits[0];
}

test("x dom: feed vacío → no emite", () => {
  const emits = runScan("<html><body><div></div></body></html>");
  assert.equal(emits.length, 0);
});

test("x dom: 1 tweet → emite 1 post con text y author", () => {
  const posts = postsOf(buildTweetHTML({}));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].platform, "x");
  assert.equal(posts[0].via, "dom");
  assert.equal(posts[0].text, "Texto de prueba");
  assert.equal(posts[0].author.name, "El Necio");
  assert.equal(posts[0].author.handle, "ElNecio_Cuba");
});

test("x dom: permalink → id y url", () => {
  const posts = postsOf(buildTweetHTML({ id: "2122778046231105990" }));
  assert.equal(posts[0].id, "2122778046231105990");
  assert.equal(posts[0].url, "https://x.com/ElNecio_Cuba/status/2122778046231105990");
});

test("x dom: datetime ISO → posted_at", () => {
  const posts = postsOf(buildTweetHTML({ datetime: "2026-11-19T14:23:49.000Z" }));
  assert.equal(posts[0].posted_at, "2026-11-19T14:23:49.000Z");
});

test("x dom: contadores por aria-label en español", () => {
  const posts = postsOf(buildTweetHTML({
    likeLabel: "104 Me gusta. Me gusta",
    replyLabel: "44 Respuestas. Respuesta",
    repostLabel: "129 reposts. Repostear",
  }));
  assert.equal(posts[0].metrics.likes, 104);
  assert.equal(posts[0].metrics.replies, 44);
  assert.equal(posts[0].metrics.reposts, 129);
});

test("x dom: contador con separador de millar '1.234' → 1234", () => {
  const posts = postsOf(buildTweetHTML({ likeLabel: "1.234 Me gusta" }));
  assert.equal(posts[0].metrics.likes, 1234);
});

test("x dom: contador con escala '1,2 mil' → 1200", () => {
  const posts = postsOf(buildTweetHTML({ likeLabel: "1,2 mil Me gusta" }));
  assert.equal(posts[0].metrics.likes, 1200);
});

test("x dom: 4 fotos → media con 4 imágenes", () => {
  const imgs = "";
  const mediaHTML =
    '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/a.jpg"></div>' +
    '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/b.jpg"></div>' +
    '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/c.jpg"></div>' +
    '<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/d.jpg"></div>';
  const posts = postsOf(buildTweetHTML({ mediaHTML: mediaHTML }));
  assert.equal(posts[0].media.length, 4);
  assert.equal(posts[0].media[0].type, "image");
  assert.ok(posts[0].media[0].url.indexOf("pbs.twimg.com") !== -1);
});

test("x dom: vídeo → media type video con url null", () => {
  const mediaHTML = '<div data-testid="videoComponent"></div>';
  const posts = postsOf(buildTweetHTML({ mediaHTML: mediaHTML }));
  assert.equal(posts[0].media.length, 1);
  assert.equal(posts[0].media[0].type, "video");
  assert.equal(posts[0].media[0].url, null);
});

test("x dom: socialContext (retuit) se captura", () => {
  const posts = postsOf(buildTweetHTML({ socialContext: "SyR reposteó" }));
  assert.equal(posts[0].socialContext, "SyR reposteó");
});

test("x dom: 3 tweets → emite 3 posts", () => {
  const html = [
    buildTweetHTML({ id: "111", authorHandle: "uno" }),
    buildTweetHTML({ id: "222", authorHandle: "dos" }),
    buildTweetHTML({ id: "333", authorHandle: "tres" }),
  ].join("\n");
  const posts = postsOf(html);
  assert.equal(posts.length, 3);
  assert.equal(posts[0].id, "111");
  assert.equal(posts[1].id, "222");
  assert.equal(posts[2].id, "333");
});

test("x dom: usa innerText cuando está disponible", () => {
  const html = buildTweetHTML({ text: "textContent base" });
  const dom = new JSDOM(html, { url: "https://x.com/home" });
  const doc = dom.window.document;
  const textEl = doc.querySelector('[data-testid="tweetText"]');
  Object.defineProperty(textEl, "innerText", {
    value: "Texto desde innerText",
    writable: true,
    configurable: true,
  });
  const emits = [];
  getScanner().scan(doc, function (posts) { emits.push(posts); });
  assert.equal(emits[0][0].text, "Texto desde innerText");
});

test("x dom: no lanza con doc null", () => {
  const scanner = getScanner();
  assert.doesNotThrow(function () { scanner.scan(null, function () {}); });
});

test("x dom: duplicate id se colapsa", () => {
  const html = buildTweetHTML({ id: "999" }) + "\n" + buildTweetHTML({ id: "999" });
  const posts = postsOf(html);
  assert.equal(posts.length, 1);
});

/**
 * Construye el HTML de un `article[data-testid="tweet"]`.
 */
function buildTweetHTML(opts) {
  var o = opts || {};
  var name = o.authorName || "El Necio";
  var handle = o.authorHandle || "ElNecio_Cuba";
  var text = o.text != null ? o.text : "Texto de prueba";
  var id = o.id || "2122778046231105990";
  var datetime = o.datetime || "2026-11-19T14:23:49.000Z";
  var likeLabel = o.likeLabel || "104 Me gusta. Me gusta";
  var replyLabel = o.replyLabel || "44 Respuestas. Respuesta";
  var repostLabel = o.repostLabel || "129 reposts. Repostear";
  var mediaHTML = o.mediaHTML || "";
  var socialContext = o.socialContext
    ? '<div data-testid="socialContext">' + o.socialContext + "</div>"
    : "";

  return [
    '<article data-testid="tweet">',
    socialContext,
    '<div data-testid="User-Name">' + name + "\n@" + handle + "\n·\n3h",
    '<a href="/' + handle + '">@' + handle + "</a>",
    "</div>",
    '<div data-testid="tweetText">' + text + "</div>",
    mediaHTML,
    '<a href="/' + handle + '/status/' + id + '"><time datetime="' + datetime + '"></time></a>',
    '<button data-testid="reply" aria-label="' + replyLabel + '"></button>',
    '<button data-testid="retweet" aria-label="' + repostLabel + '"></button>',
    '<button data-testid="like" aria-label="' + likeLabel + '"></button>',
    "</article>",
  ].join("\n");
}
