/**
 * Bluesky — Tests de normalize (T3 de SPEC-010).
 * ==================================================
 * Verifica que normalize(native, ctx) mapea nativos de Bluesky
 * al registro canónico post@2.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { validatePost } from "../helpers/fixture-helpers.mjs";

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

// ==================================================================
// Fixture de post texto simple (base para todos los tests)
// ==================================================================

var TEXT_ONLY_POST = {
  id: "3n2kqudghn225",
  uri: "at://did:plc:udnac33pmf2iwcblpeai5a5p/app.bsky.feed.post/3n2kqudghn225",
  cid: "bafyreid4ou5s3j7qpdjrl7kskuifsge7rhnlpwrussah67kczbjwn6m2hi",
  author: {
    did: "did:plc:udnac33pmf2iwcblpeai5a5p",
    handle: "udnac33pmf2iwcblpeai5a5p.bsky.social",
    displayName: "Mary Peltola",
    avatar: "https://cdn.bsky.app/img/avatar/plain/did:plc:udnac33pmf2iwcblpeai5a5p/bafkrei...",
    verification: { verifications: [] },
  },
  record: {
    $type: "app.bsky.feed.post",
    createdAt: "2026-11-18T04:47:16.923Z",
    langs: ["en"],
    text: "It's clear that the status quo in D.C. can't go on any longer.",
  },
  likeCount: 3631,
  replyCount: 68,
  repostCount: 937,
  quoteCount: 29,
  bookmarkCount: 35,
};

// ==================================================================
// 1. normalize básico
// ==================================================================

test("normalize: post texto simple → post@2 válido", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, { now: new Date("2026-11-18T10:00:00Z") });
  assert.ok(post);

  // Validación básica del schema
  var v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));

  // Campos básicos
  assert.equal(post.schema, "social-crawler/post@2");
  assert.equal(post.platform, "bluesky");
  assert.equal(post.id, "3n2kqudghn225");
  assert.equal(post.key, "bluesky:3n2kqudghn225");
  assert.ok(post.url.indexOf("bsky.app/profile/") !== -1);
  assert.ok(post.url.indexOf("/post/3n2kqudghn225") !== -1);
  assert.equal(post.kind, "post");
  assert.equal(post.text, "It's clear that the status quo in D.C. can't go on any longer.");
  assert.equal(post.lang, "en");
  assert.equal(post.posted_at, "2026-11-18T04:47:16.923Z");
  assert.equal(post.captured_at, "2026-11-18T10:00:00.000Z");
  assert.equal(post.sponsored, false);
});

// ==================================================================
// 2. normalize con imagen
// ==================================================================

test("normalize: post con imágenes → media[0].type === \"image\", CDN URL correcta", () => {
  var adapter = loadBluesky();
  var native = {
    id: "img123",
    uri: "at://did:plc:abc/app.bsky.feed.post/img123",
    author: {
      did: "did:plc:abc",
      handle: "user.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "Check this out",
      embed: {
        $type: "app.bsky.embed.images",
        images: [
          {
            image: { ref: { $link: "bafkreifabc123" } },
            alt: "Photo description",
            aspectRatio: { width: 1200, height: 800 },
          },
          {
            image: { ref: { $link: "bafkreixyz456" } },
            alt: "Second photo",
            aspectRatio: { width: 1000, height: 1000 },
          },
        ],
      },
    },
    likeCount: 10,
    replyCount: 1,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.media.length, 2);
  assert.equal(post.media[0].type, "image");
  assert.equal(post.media[0].url, "https://cdn.bsky.app/img/feed_fullsize/plain/did:plc:abc/bafkreifabc123");
  assert.equal(post.media[0].thumbnail_url, "https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:abc/bafkreifabc123");
  assert.equal(post.media[0].width, 1200);
  assert.equal(post.media[0].height, 800);
  assert.equal(post.media[0].alt, "Photo description");
  assert.equal(post.media[1].type, "image");
  assert.equal(post.media[1].thumbnail_url, "https://cdn.bsky.app/img/feed_thumbnail/plain/did:plc:abc/bafkreixyz456");
});

// ==================================================================
// 3. normalize con video
// ==================================================================

test("normalize: post con video → media[0].type === \"video\"", () => {
  var adapter = loadBluesky();
  var native = {
    id: "vid123",
    uri: "at://did:plc:abc/app.bsky.feed.post/vid123",
    author: {
      did: "did:plc:abc",
      handle: "user.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "Watch this",
      embed: {
        $type: "app.bsky.embed.video",
        aspectRatio: { width: 640, height: 480 },
      },
    },
    likeCount: 5,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "video");
  assert.equal(post.media[0].url, null);
  assert.equal(post.media[0].width, 640);
  assert.equal(post.media[0].height, 480);
});

// ==================================================================
// 4. normalize con external link
// ==================================================================

test("normalize: post con external link → media[0].type === \"link\", title presente", () => {
  var adapter = loadBluesky();
  var native = {
    id: "ext123",
    uri: "at://did:plc:abc/app.bsky.feed.post/ext123",
    author: {
      did: "did:plc:abc",
      handle: "user.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "Reading this article",
      embed: {
        $type: "app.bsky.embed.external",
        external: {
          uri: "https://example.com/article",
          title: "Breaking News",
          description: "An important article",
          thumb: "https://example.com/thumb.jpg",
        },
      },
    },
    likeCount: 2,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "link");
  assert.equal(post.media[0].url, "https://example.com/article");
  assert.equal(post.media[0].title, "Breaking News");
  assert.equal(post.media[0].thumbnail_url, "https://example.com/thumb.jpg");
});

// ==================================================================
// 5. normalize con quote
// ==================================================================

test("normalize: post con quote → original con platform/id/url, media[0].type === \"quote\"", () => {
  var adapter = loadBluesky();
  var native = {
    id: "quote123",
    uri: "at://did:plc:abc/app.bsky.feed.post/quote123",
    author: {
      did: "did:plc:abc",
      handle: "user.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "Agree with this",
      embed: {
        $type: "app.bsky.embed.record",
        record: {
          uri: "at://did:plc:def/app.bsky.feed.post/orig456",
        },
      },
    },
    likeCount: 1,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "quote");

  assert.ok(post.original);
  assert.equal(post.original.platform, "bluesky");
  assert.equal(post.original.id, "orig456");
  assert.ok(post.original.url.indexOf("bsky.app") !== -1);
});

// ==================================================================
// 6. normalize con hashtags
// ==================================================================

test("normalize: post con hashtags → hashtags array correcto", () => {
  var adapter = loadBluesky();
  var native = {
    id: "hash123",
    uri: "at://did:plc:abc/app.bsky.feed.post/hash123",
    author: {
      did: "did:plc:abc",
      handle: "user.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "Check out #Bluesky and #socialmedia here",
    },
    likeCount: 0,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.hashtags.length, 2);
  assert.equal(post.hashtags[0], "#Bluesky");
  assert.equal(post.hashtags[1], "#socialmedia");
});

// ==================================================================
// 7. normalize con menciones
// ==================================================================

test("normalize: post con menciones → mentions array de objetos", () => {
  var adapter = loadBluesky();
  var native = {
    id: "men123",
    uri: "at://did:plc:abc/app.bsky.feed.post/men123",
    author: {
      did: "did:plc:abc",
      handle: "user.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "Hey @alice.bsky.social and @bob.social are great",
    },
    likeCount: 0,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.mentions.length, 2);
  assert.equal(post.mentions[0].handle, "alice.bsky.social");
  assert.equal(post.mentions[0].url, "https://bsky.app/profile/alice.bsky.social");
  assert.equal(post.mentions[0].id, null);
  assert.equal(post.mentions[0].name, null);
  assert.equal(post.mentions[1].handle, "bob.social");
  assert.equal(post.mentions[1].url, "https://bsky.app/profile/bob.social");
});

// ==================================================================
// 8. normalize con reply
// ==================================================================

test("normalize: post con reply → reply_to con key", () => {
  var adapter = loadBluesky();
  var native = {
    id: "reply123",
    uri: "at://did:plc:abc/app.bsky.feed.post/reply123",
    author: {
      did: "did:plc:abc",
      handle: "user.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "Great point!",
      reply: {
        root: {
          uri: "at://did:plc:def/app.bsky.feed.post/root456",
        },
        parent: {
          uri: "at://did:plc:def/app.bsky.feed.post/parent789",
        },
      },
    },
    likeCount: 0,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.ok(post.reply_to);
  assert.equal(post.reply_to.key, "bluesky:parent789");
  assert.equal(post.reply_to.url, null);
});

// ==================================================================
// 9. normalize counts
// ==================================================================

test("normalize: counts → all metrics presentes", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);
  assert.equal(post.metrics.likes, 3631);
  assert.equal(post.metrics.replies, 68);
  assert.equal(post.metrics.reposts, 937);
  assert.equal(post.metrics.quotes, 29);
  assert.equal(post.metrics.shares, null);
  assert.equal(post.metrics.views, null);
  assert.equal(post.metrics.saves, 35);
});

// ==================================================================
// 10. normalize null input
// ==================================================================

test("normalize: null input → retorna null", () => {
  var adapter = loadBluesky();
  assert.equal(adapter.normalize(null, {}), null);
});

// ==================================================================
// 11. normalize sin id
// ==================================================================

test("normalize: sin id → retorna null", () => {
  var adapter = loadBluesky();
  var native = {
    uri: "at://did:plc:abc/app.bsky.feed.post/nope",
    author: { handle: "u.bsky.social" },
    record: { text: "no id" },
  };
  assert.equal(adapter.normalize(native, {}), null);
});

// ==================================================================
// 12. normalize sin uri
// ==================================================================

test("normalize: sin uri → retorna null", () => {
  var adapter = loadBluesky();
  var native = {
    id: "hasid",
    author: { handle: "u.bsky.social" },
    record: { text: "no uri" },
  };
  assert.equal(adapter.normalize(native, {}), null);
});

// ==================================================================
// 13. normalize sin author
// ==================================================================

test("normalize: sin author → author con fields null", () => {
  var adapter = loadBluesky();
  var native = {
    id: "noauthor123",
    uri: "at://did:plc:abc/app.bsky.feed.post/noauthor123",
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "hello",
    },
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.author.id, null);
  assert.equal(post.author.handle, null);
  assert.equal(post.author.name, null);
  assert.equal(post.author.url, null);
  assert.equal(post.author.avatar, null);
});

// ==================================================================
// 14. normalize key pattern
// ==================================================================

test("normalize: key cumple pattern ^[a-z][a-z0-9_-]*:.+$", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);
  var keyPattern = /^[a-z][a-z0-9_-]*:.+$/;
  assert.ok(keyPattern.test(post.key), 'key "' + post.key + '" no cumple pattern');
});

// ==================================================================
// 15. normalize url formato
// ==================================================================

test("normalize: url es URI válida", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);
  assert.equal(typeof post.url, "string");
  assert.ok(post.url.indexOf("bsky.app") !== -1);
  assert.ok(post.url.indexOf("/post/") !== -1);
});

// ==================================================================
// 16. normalize posted_at UTC
// ==================================================================

test("normalize: posted_at tiene pattern ISO-8601 con Z", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);
  var utcPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  assert.ok(utcPattern.test(post.posted_at), 'posted_at "' + post.posted_at + '" no es UTC ISO-8601');
});

// ==================================================================
// 17. normalize captured_at UTC
// ==================================================================

test("normalize: captured_at tiene pattern ISO-8601 con Z", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);
  var utcPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  assert.ok(utcPattern.test(post.captured_at), 'captured_at "' + post.captured_at + '" no es UTC ISO-8601');
});

// ==================================================================
// 18. normalize source defaults
// ==================================================================

test("normalize: source usa defaults cuando ctx no se proporciona", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);
  assert.equal(post.source.surface, "feed");
  assert.equal(post.source.via, "network");
  assert.equal(post.source.operation, null);
  assert.equal(post.source.page_url, "https://bsky.app/");
});

// ==================================================================
// 19. normalize source usa ctx values
// ==================================================================

test("normalize: source usa valores de ctx", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {
    surface: "profile",
    via: "dom",
    operation: "getAuthorFeed",
    page_url: "https://bsky.app/profile/user.bsky.social",
  });
  assert.ok(post);
  assert.equal(post.source.surface, "profile");
  assert.equal(post.source.via, "dom");
  assert.equal(post.source.operation, "getAuthorFeed");
  assert.equal(post.source.page_url, "https://bsky.app/profile/user.bsky.social");
});

// ==================================================================
// 20. normalize no añade campos extra (additionalProperties: false)
// ==================================================================

test("normalize: post@2 no tiene campos adicionales no esperados", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);

  // Campos obligatorios del top level
  var requiredKeys = [
    "schema", "platform", "id", "key", "url", "captured_at",
    "author", "metrics", "media", "source",
  ];
  // Campos opcionales que sabemos que se generan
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
        'campo inesperado "' + key + '"'
      );
    }
  }
});

// ==================================================================
// 21. normalize sin record
// ==================================================================

test("normalize: sin record → text/lang/posted_at null", () => {
  var adapter = loadBluesky();
  var native = {
    id: "norecord123",
    uri: "at://did:plc:abc/app.bsky.feed.post/norecord123",
    author: {
      did: "did:plc:abc",
      handle: "u.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.text, null);
  assert.equal(post.lang, null);
  assert.equal(post.posted_at, null);
});

// ==================================================================
// 22. normalize sin counts (undefined)
// ==================================================================

test("normalize: sin counts → metrics como null", () => {
  var adapter = loadBluesky();
  var native = {
    id: "nocount123",
    uri: "at://did:plc:abc/app.bsky.feed.post/nocount123",
    author: {
      did: "did:plc:abc",
      handle: "u.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "sin counts",
    },
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.metrics.likes, null);
  assert.equal(post.metrics.replies, null);
  assert.equal(post.metrics.reposts, null);
  assert.equal(post.metrics.quotes, null);
  assert.equal(post.metrics.saves, null);
});

// ==================================================================
// 23. normalize image sin aspectRatio
// ==================================================================

test("normalize: imagen sin aspectRatio → width/height null", () => {
  var adapter = loadBluesky();
  var native = {
    id: "nord123",
    uri: "at://did:plc:abc/app.bsky.feed.post/nord123",
    author: {
      did: "did:plc:abc",
      handle: "u.bsky.social",
      displayName: "User",
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-01-01T00:00:00Z",
      langs: ["en"],
      text: "sin dimensiones",
      embed: {
        $type: "app.bsky.embed.images",
        images: [
          {
            image: { ref: { $link: "abc123" } },
            alt: "no dimensions",
          },
        ],
      },
    },
    likeCount: 0,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
  };
  var post = adapter.normalize(native, {});
  assert.ok(post);
  assert.equal(post.media[0].width, null);
  assert.equal(post.media[0].height, null);
});

// ==================================================================
// 24. normalize sin embed
// ==================================================================

test("normalize: sin embed → media vacío", () => {
  var adapter = loadBluesky();
  var post = adapter.normalize(TEXT_ONLY_POST, {});
  assert.ok(post);
  assert.equal(post.media.length, 0);
});
