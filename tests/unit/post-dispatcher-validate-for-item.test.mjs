/**
 * PostDispatcher — Tests del gate de entrega por adaptador (SPEC-015).
 * ================================================================
 * Verifica que el gate de entrega usa adapter.validate para
 * plataformas no-Meta y mantiene validatePost para FB/IG.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";

function loadDispatcher() {
  const { api, ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/config.js",
      "lib/post-dispatcher.js",
      "lib/core/pipeline.js",
      "lib/sinks/sinks.js",
      "lib/stats.js",
      "lib/platforms/facebook/graphql-parser.js",
      "lib/platforms/facebook/post-extractor.js",
      "lib/platforms/facebook/reels-parser.js",
      "lib/platforms/instagram/ig-post-extractor.js",
      "lib/platforms/instagram/index.js",
      "lib/platforms/facebook/url-classifier.js",
      "lib/platforms/facebook/index.js",
      "lib/platforms/bluesky/index.js",
      "lib/platforms/x/index.js",
    ],
  });
  return { ctx, PostDispatcher: api.PostDispatcher };
}

test("validateForItem: item.canonical de X pasa el gate (antes caia en 'dominio no permitido')", async () => {
  const { PostDispatcher, ctx } = loadDispatcher();

  let dispatched = null;
  ctx.SC.sinks = {
    dispatch: function (item) {
      dispatched = item;
      return { results: {}, anyOk: true };
    },
  };

  const canonicalX = {
    id: "2122778046231105990",
    key: "x:2122778046231105990",
    url: "https://x.com/ElNecio_Cuba/status/2122778046231105990",
    author: { name: "El Necio", handle: "ElNecio_Cuba", url: "https://x.com/ElNecio_Cuba" },
    text: "Hola mundo",
    kind: "post",
    posted_at: "2026-11-19T14:23:49.000Z",
    source: { via: "network" },
    native: { tweet: { id: "2122778046231105990" } },
  };

  const nativeX = { tweet: canonicalX.native.tweet, promoted: false, operation: "HomeTimeline", surface: {} };

  PostDispatcher.enqueue(nativeX, canonicalX.url, canonicalX, { platform: "x" });
  while (PostDispatcher._queue.length > 0) {
    await PostDispatcher._processItem(PostDispatcher._queue.shift());
  }

  assert.ok(dispatched, "SC.sinks.dispatch debio ser llamado para X");
  assert.equal(dispatched.platform, "x");
  assert.equal(dispatched.post.id, canonicalX.id);
});

test("validateForItem: item.canonical de Bluesky pasa el gate", async () => {
  const { PostDispatcher, ctx } = loadDispatcher();

  let dispatched = null;
  ctx.SC.sinks = {
    dispatch: function (item) {
      dispatched = item;
      return { results: {}, anyOk: true };
    },
  };

  const canonicalBSKY = {
    id: "abc123def456",
    key: "bluesky:abc123def456",
    url: "https://bsky.app/profile/user.bsky.social/post/abc123def456",
    author: { handle: "user.bsky.social", name: "Usuario", url: "https://bsky.app/profile/user.bsky.social" },
    text: "Post de prueba Bluesky",
    kind: "post",
    posted_at: "2026-11-20T10:00:00.000Z",
    source: { via: "network" },
    native: {
      id: "abc123def456",
      uri: "at://did:plc:xxx/app.bsky.feed.post/abc123def456",
      record: { text: "Post de prueba Bluesky", langs: ["es"], createdAt: "2026-11-20T10:00:00.000Z" },
      likeCount: 0, replyCount: 0, repostCount: 0, quoteCount: 0, bookmarkCount: 0,
      author: { did: "did:plc:xxx", handle: "user.bsky.social", displayName: "Usuario", avatar: "", verification: { verifications: [] } },
    },
  };

  const nativeBSKY = {
    id: "abc123def456",
    uri: "at://did:plc:xxx/app.bsky.feed.post/abc123def456",
    record: { text: "Post de prueba Bluesky", langs: ["es"], createdAt: "2026-11-20T10:00:00.000Z" },
    likeCount: 0, replyCount: 0, repostCount: 0, quoteCount: 0, bookmarkCount: 0,
    author: { did: "did:plc:xxx", handle: "user.bsky.social", displayName: "Usuario", avatar: "", verification: { verifications: [] } },
    feedContext: null,
  };

  PostDispatcher.enqueue(nativeBSKY, canonicalBSKY.url, canonicalBSKY, { platform: "bluesky" });
  while (PostDispatcher._queue.length > 0) {
    await PostDispatcher._processItem(PostDispatcher._queue.shift());
  }

  assert.ok(dispatched, "SC.sinks.dispatch debio ser llamado para Bluesky");
  assert.equal(dispatched.platform, "bluesky");
  assert.equal(dispatched.post.id, canonicalBSKY.id);
});

test("validateForItem: FB sigue usando validatePost legacy", async () => {
  const { PostDispatcher, ctx } = loadDispatcher();

  let dispatched = null;
  ctx.SC.sinks = {
    dispatch: function (item) {
      dispatched = item;
      return { results: {}, anyOk: true };
    },
  };

  const canonicalFB = {
    id: "1015900123456_1015900123456",
    key: "fb:1015900123456_1015900123456",
    url: "https://facebook.com/1015900123456/posts/1015900123456",
    author: { id: "1015900123456", name: "User FB", url: "https://facebook.com/1015900123456" },
    text: "Post FB legacy",
    kind: "post",
    posted_at: "2026-11-18T12:00:00.000Z",
    source: { via: "network" },
  };

  const nativeFB = {
    id: "1015900123456_1015900123456",
    permalink_url: canonicalFB.url,
    author: { id: "1015900123456", name: "User FB", url: "https://facebook.com/1015900123456" },
    text: "Post FB legacy",
    posted_at: "2026-11-18T12:00:00.000Z",
  };

  PostDispatcher.enqueue(nativeFB, canonicalFB.url, canonicalFB, { platform: "facebook" });
  while (PostDispatcher._queue.length > 0) {
    await PostDispatcher._processItem(PostDispatcher._queue.shift());
  }

  assert.ok(dispatched, "SC.sinks.dispatch debio ser llamado para FB");
  assert.equal(dispatched.platform, "facebook");
});
