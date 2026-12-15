/**
 * X (Twitter) — Tests de `parse` y `extract` (SPEC-011 T2).
 * =========================================================
 * Cubre el recorrido DFS de las respuestas GraphQL reales: items, módulos,
 * cursores, envoltorio de visibilidad, tombstones, promocionados y duplicados.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";
import { loadXFixture } from "../helpers/x-fixtures.mjs";

const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/platforms/x/index.js",
];

/** Carga el adaptador de X y devuelve `{ ctx, adapter }`. */
function loadX() {
  const { ctx } = loadExtension({ scripts: SCRIPTS });
  const adapter = ctx.SC.registry.get("x");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'x'");
  return { ctx, adapter };
}

/** Envuelve un `tweet_results.result` en un item de timeline mínimo. */
function makeItem(result, itemContentExtra) {
  const itemContent = {
    itemType: "TimelineTweet",
    __typename: "TimelineTweet",
    tweet_results: { result: result },
  };
  if (itemContentExtra) Object.assign(itemContent, itemContentExtra);
  return {
    entryId: "tweet-x",
    content: {
      entryType: "TimelineTimelineItem",
      __typename: "TimelineTimelineItem",
      itemContent: itemContent,
    },
  };
}

/** Extrae de un fragmento suelto (sin pasar por la red). */
function extractFragment(adapter, fragment, ctx) {
  return adapter.extract({ kind: "json", fragments: [fragment], raw: "" }, ctx || {});
}

/** ids de los sobres nativos. */
function ids(result) {
  return result.natives.map((n) => n.tweet && n.tweet.rest_id);
}

// ------------------------------------------------------------------
// 1. Fixtures reales de envoltorio (CA-1, CA-2, CA-3)
// ------------------------------------------------------------------

test("x extract: home-timeline → 2 nativos y los cursores no producen nada", async () => {
  const { adapter } = loadX();
  const { data, body } = await loadXFixture("home-timeline");
  const parsed = adapter.parse(body, { operation: "HomeTimeline" });
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);

  const result = adapter.extract(parsed, { operation: "HomeTimeline" });
  assert.deepEqual(plain(ids(result)), ["2123473877892317550", "2123103553648537906"]);
  assert.equal(result.comments.length, 0);
  assert.equal(result.diagnostics.tombstones, 0);
  assert.equal(result.diagnostics.malformed, 0);
  assert.equal(result.diagnostics.surfaces.feed, 2);

  for (const native of result.natives) {
    assert.equal(native.operation, "HomeTimeline");
    assert.equal(native.surface, "feed");
    assert.ok(native.tweet.legacy, "el sobre nativo lleva el Tweet real en `tweet`");
  }
});

test("x extract: el retuit de home-timeline no está promocionado", async () => {
  const { adapter } = loadX();
  const { body } = await loadXFixture("home-timeline");
  const result = adapter.extract(
    adapter.parse(body, { operation: "HomeTimeline" }),
    { operation: "HomeTimeline" }
  );
  const retuit = result.natives.find((n) => n.tweet.rest_id === "2123473877892317550");
  assert.ok(retuit, "debe existir el nativo del retuit");
  assert.equal(retuit.promoted, false);
});

test("x extract: tweet-detail → 3 nativos (1 item + 2 módulos)", async () => {
  const { adapter } = loadX();
  const { body } = await loadXFixture("tweet-detail");
  const result = adapter.extract(
    adapter.parse(body, { operation: "TweetDetail" }),
    { operation: "TweetDetail" }
  );
  assert.deepEqual(plain(ids(result)), [
    "2122966627129909757",
    "2123010642005180745",
    "2123010751300620533",
  ]);
  for (const native of result.natives) {
    assert.equal(native.surface, "detail");
    assert.equal(native.operation, "TweetDetail");
  }
  assert.equal(result.diagnostics.surfaces.detail, 3);
});

test("x extract: user-originals → 1 nativo con surface profile", async () => {
  const { adapter } = loadX();
  const { body } = await loadXFixture("user-originals");
  const result = adapter.extract(
    adapter.parse(body, { operation: "UserOriginalsTimeline" }),
    { operation: "UserOriginalsTimeline" }
  );
  assert.deepEqual(plain(ids(result)), ["2123088493429641574"]);
  assert.equal(result.natives[0].surface, "profile");
});

