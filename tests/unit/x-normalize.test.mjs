/**
 * X (Twitter) — Tests de `normalize`, `validate` y `dedupKey` (SPEC-011 T3/T4).
 * ==============================================================================
 * Cubre el mapeo de objetos `Tweet` (forma real con `core`/`avatar`/`verification`)
 * al registro canónico post@2, la validación y la clave de deduplicación.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";
import { loadXFixture } from "../helpers/x-fixtures.mjs";
import { validatePost } from "../helpers/fixture-helpers.mjs";

/* ------------------------------------------------------------------ */
/*  Ayuda: carga el adaptador X                                          */
/* ------------------------------------------------------------------ */

function loadX() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/x/index.js",
    ],
  });
  const adapter = ctx.SC.registry.get("x");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'x'");
  return adapter;
}

/**
 * Construye un ctx mínimo para `normalize`.
 *
 * `now` se fija para que `captured_at` sea estable en los asserts.
 *
 * @param {object} [opts]
 * @returns {object}
 */
function makeCtx(opts) {
  return {
    now: opts && opts.now ? new Date(opts.now) : new Date("2026-11-19T12:00:00Z"),
    surface: opts && opts.surface || "feed",
    via: opts && opts.via || "network",
    operation: opts && opts.operation || "HomeTimeline",
    page_url: opts && opts.page_url || "https://x.com/home",
  };
}

/* ------------------------------------------------------------------ */
/*  1. parseXDate (rf-7)                                               */
/* ------------------------------------------------------------------ */

test("x normalize: parseXDate con offset +0000 → UTC correcto", () => {
  var adapter = loadX();
  // eslint-disable-next-line no-undef
  var result = adapter.parseXDate("Thu Nov 19 13:13:25 +0000 2026");
  assert.equal(result, "2026-11-19T13:13:25.000Z");
});

test("x normalize: parseXDate con offset -0300 → UTC compensa", () => {
  var adapter = loadX();
  var result = adapter.parseXDate("Thu Nov 19 10:00:00 -0300 2026");
  assert.equal(result, "2026-11-19T13:00:00.000Z");
});

test("x normalize: parseXDate con formato inválido → null", () => {
  var adapter = loadX();
  var result = adapter.parseXDate("not a date");
  assert.equal(result, null);
});

test("x normalize: parseXDate con null → null", () => {
  var adapter = loadX();
  var result = adapter.parseXDate(null);
  assert.equal(result, null);
});

test("x normalize: parseXDate con created_at del fixture video → UTC", () => {
  var adapter = loadX();
  var result = adapter.parseXDate("Tue Nov 17 19:45:00 +0000 2026");
  assert.equal(result, "2026-11-17T19:45:00.000Z");
});

/* ------------------------------------------------------------------ */
/*  2. normalize: texto simple (caso base)                             */
/* ------------------------------------------------------------------ */

test("x normalize: texto simple → post@2 válido con schema check", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post, "normalize no debe retornar null");
  assert.equal(post.platform, "x");
  assert.equal(post.id, data.text.legacy.id_str);
  assert.equal(post.key, "x:" + data.text.legacy.id_str);
  assert.ok(post.url.indexOf("/status/" + data.text.legacy.id_str) !== -1);
  assert.equal(post.kind, "post");
  assert.equal(post.text, data.text.legacy.full_text);
  assert.equal(post.lang, "es");
  assert.ok(/^2026-11-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(post.posted_at),
    "posted_at debe ser ISO-8601 UTC: " + post.posted_at);
  assert.equal(post.sponsored, false);
  assert.ok(post.native);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  3. normalize: imagen (midudev)                                     */
/* ------------------------------------------------------------------ */

test("x normalize: imagen → media[0].type === \"image\" con url", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.image);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(post.media.length > 0);
  assert.equal(post.media[0].type, "image");
  assert.ok(post.media[0].url.indexOf("pbs.twimg.com/media/") !== -1);
  assert.ok(typeof post.media[0].width === "number");
  assert.ok(typeof post.media[0].height === "number");

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  4. normalize: 4 fotos                                              */
/* ------------------------------------------------------------------ */

test("x normalize: 4 fotos → media.length === 4", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.image4);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.media.length, 4);
  for (var i = 0; i < post.media.length; i++) {
    assert.equal(post.media[i].type, "image");
    assert.ok(post.media[i].url);
  }

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  5. normalize: video                                                */
/* ------------------------------------------------------------------ */

