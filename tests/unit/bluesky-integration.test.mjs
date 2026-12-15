/**
 * Bluesky — Integration tests + fixtures reales (T7 de SPEC-010).
 * ================================================================
 * Validan el pipeline completo (parse → extract → normalize) contra
 * fixtures reales de la API getFeed y comprueban la valideza del
 * esquema post@2 generado.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadExtension } from "../helpers/load-extension.mjs";
import { loadBlueskyFixture } from "../helpers/bluesky-fixtures.mjs";
import { validatePost } from "../helpers/fixture-helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.join(here, "..", "..", "schemas", "post.v2.schema.json");
const SCHEMA = JSON.parse(fs.readFileSync(schemaPath, "utf-8"));

// ------------------------------------------------------------------
// Carga del adaptador Bluesky
// ------------------------------------------------------------------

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
// Utilidad: pipeline completo (parse → extract → normalize)
// ------------------------------------------------------------------

/**
 * Ejecuta el pipeline completo sobre un fixture.
 * @param {object} adapter
 * @param {string} fixtureName
 * @param {object} ctxOpts
 * @returns {{ post: object, natives: object[] }}
 */
function runPipeline(adapter, fixtureName, ctxOpts = {}) {
  const { body } = loadBlueskyFixture(fixtureName);
  const parsed = adapter.parse(body);
  const extracted = adapter.extract(parsed, {
    operation: "getFeed",
    surface: "feed",
    via: "network",
    page_url: "https://bsky.app/",
    ...ctxOpts,
  });
  assert.ok(
    extracted.natives.length > 0,
    `fixture "${fixtureName}" no produjo ningún native (0 nativos)`
  );
  return {
    post: adapter.normalize(extracted.natives[0], {
      url: "https://bsky.app/",
      operation: "getFeed",
      surface: "feed",
      via: "network",
      page_url: "https://bsky.app/",
      ...ctxOpts,
    }),
    natives: extracted.natives,
  };
}

// ------------------------------------------------------------------
// Utilidad: validación completa contra schema post@2
// ------------------------------------------------------------------

