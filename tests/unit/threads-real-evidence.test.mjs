/**
 * Threads — Tests contra la evidencia real (2026-11-30, Art. VIII).
 * =================================================================
 * Los payloads de aquí replican ÚNICAMENTE campos observados en
 * `.scratch/raw/threads-real/` (11 respuestas con posts, 106 posts):
 * rutas feedData / mediaData / searchResults / direct_replies,
 * prefijo `for (;;);`, share_info con post directo, tpa.is_reply, etc.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { validatePost } from "../helpers/fixture-helpers.mjs";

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

const NOW = { now: new Date("2026-11-30T12:00:00Z") };

/** Los objetos del vm tienen otro prototype: se comparan como JSON plano. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Post con la forma real observada (campos todos presentes en la captura). */
function realPost(pk, code, overrides = {}) {
  return {
    pk,
    id: pk,
    code,
    user: {
      pk: "63246026418",
      id: "63246026418",
      username: "autor_real",
      full_name: "Autor Real",
      profile_pic_url: "https://scontent.example/avatar.jpg",
      is_verified: true,
    },
    caption: { text: "Texto real #Bluesky" },
    taken_at: 1795925963,
    permalink: `https://www.threads.com/@autor_real/post/${code}`,
    like_count: 42,
    accessibility_caption: null,
    detected_language: "es",
    media_type: 1,
    image_versions2: null,
    video_versions: null,
    carousel_media: [],
    text_post_app_info: {
      direct_reply_count: 3,
      repost_count: 1,
      quote_count: 2,
      reshare_count: 7,
      share_info: {
        reposted_post: null,
        quoted_post: null,
      },
      text_fragments: { fragments: [] },
      is_reply: false,
      reply_to_post_id: null,
    },
    logging_info_token: "SECRETO-NO-DEBE-SALIR",
    organic_tracking_token: "OTRO-SECRETO",
    video_dash_manifest: "MANIFIESTO",
    ...overrides,
  };
}

// ------------------------------------------------------------------
// 1. parse — prefijo `for (;;);` (151/352 bodies reales)
// ------------------------------------------------------------------

test("parse: prefijo for (;;); se elimina antes de JSON.parse", () => {
  const adapter = loadThreads();
  const body = 'for (;;);{"data":{"feedData":{"edges":[]}}}';
  const parsed = adapter.parse(body);
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.ok(parsed.fragments[0].data.feedData);
});

test("parse: prefijo for (;;); con whitespace inicial", () => {
  const adapter = loadThreads();
  const body = '\n  for (;;);  {"data":{"mediaData":{"edges":[]}}}';
  const parsed = adapter.parse(body);
  assert.equal(parsed.kind, "json");
  assert.ok(parsed.fragments[0].data.mediaData);
});

test("parse: NDJSON con prefijo for (;;);", () => {
  const adapter = loadThreads();
  const body = 'for (;;);\n{"data":{"a":1}}\n{"data":{"b":2}}';
  const parsed = adapter.parse(body);
  assert.equal(parsed.kind, "ndjson");
  assert.equal(parsed.fragments.length, 2);
});

// ------------------------------------------------------------------
// 2. extract — cuatro rutas reales + dedup
// ------------------------------------------------------------------

test("extract: feedData.edges[].node.text_post_app_thread.thread_items[].post", () => {
  const adapter = loadThreads();
  const p1 = realPost("1001", "AAA111");
  const p2 = realPost("1002", "BBB222");
  const body = JSON.stringify({
    data: {
      feedData: {
        edges: [
          { node: { text_post_app_thread: { thread_items: [{ post: p1, __typename: "ThreadItem" }, { post: p2 }] } } },
        ],
      },
    },
  });
  const result = adapter.extract(adapter.parse(body));
  assert.equal(result.natives.length, 2);
  assert.deepEqual(plain(result.natives.map((n) => String(n.pk))), ["1001", "1002"]);
  assert.equal(result.natives[0].platform, "threads");
  assert.equal(result.natives[0].via, "network");
  assert.deepEqual(plain(result.comments), []);
  assert.deepEqual(plain(result.diagnostics), {});
});

test("extract: mediaData.edges[].node.thread_items[].post (perfil)", () => {
  const adapter = loadThreads();
  const p = realPost("2001", "CCC333");
  const body = JSON.stringify({
    data: { mediaData: { edges: [{ node: { thread_items: [{ post: p }] } }] } },
  });
  const result = adapter.extract(adapter.parse(body));
  assert.equal(result.natives.length, 1);
  assert.equal(String(result.natives[0].pk), "2001");
});

