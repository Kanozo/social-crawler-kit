/**
 * Mastodon — deduplicación (SPEC-021 CA-5 / RF-3).
 * =================================================
 * La identidad es la **URI global** del estado (`mastodon:<uri>`), no el `id`
 * local ni la URL del permalink: el mismo estado visto desde dos instancias
 * tiene `id`/`url` distintos y una sola clave. La `uri` del wrapper de reblog
 * (`…/activity`) nunca se usa como clave.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension } from "../helpers/load-extension.mjs";
import { loadFixture } from "../helpers/fixtures.mjs";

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

const CTX = {
  operation: "timelines/home",
  via: "network",
  page_url: "https://mastodon.social/",
};

/** Status sintético mínimo (forma real de Mastodon). */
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

test("dedup: el mismo uri con id y url locales distintos → misma key", () => {
  const adapter = loadMastodon();

  // Mismo estado federado visto desde dos instancias: la `uri` canónica es la
  // misma; el `id` local y el permalink cambian.
  const enA = makeStatus({
    id: "117716163347154795",
    uri: "https://mastodon.social/users/enriquesantiago/statuses/117716163347154795",
    url: "https://mastodon.social/@enriquesantiago/117716163347154795",
  });
  const enB = makeStatus({
    id: "109300000000000099",
    uri: "https://mastodon.social/users/enriquesantiago/statuses/117716163347154795",
    url: "https://otra.example/@enriquesantiago/109300000000000099",
  });

  const postA = adapter.normalize(enA, CTX);
  const postB = adapter.normalize(enB, CTX);

  assert.ok(postA && postB);
  assert.notEqual(postA.id, postB.id, "los ids locales difieren");
  assert.notEqual(postA.url, postB.url, "los permalinks difieren");

  const expected = "mastodon:https://mastodon.social/users/enriquesantiago/statuses/117716163347154795";
  assert.equal(postA.key, expected);
  assert.equal(postB.key, expected);
  assert.equal(adapter.dedupKey(postA), adapter.dedupKey(postB));
  assert.equal(adapter.dedupKey(postA), expected);
});

test("dedup: dos respuestas con el mismo estado producen una sola clave", () => {
  const adapter = loadMastodon();
  const uri = "https://mastodon.social/users/x/statuses/77";
  const first = adapter.normalize(makeStatus({ id: "77", uri, url: "https://mastodon.social/@x/77" }), CTX);
  const second = adapter.normalize(
    makeStatus({ id: "9001", uri, url: "https://espejo.example/@x/9001" }),
    CTX
  );

  const keys = new Set([adapter.dedupKey(first), adapter.dedupKey(second)]);
  assert.equal(keys.size, 1);
  assert.equal([...keys][0], "mastodon:" + uri);
});

test("dedup: la uri del wrapper …/activity nunca es clave (home-reblog)", async () => {
  const adapter = loadMastodon();
  const { body } = await loadFixture("mastodon", "home-reblog");
  const raw = JSON.parse(body);
  const wrapper = raw.find((status) => status.reblog);

  assert.ok(wrapper, "el fixture debe traer un reblog");
  assert.match(wrapper.uri, /\/activity$/, "el wrapper real termina en /activity");
  assert.equal(wrapper.url, null, "el wrapper real trae url:null");

  const natives = adapter.extract(adapter.parse(body, CTX), CTX).natives;
  const repostNative = natives.find((native) => native.reblog);
  assert.ok(repostNative, "extract debe emitir el reblog");

  const post = adapter.normalize(repostNative, CTX);
  assert.ok(post);
  assert.equal(post.kind, "repost");
  assert.equal(post.key, "mastodon:" + wrapper.reblog.uri);
  assert.notEqual(post.key, "mastodon:" + wrapper.uri);
  assert.ok(post.key.indexOf("/activity") === -1, "la clave no contiene /activity");
  assert.equal(adapter.dedupKey(post), post.key);
});

test("dedup: dedupKey no lanza y devuelve \"\" sin key", () => {
  const adapter = loadMastodon();
  assert.equal(adapter.dedupKey(null), "");
  assert.equal(adapter.dedupKey(undefined), "");
  assert.equal(adapter.dedupKey({}), "");
  assert.equal(adapter.dedupKey({ key: 42 }), "");
});
