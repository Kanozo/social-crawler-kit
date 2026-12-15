/**
 * Mastodon — contrato post@2 (SPEC-021 CA-4).
 * =============================================
 * Todos los `post@2` producidos por el adaptador validan contra
 * `schemas/post.v2.schema.json`. Sin dependencias: el schema se interpreta a
 * mano con las mismas reglas que usa el resto de la suite.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadExtension } from "../helpers/load-extension.mjs";
import { loadFixture } from "../helpers/fixtures.mjs";
import { validatePost } from "../helpers/fixture-helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.join(here, "..", "..", "schemas", "post.v2.schema.json");
const SCHEMA = JSON.parse(fs.readFileSync(schemaPath, "utf8"));

function loadMastodon() {
  const { ctx } = loadExtension({
    scripts: [
      "lib/core/namespace.js",
      "lib/core/registry.js",
      "lib/platforms/mastodon/index.js",
    ],
  });
  return ctx.SC.platforms.mastodon;
}

const UTC = new RegExp(SCHEMA.$defs.utc.pattern);
const UTC_OR_NULL = new RegExp(SCHEMA.$defs.utcOrNull.pattern);
const PLATFORM = new RegExp(SCHEMA.properties.platform.pattern);
const KEY = new RegExp(SCHEMA.properties.key.pattern);
const KINDS = SCHEMA.properties.kind.enum;
const MEDIA_TYPES = SCHEMA.$defs.media.properties.type.enum;
const COUNT_KEYS = ["likes", "replies", "reposts", "quotes", "shares", "views", "saves"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStrOrNull = (v) => v === null || typeof v === "string";
const isIntOrNull = (v) => v === null || (Number.isInteger(v) && v >= 0);
const isUri = (v) => typeof v === "string" && /^[a-z][a-z0-9+.-]*:/i.test(v);

function checkAuthor(author, at, errors) {
  if (!isObj(author)) {
    errors.push(`${at}: author no es objeto`);
    return;
  }
  const allowed = SCHEMA.$defs.author.properties;
  for (const key of Object.keys(author)) {
    if (!(key in allowed)) errors.push(`${at}.author: key inesperada "${key}"`);
  }
  for (const key of ["id", "handle", "name", "url", "avatar"]) {
    if (!isStrOrNull(author[key])) errors.push(`${at}.author.${key}: debe ser string o null`);
  }
  if (!(author.verified === null || typeof author.verified === "boolean")) {
    errors.push(`${at}.author.verified: debe ser boolean o null`);
  }
}

function checkMediaItem(media, at, errors) {
  if (!isObj(media)) {
    errors.push(`${at}: media item no es objeto`);
    return;
  }
  const allowed = SCHEMA.$defs.media.properties;
  for (const key of Object.keys(media)) {
    if (!(key in allowed)) errors.push(`${at}: media key inesperada "${key}"`);
  }
  if (!MEDIA_TYPES.includes(media.type)) errors.push(`${at}: media.type inválido "${media.type}"`);
  for (const key of ["url", "thumbnail_url", "alt", "title"]) {
    if (!isStrOrNull(media[key])) errors.push(`${at}.${key}: debe ser string o null`);
  }
  for (const key of ["width", "height", "duration_ms"]) {
    if (!(media[key] === null || Number.isInteger(media[key]))) {
      errors.push(`${at}.${key}: debe ser entero o null`);
    }
  }
}

/** Valida un post contra el schema post@2 (reglas usadas en la suite). */
function validateAgainstSchema(post) {
  const errors = [];
  if (!isObj(post)) return ["el post no es un objeto"];

  const allowed = Object.keys(SCHEMA.properties);
  for (const key of Object.keys(post)) {
    if (!allowed.includes(key)) errors.push(`key inesperada "${key}"`);
  }
  for (const field of SCHEMA.required) {
    if (post[field] === undefined) errors.push(`falta "${field}"`);
  }

  if (post.schema !== "social-crawler/post@2") errors.push(`schema inválido "${post.schema}"`);
  if (typeof post.platform !== "string" || !PLATFORM.test(post.platform)) {
    errors.push(`platform inválido "${post.platform}"`);
  }
  if (typeof post.id !== "string" || post.id.length === 0) errors.push("id vacío");
  if (typeof post.key !== "string" || !KEY.test(post.key)) errors.push(`key inválida "${post.key}"`);
  if (!isUri(post.url)) errors.push(`url no es URI "${post.url}"`);
  if (post.kind !== undefined && !KINDS.includes(post.kind)) errors.push(`kind inválido "${post.kind}"`);
  if (!isStrOrNull(post.text)) errors.push("text debe ser string o null");
  if (!isStrOrNull(post.lang)) errors.push("lang debe ser string o null");
  if (post.posted_at !== null && !UTC_OR_NULL.test(post.posted_at)) {
    errors.push(`posted_at no es UTC ISO-8601 "${post.posted_at}"`);
  }
  if (!UTC.test(post.captured_at)) errors.push(`captured_at no es UTC ISO-8601 "${post.captured_at}"`);

  checkAuthor(post.author, "post", errors);

  if (!isObj(post.metrics)) {
    errors.push("metrics no es objeto");
  } else {
    for (const key of Object.keys(post.metrics)) {
      if (!COUNT_KEYS.includes(key)) errors.push(`metrics key inesperada "${key}"`);
      if (!isIntOrNull(post.metrics[key])) errors.push(`metrics.${key} no es entero/null`);
    }
  }

  if (!Array.isArray(post.media)) {
    errors.push("media no es array");
  } else {
    post.media.forEach((item, i) => checkMediaItem(item, `media[${i}]`, errors));
  }

  if (post.hashtags !== undefined) {
    if (!Array.isArray(post.hashtags)) errors.push("hashtags no es array");
    else post.hashtags.forEach((t, i) => {
      if (typeof t !== "string") errors.push(`hashtags[${i}] no es string`);
    });
  }

  if (post.mentions !== undefined) {
    if (!Array.isArray(post.mentions)) errors.push("mentions no es array");
    else post.mentions.forEach((m, i) => {
      if (!isObj(m)) {
        errors.push(`mentions[${i}] no es objeto`);
        return;
      }
      for (const key of Object.keys(m)) {
        if (!["id", "handle", "name", "url"].includes(key)) {
          errors.push(`mentions[${i}] key inesperada "${key}"`);
        }
      }
    });
  }

  if (post.reply_to !== null && post.reply_to !== undefined) {
    if (!isObj(post.reply_to)) errors.push("reply_to no es objeto/null");
    else for (const key of Object.keys(post.reply_to)) {
      if (!["key", "url"].includes(key)) errors.push(`reply_to key inesperada "${key}"`);
    }
  }

  if (post.original !== null && post.original !== undefined) {
    if (!isObj(post.original)) {
      errors.push("original no es objeto/null");
    } else {
      for (const key of Object.keys(post.original)) {
        if (!["platform", "id", "url", "author", "text", "posted_at"].includes(key)) {
          errors.push(`original key inesperada "${key}"`);
        }
      }
      checkAuthor(post.original.author, "original", errors);
    }
  }

  if (post.sponsored !== undefined && typeof post.sponsored !== "boolean") {
    errors.push("sponsored no es boolean");
  }

  if (!isObj(post.source)) {
    errors.push("source no es objeto");
  } else {
    for (const key of Object.keys(post.source)) {
      if (!["surface", "via", "operation", "page_url"].includes(key)) {
        errors.push(`source key inesperada "${key}"`);
      }
    }
    if (!["network", "dom", "ssr"].includes(post.source.via)) {
      errors.push(`source.via inválido "${post.source.via}"`);
    }
  }

  if (
    post.native !== undefined &&
    !(post.native === null || isObj(post.native) || Array.isArray(post.native))
  ) {
    errors.push("native debe ser objeto, array o null");
  }

  return errors;
}

