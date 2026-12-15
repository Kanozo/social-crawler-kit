/**
 * Mastodon — normalize (SPEC-021 T5).
 * ====================================
 * Normalización a `post@2` contra las 6 respuestas reales y casos sintéticos
 * (HTML, CW, gifv, reply, reblog). Sin red.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";
import { loadFixture } from "../helpers/fixtures.mjs";

function loadMastodon() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/mastodon/index.js",
    ],
  });
  return ctx.SC.platforms.mastodon;
}

const CTX = {
  operation: "timelines/home",
  via: "network",
  page_url: "https://mastodon.social/",
};

async function run(adapter, name, ctx = CTX) {
  const { body } = await loadFixture("mastodon", name);
  const parsed = adapter.parse(body, ctx);
  const extracted = adapter.extract(parsed, ctx);
  const posts = extracted.natives.map((n) => adapter.normalize(n, ctx));
  return { natives: extracted.natives, posts };
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function assertBasePost(post, label) {
  assert.ok(post, `${label}: normalize devolvió null`);
  assert.equal(post.schema, "social-crawler/post@2", label);
  assert.equal(post.platform, "mastodon", label);
  assert.ok(typeof post.id === "string" && post.id !== "", `${label}: id`);
  assert.ok(post.key.startsWith("mastodon:"), `${label}: key`);
  assert.ok(post.key.length > "mastodon:".length, `${label}: key con uri`);
  assert.match(post.url, /^https?:\/\//, `${label}: url http(s)`);
  assert.match(post.captured_at, ISO_UTC, `${label}: captured_at`);
  if (post.posted_at !== null) assert.match(post.posted_at, ISO_UTC, `${label}: posted_at`);
  assert.ok(post.author && typeof post.author === "object", `${label}: author`);
  assert.ok(post.metrics && typeof post.metrics === "object", `${label}: metrics`);
  assert.ok(Array.isArray(post.media), `${label}: media`);
  assert.equal(post.source.via, "network", `${label}: source.via`);
  assert.equal(post.reply_to, null, `${label}: reply_to`);
}

/** Status sintético mínimo (forma real de Mastodon). */
function makeStatus(overrides = {}) {
  return {
    id: "1",
    created_at: "2026-12-02T10:00:00.000Z",
    in_reply_to_id: null,
    in_reply_to_account_id: null,
    sensitive: false,
    spoiler_text: "",
    visibility: "public",
    language: "es",
    uri: "https://mastodon.social/users/x/statuses/1",
    url: "https://mastodon.social/@x/1",
    replies_count: 0,
    reblogs_count: 0,
    favourites_count: 0,
    quotes_count: 0,
    edited_at: null,
    content: "<p>hola</p>",
    reblog: null,
    quote: null,
    media_attachments: [],
    mentions: [],
    tags: [],
    account: {
      id: "9",
      username: "x",
      acct: "x",
      display_name: "X",
      url: "https://mastodon.social/@x",
      avatar: "https://files.mastodon.social/a.png",
    },
    application: null,
    ...overrides,
  };
}

// ==================================================================
// Todos los fixtures producen post@2 válido
// ==================================================================

test("normalize: todos los fixtures reales producen post@2 completo", async () => {
  const adapter = loadMastodon();
  const fixtures = [
    "home-reblog",
    "tag-timeline",
    "status-detail",
    "status-context",
    "account-statuses",
    "trends-statuses",
    "search-synthetic",
  ];

  for (const name of fixtures) {
    const { natives, posts } = await run(adapter, name);
    assert.ok(natives.length > 0, `${name}: sin nativos`);
    for (const post of posts) {
      assertBasePost(post, name);
      const v = adapter.validate(post);
      assert.equal(v.valid, true, `${name}: validate → ${v.reason}`);
    }
  }
});

// ==================================================================
// Reblog (home-reblog)
// ==================================================================

test("normalize: reblog → kind repost, identidad y url de reblog, booster aparte", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "home-reblog");
  const post = posts.find((p) => p.kind === "repost");

  assert.ok(post, "debe haber un post de tipo repost");
  assert.equal(post.id, "117716338477535470");
  assert.equal(
    post.key,
    "mastodon:https://mastodon.social/ap/users/117715784187549244/statuses/117716338477535470"
  );
  assert.ok(post.key.indexOf("/activity") === -1, "la /activity del wrapper nunca es clave");
  assert.equal(post.url, "https://mastodon.social/@josclac_69/117716338477535470");
  assert.equal(post.author.handle, "josclac_69");
  assert.equal(post.author.name, "josclac_69");
  assert.equal(post.lang, "es");
  assert.equal(post.posted_at, "2026-12-02T10:52:58.042Z");

  // El wrapper solo aporta el booster.
  assert.ok(post.native.booster, "native.booster");
  assert.match(String(post.native.booster.handle), /rober/);
  assert.notEqual(post.native.booster.handle, post.author.handle);

  // Métricas del estado real.
  assert.equal(post.metrics.likes, 2);
  assert.equal(post.metrics.reposts, 1);
  assert.equal(post.metrics.replies, 0);
  assert.equal(post.metrics.quotes, 0);

  // Original = estado anidado completo.
  assert.ok(post.original);
  assert.equal(post.original.platform, "mastodon");
  assert.equal(post.original.id, "117716338477535470");
  assert.equal(post.original.url, post.url);
});