test("x extract: search-timeline → 1 nativo con surface search", async () => {
  const { adapter } = loadX();
  const { body } = await loadXFixture("search-timeline");
  const result = adapter.extract(
    adapter.parse(body, { operation: "SearchTimeline" }),
    { operation: "SearchTimeline" }
  );
  assert.deepEqual(plain(ids(result)), ["2123476806640541841"]);
  assert.equal(result.natives[0].surface, "search");
});

test("x extract: tweet-tombstone → 0 nativos y diagnostics.tombstones === 1", async () => {
  const { adapter } = loadX();
  const { body } = await loadXFixture("tweet-tombstone");
  const result = adapter.extract(
    adapter.parse(body, { operation: "TweetDetail" }),
    { operation: "TweetDetail" }
  );
  assert.equal(result.natives.length, 0);
  assert.equal(result.diagnostics.tombstones, 1);
});

// ------------------------------------------------------------------
// 2. Envoltorio de visibilidad y promocionados
// ------------------------------------------------------------------

test("x extract: TweetWithVisibilityResults se desenvuelve y emite el tweet interno", async () => {
  const { adapter } = loadX();
  const { data } = await loadXFixture("tweet-cases");
  const inner = data.text;
  const wrapped = {
    __typename: "TweetWithVisibilityResults",
    tweet: inner,
    tombstone: null,
  };
  const result = extractFragment(adapter, makeItem(wrapped), { operation: "HomeTimeline" });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].tweet.rest_id, inner.rest_id);
  assert.equal(result.diagnostics.malformed, 0);
});

test("x extract: promotedMetadata marca promoted:true", async () => {
  const { adapter } = loadX();
  const { data } = await loadXFixture("tweet-cases");
  const result = extractFragment(
    adapter,
    makeItem(data.text, { promotedMetadata: { advertiser_results: { result: { rest_id: "1" } } } }),
    { operation: "HomeTimeline" }
  );
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].promoted, true);
});

// ------------------------------------------------------------------
// 3. Duplicados y subárboles que no se emiten
// ------------------------------------------------------------------

test("x extract: el mismo rest_id dos veces en la respuesta → 1 solo nativo", async () => {
  const { adapter } = loadX();
  const { data } = await loadXFixture("tweet-cases");
  const fragment = {
    data: {
      entries: [makeItem(data.text), makeItem(data.text)],
    },
  };
  const result = extractFragment(adapter, fragment, { operation: "HomeTimeline" });
  assert.equal(result.natives.length, 1);
  assert.equal(result.natives[0].tweet.rest_id, data.text.rest_id);
});

test("x extract: el original de un retuit no se emite como nativo aparte", async () => {
  const { adapter } = loadX();
  const { data } = await loadXFixture("tweet-cases");
  const original = JSON.parse(JSON.stringify(data.text));
  original.rest_id = "1111111111111111111";
  original.legacy.id_str = "1111111111111111111";

  const container = JSON.parse(JSON.stringify(data.text));
  container.rest_id = "2222222222222222222";
  container.legacy.id_str = "2222222222222222222";
  container.legacy.retweeted_status_result = { result: original };

  const result = extractFragment(adapter, makeItem(container), { operation: "HomeTimeline" });
  assert.deepEqual(plain(ids(result)), ["2222222222222222222"]);
});

test("x extract: el tweet citado no se emite como nativo aparte", async () => {
  const { adapter } = loadX();
  const { data } = await loadXFixture("tweet-cases");
  const quoted = JSON.parse(JSON.stringify(data.text));
  quoted.rest_id = "3333333333333333333";
  quoted.legacy.id_str = "3333333333333333333";

  const container = JSON.parse(JSON.stringify(data.quote));
  container.legacy.quoted_status_result = { result: quoted };

  const result = extractFragment(adapter, makeItem(container), { operation: "HomeTimeline" });
  assert.deepEqual(plain(ids(result)), [data.quote.rest_id]);
  assert.ok(
    result.natives[0].tweet.legacy.quoted_status_result,
    "el resultado citado sigue en el tweet para que T3 hidrate `original`"
  );
});

test("x extract: note_tweet no se emite como nativo", async () => {
  const { adapter } = loadX();
  const { data } = await loadXFixture("tweet-cases");
  const result = extractFragment(adapter, makeItem(data.note), { operation: "HomeTimeline" });
  assert.deepEqual(plain(ids(result)), [data.note.rest_id]);
});

