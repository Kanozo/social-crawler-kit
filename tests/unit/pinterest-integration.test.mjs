/**
 * Pinterest — Tests de integración (T6).
 * ========================================
 * Carga fixture → parse → extract → normalize → validate → dedupKey.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { loadPinterestFixture } from "../helpers/pinterest-fixtures.mjs";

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

/**
 * Pipeline completo: fixture → parse → extract → normalize → validate.
 */
function runPipeline(adapter, fixtureName, ctx) {
  var fixture = loadPinterestFixture(fixtureName);
  assert.ok(fixture);
  return fixture.then(function (f) {
    var parsed = adapter.parse(f.body);
    var extracted = adapter.extract(parsed);
    var results = [];
    for (var i = 0; i < extracted.natives.length; i++) {
      var native = makeNative(extracted.natives[i]);
      var post = adapter.normalize(native, ctx || makeCtx());
      if (post) {
        results.push({
          native: native,
          post: post,
          valid: adapter.validate(post),
          key: adapter.dedupKey(post),
        });
      }
    }
    return results;
  });
}

/* ------------------------------------------------------------------ */

test("pinterest T6: home-feed pipeline → 3 posts válidos", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "home-feed");

  assert.equal(results.length, 3);
  for (var i = 0; i < results.length; i++) {
    assert.equal(results[i].valid, true, "post " + i + " debe ser válido");
    assert.ok(results[i].key.indexOf("pin:") === 0);
    assert.equal(results[i].post.platform, "pinterest");
    assert.equal(results[i].post.schema, "social-crawler/post@2");
  }
});

test("pinterest T6: board-pins pipeline → 2 posts válidos", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "board-pins");

  assert.equal(results.length, 2);
  assert.equal(results[0].post.id, "987654321098765432");
  assert.equal(results[1].post.id, "987654321098765433");
  for (var i = 0; i < results.length; i++) {
    assert.equal(results[i].valid, true);
  }
});

test("pinterest T6: pin-image pipeline → 1 post con media.image", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "pin-image");

  assert.equal(results.length, 1);
  assert.equal(results[0].post.media.length, 1);
  assert.equal(results[0].post.media[0].type, "image");
  assert.ok(results[0].post.media[0].url);
});

test("pinterest T6: pin-video pipeline → 1 post con media.image + media.video", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "pin-video");

  assert.equal(results.length, 1);
  assert.ok(results[0].post.media.length >= 2);
  assert.equal(results[0].post.media[0].type, "image");
  assert.equal(results[0].post.media[1].type, "video");
  assert.ok(results[0].post.media[1].url.indexOf(".mp4") !== -1);
});

test("pinterest T6: pin-promoted → sponsored: true", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "pin-promoted");

  assert.equal(results.length, 1);
  assert.equal(results[0].post.sponsored, true);
});

test("pinterest T6: dedupKey único para cada post", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "home-feed");

  var keys = [];
  for (var i = 0; i < results.length; i++) {
    assert.ok(keys.indexOf(results[i].key) === -1, "key duplicada: " + results[i].key);
    keys.push(results[i].key);
  }
  assert.equal(keys.length, 3);
});

test("pinterest T6: posted_at en formato UTC ISO-8601", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "home-feed");

  for (var i = 0; i < results.length; i++) {
    assert.ok(
      results[i].post.posted_at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(results[i].post.posted_at),
      "posted_at debe ser ISO-8601 UTC: " + results[i].post.posted_at
    );
  }
});

test("pinterest T6: pipeline con ctx personalizado → source correcto", async () => {
  var adapter = getAdapter();
  var ctx = makeCtx({
    surface: "search",
    via: "network",
    operation: "KeywordSearch",
    page_url: "https://www.pinterest.com/search/?q=cocina",
  });
  var results = await runPipeline(adapter, "home-feed", ctx);

  assert.ok(results.length > 0);
  assert.equal(results[0].post.source.surface, "search");
  assert.equal(results[0].post.source.via, "network");
  assert.equal(results[0].post.source.operation, "KeywordSearch");
  assert.equal(results[0].post.source.page_url, "https://www.pinterest.com/search/?q=cocina");
});

test("pinterest T6 real: pin-video-real (video_list objeto V_HLSV4) → media video m3u8", async () => {
  var adapter = getAdapter();
  var results = await runPipeline(adapter, "pin-video-real");

  assert.equal(results.length, 1);
  var r = results[0];
  assert.equal(r.valid, true);
  assert.equal(r.post.id, "1106407833490096899");
  assert.equal(r.post.platform, "pinterest");
  assert.ok(Array.isArray(r.post.media));
  // Imagen + video real (objeto video_list con V_HLSV4).
  var img = r.post.media.find(function (m) { return m.type === "image"; });
  var vid = r.post.media.find(function (m) { return m.type === "video"; });
  assert.ok(img, "debe incluir media image");
  assert.ok(vid, "debe incluir media video");
  assert.ok(String(vid.url).indexOf(".m3u8") !== -1);
  assert.equal(vid.width, 360);
  assert.equal(vid.height, 640);
  assert.equal(vid.duration_ms, 10833);
  assert.ok(String(vid.thumbnail_url || "").indexOf("pinimg.com") !== -1);
  assert.equal(r.post.posted_at, "2026-09-03T20:17:20.000Z");
});