const FIXTURES = [
  "home-reblog",
  "tag-timeline",
  "status-detail",
  "status-context",
  "account-statuses",
  "trends-statuses",
  "search-synthetic",
];

test("contrato: todos los post@2 de Mastodon validan contra post.v2.schema.json", async () => {
  const adapter = loadMastodon();

  for (const name of FIXTURES) {
    const { body } = await loadFixture("mastodon", name);
    const ctx = { operation: "timelines/home", via: "network", page_url: "https://mastodon.social/" };
    const extracted = adapter.extract(adapter.parse(body, ctx), ctx);

    assert.ok(extracted.natives.length > 0, `${name}: sin nativos`);

    for (const native of extracted.natives) {
      const post = adapter.normalize(native, ctx);
      assert.ok(post, `${name}: normalize devolvió null`);

      const basic = validatePost(post);
      assert.equal(basic.valid, true, `${name}: validatePost → ${basic.errors.join(", ")}`);

      const errors = validateAgainstSchema(post);
      assert.deepEqual(errors, [], `${name}: schema → ${errors.join(", ")}`);

      assert.equal(adapter.validate(post).valid, true, `${name}: adapter.validate rechazó`);
    }
  }
});

test("contrato: el adaptador no produce claves fuera del schema", async () => {
  const adapter = loadMastodon();
  const { body } = await loadFixture("mastodon", "status-detail");
  const ctx = { operation: "statuses/:id", via: "network", page_url: "https://mastodon.social/" };
  const post = adapter.normalize(adapter.extract(adapter.parse(body, ctx), ctx).natives[0], ctx);

  const allowed = Object.keys(SCHEMA.properties).sort();
  assert.deepEqual(Object.keys(post).sort(), allowed.filter((k) => post[k] !== undefined).sort());
});