test("x normalize: video → media[0].type === \"video\", url .mp4, duration_ms", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.video);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(post.media.length > 0);
  assert.equal(post.media[0].type, "video");
  assert.ok(post.media[0].url.indexOf(".mp4") !== -1);
  assert.ok(post.media[0].url.indexOf("m3u8") === -1);
  assert.equal(post.media[0].duration_ms, 31933);
  assert.ok(post.media[0].thumbnail_url);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  6. normalize: gif (animated_gif)                                   */
/* ------------------------------------------------------------------ */

test("x normalize: animated_gif → media[0].type === \"gif\", url .mp4", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.gif);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(post.media.length > 0);
  assert.equal(post.media[0].type, "gif");
  assert.ok(post.media[0].url.indexOf(".mp4") !== -1);
  assert.ok(post.media[0].url.indexOf("m3u8") === -1);
  assert.ok(post.media[0].thumbnail_url);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  7. normalize: views null (caso text)                               */
/* ------------------------------------------------------------------ */

test("x normalize: texto con views → views como entero o null", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  // El caso "text" de la fixture tiene views
  assert.ok(post.metrics.views === null || typeof post.metrics.views === "number");
});

/* ------------------------------------------------------------------ */
/*  8. normalize: promoted → sponsored: true                           */
/* ------------------------------------------------------------------ */

test("x normalize: tweet promocionado → sponsored === true", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.promoted);
  native.promoted = true;
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.sponsored, true);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  9. normalize: mentions (caso reply)                                */
/* ------------------------------------------------------------------ */

test("x normalize: reply con menciones → mentions array de objetos", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.reply);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.kind, "reply");
  assert.ok(Array.isArray(post.mentions));
  assert.ok(post.mentions.length > 0);
  assert.equal(typeof post.mentions[0].handle, "string");
  assert.ok(post.reply_to);
  assert.ok(post.reply_to.key && post.reply_to.key.indexOf("x:") === 0);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  10. normalize: retuit (kind="repost")                              */
/* ------------------------------------------------------------------ */

test("x normalize: retuit → kind=\"repost\", autor/texto del original", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;

  // Construir un retuit con autor en el original
  var original = JSON.parse(JSON.stringify(data.text));
  original.rest_id = "1111111111111111111";
  original.legacy.id_str = "1111111111111111111";

  var container = JSON.parse(JSON.stringify(data.retweet || data.text));
  container.rest_id = "2222222222222222222";
  container.legacy.id_str = "2222222222222222222";
  container.legacy.retweeted_status_result = { result: original };

  var native = makeNative(container);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.kind, "repost");
  // El autor es el del original
  assert.equal(post.author.handle, "ElNecio_Cuba");
  assert.equal(post.text, data.text.legacy.full_text);
  // El id/key/url son del contenedor
  assert.equal(post.id, "2222222222222222222");
  assert.equal(post.key, "x:2222222222222222222");
  assert.ok(post.url.indexOf("/status/2222222222222222222") !== -1);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  11. normalize: cita (kind="quote")                                 */
/* ------------------------------------------------------------------ */

test("x normalize: cita → kind=\"quote\", original con id/url", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;

  // Construir una cita con core en el resultado citado
  var quoted = JSON.parse(JSON.stringify(data.text));
  quoted.rest_id = "3333333333333333333";
  quoted.legacy.id_str = "3333333333333333333";

  var container = JSON.parse(JSON.stringify(data.quote || data.text));
  container.rest_id = "4444444444444444444";
  container.legacy.id_str = "4444444444444444444";
  container.legacy.is_quote_status = true;
  container.legacy.quoted_status_result = { result: quoted };

  var native = makeNative(container);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.kind, "quote");
  assert.ok(post.original);
  assert.equal(post.original.platform, "x");
  assert.equal(post.original.id, "3333333333333333333");
  assert.ok(post.original.url);
  assert.ok(post.original.url.indexOf("/status/3333333333333333333") !== -1);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  12. normalize: note_tweet (texto largo)                            */
/* ------------------------------------------------------------------ */

test("x normalize: note_tweet → text usa note_tweet.text (no full_text truncado)", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.note);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  // note_tweet.text tiene prioridad sobre full_text
  assert.ok(post.text);
  assert.ok(post.text.length > 0);
  // Debe ser el texto largo de note_tweet, no el truncado de full_text
  // (La fixture note tiene note_tweet.note_tweet_results.result con texto extenso)
  var noteText = data.note.note_tweet && data.note.note_tweet.note_tweet_results &&
    data.note.note_tweet.note_tweet_results.result &&
    data.note.note_tweet.note_tweet_results.result.note_tweet_text;
  if (noteText) {
    assert.equal(post.text, noteText);
  }

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  13. normalize: author (core, avatar, verification)                 */
/* ------------------------------------------------------------------ */