// ------------------------------------------------------------------
// 4. Tolerancia (RNF-1)
// ------------------------------------------------------------------

test("x extract: entradas basura no lanzan y no producen nativos", () => {
  const { adapter } = loadX();
  const inputs = [
    null,
    undefined,
    {},
    { data: {} },
    "string",
    { kind: "json", fragments: [] },
    { kind: "json", fragments: [null, 42, "x", []] },
  ];
  for (const input of inputs) {
    let result;
    assert.doesNotThrow(() => {
      result = adapter.extract(input, {});
    }, `extract no debe lanzar con ${JSON.stringify(input)}`);
    assert.deepEqual(plain(result.natives), []);
    assert.deepEqual(plain(result.comments), []);
    assert.equal(result.diagnostics.tombstones, 0);
    assert.equal(result.diagnostics.malformed, 0);
  }
});

test("x extract: un Tweet sin legacy o sin rest_id cuenta como malformed", () => {
  const { adapter } = loadX();
  const fragment = {
    data: {
      entries: [
        makeItem({ __typename: "Tweet", rest_id: "1" }),
        makeItem({ __typename: "Tweet", legacy: {} }),
      ],
    },
  };
  const result = extractFragment(adapter, fragment, { operation: "HomeTimeline" });
  assert.equal(result.natives.length, 0);
  assert.equal(result.diagnostics.malformed, 2);
});

test("x extract: surface/operation salen del ctx y caen en unknown si faltan", async () => {
  const { adapter } = loadX();
  const { data } = await loadXFixture("tweet-cases");
  const fragment = makeItem(data.text);

  const unknown = extractFragment(adapter, fragment, {});
  assert.equal(unknown.natives[0].surface, "unknown");
  assert.equal(unknown.natives[0].operation, "unknown");
  assert.equal(unknown.diagnostics.surfaces.unknown, 1);

  const other = extractFragment(adapter, fragment, { operation: "TweetResultByRestId" });
  assert.equal(other.natives[0].surface, "unknown");
  assert.equal(other.natives[0].operation, "TweetResultByRestId");
});

// ------------------------------------------------------------------
// 5. parse (RF-1)
// ------------------------------------------------------------------

test("x parse: JSON válido → 1 fragmento y raw intacto", async () => {
  const { adapter } = loadX();
  const { body } = await loadXFixture("home-timeline");
  const parsed = adapter.parse(body, {});
  assert.equal(parsed.kind, "json");
  assert.equal(parsed.fragments.length, 1);
  assert.equal(parsed.raw, body);
  assert.ok(parsed.fragments[0].data.home.home_timeline_urt);
});

test("x parse: \"null\" no es un fragmento útil", () => {
  const { adapter } = loadX();
  const parsed = adapter.parse("null", {});
  assert.equal(parsed.kind, "json");
  assert.deepEqual(plain(parsed.fragments), []);
});

test("x parse: cadena vacía y JSON roto → 0 fragmentos sin lanzar", () => {
  const { adapter } = loadX();
  for (const raw of ["", "   ", "{no json", "<html>500</html>"]) {
    let parsed;
    assert.doesNotThrow(() => {
      parsed = adapter.parse(raw, {});
    });
    assert.equal(parsed.kind, "json");
    assert.deepEqual(plain(parsed.fragments), []);
  }
});

test("x parse: tolera NDJSON de 2 líneas como robustez", () => {
  const { adapter } = loadX();
  const raw = JSON.stringify({ a: 1 }) + "\n" + JSON.stringify({ b: 2 });
  const parsed = adapter.parse(raw, {});
  assert.equal(parsed.kind, "ndjson");
  assert.deepEqual(plain(parsed.fragments), [{ a: 1 }, { b: 2 }]);
  assert.equal(parsed.raw, raw);
});

test("x parse: raw no-string no lanza y devuelve raw string", () => {
  const { adapter } = loadX();
  for (const raw of [null, undefined, 123, { a: 1 }, ["x"]]) {
    let parsed;
    assert.doesNotThrow(() => {
      parsed = adapter.parse(raw, {});
    });
    assert.equal(parsed.kind, "json");
    assert.deepEqual(plain(parsed.fragments), []);
    assert.equal(typeof parsed.raw, "string");
  }
});
