/**
 * Pinterest — Tests de `normalize`, `validate` y `dedupKey` (T3/T4).
 * ==================================================================
 * Cubre el mapeo de objetos pin al registro canónico post@2.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";
import { loadPinterestFixture } from "../helpers/pinterest-fixtures.mjs";

/* ------------------------------------------------------------------ */
/*  Ayuda: carga el adaptador Pinterest                                  */
/* ------------------------------------------------------------------ */

function getAdapter() {
  var env = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/pinterest/index.js",
    ],
  });
  var adapter = env.ctx.SC.registry.get("pinterest");
  assert.ok(adapter, "adaptador pinterest debe estar registrado");
  return adapter;
}

function makeCtx(opts) {
  return {
    now: opts && opts.now ? new Date(opts.now) : new Date("2026-11-23T12:00:00Z"),
    surface: opts && opts.surface || "feed",
    via: opts && opts.via || "network",
    operation: opts && opts.operation || "HomeFeed",
    page_url: opts && opts.page_url || "https://www.pinterest.com/",
  };
}

function makeNative(pin) {
  return { platform: "pinterest", via: "network", ...pin };
}

/* ------------------------------------------------------------------ */
/*  T3: parsePinterestDate                                               */
/* ------------------------------------------------------------------ */

test("pinterest T3: parsePinterestDate → ISO-8601 UTC", () => {
  var adapter = getAdapter();
  var result = adapter.parsePinterestDate("Mon, 12 Aug 2024 10:01:00 +0000");
  assert.equal(result, "2024-08-12T10:01:00.000Z");
});

test("pinterest T3: parsePinterestDate con offset -0500 → compensa", () => {
  var adapter = getAdapter();
  var result = adapter.parsePinterestDate("Mon, 12 Aug 2024 10:01:00 -0500");
  assert.equal(result, "2024-08-12T15:01:00.000Z");
});

test("pinterest T3: parsePinterestDate con null → null", () => {
  var adapter = getAdapter();
  assert.equal(adapter.parsePinterestDate(null), null);
});

test("pinterest T3: parsePinterestDate con string vacío → null", () => {
  var adapter = getAdapter();
  assert.equal(adapter.parsePinterestDate(""), null);
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — caso base (texto + imagen)                           */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize pin → post@2 válido con schema check", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.schema, "social-crawler/post@2");
  assert.equal(post.platform, "pinterest");
  assert.equal(post.id, "123456789012345678");
  assert.equal(post.key, "pin:123456789012345678");
  assert.ok(post.url.indexOf("/pin/123456789012345678/") !== -1);
  assert.equal(post.kind, "post");
  assert.ok(post.text.indexOf("Receta") !== -1);
  assert.equal(post.lang, null);
  assert.ok(post.posted_at);
  assert.equal(post.sponsored, false);
  assert.ok(post.native);
});

test("pinterest T3: normalize → author con handle, name, url", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post.author);
  assert.equal(post.author.handle, "cocina_cubana");
  assert.equal(post.author.name, "Cocina Cubana");
  assert.ok(post.author.url.indexOf("pinimg") !== -1);
  assert.equal(post.author.id, "11111111");
  assert.equal(post.author.avatar, post.author.url);
  assert.equal(post.author.verified, false);
});

test("pinterest T3: normalize → posted_at UTC ISO-8601", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.equal(post.posted_at, "2024-08-12T10:01:00.000Z");
});

test("pinterest T3: normalize sin created_at → posted_at null", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(
    makeNative({ id: "123", created_at: null }),
    makeCtx()
  );
  assert.ok(post);
  assert.equal(post.posted_at, null);
});

test("pinterest T3: normalize sin id → null", () => {
  var adapter = getAdapter();
  assert.equal(adapter.normalize(makeNative({}), makeCtx()), null);
  assert.equal(adapter.normalize(makeNative({ id: "" }), makeCtx()), null);
});

test("pinterest T3: normalize null input → null", () => {
  var adapter = getAdapter();
  assert.equal(adapter.normalize(null, {}), null);
  assert.equal(adapter.normalize(undefined, {}), null);
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — métricas                                             */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize → metrics.likes correcto", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.equal(post.metrics.likes, 42);
  assert.equal(post.metrics.saves, 150);
  assert.equal(post.metrics.replies, null);
  assert.equal(post.metrics.reposts, null);
  assert.equal(post.metrics.quotes, null);
  assert.equal(post.metrics.views, null);
  assert.equal(post.metrics.shares, null);
});