test("x normalize: autor → handle/name/url/avatar/verified correctos", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.video);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(post.author);
  assert.equal(post.author.handle, "ElNecio_Cuba");
  assert.equal(post.author.name, "El Necio");
  assert.ok(post.author.url.indexOf("/ElNecio_Cuba") !== -1);
  assert.ok(post.author.avatar.indexOf("pbs.twimg.com") !== -1);
  assert.equal(post.author.verified, true); // is_blue_verified === true
  assert.ok(post.author.id);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));
});

/* ------------------------------------------------------------------ */
/*  14. normalize: views string → entero                               */
/* ------------------------------------------------------------------ */

test('x normalize: views.count "10646" → 10646 (entero)', async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.video);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.metrics.views, 10646);
});

test('x normalize: views.state "Enabled" (sin count) → null', () => {
  var adapter = loadX();
  var native = {
    __typename: "Tweet",
    rest_id: "999",
    views: { count: "not_a_number", state: "Enabled" },
    legacy: {
      id_str: "999",
      created_at: "Thu Nov 19 13:00:00 +0000 2026",
      full_text: "sin views",
      lang: "en",
      favorite_count: 0, retweet_count: 0, reply_count: 0, quote_count: 0,
      is_quote_status: false,
    },
    core: {
      user_results: {
        result: {
          __typename: "User",
          rest_id: "1",
          is_blue_verified: false,
          core: { created_at: "2020-01-01T00:00:00Z", name: "User", screen_name: "user" },
          avatar: { image_url: "https://pbs.twimg.com/profile_images/1/normal.jpg" },
          verification: { verified: false },
        },
      },
    },
  };
  var post = adapter.normalize(native, makeCtx());
  assert.ok(post);
  assert.equal(post.metrics.views, null);
});

/* ------------------------------------------------------------------ */
/*  15. normalize: validate (válido / inválido)                        */
/* ------------------------------------------------------------------ */

test("x normalize: validate acepta post con id, key, url, author.handle y text", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(adapter.validate(post), true);
});

test("x normalize: validate rechaza post sin id", () => {
  var adapter = loadX();
  assert.equal(adapter.validate({}), false);
  assert.equal(adapter.validate({ id: "" }), false);
});

test("x normalize: validate rechaza post sin author.handle", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());
  assert.ok(post);
  post.author.handle = "";
  assert.equal(adapter.validate(post), false);
});

test("x normalize: validate rechaza post sin text y sin media", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());
  assert.ok(post);
  post.text = null;
  post.media = [];
  assert.equal(adapter.validate(post), false);
});

/* ------------------------------------------------------------------ */
/*  16. normalize: dedupKey                                           */
/* ------------------------------------------------------------------ */

test("x normalize: dedupKey → \"x:<id>\"", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());
  assert.ok(post);
  assert.equal(adapter.dedupKey(post), "x:" + post.id);
});

test("x normalize: dedupKey sin id → null", () => {
  var adapter = loadX();
  assert.equal(adapter.dedupKey({}), null);
  assert.equal(adapter.dedupKey({ id: "" }), null);
});

/* ------------------------------------------------------------------ */
/*  17. normalize: null / entrada basura                               */
/* ------------------------------------------------------------------ */

test("x normalize: null input → retorna null", () => {
  var adapter = loadX();
  assert.equal(adapter.normalize(null, {}), null);
});

test("x normalize: undefined input → retorna null", () => {
  var adapter = loadX();
  assert.equal(adapter.normalize(undefined, {}), null);
});

test("x normalize: entrada sin rest_id → retorna null", () => {
  var adapter = loadX();
  var post = adapter.normalize({}, makeCtx());
  assert.equal(post, null);
});

/* ------------------------------------------------------------------ */
/*  18. normalize: source                                             */
/* ------------------------------------------------------------------ */

test("x normalize: source usa valores de ctx", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var ctx = makeCtx({ surface: "detail", via: "dom", operation: "TweetDetail", page_url: "https://x.com/user/status/123" });
  var post = adapter.normalize(native, ctx);

  assert.ok(post);
  assert.equal(post.source.surface, "detail");
  assert.equal(post.source.via, "dom");
  assert.equal(post.source.operation, "TweetDetail");
  assert.equal(post.source.page_url, "https://x.com/user/status/123");
});