test("normalize: texto HTML del reblog → entidades y <br /> resueltos", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "home-reblog");
  const post = posts.find((p) => p.kind === "repost");

  assert.match(post.text, /Holaaa, torno per aquí/);
  assert.match(post.text, /d'infermeria/, "&#39; debe decodificarse");
  assert.ok(post.text.indexOf("\n") !== -1, "<br /> debe producir salto de línea");
  assert.ok(post.text.indexOf("<") === -1, "no deben quedar etiquetas HTML");
});

// ==================================================================
// Detalle (status-detail)
// ==================================================================

test("normalize: status-detail → id, autor, métricas, media image y native recortado", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "status-detail", {
    operation: "statuses/:id",
    via: "network",
    page_url: "https://mastodon.social/@enriquesantiago/117716163347154795",
  });
  const post = posts[0];

  assert.equal(post.id, "117716163347154795");
  assert.equal(post.key, "mastodon:https://mastodon.social/users/enriquesantiago/statuses/117716163347154795");
  assert.equal(post.url, "https://mastodon.social/@enriquesantiago/117716163347154795");
  assert.equal(post.kind, "post");
  assert.equal(post.author.handle, "enriquesantiago");
  assert.equal(post.author.name, "Enrique Santiago");
  assert.equal(post.author.id, "113911151503176551");
  assert.match(post.author.avatar, /^https:\/\//);
  assert.equal(post.author.verified, null);

  assert.equal(post.posted_at, "2026-12-02T10:08:25.759Z");
  assert.equal(post.metrics.likes, 12);
  assert.equal(post.metrics.replies, 2);
  assert.equal(post.metrics.reposts, 22);
  assert.equal(post.metrics.quotes, 0);

  assert.ok(post.media.length >= 1);
  assert.equal(post.media[0].type, "image");
  assert.match(post.media[0].url, /^https:\/\//);
  assert.ok(post.media[0].thumbnail_url);

  assert.match(post.text, /^Esto que ha hecho el Estado Mayor/);
  assert.ok(post.text.indexOf("\n") !== -1, "dos <p> → dos párrafos");

  // Campos nuevos observados, conservados en native.
  assert.equal(post.native.application.name, "Mastodon for Android");
  assert.ok("quote_approval" in post.native);
  assert.ok(Array.isArray(post.native.tagged_collections));
  assert.equal(post.native.visibility, "public");
  assert.equal(post.source.operation, "statuses/:id");
});

// ==================================================================
// Reply y menciones (tag-timeline / status-context)
// ==================================================================

test("normalize: tag-timeline → reply con mentions, reply_to null y edited_at en native", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "tag-timeline", {
    operation: "timelines/tag",
    via: "network",
    page_url: "https://mastodon.social/tags/presentacion",
  });

  const reply = posts.find((p) => p.kind === "reply");
  assert.ok(reply, "debe haber un reply");
  assert.equal(reply.reply_to, null);
  assert.ok(reply.native.in_reply_to_id, "in_reply_to_id se conserva en native");
  assert.ok(reply.mentions.length >= 1, "el reply menciona a alguien");

  for (const mention of reply.mentions) {
    assert.deepEqual(Object.keys(mention).sort(), ["handle", "id", "name", "url"]);
    assert.ok(mention.handle);
    assert.ok(mention.name);
  }

  assert.ok(
    posts.some((p) => p.native.edited_at),
    "algún estado trae edited_at"
  );
  for (const post of posts) {
    assert.ok(post.hashtags.length >= 1, "la etiqueta presentacion está en tags");
  }
});

test("normalize: status-context → los 2 descendientes son replies con mentions", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "status-context", {
    operation: "statuses/:id/context",
    via: "network",
    page_url: "https://mastodon.social/@enriquesantiago/117716163347154795",
  });

  assert.equal(posts.length, 2);
  for (const post of posts) {
    assert.equal(post.kind, "reply");
    assert.ok(post.mentions.length >= 1);
  }
});

// ==================================================================
// Tendencias: quote, gifv y carrusel (trends-statuses)
// ==================================================================

test("normalize: quote → kind quote, original desde quoted_status y sin quote-inline", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "trends-statuses", {
    operation: "trends/statuses",
    via: "network",
    page_url: "https://mastodon.social/explore",
  });

  const quote = posts.find((p) => p.kind === "quote");
  assert.ok(quote, "debe haber un quote");

  assert.ok(quote.original, "original del quote");
  assert.equal(quote.original.platform, "mastodon");
  assert.ok(quote.original.id);
  assert.ok(quote.original.author);
  assert.match(quote.original.url, /^https?:\/\//);
  assert.match(quote.original.posted_at, ISO_UTC);

  assert.ok(quote.text, "el quote tiene texto propio");
  assert.ok(quote.text.indexOf("quote-inline") === -1, "sin bloque quote-inline");
  assert.ok(quote.text.indexOf("RE:") !== 0, "sin el prefijo RE: del bloque citado");
  assert.ok(quote.text.indexOf("Para sorpresa de nadie") !== -1);
});