function validateSchema(post, fixtureName) {
  const errors = [];

  if (typeof post !== "object" || post === null) {
    return ["no es un objeto"];
  }

  // --- required fields ---
  const required = [
    "schema", "platform", "id", "key", "url", "captured_at",
    "author", "metrics", "media", "source",
  ];
  for (const field of required) {
    if (post[field] === undefined) errors.push(`missing: ${field}`);
  }

  // --- schema const ---
  if (post.schema !== "social-crawler/post@2")
    errors.push(`schema debe ser "social-crawler/post@2", got "${post.schema}"`);

  // --- platform pattern ---
  if (typeof post.platform !== "string" || !/^[a-z][a-z0-9_-]*$/.test(post.platform))
    errors.push(`platform inválido: "${post.platform}"`);

  // --- key pattern ---
  if (typeof post.key !== "string" || !/^[a-z][a-z0-9_-]*:.+$/.test(post.key))
    errors.push(`key inválido: "${post.key}"`);

  // --- url ---
  if (typeof post.url !== "string" || post.url.trim() === "")
    errors.push("url es obligatorio y no vacío");

  // --- kind enum ---
  if (post.kind !== undefined) {
    const allowedKinds = ["post", "reply", "repost", "quote", "video", "reel", "pin", "story", "other"];
    if (!allowedKinds.includes(post.kind)) errors.push(`kind inválido: "${post.kind}"`);
  }

  // --- author (additionalProperties: false) ---
  if (post.author && typeof post.author === "object") {
    const allowedAuthorKeys = ["id", "handle", "name", "url", "avatar", "verified"];
    for (const key of Object.keys(post.author)) {
      if (!allowedAuthorKeys.includes(key)) errors.push(`author key inesperada: "${key}"`);
    }
  }

  // --- metrics (additionalProperties: false) ---
  if (post.metrics && typeof post.metrics === "object") {
    const allowedMetricKeys = ["likes", "replies", "reposts", "quotes", "shares", "views", "saves"];
    for (const key of Object.keys(post.metrics)) {
      if (!allowedMetricKeys.includes(key)) errors.push(`metrics key inesperada: "${key}"`);
    }
  }

  // --- source ---
  if (post.source && typeof post.source === "object") {
    const allowedSourceKeys = ["surface", "via", "operation", "page_url"];
    for (const key of Object.keys(post.source)) {
      if (!allowedSourceKeys.includes(key)) errors.push(`source key inesperada: "${key}"`);
    }
    if (!post.source.via) errors.push("source.via es obligatorio");
  }

  // --- media array ---
  if (Array.isArray(post.media)) {
    for (let i = 0; i < post.media.length; i++) {
      const m = post.media[i];
      if (!m.type) errors.push(`media[${i}] missing type`);
      const allowedMediaTypes = ["image", "video", "gif", "audio", "link", "quote"];
      if (m.type && !allowedMediaTypes.includes(m.type))
        errors.push(`media[${i}] type inválido: "${m.type}"`);
      // additionalProperties: false para media items
      const allowedMediaKeys = ["type", "url", "thumbnail_url", "width", "height", "duration_ms", "alt", "title"];
      for (const key of Object.keys(m)) {
        if (!allowedMediaKeys.includes(key))
          errors.push(`media[${i}] key inesperada: "${key}"`);
      }
    }
  }

  // --- hashtags ---
  if (post.hashtags !== undefined && !Array.isArray(post.hashtags))
    errors.push("hashtags debe ser array o ausente");

  // --- mentions ---
  if (post.mentions !== undefined && Array.isArray(post.mentions)) {
    for (let i = 0; i < post.mentions.length; i++) {
      const mn = post.mentions[i];
      if (typeof mn !== "object") { errors.push(`mentions[${i}] no es objeto`); continue; }
      const allowedMentionKeys = ["id", "handle", "name", "url"];
      for (const key of Object.keys(mn)) {
        if (!allowedMentionKeys.includes(key))
          errors.push(`mentions[${i}] key inesperada: "${key}"`);
      }
    }
  }

  // --- reply_to ---
  if (post.reply_to !== null && post.reply_to !== undefined) {
    if (typeof post.reply_to !== "object") errors.push("reply_to debe ser objeto o null");
    else {
      const allowedReplyKeys = ["key", "url"];
      for (const key of Object.keys(post.reply_to)) {
        if (!allowedReplyKeys.includes(key)) errors.push(`reply_to key inesperada: "${key}"`);
      }
    }
  }

  // --- original ---
  if (post.original !== null && post.original !== undefined) {
    if (typeof post.original !== "object") errors.push("original debe ser objeto o null");
    else {
      const allowedOrigKeys = ["platform", "id", "url", "author", "text", "posted_at"];
      for (const key of Object.keys(post.original)) {
        if (!allowedOrigKeys.includes(key)) errors.push(`original key inesperada: "${key}"`);
      }
    }
  }

  // --- captured_at UTC ISO-8601 ---
  const utcPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  if (post.captured_at && !utcPattern.test(post.captured_at))
    errors.push(`captured_at no es UTC ISO-8601: "${post.captured_at}"`);

  // --- posted_at UTC ---
  if (post.posted_at !== null && post.posted_at !== undefined && !utcPattern.test(post.posted_at))
    errors.push(`posted_at no es UTC ISO-8601: "${post.posted_at}"`);

  // --- sponsored ---
  if (post.sponsored !== undefined && typeof post.sponsored !== "boolean")
    errors.push("sponsored debe ser boolean");

  // --- text ---
  if (post.text !== null && post.text !== undefined && typeof post.text !== "string")
    errors.push("text debe ser string o null");

  // --- lang ---
  if (post.lang !== null && post.lang !== undefined && typeof post.lang !== "string")
    errors.push("lang debe ser string o null");

  return errors;
}

// ==================================================================
// Test 1: integration feed-text
// ==================================================================

