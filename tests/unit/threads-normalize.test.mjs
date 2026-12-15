/**
 * Threads — Tests de normalize, validate, dedupKey (T3/T4 de SPEC-012).
 * ======================================================================
 * Verifica que normalize(native, ctx) mapea nativos de Threads
 * al registro canónico post@2, incluyendo reposts, quotes,
 * mentions y hashtags.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { validatePost } from "../helpers/fixture-helpers.mjs";
import { loadThreadsFixture } from "../helpers/threads-fixtures.mjs";

function loadThreads() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/threads/index.js",
    ],
  });
  return ctx.SC.registry.get("threads");
}

// ==================================================================
// Post base para tests
// ==================================================================

var BASE_POST = {
  pk: "1234567890123456789",
  code: "AaBbCcDdEeF",
  user: {
    pk: "1000000001",
    username: "normal_user",
    full_name: "Normal User",
    profile_pic_url: "https://example.com/avatar.jpg",
    is_verified: false,
  },
  caption: {
    text: "Hola mundo desde Threads",
  },
  taken_at: 1700000000,
  like_count: 42,
  text_post_app_info: {
    content: "Hola mundo desde Threads",
    direct_reply_count: 3,
    repost_count: 1,
    quote_count: 0,
  },
  image_versions2: null,
  video_versions: null,
  share_info: null,
};

// ==================================================================
// 1. normalize básico
// ==================================================================

test("normalize: post texto simple → post@2 válido", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, { now: new Date("2026-11-15T10:00:00Z") });
  assert.ok(post);

  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + (v.errors || []).join(", "));

  assert.equal(post.schema, "social-crawler/post@2");
  assert.equal(post.platform, "threads");
  assert.equal(post.id, "1234567890123456789");
  assert.equal(post.key, "th:1234567890123456789");
  assert.ok(post.url.indexOf("threads.com") !== -1);
  assert.ok(post.url.indexOf("/post/AaBbCcDdEeF") !== -1);
  assert.equal(post.kind, "post");
  assert.equal(post.text, "Hola mundo desde Threads");
  assert.equal(post.captured_at, "2026-11-15T10:00:00.000Z");
});

// ==================================================================
// 2. normalize — author
// ==================================================================

test("normalize: author con handle, name, id, url", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post);
  assert.equal(post.author.handle, "normal_user");
  assert.equal(post.author.name, "Normal User");
  assert.equal(post.author.id, "1000000001");
  // Evidencia real: author.url es el perfil; la foto va en author.avatar.
  assert.equal(post.author.url, "https://www.threads.com/@normal_user");
  assert.equal(post.author.avatar, "https://example.com/avatar.jpg");
});

test("normalize: author sin user → campos null", () => {
  var adapter = loadThreads();
  var noUser = { ...BASE_POST, user: {} };
  var post = adapter.normalize(noUser, {});
  assert.ok(post);
  assert.equal(post.author.handle, null);
  assert.equal(post.author.name, null);
  assert.equal(post.author.id, "");
});

// ==================================================================
// 3. normalize — posted_at (epoch segundos → UTC)
// ==================================================================

test("normalize: taken_at epoch segundos → ISO-8601 UTC", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post);
  // taken_at = 1700000000 → 2023-11-14T22:13:20.000Z
  assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+Z$/.test(post.posted_at),
    'posted_at "' + post.posted_at + '" no es UTC ISO-8601');
});

test("normalize: taken_at como string numérico → funciona", () => {
  var adapter = loadThreads();
  var stringEpoch = { ...BASE_POST, taken_at: "1700000000" };
  var post = adapter.normalize(stringEpoch, {});
  assert.ok(post);
  assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(post.posted_at));
});

test("normalize: taken_at null → posted_at null", () => {
  var adapter = loadThreads();
  var noDate = { ...BASE_POST, taken_at: null };
  var post = adapter.normalize(noDate, {});
  assert.equal(post.posted_at, null);
});

test("normalize: taken_at indefinido → posted_at null", () => {
  var adapter = loadThreads();
  var noDate = { ...BASE_POST };
  delete noDate.taken_at;
  var post = adapter.normalize(noDate, {});
  assert.equal(post.posted_at, null);
});

// ==================================================================
// 4. normalize — metrics
// ==================================================================

test("normalize: metrics con likes, replies, reposts, quotes", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post);
  assert.equal(post.metrics.likes, 42);
  assert.equal(post.metrics.replies, 3);
  assert.equal(post.metrics.reposts, 1);
  assert.equal(post.metrics.quotes, 0);
});

test("normalize: sin text_post_app_info → metrics default 0", () => {
  var adapter = loadThreads();
  var noTpa = { ...BASE_POST, text_post_app_info: null };
  var post = adapter.normalize(noTpa, {});
  assert.ok(post);
  assert.equal(post.metrics.replies, 0);
  assert.equal(post.metrics.reposts, 0);
  assert.equal(post.metrics.quotes, 0);
});

// ==================================================================
// 5. normalize — media: imagen
// ==================================================================

test("normalize: post con imagen → media[0].type === \"image\"", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-image");
  var parsed = adapter.parse(body);
  var result = adapter.extract(parsed);
  assert.equal(result.natives.length, 1);

  var post = adapter.normalize(result.natives[0]);
  assert.ok(post);
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "image");
  assert.ok(post.media[0].url.indexOf("example.com") !== -1);
  assert.equal(post.media[0].width, 1200);
  assert.equal(post.media[0].height, 800);
});

test("normalize: sin image_versions2 → media vacío", () => {
  var adapter = loadThreads();
  var noImg = { ...BASE_POST, image_versions2: null };
  var post = adapter.normalize(noImg, {});
  assert.ok(post);
  assert.equal(post.media.length, 0);
});

// ==================================================================
// 6. normalize — media: video
// ==================================================================

test("normalize: post con video → media[0].type === \"video\"", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-video");
  var parsed = adapter.parse(body);
  var result = adapter.extract(parsed);
  assert.equal(result.natives.length, 1);

  var post = adapter.normalize(result.natives[0]);
  assert.ok(post);
  // video_versions tiene prioridad sobre image_versions2 para video
  // (en el fixture, image_versions2 tiene thumbnail, pero video_versions existe)
  // El código prioriza image si existe, luego video si image no tiene
  // Verificar que el video está en media
  var hasVideo = post.media.some(function (m) { return m.type === "video"; });
  assert.ok(hasVideo, "debe tener al menos un elemento de tipo video en media");
});

// ==================================================================
// 7. normalize — kind repost
// ==================================================================

test("normalize: post con reposted_post → kind \"repost\"", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-repost");
  var parsed = adapter.parse(body);
  var result = adapter.extract(parsed);
  assert.equal(result.natives.length, 1);

  var post = adapter.normalize(result.natives[0]);
  assert.ok(post);
  assert.equal(post.kind, "repost");
  assert.ok(post.original);
  assert.equal(post.original.platform, "threads");
  assert.ok(post.original.id);
  assert.ok(post.original.url);
});

// ==================================================================
// 8. normalize — kind quote
// ==================================================================

test("normalize: post con quoted_post → kind \"quote\"", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-quote");
  var parsed = adapter.parse(body);
  var result = adapter.extract(parsed);
  assert.equal(result.natives.length, 1);

  var post = adapter.normalize(result.natives[0]);
  assert.ok(post);
  assert.equal(post.kind, "quote");
  assert.ok(post.original);
  assert.equal(post.original.platform, "threads");
  assert.ok(post.original.id);
  assert.ok(post.original.url);
});

// ==================================================================
// 9. normalize — hashtags
// ==================================================================

test("normalize: post con #hashtags → hashtags array", () => {
  var adapter = loadThreads();
  var post = adapter.normalize({
    pk: "hashtag1",
    code: "HAsHtAg",
    user: { pk: "u1", username: "hashtag_user", full_name: "Hashtag User", profile_pic_url: null },
    caption: { text: "Check #Bluesky and #socialmedia here" },
    taken_at: 1700000000,
    like_count: 0,
    text_post_app_info: { content: "Check #Bluesky and #socialmedia here", direct_reply_count: 0, repost_count: 0, quote_count: 0 },
    image_versions2: null,
    video_versions: null,
    share_info: null,
  }, {});
  assert.ok(post);
  assert.equal(post.hashtags.length, 2);
  // post@2 exige hashtags como array de strings (no objetos {tag}).
  assert.equal(post.hashtags[0], "Bluesky");
  assert.equal(post.hashtags[1], "socialmedia");
});

test("normalize: sin hashtags → array vacío", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post);
  assert.equal(post.hashtags.length, 0);
});

// ==================================================================
// 10. normalize — mentions
// ==================================================================

test("normalize: post con @mentions → mentions array", () => {
  var adapter = loadThreads();
  var post = adapter.normalize({
    pk: "mention1",
    code: "MeNtI",
    user: { pk: "u2", username: "mention_user", full_name: "Mention User", profile_pic_url: null },
    caption: { text: "Hey @alice and @bob.01 are great" },
    taken_at: 1700000000,
    like_count: 0,
    text_post_app_info: { content: "Hey @alice and @bob.01 are great", direct_reply_count: 0, repost_count: 0, quote_count: 0 },
    image_versions2: null,
    video_versions: null,
    share_info: null,
  }, {});
  assert.ok(post);
  assert.equal(post.mentions.length, 2);
  assert.equal(post.mentions[0].handle, "alice");
  assert.equal(post.mentions[0].url, "https://www.threads.com/@alice");
  assert.equal(post.mentions[1].handle, "bob.01");
});

test("normalize: sin menciones → array vacío", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post);
  assert.equal(post.mentions.length, 0);
});

// ==================================================================
// 11. normalize — source
// ==================================================================

test("normalize: source usa valores de ctx", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {
    surface: "profile",
    via: "dom",
    operation: "UserPosts",
    page_url: "https://www.threads.net/@user",
  });
  assert.ok(post);
  assert.equal(post.source.surface, "profile");
  assert.equal(post.source.via, "dom");
  assert.equal(post.source.operation, "UserPosts");
  assert.equal(post.source.page_url, "https://www.threads.net/@user");
});

test("normalize: source usa defaults", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post);
  assert.equal(post.source.surface, "feed");
  assert.equal(post.source.via, "network");
  assert.equal(post.source.operation, null);
  assert.equal(post.source.page_url, "https://www.threads.net/");
});

// ==================================================================
// 12. normalize — native
// ==================================================================

test("normalize: post.native contiene el nativo original", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post.native);
  assert.equal(post.native.pk, BASE_POST.pk);
  assert.equal(post.native.code, BASE_POST.code);
});

// ==================================================================
// 13. normalize — null / edge cases
// ==================================================================

test("normalize: null → retorna null", () => {
  var adapter = loadThreads();
  assert.equal(adapter.normalize(null, {}), null);
});

test("normalize: sin pk → retorna null", () => {
  var adapter = loadThreads();
  assert.equal(adapter.normalize({}, {}), null);
});

test("normalize: pk vacío → retorna null", () => {
  var adapter = loadThreads();
  assert.equal(adapter.normalize({ pk: "" }, {}), null);
});

test("normalize: sin code → url null", () => {
  var adapter = loadThreads();
  var post = adapter.normalize({
    pk: "nocode1",
    code: null,
    user: { pk: "u1", username: "u1", full_name: "U1", profile_pic_url: null },
    caption: { text: "sin code" },
    taken_at: 1700000000,
    like_count: 0,
    text_post_app_info: { content: "sin code", direct_reply_count: 0, repost_count: 0, quote_count: 0 },
    image_versions2: null,
    video_versions: null,
    share_info: null,
  }, {});
  assert.ok(post);
  assert.equal(post.url, null);
});

// ==================================================================
// 14. normalize — dedupKey y validate
// ==================================================================

test("normalize: dedupKey con post validado → \"th:<id>\"", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(post);
  assert.equal(adapter.dedupKey(post), "th:1234567890123456789");
});

test("normalize: validate con post válido → true", () => {
  var adapter = loadThreads();
  var post = adapter.normalize(BASE_POST, {});
  assert.ok(adapter.validate(post));
});

test("normalize: validate con post sin id → false", () => {
  var adapter = loadThreads();
  assert.ok(!adapter.validate({ url: "x" }));
});

test("normalize: validate con post sin url → false", () => {
  var adapter = loadThreads();
  assert.ok(!adapter.validate({ id: "123" }));
});

test("normalize: validate con null → false", () => {
  var adapter = loadThreads();
  assert.ok(!adapter.validate(null));
  assert.ok(!adapter.validate(undefined));
});

// ==================================================================
// 15. normalize — integration con fixtures
// ==================================================================

test("normalize: home-feed fixtures → todos válidos", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("home-feed");
  var parsed = adapter.parse(body);
  var result = adapter.extract(parsed);

  for (var i = 0; i < result.natives.length; i++) {
    var post = adapter.normalize(result.natives[i]);
    assert.ok(post, "post " + i + " debe normalizarse");
    var v = validatePost(post);
    assert.equal(v.valid, true, "post " + i + " valida post@2: " + (v.errors || []).join(", "));
    assert.ok(adapter.validate(post), "post " + i + " validate debe ser true");
  }
});

test("normalize: user-posts fixtures → todos válidos", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("user-posts");
  var parsed = adapter.parse(body);
  var result = adapter.extract(parsed);

  for (var i = 0; i < result.natives.length; i++) {
    var post = adapter.normalize(result.natives[i]);
    assert.ok(post, "post " + i + " debe normalizarse");
    var v = validatePost(post);
    assert.equal(v.valid, true, "post " + i + " valida post@2: " + (v.errors || []).join(", "));
  }
});