test("extract: searchResults.edges[].node.thread.thread_items[].post", () => {
  const adapter = loadThreads();
  const p = realPost("3001", "DDD444");
  const body = JSON.stringify({
    data: {
      searchResults: {
        edges: [{ node: { thread: { thread_items: [{ post: p }], thread_type: "SEARCH" } } }],
      },
    },
  });
  const result = adapter.extract(adapter.parse(body));
  assert.equal(result.natives.length, 1);
  assert.equal(String(result.natives[0].pk), "3001");
});

test("extract: searchResults con node.thread_items (variante sin thread)", () => {
  const adapter = loadThreads();
  const p = realPost("3002", "EEE555");
  const body = JSON.stringify({
    data: { searchResults: { edges: [{ node: { thread_items: [{ post: p }] } }] } },
  });
  const result = adapter.extract(adapter.parse(body));
  assert.equal(result.natives.length, 1);
});

test("extract: media.text_post_app_info.direct_replies.edges[].node.posts.edges[].node", () => {
  const adapter = loadThreads();
  const reply = realPost("4001", "FFF666", {
    text_post_app_info: {
      ...realPost("x", "y").text_post_app_info,
      is_reply: true,
      reply_to_post_id: "4039621961927563444",
    },
  });
  const body = JSON.stringify({
    data: {
      media: {
        id: "4039621961927563444",
        text_post_app_info: {
          direct_replies: {
            edges: [
              { node: { fetch_token: "token", posts: { edges: [{ node: reply }] }, post_ids: ["4001"] } },
            ],
          },
        },
      },
    },
  });
  const result = adapter.extract(adapter.parse(body));
  assert.equal(result.natives.length, 1, "solo el reply, no el wrapper `media`");
  assert.equal(String(result.natives[0].pk), "4001");
});

test("extract: dedup por pk/id/code dentro de una misma extracción", () => {
  const adapter = loadThreads();
  const p = realPost("5001", "GGG777");
  const body = JSON.stringify({
    data: {
      feedData: { edges: [{ node: { text_post_app_thread: { thread_items: [{ post: p }] } } }] },
      searchResults: { edges: [{ node: { thread: { thread_items: [{ post: { ...p, id: "otro-id" } }] } } }] },
    },
  });
  const result = adapter.extract(adapter.parse(body));
  assert.equal(result.natives.length, 1, "mismo pk → un solo nativo");
});

test("extract: nunca lanza con fragmentos raros", () => {
  const adapter = loadThreads();
  assert.doesNotThrow(() => adapter.extract({ kind: "json", fragments: [null, 1, "x", [], { data: { feedData: { edges: [null, 3] } } }] }));
  const result = adapter.extract({ kind: "json", fragments: [null, 1, "x"] });
  assert.equal(result.natives.length, 0);
});

// ------------------------------------------------------------------
// 3. normalize — campos observados
// ------------------------------------------------------------------

test("normalize: usa permalink real del post", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6001", "HHH888"), NOW);
  assert.equal(post.url, "https://www.threads.com/@autor_real/post/HHH888");
});

test("normalize: sin permalink construye la URL desde username + code", () => {
  const adapter = loadThreads();
  const native = realPost("6002", "III999");
  delete native.permalink;
  const post = adapter.normalize(native, NOW);
  assert.equal(post.url, "https://www.threads.com/@autor_real/post/III999");
});

test("normalize: autor verificado, url de perfil y avatar", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6003", "JJJ000"), NOW);
  assert.equal(post.author.id, "63246026418");
  assert.equal(post.author.handle, "autor_real");
  assert.equal(post.author.name, "Autor Real");
  assert.equal(post.author.url, "https://www.threads.com/@autor_real");
  assert.equal(post.author.avatar, "https://scontent.example/avatar.jpg");
  assert.equal(post.author.verified, true);
});

test("normalize: lang desde detected_language y captured_at ISO Z desde string", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6004", "KKK111"), { now: "2026-11-30T12:00:00Z" });
  assert.equal(post.lang, "es");
  assert.equal(post.captured_at, "2026-11-30T12:00:00.000Z");
});

test("normalize: taken_at en milisegundos (>1e12) se interpreta como ms", () => {
  const adapter = loadThreads();
  const native = realPost("6005", "LLL222", { taken_at: 1795925963000 });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.posted_at, "2026-11-29T04:19:23.000Z");
});

test("normalize: taken_at en segundos → ISO Z", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6006", "MMM333"), NOW);
  assert.equal(post.posted_at, "2026-11-29T04:19:23.000Z");
});