test("pinterest T3: normalize → metrics sin likes ni saves → null", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({
    id: "999",
    reaction_counts: {},
    aggregated_pin_data: {},
  }), makeCtx());
  assert.ok(post);
  assert.equal(post.metrics.likes, null);
  assert.equal(post.metrics.saves, null);
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — media: imagen                                        */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize pin con imagen → media[0].type=image", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post.media.length > 0);
  assert.equal(post.media[0].type, "image");
  assert.ok(post.media[0].url.indexOf("pinimg") !== -1);
  assert.equal(post.media[0].width, 736);
  assert.equal(post.media[0].height, 1104);
});

test("pinterest T3: normalize sin images → media: []", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({ id: "999", images: {} }), makeCtx());
  assert.ok(post);
  assert.equal(post.media.length, 0);
});

/* ------------------------------------------------------------------ */
/*  T4: normalize — video                                                */
/* ------------------------------------------------------------------ */

test("pinterest T4: normalize pin con video → media[0].image + media[1].video", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("pin-video");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(post.media.length >= 2);
  // Imagen thumbnail.
  assert.equal(post.media[0].type, "image");
  // Video.
  assert.equal(post.media[1].type, "video");
  assert.ok(post.media[1].url.indexOf(".mp4") !== -1);
  assert.equal(post.media[1].width, 1280);
  assert.equal(post.media[1].height, 720);
  assert.equal(post.media[1].duration_ms, 180000);
});

test("pinterest T4: normalize pin sin video_list → no añade video", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({
    id: "999",
    images: { orig: { url: "http://img.jpg", width: 100, height: 100 } },
    videos: { video_list: [] },
  }), makeCtx());
  assert.ok(post);
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "image");
});

/* ------------------------------------------------------------------ */
/*  T4: normalize — promoted / sponsored                                 */
/* ------------------------------------------------------------------ */

test("pinterest T4: normalize pin promoted → sponsored: true", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("pin-promoted");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.sponsored, true);
});

test("pinterest T4: normalize pin no-promoted → sponsored: false", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.sponsored, false);
});

/* ------------------------------------------------------------------ */
/*  T4: normalize — hashtags                                             */
/* ------------------------------------------------------------------ */

test("pinterest T4: normalize con hashtags en text → hashtags array", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  // El tercer pin tiene #Música #Afrocubana.
  var native = makeNative(natives[2]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(Array.isArray(post.hashtags));
  assert.ok(post.hashtags.length > 0);
  assert.equal(post.hashtags[0].tag, "Musica");
  assert.ok(post.hashtags.some(function (h) { return h.tag === "Afrocubana"; }));
});

test("pinterest T4: normalize sin hashtags → hashtags: []", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({
    id: "999",
    title: "Sin hashtags",
    description: "Nada que ver",
  }), makeCtx());
  assert.ok(post);
  assert.deepEqual(plain(post.hashtags), []);
});

test("pinterest T4: extractHashtags expuesta extrae correctamente", () => {
  var adapter = getAdapter();
  var result = adapter.extractHashtags("#a #b_c #123");
  assert.equal(result.length, 3);
  assert.equal(result[0].tag, "a");
  assert.equal(result[1].tag, "b_c");
  assert.equal(result[2].tag, "123");
});

/* ------------------------------------------------------------------ */
/*  T4: normalize — menciones                                            */
/* ------------------------------------------------------------------ */

test("pinterest T4: normalize con menciones en text → mentions array", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  // El tercer pin tiene @music_lovers.
  var native = makeNative(natives[2]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(Array.isArray(post.mentions));
  assert.ok(post.mentions.length > 0);
  assert.equal(post.mentions[0].handle, "music_lovers");
  assert.equal(post.mentions[0].name, null);
  assert.equal(post.mentions[0].id, null);
  assert.ok(post.mentions[0].url.indexOf("/music_lovers/") !== -1);
});

test("pinterest T4: normalize sin menciones → mentions: []", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({
    id: "999",
    title: "Sin menciones",
  }), makeCtx());
  assert.ok(post);
  assert.deepEqual(plain(post.mentions), []);
});

