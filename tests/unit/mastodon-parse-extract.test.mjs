/**
 * Mastodon — parse + extract (SPEC-021 T4).
 * ==========================================
 * Pruebas contra las 6 respuestas reales saneadas y casos sintéticos inline
 * (visibilidad, reblog inválido, quote anidada). Sin red.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";
import { loadFixture } from "../helpers/fixtures.mjs";

// ------------------------------------------------------------------
// Carga del adaptador
// ------------------------------------------------------------------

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
  surface: "feed",
  via: "network",
  page_url: "https://mastodon.social/",
};

function pipeline(adapter, body, ctx = CTX) {
  const parsed = adapter.parse(body, ctx);
  return { parsed, extracted: adapter.extract(parsed, ctx) };
}

async function fixture(name) {
  const { body } = await loadFixture("mastodon", name);
  return body;
}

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

// ==================================================================
// parse
// ==================================================================

test("parse: array de Status (timelines/home) → un fragmento por estado", async () => {
  const adapter = loadMastodon();
  const parsed = adapter.parse(await fixture("home-reblog"), CTX);
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 2);
});

test("parse: Status suelto (statuses/:id) → un fragmento", async () => {
  const adapter = loadMastodon();
  const parsed = adapter.parse(await fixture("status-detail"), CTX);
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.equal(parsed.fragments[0].id, "117716163347154795");
});

test("parse: contexto {ancestors, descendants} → ambos en fragments", async () => {
  const adapter = loadMastodon();
  const parsed = adapter.parse(await fixture("status-context"), CTX);
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 2);
});

test("parse: búsqueda {statuses} (sintética) → fragments de statuses", async () => {
  const adapter = loadMastodon();
  const parsed = adapter.parse(await fixture("search-synthetic"), CTX);
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.equal(parsed.fragments[0].id, "109300000000000002");
});

test("parse: cuerpo inválido → kind unknown y sin fragmentos", () => {
  const adapter = loadMastodon();
  const parsed = adapter.parse("esto no es JSON", CTX);
  assert.equal(parsed.kind, "unknown");
  assert.deepEqual(plain(parsed.fragments), []);
});

test("parse: objeto de error JSON → sin fragmentos (no lanza)", () => {
  const adapter = loadMastodon();
  const parsed = adapter.parse('{"error":"Record not found"}', CTX);
  assert.equal(parsed.kind, "json");
  assert.deepEqual(plain(parsed.fragments), []);
});

test("parse: entrada vacía o no-string → sin fragmentos (no lanza)", () => {
  const adapter = loadMastodon();
  assert.deepEqual(plain(adapter.parse("", CTX).fragments), []);
  assert.deepEqual(plain(adapter.parse(null, CTX).fragments), []);
  assert.deepEqual(plain(adapter.parse(42, CTX).fragments), []);
});

// ==================================================================
// extract — fixtures reales
// ==================================================================

test("extract: home-reblog → 2 estados; el wrapper emite el reblog, no la /activity", async () => {
  const adapter = loadMastodon();
  const { extracted } = pipeline(adapter, await fixture("home-reblog"));

  assert.equal(extracted.natives.length, 2);
  const reblog = extracted.natives.find((n) => n.reblog);
  assert.ok(reblog, "debe haber un nativo de reblog");

  // Identidad y URL del estado efectivo, no del wrapper.
  assert.ok(reblog.uri.indexOf("/activity") === -1);
  assert.equal(reblog.permalinkUrl, reblog.reblog.url);
  assert.ok(reblog.permalinkUrl);
  assert.ok(reblog.permalinkUrl.indexOf("/activity") === -1);

  // El booster es la cuenta del wrapper.
  assert.ok(reblog.booster && reblog.booster.acct);
  assert.match(String(reblog.booster.acct), /rober/);
  assert.notEqual(reblog.booster.acct, reblog.account.acct);

  // El estado simple con hashtags llega aparte.
  assert.ok(extracted.natives.some((n) => Array.isArray(n.tags) && n.tags.length > 0));
});

test("extract: status-detail → 1 estado con URL canónica", async () => {
  const adapter = loadMastodon();
  const { extracted } = pipeline(adapter, await fixture("status-detail"));

  assert.equal(extracted.natives.length, 1);
  assert.equal(extracted.natives[0].id, "117716163347154795");
  assert.equal(
    extracted.natives[0].permalinkUrl,
    "https://mastodon.social/@enriquesantiago/117716163347154795"
  );
});

test("extract: contexto → 2 descendientes (ancestors vacío)", async () => {
  const adapter = loadMastodon();
  const { extracted } = pipeline(adapter, await fixture("status-context"));

  assert.equal(extracted.natives.length, 2);
  for (const native of extracted.natives) {
    assert.ok(native.in_reply_to_id, "cada descendiente responde a algo");
  }
});

test("extract: tag-timeline → 2 estados", async () => {
  const adapter = loadMastodon();
  const { extracted } = pipeline(adapter, await fixture("tag-timeline"));
  assert.equal(extracted.natives.length, 2);
});

test("extract: account-statuses → 1 estado", async () => {
  const adapter = loadMastodon();
  const { extracted } = pipeline(adapter, await fixture("account-statuses"));
  assert.equal(extracted.natives.length, 1);
});

test("extract: trends-statuses → 3 estados; el quote no duplica el citado", async () => {
  const adapter = loadMastodon();
  const { extracted } = pipeline(adapter, await fixture("trends-statuses"));

  assert.equal(extracted.natives.length, 3);
  const quote = extracted.natives.find((n) => n.quote && n.quote.quoted_status);
  assert.ok(quote, "debe haber un estado con quote aceptada");
  // El estado citado no se emitió como candidato aparte.
  assert.equal(extracted.natives.filter((n) => n.id === quote.quote.quoted_status.id).length, 0);
});

// ==================================================================
// extract — casos de borde sintéticos
// ==================================================================

test("extract: private y direct se descartan (public/unlisted se conservan)", () => {
  const adapter = loadMastodon();
  const fragments = [
    makeStatus({ id: "p1", uri: "https://x/1", visibility: "private" }),
    makeStatus({ id: "d1", uri: "https://x/2", visibility: "direct" }),
    makeStatus({ id: "u1", uri: "https://x/3", visibility: "unlisted" }),
    makeStatus({ id: "o1", uri: "https://x/4", visibility: "public" }),
  ];
  const out = adapter.extract({ kind: "json", fragments }, CTX);

  assert.equal(out.natives.length, 2);
  assert.equal(out.diagnostics.hidden, 2);
  assert.deepEqual(
    plain(out.natives.map((n) => n.visibility).sort()),
    ["public", "unlisted"]
  );
});

test("extract: reblog sin uri/account en el anidado se descarta (no se inventa)", () => {
  const adapter = loadMastodon();
  const wrapper = makeStatus({
    id: "w1",
    uri: "https://mastodon.social/users/b/statuses/5/activity",
    url: null,
    content: "",
    reblog: { id: "r1", account: null, created_at: "2026-12-02T10:00:00.000Z" },
  });
  const out = adapter.extract({ kind: "json", fragments: [wrapper] }, CTX);

  assert.equal(out.natives.length, 0);
  assert.equal(out.diagnostics.discarded, 1);
});

test("extract: quote anidada no se emite como candidato", () => {
  const adapter = loadMastodon();
  const quoted = makeStatus({ id: "q2", uri: "https://x/quoted/2", url: "https://x/@q/2" });
  const outer = makeStatus({
    id: "q1",
    uri: "https://x/outer/1",
    url: "https://x/@q/1",
    quote: { state: "accepted", quoted_status: quoted },
  });
  const out = adapter.extract({ kind: "json", fragments: [outer] }, CTX);

  assert.equal(out.natives.length, 1);
  assert.equal(out.natives[0].id, "q1");
});

test("extract: dedup por uri dentro de la misma respuesta", () => {
  const adapter = loadMastodon();
  const one = makeStatus({ id: "1", uri: "https://x/statuses/1" });
  const out = adapter.extract({ kind: "json", fragments: [one, one] }, CTX);

  assert.equal(out.natives.length, 1);
  assert.equal(out.diagnostics.duplicates, 1);
});

test("extract: diagnostics cuenta fragmentos, candidatos y emitidos", async () => {
  const adapter = loadMastodon();
  const { extracted } = pipeline(adapter, await fixture("status-context"));

  assert.equal(extracted.diagnostics.fragments, 2);
  assert.equal(extracted.diagnostics.candidates, 2);
  assert.equal(extracted.diagnostics.emitted, 2);
});

test("extract: nunca lanza con entradas raras", () => {
  const adapter = loadMastodon();
  for (const input of [null, undefined, "x", 42, {}, [], { fragments: null }]) {
    const out = adapter.extract(input, CTX);
    assert.ok(Array.isArray(out.natives));
    assert.deepEqual(plain(out.natives), []);
  }
});
