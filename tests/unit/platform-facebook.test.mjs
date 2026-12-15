import test from "node:test";
import assert from "node:assert/strict";
import { loadExtension, plain } from "../helpers/load-extension.mjs";

/**
 * Adaptador de Facebook sobre el contrato de SPEC-003 (tarea 3: registro,
 * `network`, `parse` y `extract`).
 *
 * Orden mínimo de scripts que necesita el adaptador tal como lo carga el
 * manifest: namespace → registry → config → parsers de Facebook →
 * dispatcher/stats → el `index.js` del adaptador (que se registra solo).
 */
const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/config.js",
  "lib/platforms/facebook/graphql-parser.js",
  "lib/platforms/facebook/post-extractor.js",
  "lib/platforms/facebook/reels-parser.js",
  "lib/post-dispatcher.js",
  "lib/stats.js",
  "lib/platforms/facebook/index.js",
];

/** Cuerpo sintético del visor de Reels: marcador de stream incremental ($defer$). */
const REELS_BODY =
  '{"data":{"video_feed_unit_feed":{"edges":[]}},"path":["data","video_feed_unit_feed"],"label":"$defer$"}';

/** Carga el adaptador de Facebook y comprueba que quedó registrado. */
function loadFacebook() {
  const { ctx } = loadExtension({ scripts: SCRIPTS });
  const adapter = ctx.SC.registry.get("facebook");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'facebook'");
  return adapter;
}

test("facebook: se registra en SC.registry con id y label", () => {
  const adapter = loadFacebook();
  assert.equal(adapter.id, "facebook");
  assert.equal(adapter.label, "Facebook");
});

test("facebook: hosts son los permalinks de Facebook (sin Instagram)", () => {
  const adapter = loadFacebook();
  assert.deepEqual(plain(adapter.hosts), [
    "facebook.com",
    "www.facebook.com",
    "m.facebook.com",
    "web.facebook.com",
    "fb.com",
    "fb.watch",
    "fbcdn.net",
  ]);
});

test("facebook: network declara los 4 patrones de URL de Facebook y solo POST", () => {
  const adapter = loadFacebook();
  const net = adapter.network;
  assert.ok(net, "el adaptador debe declarar network");
  assert.equal(net.urls.length, 4);
  for (const url of net.urls) {
    assert.match(url, /facebook\.com/, `patrón inesperado: ${url}`);
    assert.doesNotMatch(url, /instagram\.com/);
  }
  assert.deepEqual(plain(net.methods), ["POST"]);
  assert.deepEqual(plain(net.ignored), []);
  assert.equal(typeof net.operation, "function");
});

test("facebook: network.operation lee fb_api_req_friendly_name de requestBody.formData", () => {
  const adapter = loadFacebook();
  const operation = adapter.network.operation({
    url: "https://www.facebook.com/api/graphql/",
    requestBody: {
      formData: [
        { key: "doc_id", value: "999" },
        { key: "fb_api_req_friendly_name", value: "FeedQuery" },
      ],
    },
  });
  assert.equal(operation, "FeedQuery");
});

test("facebook: network.operation lee fb_api_req_friendly_name de requestBody.raw", () => {
  const adapter = loadFacebook();
  const bytes = new TextEncoder().encode(
    "fb_api_req_friendly_name=FriendsQuery&doc_id=123"
  );
  const operation = adapter.network.operation({
    url: "https://www.facebook.com/api/graphql/",
    requestBody: { raw: bytes.buffer },
  });
  assert.equal(operation, "FriendsQuery");
});

test("facebook: network.operation cae al doc_id de la URL", () => {
  const adapter = loadFacebook();
  const operation = adapter.network.operation({
    url: "https://www.facebook.com/api/graphql/?doc_id=2468",
    requestBody: { formData: [] },
  });
  assert.equal(operation, "2468");
});

test("facebook: network.operation cae al último segmento del path", () => {
  const adapter = loadFacebook();
  const operation = adapter.network.operation({
    url: "https://www.facebook.com/api/graphql/",
  });
  assert.equal(operation, "graphql");
});

test("facebook: network.operation nunca lanza; sin datos devuelve 'unknown'", () => {
  const adapter = loadFacebook();
  assert.equal(adapter.network.operation(null), "unknown");
  assert.equal(adapter.network.operation({}), "unknown");
  assert.equal(adapter.network.operation("basura"), "unknown");
  assert.equal(adapter.network.operation({ url: "no-es-una-url" }), "unknown");
  assert.equal(
    adapter.network.operation({ url: "x", requestBody: { formData: null, raw: null } }),
    "unknown"
  );
});