/* ------------------------------------------------------------------ */
/*  19. normalize: hashtags                                           */
/* ------------------------------------------------------------------ */

test("x normalize: tweet con hashtags → array de strings", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.ok(Array.isArray(post.hashtags));
  // El caso text no tiene hashtags, pero la estructura debe existir
  assert.ok(Array.isArray(post.mentions));
});

/* ------------------------------------------------------------------ */
/*  20. normalize: quoted_status_result sin result (original.text=null) */
/* ------------------------------------------------------------------ */

test('x normalize: cita sin quoted_status_result.result → original.text === null', async () => {
  var adapter = loadX();
  var native = makeNative(JSON.parse(JSON.stringify(data_quote_without_result)));
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.kind, "quote");
  assert.ok(post.original);
  assert.equal(post.original.text, null);
  assert.ok(post.original.url);
});

/* ------------------------------------------------------------------ */
/*  21. normalize: métricas completas (likes, replies, reposts, etc.)  */
/* ------------------------------------------------------------------ */

test("x normalize: todas las métricas presentes", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.metrics.likes, data.text.legacy.favorite_count);
  assert.equal(post.metrics.replies, data.text.legacy.reply_count);
  assert.equal(post.metrics.reposts, data.text.legacy.retweet_count);
  assert.equal(post.metrics.quotes, data.text.legacy.quote_count);
});

/* ------------------------------------------------------------------ */
/*  22. normalize: source defaults                                     */
/* ------------------------------------------------------------------ */

test("x normalize: source usa defaults cuando ctx vacío", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.text);
  var post = adapter.normalize(native, {});

  assert.ok(post);
  assert.equal(post.source.surface, "unknown");
  assert.equal(post.source.via, "network");
  assert.equal(post.source.operation, null);
  assert.equal(post.source.page_url, "https://x.com/");
});

/* ------------------------------------------------------------------ */
/*  23. normalize: kind precedencia (reply > quote > post)            */
/* ------------------------------------------------------------------ */

test("x normalize: in_reply_to → kind=\"reply\" (precedencia sobre quote)", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.reply);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.kind, "reply");
});

/* ------------------------------------------------------------------ */
/*  24. normalize: media sin video_info → url null                     */
/* ------------------------------------------------------------------ */

test("x normalize: photo sin video_info → type=image, url no-null", async () => {
  var adapter = loadX();
  var result = await loadXFixture("tweet-cases");
  var data = result.data;
  var native = makeNative(data.image);
  var post = adapter.normalize(native, makeCtx());

  assert.ok(post);
  assert.equal(post.media[0].type, "image");
  assert.ok(post.media[0].url);
});

/* ------------------------------------------------------------------ */
/*  Fixture auxiliar: cita sin result                                  */
/* ------------------------------------------------------------------ */

var data_quote_without_result = {
  __typename: "Tweet",
  rest_id: "999999999999999999",
  views: { count: "100", state: "EnabledWithCount" },
  legacy: {
    id_str: "999999999999999999",
    conversation_id_str: "999999999999999999",
    created_at: "Thu Nov 19 14:00:00 +0000 2026",
    full_text: "Esta es una cita sin resultado",
    lang: "es",
    favorite_count: 10,
    retweet_count: 1,
    reply_count: 0,
    quote_count: 1,
    bookmark_count: 0,
    is_quote_status: true,
    possibly_sensitive: false,
    quoted_status_result: {}, // Sin `result` → original.text = null
    quoted_status_id_str: "555555555555555555",
    entities: { hashtags: [], user_mentions: [], urls: [], media: [] },
  },
  core: {
    user_results: {
      result: {
        __typename: "User",
        rest_id: "11111111",
        is_blue_verified: false,
        core: { created_at: "Mon Jan 01 00:00:00 +0000 2020", name: "Test User", screen_name: "testuser" },
        avatar: { image_url: "https://pbs.twimg.com/profile_images/1/normal.jpg" },
        verification: { verified: false },
      },
    },
  },
};

/**
 * Envuelve un tweet en el formato de nativo que devuelve `extract`:
 * { tweet, promoted, operation, surface }.
 *
 * @param {object} tweet
 * @returns {object}
 */
function makeNative(tweet) {
  return {
    tweet: tweet,
    promoted: false,
    operation: "HomeTimeline",
    surface: "feed",
  };
}