test("integration: feed-text → pipeline completo, id/text/lang/author.handle", () => {
  const adapter = loadBluesky();
  const { post } = runPipeline(adapter, "feed-text");

  assert.ok(post, "post no puede ser null");

  // Validación básica del schema
  const v = validatePost(post);
  assert.equal(v.valid, true, "valida post@2: " + v.errors.join(", "));

  // Campos del fixture
  assert.equal(post.id, "3mg35a7hnek2f");
  assert.equal(post.key, "bluesky:3mg35a7hnek2f");
  assert.equal(post.text, "Somos cuba");
  assert.equal(post.lang, "es");
  assert.equal(post.author.handle, "zurdobo7.bsky.social");
  assert.equal(post.author.name, "Zurdo");
  assert.equal(post.author.id, "did:plc:53yglkjhcmisrrkcne6ffwcy");
  assert.ok(post.url.indexOf("bsky.app/profile/") !== -1);
  assert.ok(post.url.indexOf("/post/3mg35a7hnek2f") !== -1);
  assert.equal(post.kind, "post");
});

// ==================================================================
// Test 2: integration feed-image
// ==================================================================

test("integration: feed-image → media[0].type=image, dimensiones, CDN URL", () => {
  const adapter = loadBluesky();
  const { post } = runPipeline(adapter, "feed-image");

  assert.ok(post);

  // Media
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "image");
  assert.equal(post.media[0].width, 1236);
  assert.equal(post.media[0].height, 1221);
  assert.equal(post.media[0].alt, "Portrait painting of Sophia Loren");
  assert.ok(
    post.media[0].url.indexOf("cdn.bsky.app/img/feed_fullsize") !== -1,
    `media[0].url debe contener "cdn.bsky.app/img/feed_fullsize", got: ${post.media[0].url}`
  );
  assert.ok(
    post.media[0].thumbnail_url.indexOf("cdn.bsky.app/img/feed_thumbnail") !== -1,
    `media[0].thumbnail_url debe contener "cdn.bsky.app/img/feed_thumbnail"`
  );

  // Autor
  assert.equal(post.author.handle, "michaelwarburton.com");
  assert.equal(post.author.name, "Michael Warburton");

  // Text
  assert.ok(post.text.indexOf("Sophia Loren") !== -1);
});

// ==================================================================
// Test 3: integration feed-video
// ==================================================================

test("integration: feed-video → media[0].type=video, dimensiones", () => {
  const adapter = loadBluesky();
  const { post } = runPipeline(adapter, "feed-video");

  assert.ok(post);

  // Media
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "video");
  assert.equal(post.media[0].width, 720);
  assert.equal(post.media[0].height, 1280);
  assert.equal(post.media[0].url, null);

  // Autor
  assert.equal(post.author.handle, "udnac33pmf2iwcblpeai5a5p.bsky.social");
  assert.equal(post.author.name, "Mary Peltola");

  // Métricas
  assert.equal(post.metrics.likes, 3631);
  assert.equal(post.metrics.replies, 68);
  assert.equal(post.metrics.reposts, 937);
  assert.equal(post.metrics.quotes, 29);
  assert.equal(post.metrics.saves, 35);
});

// ==================================================================
// Test 4: integration feed-quote
// ==================================================================

test("integration: feed-quote → original con platform/id, media[0].type=quote", () => {
  const adapter = loadBluesky();
  const { post } = runPipeline(adapter, "feed-quote");

  assert.ok(post);

  // Media (quote embed)
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "quote");

  // Original
  assert.ok(post.original);
  assert.equal(post.original.platform, "bluesky");
  assert.equal(post.original.id, "3mnotdz6y722o");
  assert.ok(post.original.url.indexOf("bsky.app") !== -1);

  // Autor
  assert.equal(post.author.handle, "example.bsky.social");

  // Text
  assert.ok(post.text.indexOf("maternity leave") !== -1);
});

// ==================================================================
// Test 5: integration feed-hashtags-mentions
// ==================================================================