test("facebook: parse de Relay JSON devuelve kind 'graphql' y un fragmento", () => {
  const adapter = loadFacebook();
  const parsed = adapter.parse('{"data":{"node":{}}}', { operation: "FeedQuery" });
  assert.equal(parsed.kind, "graphql");
  assert.equal(parsed.fragments.length, 1);
  assert.deepEqual(plain(parsed.fragments[0]), { data: { node: {} } });
  assert.equal(parsed.raw, '{"data":{"node":{}}}');
});

test("facebook: parse reconoce el visor de Reels por la firma del cuerpo", () => {
  const adapter = loadFacebook();
  const parsed = adapter.parse(REELS_BODY, { operation: "AlgoQuery" });
  assert.equal(parsed.kind, "reels");
  assert.ok(Array.isArray(parsed.fragments), "fragments debe ser un array");
  assert.equal(parsed.raw, REELS_BODY);
});

test("facebook: parse reconoce el visor de Reels por el nombre de la operación", () => {
  for (const operation of [
    "FBUnifiedVideoContainerQuery",
    "UnifiedVideoMediaQuery",
    "ReelsFeedQuery",
    "FB_Reels_Query",
  ]) {
    const adapter = loadFacebook();
    const parsed = adapter.parse('{"data":{}}', { operation });
    assert.equal(parsed.kind, "reels", `debe ser reels con la operación ${operation}`);
  }
});

test("facebook: parse de un cuerpo vacío o no string no lanza y no inventa fragmentos", () => {
  const adapter = loadFacebook();
  for (const raw of ["", null, undefined, 42, {}, [], "   "]) {
    const parsed = adapter.parse(raw, {});
    assert.equal(parsed.kind, "graphql");
    assert.deepEqual(plain(parsed.fragments), []);
    assert.equal(parsed.raw, "");
  }
});

test("facebook: extract de un graphql sin fragmentos devuelve vacío", () => {
  const adapter = loadFacebook();
  const extracted = adapter.extract(
    { kind: "graphql", fragments: [], raw: "" },
    { operation: "X" }
  );
  // T6c: el diagnóstico vacío es `fragments: 0` y el analizador no cuenta nada.
  assert.deepEqual(plain(extracted), {
    natives: [],
    comments: [],
    diagnostics: { fragments: 0, containers: 0, directStories: 0 },
  });
});

test("facebook: extract de basura nunca lanza y no devuelve nativos", () => {
  const adapter = loadFacebook();
  for (const parsed of [null, {}, { fragments: [null, 1, "x"] }, { kind: "reels" }]) {
    const extracted = adapter.extract(parsed, {});
    assert.deepEqual(plain(extracted.natives), []);
    assert.ok(Array.isArray(extracted.comments), "comments debe ser siempre un array");
  }
});

test("facebook: extract (graphql) devuelve el par natives/comments del contrato", () => {
  const adapter = loadFacebook();
  const extracted = adapter.extract(
    { kind: "graphql", fragments: [{ data: { node: {} } }], raw: "" },
    { operation: "FeedQuery" }
  );
  assert.ok(Array.isArray(extracted.natives));
  assert.ok(Array.isArray(extracted.comments));
});

test("facebook: extract informa del diagnóstico de contenedores y stories (T6c)", () => {
  const adapter = loadFacebook();
  const extracted = adapter.extract(
    {
      kind: "graphql",
      fragments: [{ data: { node: { edges: [{ node: { __typename: "Story" } }] } } }],
      raw: "",
    },
    { operation: "FeedQuery" }
  );

  assert.deepEqual(plain(extracted.diagnostics), {
    fragments: 1,
    containers: 1,
    directStories: 1,
  });
});

test("facebook: extract de reels informa solo del número de fragmentos (T6c)", () => {
  const adapter = loadFacebook();
  const extracted = adapter.extract(
    { kind: "reels", fragments: [{ post_id: "1" }, { post_id: "2" }], raw: "" },
    { operation: "FBUnifiedVideoContainerQuery" }
  );

  // Los nodos de reel no son documentos Relay: `analyze` no aplica.
  assert.deepEqual(plain(extracted.diagnostics), { fragments: 2 });
});