test("normalize: gifv → media gif con dimensiones y duración", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "trends-statuses");
  const post = posts.find((p) => p.media.some((m) => m.type === "gif"));

  assert.ok(post, "debe haber un gifv");
  const gif = post.media.find((m) => m.type === "gif");
  assert.match(gif.url, /^https?:\/\//);
  assert.ok(gif.thumbnail_url);
  assert.ok(gif.width > 0);
  assert.ok(gif.height > 0);
  assert.ok(gif.duration_ms > 0, "meta.original.duration (s) → duration_ms");
});

test("normalize: carrusel → 3 imágenes", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "trends-statuses");
  const post = posts.find((p) => p.media.length === 3);

  assert.ok(post, "debe haber un estado con 3 imágenes");
  for (const media of post.media) {
    assert.equal(media.type, "image");
    assert.match(media.url, /^https?:\/\//);
  }
});

// ==================================================================
// Cuenta y búsqueda
// ==================================================================

test("normalize: account-statuses → post simple sin media ni hashtags", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "account-statuses", {
    operation: "accounts/:id/statuses",
    via: "network",
    page_url: "https://mastodon.social/@enriquesantiago",
  });

  assert.equal(posts.length, 1);
  assert.equal(posts[0].kind, "post");
  assert.equal(posts[0].media.length, 0);
  assert.equal(posts[0].hashtags.length, 0);
});

test("normalize: búsqueda sintética → hashtags y lang", async () => {
  const adapter = loadMastodon();
  const { posts } = await run(adapter, "search-synthetic", {
    operation: "search",
    via: "network",
    page_url: "https://mastodon.social/search",
  });

  assert.equal(posts.length, 1);
  assert.deepEqual(plain(posts[0].hashtags), ["presentacion"]);
  assert.equal(posts[0].lang, "es");
  assert.equal(posts[0].media.length, 0);
});

// ==================================================================
// HTML → texto (helper)
// ==================================================================

test("htmlToText: entidades, párrafos, saltos y quote-inline", () => {
  const adapter = loadMastodon();

  assert.equal(adapter.htmlToText("<p>a &amp; b</p><p>c</p>"), "a & b\nc");
  assert.equal(adapter.htmlToText("<p>d&#39;infermeria</p>"), "d'infermeria");
  assert.equal(adapter.htmlToText("<p>l1<br />l2</p>"), "l1\nl2");
  assert.equal(
    adapter.htmlToText('<p class="quote-inline">RE: <a href="https://x">x</a></p><p>hola</p>'),
    "hola"
  );
  assert.equal(adapter.htmlToText("<p>&lt;b&gt;</p>"), "<b>");
  assert.equal(adapter.htmlToText(""), null);
  assert.equal(adapter.htmlToText(null), null);
  assert.equal(adapter.htmlToText("<p>   </p>"), null);
});

// ==================================================================
// CW y casos nulos
// ==================================================================

test("normalize: CW/sensitive se conservan en native y no contaminan el texto", () => {
  const adapter = loadMastodon();
  const status = makeStatus({
    spoiler_text: "CW: política",
    sensitive: true,
    content: "<p>contenido visible</p>",
  });
  const post = adapter.normalize(status, CTX);

  assert.equal(post.text, "contenido visible");
  assert.equal(post.native.spoiler_text, "CW: política");
  assert.equal(post.native.sensitive, true);
});

test("normalize: lang null cuando language es null", () => {
  const adapter = loadMastodon();
  const post = adapter.normalize(makeStatus({ language: null }), CTX);
  assert.equal(post.lang, null);
});

test("normalize: captured_at usa ctx.now", () => {
  const adapter = loadMastodon();
  const post = adapter.normalize(makeStatus(), {
    ...CTX,
    now: new Date("2026-12-02T12:00:00.000Z"),
  });
  assert.equal(post.captured_at, "2026-12-02T12:00:00.000Z");
});

test("normalize: sin uri, sin account o no-objeto → null (nunca lanza)", () => {
  const adapter = loadMastodon();

  assert.equal(adapter.normalize(null, CTX), null);
  assert.equal(adapter.normalize("x", CTX), null);
  assert.equal(adapter.normalize(makeStatus({ uri: "" }), CTX), null);
  assert.equal(adapter.normalize(makeStatus({ account: null }), CTX), null);
  assert.equal(adapter.normalize(makeStatus({ id: null }), CTX), null);
  // Reblog cuyo estado anidado no tiene uri.
  assert.equal(
    adapter.normalize(makeStatus({ reblog: { id: "2", account: { id: "1" } } }), CTX),
    null
  );
});
