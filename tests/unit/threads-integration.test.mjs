/**
 * Threads — Tests de integración (T6 de SPEC-012).
 * =================================================
 * Carga fixtures reales (sintéticas), ejecuta el pipeline completo:
 * parse → extract → normalize → validate → dedupKey,
 * y verifica que cada paso funciona correctamente.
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
// Pipeline completo: parse → extract → normalize → validate
// ==================================================================

test("integration: home-feed → pipeline completo válido", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("home-feed");

  var parsed = adapter.parse(body);
  assert.equal(parsed.kind, "json");
  assert.ok(parsed.fragments.length >= 1);

  var extracted = adapter.extract(parsed);
  assert.ok(extracted.natives.length >= 3, "debe extraer ≥3 posts");

  for (var i = 0; i < extracted.natives.length; i++) {
    var native = extracted.natives[i];
    var post = adapter.normalize(native);
    assert.ok(post, "post " + i + " debe normalizarse");

    var v = validatePost(post);
    assert.equal(v.valid, true, "post " + i + " valida post@2: " + (v.errors || []).join(", "));

    assert.ok(adapter.validate(post), "post " + i + " validate debe ser true");

    var key = adapter.dedupKey(post);
    assert.ok(key, "post " + i + " debe tener dedupKey");
    assert.ok(key.indexOf("th:") === 0, "post " + i + " dedupKey debe empezar con th:");
  }
});

test("integration: user-posts → pipeline completo válido", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("user-posts");

  var parsed = adapter.parse(body);
  var extracted = adapter.extract(parsed);
  assert.equal(extracted.natives.length, 2);

  for (var i = 0; i < extracted.natives.length; i++) {
    var post = adapter.normalize(extracted.natives[i]);
    assert.ok(post);
    var v = validatePost(post);
    assert.equal(v.valid, true, "post " + i + " valida: " + (v.errors || []).join(", "));
    assert.ok(adapter.validate(post));
  }
});

test("integration: post-image → media.image presente", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-image");

  var parsed = adapter.parse(body);
  var extracted = adapter.extract(parsed);
  var post = adapter.normalize(extracted.natives[0]);

  assert.ok(post);
  assert.ok(post.media.length > 0);
  assert.equal(post.media[0].type, "image");
  assert.ok(post.media[0].url);
});

test("integration: post-video → media.video presente", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-video");

  var parsed = adapter.parse(body);
  var extracted = adapter.extract(parsed);
  var post = adapter.normalize(extracted.natives[0]);

  assert.ok(post);
  var hasVideo = post.media.some(function (m) { return m.type === "video"; });
  assert.ok(hasVideo, "debe tener al menos un video en media");
});

test("integration: post-quote → kind=quote con original", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-quote");

  var parsed = adapter.parse(body);
  var extracted = adapter.extract(parsed);
  var post = adapter.normalize(extracted.natives[0]);

  assert.ok(post);
  assert.equal(post.kind, "quote");
  assert.ok(post.original);
  assert.equal(post.original.platform, "threads");
  assert.ok(post.original.id);
  assert.ok(post.original.url);
});

test("integration: post-repost → kind=repost con original", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("post-repost");

  var parsed = adapter.parse(body);
  var extracted = adapter.extract(parsed);
  var post = adapter.normalize(extracted.natives[0]);

  assert.ok(post);
  assert.equal(post.kind, "repost");
  assert.ok(post.original);
  assert.equal(post.original.platform, "threads");
  assert.ok(post.original.id);
  assert.ok(post.original.url);
});

test("integration: dedupKey único por post en home-feed", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("home-feed");

  var parsed = adapter.parse(body);
  var extracted = adapter.extract(parsed);

  var keys = [];
  for (var i = 0; i < extracted.natives.length; i++) {
    var post = adapter.normalize(extracted.natives[i]);
    var key = adapter.dedupKey(post);
    assert.ok(keys.indexOf(key) === -1, "dedupKey duplicado: " + key);
    keys.push(key);
  }
});

test("integration: todos los campos post@2 presentes", async () => {
  var adapter = loadThreads();
  var { body } = await loadThreadsFixture("home-feed");

  var parsed = adapter.parse(body);
  var extracted = adapter.extract(parsed);
  var post = adapter.normalize(extracted.natives[0]);

  // Campos obligatorios del top level (post@2)
  var requiredKeys = [
    "schema", "platform", "id", "key", "url", "captured_at",
    "author", "metrics", "media", "source",
  ];
  var optionalKeys = [
    "kind", "text", "lang", "posted_at", "sponsored",
    "hashtags", "mentions", "reply_to", "original",
    "comments", "context", "native",
  ];
  var allowedKeys = requiredKeys.concat(optionalKeys);

  for (var key in post) {
    if (post.hasOwnProperty(key)) {
      assert.ok(
        allowedKeys.indexOf(key) !== -1,
        'campo inesperado "' + key + '" en post@2'
      );
    }
  }

  // Verificar que todos los obligatorios están presentes
  for (var i = 0; i < requiredKeys.length; i++) {
    assert.ok(
      requiredKeys[i] in post,
      'falta campo obligatorio "' + requiredKeys[i] + '" en post@2'
    );
  }
});