test("integration: feed-hashtags-mentions → hashtags y mentions correctos", () => {
  const adapter = loadBluesky();
  const { post } = runPipeline(adapter, "feed-hashtags-mentions");

  assert.ok(post);

  // Hashtags (extraídos con regex #...)
  assert.equal(post.hashtags.length, 2);
  assert.equal(post.hashtags[0], "#LevisRaceTrack");
  assert.equal(post.hashtags[1], "#NASCAR");

  // Mentions (extraídas con regex @handle.domain)
  assert.equal(post.mentions.length, 2);
  assert.equal(post.mentions[0].handle, "LevisEvent.bsky.social");
  assert.equal(post.mentions[0].url, "https://bsky.app/profile/LevisEvent.bsky.social");
  assert.equal(post.mentions[0].id, null);
  assert.equal(post.mentions[0].name, null);
  assert.equal(post.mentions[1].handle, "RaceFairgrounds.bsky.social");
  assert.equal(post.mentions[1].url, "https://bsky.app/profile/RaceFairgrounds.bsky.social");
});

// ==================================================================
// Test 6: integration validateSchema — cada fixture pasa el schema
// ==================================================================

test("integration: validateSchema — todos los fixtures generan post@2 válido contra schema", () => {
  const adapter = loadBluesky();
  const fixtures = ["feed-text", "feed-image", "feed-video", "feed-quote", "feed-hashtags-mentions"];

  for (const name of fixtures) {
    const { post } = runPipeline(adapter, name);

    // Validación básica fixture-helpers
    const v = validatePost(post);
    assert.equal(v.valid, true, `fixture "${name}" falla validatePost básico: ${v.errors.join(", ")}`);

    // Validación completa contra schema
    const schemaErrors = validateSchema(post, name);
    assert.equal(
      schemaErrors.length, 0,
      `fixture "${name}" falla validación schema: ${schemaErrors.join(", ")}`
    );
  }
});

// ==================================================================
// Test 7: integration dedupKey único — duplicar post → misma key
// ==================================================================

test("integration: dedupKey único — duplicar post en fragments produce misma dedupKey", () => {
  const adapter = loadBluesky();
  const { body } = loadBlueskyFixture("feed-text");
  const parsed = adapter.parse(body);

  // El fixture tiene 1 post en el array feed. Lo duplicamos en fragments.
  const duplicatedFragments = [parsed.fragments[0], parsed.fragments[0]];
  const extracted = adapter.extract({ kind: "json", fragments: duplicatedFragments, raw: body });

  assert.equal(extracted.natives.length, 2);

  // Ambos nativos deben tener el mismo id
  assert.equal(extracted.natives[0].id, extracted.natives[1].id);

  // Normalizar ambos y verificar que la dedupKey es idéntica
  const postA = adapter.normalize(extracted.natives[0], { url: "https://bsky.app/" });
  const postB = adapter.normalize(extracted.natives[1], { url: "https://bsky.app/" });

  const keyA = adapter.dedupKey(postA);
  const keyB = adapter.dedupKey(postB);

  assert.equal(keyA, keyB, `dedupKey duplicada no coincide: "${keyA}" vs "${keyB}"`);
  assert.equal(keyA, "bluesky:3mg35a7hnek2f");
});

// ==================================================================
// Test 8: integration validate rechaza sin URI
// ==================================================================

test("integration: validate rechaza sin URI → { valid: false }", () => {
  const adapter = loadBluesky();

  // Native sin uri
  const result = adapter.validate(
    { id: "hasid", text: "no uri" },
    "https://example.com/test"
  );
  assert.equal(result.valid, false);
  assert.ok(result.reason);

  // Native sin id
  const result2 = adapter.validate(
    { uri: "at://did:plc:abc/app.bsky.feed.post/abc123", text: "sin id" },
    "https://example.com/test"
  );
  assert.equal(result2.valid, false);
  assert.ok(result2.reason);

  // Native válido
  const result3 = adapter.validate(
    {
      id: "abc123",
      uri: "at://did:plc:abc/app.bsky.feed.post/abc123",
    },
    "https://example.com/test"
  );
  assert.equal(result3.valid, true);
});