test("normalize: reshare_count → metrics.shares", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6007", "NNN444"), NOW);
  assert.equal(post.metrics.shares, 7);
  assert.equal(post.metrics.likes, 42);
  assert.equal(post.metrics.replies, 3);
  assert.equal(post.metrics.reposts, 1);
  assert.equal(post.metrics.quotes, 2);
});

test("normalize: texto desde caption.text cuando tpa.content está ausente", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6008", "OOO555"), NOW);
  assert.equal(post.text, "Texto real #Bluesky");
});

test("normalize: video_versions emite un vídeo con thumbnail y no duplica imagen", () => {
  const adapter = loadThreads();
  const native = realPost("6009", "PPP666", {
    media_type: 2,
    image_versions2: { candidates: [{ url: "https://scontent.example/thumb.jpg", width: 720, height: 1280 }] },
    video_versions: [{ url: "https://scontent.example/video.mp4", width: 720, height: 1280, type: 101 }],
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "video");
  assert.equal(post.media[0].url, "https://scontent.example/video.mp4");
  assert.equal(post.media[0].thumbnail_url, "https://scontent.example/thumb.jpg");
  assert.equal(post.media[0].duration_ms, null);
});

test("normalize: accessibility_caption → media[].alt", () => {
  const adapter = loadThreads();
  const native = realPost("6010", "QQQ777", {
    accessibility_caption: "Photo by Autor Real",
    image_versions2: { candidates: [{ url: "https://scontent.example/img.jpg", width: 1080, height: 1080 }] },
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].alt, "Photo by Autor Real");
});

test("normalize: carousel_media itera items image/video", () => {
  const adapter = loadThreads();
  const native = realPost("6011", "RRR888", {
    image_versions2: { candidates: [{ url: "https://scontent.example/cover.jpg", width: 1080, height: 1080 }] },
    carousel_media: [
      {
        pk: "carr-1",
        media_type: 1,
        accessibility_caption: "Primera foto",
        image_versions2: { candidates: [{ url: "https://scontent.example/c1.jpg", width: 1080, height: 1080 }] },
        video_versions: null,
      },
      {
        pk: "carr-2",
        media_type: 2,
        accessibility_caption: null,
        image_versions2: { candidates: [{ url: "https://scontent.example/c2thumb.jpg", width: 720, height: 1280 }] },
        video_versions: [{ url: "https://scontent.example/c2.mp4", width: 720, height: 1280, type: 101 }],
      },
    ],
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.media.length, 2);
  assert.equal(post.media[0].type, "image");
  assert.equal(post.media[0].url, "https://scontent.example/c1.jpg");
  assert.equal(post.media[0].alt, "Primera foto");
  assert.equal(post.media[1].type, "video");
  assert.equal(post.media[1].thumbnail_url, "https://scontent.example/c2thumb.jpg");
  assert.equal(post.native.carousel_media.length, 2);
  assert.equal(post.native.carousel_media[0].logging_info_token, undefined);
});

test("normalize: share_info.reposted_post como post directo → kind repost", () => {
  const adapter = loadThreads();
  const original = realPost("7011", "ORIG111", { caption: { text: "Original" } });
  const native = realPost("6012", "SSS999", {
    text_post_app_info: {
      ...realPost("x", "y").text_post_app_info,
      share_info: { reposted_post: original, quoted_post: null },
    },
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.kind, "repost");
  assert.equal(post.original.platform, "threads");
  assert.equal(post.original.id, "7011");
  assert.equal(post.original.url, "https://www.threads.com/@autor_real/post/ORIG111");
});

test("normalize: share_info.quoted_post como post directo → kind quote", () => {
  const adapter = loadThreads();
  const original = realPost("7012", "ORIG222");
  const native = realPost("6013", "TTT000", {
    text_post_app_info: {
      ...realPost("x", "y").text_post_app_info,
      share_info: { reposted_post: null, quoted_post: original },
    },
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.kind, "quote");
  assert.equal(post.original.id, "7012");
});

test("normalize: repost gana sobre quote cuando ambos existen", () => {
  const adapter = loadThreads();
  const native = realPost("6014", "UUU111", {
    text_post_app_info: {
      ...realPost("x", "y").text_post_app_info,
      share_info: {
        reposted_post: realPost("7013", "ORIG333"),
        quoted_post: realPost("7014", "ORIG444"),
      },
    },
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.kind, "repost");
  assert.equal(post.original.id, "7013");
});

test("normalize: share_info con envoltorio {post:{...}} (compat sintética)", () => {
  const adapter = loadThreads();
  const original = realPost("7015", "ORIG555");
  const native = realPost("6015", "VVV222", {
    text_post_app_info: {
      ...realPost("x", "y").text_post_app_info,
      share_info: { quoted_post: { post: original } },
    },
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.kind, "quote");
  assert.equal(post.original.id, "7015");
});

test("normalize: reply_to desde text_post_app_info.is_reply/reply_to_post_id (real)", () => {
  const adapter = loadThreads();
  const native = realPost("6016", "WWW333", {
    text_post_app_info: {
      ...realPost("x", "y").text_post_app_info,
      is_reply: true,
      reply_to_post_id: "4039621961927563444",
    },
  });
  const post = adapter.normalize(native, NOW);
  assert.deepEqual(plain(post.reply_to), { key: "th:4039621961927563444", url: null });
});

test("normalize: reply_to desde campos de primer nivel (compat)", () => {
  const adapter = loadThreads();
  const native = realPost("6017", "XXX444", {
    is_reply: true,
    reply_to_post_id: 987654321,
  });
  const post = adapter.normalize(native, NOW);
  assert.deepEqual(plain(post.reply_to), { key: "th:987654321", url: null });
});

test("normalize: sin reply → reply_to null", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6018", "YYY555"), NOW);
  assert.equal(post.reply_to, null);
});

test("normalize: hashtags son strings, dedup case-insensitive", () => {
  const adapter = loadThreads();
  const native = realPost("6019", "ZZZ666", {
    caption: { text: "Check #Bluesky and #bluesky and #socialmedia" },
  });
  const post = adapter.normalize(native, NOW);
  assert.deepEqual(plain(post.hashtags), ["Bluesky", "socialmedia"]);
});

test("normalize: mentions desde text_fragments.fragments (real)", () => {
  const adapter = loadThreads();
  const native = realPost("6020", "AAA777", {
    caption: { text: "Hola @moren_mariana y @otra_user" },
    text_post_app_info: {
      ...realPost("x", "y").text_post_app_info,
      text_fragments: {
        fragments: [
          { fragment_type: "plaintext", plaintext: "Hola " },
          {
            fragment_type: "mention",
            mention_fragment: {
              mentioned_user: { username: "moren_mariana", id: "12345", profile_pic_url: "https://scontent.example/a.jpg" },
            },
          },
          {
            fragment_type: "mention",
            mention_fragment: {
              mentioned_user: { username: "moren_mariana", pk: "12345" },
            },
          },
        ],
      },
    },
  });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.mentions.length, 1, "dedup por handle");
  assert.deepEqual(plain(post.mentions[0]), {
    handle: "moren_mariana",
    name: null,
    id: "12345",
    url: "https://www.threads.com/@moren_mariana",
  });
});

test("normalize: mentions fallback a regex cuando no hay fragments", () => {
  const adapter = loadThreads();
  const native = realPost("6021", "BBB888", { caption: { text: "Hey @alice and @bob.01" } });
  const post = adapter.normalize(native, NOW);
  assert.equal(post.mentions.length, 2);
  assert.equal(post.mentions[0].handle, "alice");
  assert.equal(post.mentions[1].handle, "bob.01");
});

test("normalize: native saneado elimina tokens y firmas", () => {
  const adapter = loadThreads();
  const post = adapter.normalize(realPost("6022", "CCC999"), NOW);
  assert.equal(post.native.logging_info_token, undefined);
  assert.equal(post.native.organic_tracking_token, undefined);
  assert.equal(post.native.video_dash_manifest, undefined);
  assert.equal(post.native.pk, "6022");
});

// ------------------------------------------------------------------
// 4. integración con cuerpo real (prefijo + ruta real)
// ------------------------------------------------------------------

test("integración: cuerpo prefijado con feedData real → todos los posts válidos", () => {
  const adapter = loadThreads();
  const body = 'for (;;);' + JSON.stringify({
    data: {
      feedData: {
        edges: [
          {
            node: {
              __typename: "ThreadedPostContainer",
              text_post_app_thread: {
                thread_items: [
                  { post: realPost("8001", "REAL111"), parent_post_unavailable_reason: null, __typename: "ThreadItem" },
                  { post: realPost("8002", "REAL222"), parent_post_unavailable_reason: null, __typename: "ThreadItem" },
                ],
              },
            },
          },
        ],
      },
    },
  });
  const parsed = adapter.parse(body);
  const extracted = adapter.extract(parsed);
  assert.equal(extracted.natives.length, 2);
  for (const native of extracted.natives) {
    const post = adapter.normalize(native, NOW);
    const v = validatePost(post);
    assert.equal(v.valid, true, JSON.stringify(v.errors));
    assert.equal(adapter.validate(post), true);
    assert.equal(adapter.dedupKey(post), "th:" + post.id);
  }
});