test("facebook: normalize, validate, dedupKey y legacyPayload ya no delegan en el dispatcher (T4)", () => {
  const adapter = loadFacebook();
  const native = { id: "1", text: "hola" };

  // Sin URL publica no hay registro canonico (normalize devuelve null).
  assert.equal(adapter.normalize(native), null);
  // El legacy sigue siendo el nativo tal cual, por identidad.
  assert.equal(adapter.legacyPayload(native, native), native);
  // validate y dedupKey son propios y se caracterizan en
  // tests/unit/platform-facebook-normalize.test.mjs.
  assert.equal(plain(adapter.validate(null, "")).valid, false);
  assert.equal(
    adapter.dedupKey({ permalink_url: "https://www.facebook.com/reel/2075166653360745" }, ""),
    "fb-reel:2075166653360745"
  );
});

// ------------------------------------------------------------------
// 11. Entrega: filePrefix y linkOnly (SPEC-004 §4.5)
// ------------------------------------------------------------------

test("facebook: declara filePrefix \"fb\" (el sink no adivina la red)", () => {
  const adapter = loadFacebook();
  assert.equal(adapter.filePrefix, "fb");
  assert.equal(typeof adapter.linkOnly, "function");
});

test("facebook.linkOnly: reel inservible (sin autor ni métricas) → URL del reel", () => {
  const adapter = loadFacebook();

  assert.equal(
    adapter.linkOnly(
      { permalink_url: "https://m.facebook.com/reel/42/", author: { id: "unknown", name: "Unknown" } },
      null,
      "https://m.facebook.com/reel/42/"
    ),
    "https://www.facebook.com/reel/42"
  );

  // Sin permalink se deduce del adjunto de tipo video/reel con id numérico.
  assert.equal(
    adapter.linkOnly(
      { attachments: [{ type: "Reel", id: "77" }] },
      null,
      "https://www.facebook.com/1/"
    ),
    "https://www.facebook.com/reel/77"
  );

  // Un id de foto también es numérico: no puede inventarse un /reel/<id>.
  assert.equal(
    adapter.linkOnly(
      { attachments: [{ type: "Photo", id: "77" }] },
      null,
      "https://www.facebook.com/1/"
    ),
    "https://www.facebook.com/1/"
  );
});

test("facebook.linkOnly: concha vacía → URL del post", () => {
  const adapter = loadFacebook();

  assert.equal(
    adapter.linkOnly({ id: "1" }, null, "https://www.facebook.com/groups/1/posts/1/"),
    "https://www.facebook.com/groups/1/posts/1/"
  );
});

test("facebook.linkOnly: con contenido → null (se envía el JSON)", () => {
  const adapter = loadFacebook();

  const conTexto = { text: "hola", permalink_url: "https://www.facebook.com/reel/42" };
  assert.equal(adapter.linkOnly(conTexto, null, conTexto.permalink_url), null);

  const conMetricas = {
    author: { id: "unknown", name: "Unknown" },
    reaction_count: 38000,
    permalink_url: "https://www.facebook.com/reel/42",
  };
  assert.equal(adapter.linkOnly(conMetricas, null, conMetricas.permalink_url), null);

  const conAdjuntoReal = {
    attachments: [{ type: "video", url: "https://video.example/x.mp4" }],
  };
  assert.equal(
    adapter.linkOnly(conAdjuntoReal, null, "https://www.facebook.com/1/"),
    null
  );
});

test("facebook.linkOnly: es pura y nunca lanza (JSON como camino seguro)", () => {
  const adapter = loadFacebook();

  // Un payload que no es un objeto cuenta como concha vacía, igual que en la
  // v2.16 (`_isEmptyShell` devolvía `true`): se manda la URL, pero sin lanzar.
  assert.doesNotThrow(() => adapter.linkOnly(null, null, "https://www.facebook.com/x"));
  assert.doesNotThrow(() => adapter.linkOnly("no soy un post", null, "https://www.facebook.com/x"));

  // El caso que sí debe caer en JSON.
  assert.equal(adapter.linkOnly({ text: "hola" }, null, "https://www.facebook.com/x"), null);

  const bomba = {};
  Object.defineProperty(bomba, "permalink_url", {
    get() {
      throw new Error("boom");
    },
  });
  assert.doesNotThrow(() => adapter.linkOnly(bomba, null, "https://www.facebook.com/x"));
  assert.equal(adapter.linkOnly(bomba, null, "https://www.facebook.com/x"), null);
});
