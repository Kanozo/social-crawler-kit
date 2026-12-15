/**
 * Mastodon — visibilidad (SPEC-021 CA-6 / RF-4).
 * ===============================================
 * `private` y `direct` se descartan en extract, normalize y validate;
 * `public` y `unlisted` se conservan. Casos sintéticos inline (no se pueden
 * capturar estados privados de terceros, Art. III / Art. X).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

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

const CTX = { operation: "timelines/home", via: "network", page_url: "https://mastodon.social/" };

function makeStatus(overrides = {}) {
  return {
    id: "1",
    created_at: "2026-12-02T10:00:00.000Z",
    in_reply_to_id: null,
    in_reply_to_account_id: null,
    sensitive: false,
    spoiler_text: "",
    visibility: "public",
    language: "es",
    uri: "https://mastodon.social/users/x/statuses/1",
    url: "https://mastodon.social/@x/1",
    replies_count: 0,
    reblogs_count: 0,
    favourites_count: 0,
    quotes_count: 0,
    edited_at: null,
    content: "<p>hola</p>",
    reblog: null,
    quote: null,
    media_attachments: [],
    mentions: [],
    tags: [],
    account: {
      id: "9",
      username: "x",
      acct: "x",
      display_name: "X",
      url: "https://mastodon.social/@x",
      avatar: "https://files.mastodon.social/a.png",
    },
    application: null,
    ...overrides,
  };
}

test("extract: private/direct fuera, public/unlisted dentro", () => {
  const adapter = loadMastodon();
  const fragments = ["public", "unlisted", "private", "direct"].map((visibility, i) =>
    makeStatus({
      id: `s${i}`,
      uri: `https://mastodon.social/users/x/statuses/${i}`,
      visibility,
    })
  );
  const out = adapter.extract({ kind: "json", fragments }, CTX);

  assert.deepEqual(
    plain(out.natives.map((n) => n.visibility).sort()),
    ["public", "unlisted"]
  );
  assert.equal(out.diagnostics.hidden, 2);
});

test("extract: un reblog de un estado private también se descarta", () => {
  const adapter = loadMastodon();
  const wrapper = makeStatus({
    id: "w1",
    uri: "https://mastodon.social/users/b/statuses/5/activity",
    url: null,
    content: "",
    visibility: "public",
    reblog: makeStatus({
      id: "5",
      uri: "https://mastodon.social/users/b/statuses/5",
      visibility: "private",
    }),
  });
  const out = adapter.extract({ kind: "json", fragments: [wrapper] }, CTX);

  assert.equal(out.natives.length, 0);
  assert.equal(out.diagnostics.hidden, 1);
});

test("normalize: private/direct → null; public/unlisted → post@2", () => {
  const adapter = loadMastodon();

  assert.equal(adapter.normalize(makeStatus({ visibility: "private" }), CTX), null);
  assert.equal(adapter.normalize(makeStatus({ visibility: "direct" }), CTX), null);
  assert.ok(adapter.normalize(makeStatus({ visibility: "public" }), CTX));
  assert.ok(adapter.normalize(makeStatus({ visibility: "unlisted" }), CTX));
});

test("normalize: wrapper public con reblog private → null", () => {
  const adapter = loadMastodon();
  const native = makeStatus({
    visibility: "public",
    reblog: makeStatus({ id: "5", uri: "https://x/5", visibility: "private" }),
  });
  assert.equal(adapter.normalize(native, CTX), null);
});

test("validate: rechaza native.visibility private/direct y acepta public/unlisted", () => {
  const adapter = loadMastodon();
  const base = adapter.normalize(makeStatus({ visibility: "public" }), CTX);
  assert.ok(base);

  for (const visibility of ["private", "direct"]) {
    const post = { ...base, native: { ...base.native, visibility } };
    const r = adapter.validate(post);
    assert.equal(r.valid, false, `${visibility} debe rechazarse`);
    assert.match(r.reason, /visibilidad/);
  }

  for (const visibility of ["public", "unlisted"]) {
    const post = { ...base, native: { ...base.native, visibility } };
    assert.equal(adapter.validate(post).valid, true, `${visibility} debe aceptarse`);
  }
});

test("validate: rechaza post sin uri (key vacía)", () => {
  const adapter = loadMastodon();
  const base = adapter.normalize(makeStatus(), CTX);
  const post = { ...base, key: "mastodon:" };
  const r = adapter.validate(post);
  assert.equal(r.valid, false);
  assert.match(r.reason, /uri/);
});