test("pinterest T4: extractMentions expuesta extrae correctamente", () => {
  var adapter = getAdapter();
  var result = adapter.extractMentions("Hola @user1 y @user.2");
  assert.equal(result.length, 2);
  assert.equal(result[0].handle, "user1");
  assert.equal(result[1].handle, "user.2");
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — context (board)                                      */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize con board → context.board.name y url", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post.context);
  assert.ok(post.context.board);
  assert.equal(post.context.board.name, "Recetas dulces");
  assert.ok(post.context.board.url);
});

test("pinterest T3: normalize sin board → context: null", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({
    id: "999",
    board: null,
  }), makeCtx());
  assert.ok(post);
  assert.equal(post.context, null);
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — reply_to / original / comments                       */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize → reply_to: null", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.equal(post.reply_to, null);
  assert.equal(post.original, null);
  assert.deepEqual(plain(post.comments), []);
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — source                                               */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize → source usa valores de ctx", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var ctx = makeCtx({
    surface: "board",
    via: "dom",
    operation: "BoardPins",
    page_url: "https://www.pinterest.com/board/123/",
  });
  var post = adapter.normalize(native, ctx);

  assert.ok(post);
  assert.equal(post.source.surface, "board");
  assert.equal(post.source.via, "dom");
  assert.equal(post.source.operation, "BoardPins");
  assert.equal(post.source.page_url, "https://www.pinterest.com/board/123/");
});

test("pinterest T3: normalize → source con defaults cuando ctx vacío", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, {});

  assert.ok(post);
  assert.equal(post.source.surface, "feed");
  assert.equal(post.source.via, "network");
  assert.equal(post.source.operation, null);
  assert.equal(post.source.page_url, "https://www.pinterest.com/");
});

/* ------------------------------------------------------------------ */
/*  T3: validate                                                         */
/* ------------------------------------------------------------------ */

test("pinterest T3: validate acepta post válido", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(adapter.validate(post), true);
});

test("pinterest T3: validate rechaza null", () => {
  var adapter = getAdapter();
  assert.equal(adapter.validate(null), false);
  assert.equal(adapter.validate({}), false);
  assert.equal(adapter.validate({ id: "" }), false);
  assert.equal(adapter.validate({ url: "" }), false);
});

test("pinterest T3: validate acepta post solo con id y url", () => {
  var adapter = getAdapter();
  assert.equal(adapter.validate({ id: "123", url: "https://www.pinterest.com/pin/123/" }), true);
});

/* ------------------------------------------------------------------ */
/*  T3: dedupKey                                                         */
/* ------------------------------------------------------------------ */

test("pinterest T3: dedupKey → 'pin:<id>'", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(adapter.dedupKey(post), "pin:123456789012345678");
});

test("pinterest T3: dedupKey con id vacío → 'pin:'", () => {
  var adapter = getAdapter();
  assert.equal(adapter.dedupKey({}), "pin:");
  assert.equal(adapter.dedupKey({ id: "" }), "pin:");
});

test("pinterest T3: dedupKey consistente para el mismo post", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.equal(adapter.dedupKey(post), adapter.dedupKey(post));
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — text construcción                                     */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize text = title + description", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(post.text.indexOf("Receta") !== -1);
  assert.ok(post.text.indexOf("pasteles") !== -1);
  assert.ok(post.text.indexOf("chocolate") !== -1);
});

test("pinterest T3: normalize text solo con title", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({
    id: "999",
    title: "Solo título",
    description: "",
  }), makeCtx());
  assert.ok(post);
  assert.equal(post.text, "Solo título");
});

test("pinterest T3: normalize text sin title ni description → null", () => {
  var adapter = getAdapter();
  var post = adapter.normalize(makeNative({
    id: "999",
    title: "",
    description: null,
  }), makeCtx());
  assert.ok(post);
  assert.equal(post.text, null);
});

/* ------------------------------------------------------------------ */
/*  T3: normalize — captured_at                                          */
/* ------------------------------------------------------------------ */

test("pinterest T3: normalize → captured_at en UTC", async () => {
  var adapter = getAdapter();
  var fixture = await loadPinterestFixture("home-feed");
  var parsed = adapter.parse(fixture.body);
  var natives = adapter.extract(parsed).natives;
  var native = makeNative(natives[0]);
  var ctx = makeCtx({ now: new Date("2026-11-23T00:00:00Z") });
  var post = adapter.normalize(native, ctx);

  assert.ok(post);
  assert.equal(post.captured_at, "2026-11-23T00:00:00.000Z");
});
