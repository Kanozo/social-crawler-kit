/**
 * Bluesky — Tests de extract (T2 de SPEC-010).
 * Verifica que extract() devuelve nativos reales de posts del feed.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { makeFeedItem, makeRepostItem, makeFullResponse } from "../helpers/bluesky-fixtures.mjs";

/**
 * Carga solo los módulos mínimos para tener SC.registry y el adaptador Bluesky.
 * Bluesky no depende de ningún otro adaptador ni del dispatcher.
 */
function loadBluesky() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/bluesky/index.js",
    ],
  });
  return ctx.SC.registry.get("bluesky");
}

// ------------------------------------------------------------------
// Test 1: extract con array feed
// ------------------------------------------------------------------
test("extract con array feed → 1 native", () => {
  const adapter = loadBluesky();
  const fragment = makeFullResponse([makeFeedItem({ uri: "at://did:plc:abc/app.bsky.feed.post/abc123def" })]);
  const result = adapter.extract({ kind: "json", fragments: [fragment], raw: "" });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].id, "abc123def");
  assert.equal(result.natives[0].uri, "at://did:plc:abc/app.bsky.feed.post/abc123def");
});

// ------------------------------------------------------------------
// Test 2: extract con objeto post directo
// ------------------------------------------------------------------
test("extract con objeto post directo → 1 native", () => {
  const adapter = loadBluesky();
  const fragment = makeFeedItem({ uri: "at://did:plc:abc/app.bsky.feed.post/direct456" });
  const result = adapter.extract({ kind: "json", fragments: [fragment], raw: "" });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].id, "direct456");
});

// ------------------------------------------------------------------
// Test 3: extract con objeto uri/record
// ------------------------------------------------------------------
test("extract con objeto uri/record → 1 native", () => {
  const adapter = loadBluesky();
  const fragment = {
    uri: "at://did:plc:abc/app.bsky.feed.post/uriRec789",
    cid: "bafyreirecord",
    record: { $type: "app.bsky.feed.post", createdAt: "2026-01-01T00:00:00Z", text: "hola" },
    author: { did: "did:plc:abc", handle: "u.bsky.social", displayName: "U", avatar: "", verification: { verifications: [] } },
    likeCount: 5,
    indexedAt: "2026-01-01T00:00:00Z",
  };
  const result = adapter.extract({ kind: "json", fragments: [fragment], raw: "" });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].id, "uriRec789");
});

// ------------------------------------------------------------------
// Test 4: extract con objeto sin datos → 0 nativos
// ------------------------------------------------------------------
test("extract con objeto sin datos → 0 nativos", () => {
  const adapter = loadBluesky();
  const result = adapter.extract({ kind: "json", fragments: [{ foo: "bar" }], raw: "" });
  assert.equal(result.natives.length, 0);
  assert.equal(result.comments.length, 0);
});

// ------------------------------------------------------------------
// Test 5: extract con múltiples fragments → suma de nativos
// ------------------------------------------------------------------
test("extract con múltiples fragments → 3 nativos", () => {
  const adapter = loadBluesky();
  const frag1 = makeFeedItem({ uri: "at://did:plc:abc/app.bsky.feed.post/aaa111" });
  const frag2 = makeFeedItem({ uri: "at://did:plc:abc/app.bsky.feed.post/bbb222" });
  // 2 items en un array feed + 1 post directo
  const result = adapter.extract({
    kind: "json",
    fragments: [makeFullResponse([frag1, frag2]), frag1],
    raw: "",
  });
  assert.equal(result.natives.length, 3);
});

// ------------------------------------------------------------------
// Test 6: extract nativo tiene rkey extraído del URI
// ------------------------------------------------------------------
test("extract nativo tiene rkey extraído del URI", () => {
  const adapter = loadBluesky();
  const uri = "at://did:plc:xyz123/app.bsky.feed.post/3n2kqudghn225";
  const fragment = makeFeedItem({ uri: uri });
  const result = adapter.extract({ kind: "json", fragments: [fragment], raw: "" });
  assert.equal(result.natives[0].id, "3n2kqudghn225");
  assert.equal(result.natives[0].uri, uri);
});

// ------------------------------------------------------------------
// Test 7: extract nativo tiene author
// ------------------------------------------------------------------
test("extract nativo tiene author con did, handle, displayName", () => {
  const adapter = loadBluesky();
  const fragment = makeFeedItem({ uri: "at://did:plc:abc/app.bsky.feed.post/authTest" });
  const result = adapter.extract({ kind: "json", fragments: [fragment], raw: "" });
  assert.equal(result.natives[0].author.did, "did:plc:abc");
  assert.equal(result.natives[0].author.handle, "test.bsky.social");
  assert.equal(result.natives[0].author.displayName, "Test User");
});

// ------------------------------------------------------------------
// Test 8: extract nativo tiene counts
// ------------------------------------------------------------------
test("extract nativo tiene counts", () => {
  const adapter = loadBluesky();
  const fragment = makeFeedItem({ uri: "at://did:plc:abc/app.bsky.feed.post/counts" });
  const result = adapter.extract({ kind: "json", fragments: [fragment], raw: "" });
  assert.equal(result.natives[0].likeCount, 42);
  assert.equal(result.natives[0].replyCount, 3);
  assert.equal(result.natives[0].repostCount, 1);
  assert.equal(result.natives[0].quoteCount, 0);
  assert.equal(result.natives[0].bookmarkCount, 5);
});

// ------------------------------------------------------------------
// Test 9: extract con repost → isRepost y repostedBy
// ------------------------------------------------------------------
test("extract con repost → isRepost: true, repostedBy", () => {
  const adapter = loadBluesky();
  const repost = makeRepostItem({ uri: "at://did:plc:abc/app.bsky.feed.post/repost456" });
  const result = adapter.extract({ kind: "json", fragments: [repost], raw: "" });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].isRepost, true);
  assert.equal(result.natives[0].repostedBy, "reposter.bsky.social");
  assert.equal(result.natives[0].repostedAt, "2026-11-18T05:00:00.000Z");
});

// ------------------------------------------------------------------
// Test 10: extract no lanza con input null
// ------------------------------------------------------------------
test("extract no lanza con input null", () => {
  const adapter = loadBluesky();
  const result = adapter.extract(null, {});
  assert.ok(Array.isArray(result.natives) && result.natives.length === 0);
  assert.ok(Array.isArray(result.comments) && result.comments.length === 0);
});

// ------------------------------------------------------------------
// Test 11: extract no lanza con input undefined
// ------------------------------------------------------------------
test("extract no lanza con input undefined", () => {
  const adapter = loadBluesky();
  const result = adapter.extract(undefined, {});
  assert.ok(Array.isArray(result.natives) && result.natives.length === 0);
  assert.ok(Array.isArray(result.comments) && result.comments.length === 0);
});

// ------------------------------------------------------------------
// Test 12: extract con array vacío → 0 nativos
// ------------------------------------------------------------------
test("extract con array vacío → 0 nativos", () => {
  const adapter = loadBluesky();
  const result = adapter.extract({ kind: "json", fragments: [], raw: "" }, {});
  assert.equal(result.natives.length, 0);
  assert.equal(result.comments.length, 0);
});
