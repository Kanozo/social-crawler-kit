import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { loadExtension, plain, repoRoot } from "../helpers/load-extension.mjs";

/**
 * Adaptador de Instagram sobre el contrato de SPEC-003 (tarea 5): registro,
 * `network`, `parse`, `extract`, `validate`, `dedupKey`, `normalize` a `post@2`
 * y `legacyPayload`.
 *
 * `validate` y `dedupKey` son una EXTRACCIÓN del comportamiento de la v2.16,
 * así que la mayor parte de este archivo es caracterización: se comparan lado
 * a lado contra `PostDispatcher._validateInstagram` y
 * `PostDispatcher._dedupKey`.
 *
 * No hay fixtures reales de IG todavía (los traerá CA-3 de SPEC-002): todos los
 * casos son sintéticos.
 */

const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/config.js",
  "lib/platforms/facebook/graphql-parser.js",
  "lib/platforms/instagram/ig-post-extractor.js",
  "lib/post-dispatcher.js",
  "lib/stats.js",
  "lib/platforms/instagram/index.js",
];

/** Carga el adaptador de Instagram (y el dispatcher de referencia). */
function loadInstagram() {
  const { api, ctx } = loadExtension({ scripts: SCRIPTS });
  const adapter = ctx.SC.registry.get("instagram");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'instagram'");
  return { adapter, api, ctx, dispatcher: api.PostDispatcher };
}

/** Validador `post@2` real, con el schema del repo. */
function makePostValidator() {
  const schema = JSON.parse(
    fs.readFileSync(path.join(repoRoot, "schemas", "post.v2.schema.json"), "utf8")
  );
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  return ajv.compile(schema);
}

const validateSchema = makePostValidator();

/** Forma compacta de los errores de ajv para los mensajes de assert. */
const ajvErrors = (v) => JSON.stringify(v.errors || [], null, 2);

const UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

// ------------------------------------------------------------------
// 1. Registro: id, hosts y network
// ------------------------------------------------------------------

test("instagram: se registra en SC.registry con id y label", () => {
  const { adapter } = loadInstagram();
  assert.equal(adapter.id, "instagram");
  assert.equal(adapter.label, "Instagram");
});

test("instagram: hosts son los permalinks de Instagram (sin Facebook)", () => {
  const { adapter } = loadInstagram();
  assert.deepEqual(plain(adapter.hosts), [
    "instagram.com",
    "www.instagram.com",
    "instagr.am",
  ]);
});

test("instagram: network declara los patrones de GraphQL y solo POST", () => {
  const { adapter } = loadInstagram();
  const net = adapter.network;
  assert.ok(net, "el adaptador debe declarar network");
  assert.deepEqual(plain(net.urls), [
    "https://*.instagram.com/api/graphql*",
    "https://*.instagram.com/graphql/*",
  ]);
  for (const url of net.urls) {
    assert.match(url, /instagram\.com/, `patrón inesperado: ${url}`);
    assert.doesNotMatch(url, /facebook\.com/);
  }
  assert.deepEqual(plain(net.methods), ["POST"]);
  assert.deepEqual(plain(net.ignored), []);
  assert.equal(typeof net.operation, "function");
});

test("instagram: network.operation es el último segmento del path", () => {
  const { adapter } = loadInstagram();
  assert.equal(
    adapter.network.operation({ url: "https://www.instagram.com/api/graphql" }),
    "graphql"
  );
  assert.equal(
    adapter.network.operation({ url: "https://www.instagram.com/graphql/query/" }),
    "query"
  );
});

test("instagram: network.operation nunca lanza; sin URL válida devuelve 'unknown'", () => {
  const { adapter } = loadInstagram();
  assert.equal(adapter.network.operation(null), "unknown");
  assert.equal(adapter.network.operation({}), "unknown");
  assert.equal(adapter.network.operation("basura"), "unknown");
  assert.equal(adapter.network.operation({ url: "no-es-una-url" }), "unknown");
  assert.equal(adapter.network.operation({ url: "https://www.instagram.com/" }), "unknown");
});

// ------------------------------------------------------------------
// 2. parse
// ------------------------------------------------------------------

test("instagram: parse de un JSON devuelve kind 'graphql' y un fragmento", () => {
  const { adapter } = loadInstagram();
  const body = '{"data":{"xig_polaris_media":{}}}';
  const parsed = adapter.parse(body, { operation: "graphql" });
  assert.equal(parsed.kind, "graphql");
  assert.equal(parsed.fragments.length, 1);
  assert.deepEqual(plain(parsed.fragments[0]), { data: { xig_polaris_media: {} } });
  assert.equal(parsed.raw, body);
});

test("instagram: parse de NDJSON devuelve un fragmento por línea", () => {
  const { adapter } = loadInstagram();
  const body = '{"data":{"a":1}}\n{"data":{"b":2}}\n';
  const parsed = adapter.parse(body, {});
  assert.equal(parsed.kind, "graphql");
  assert.equal(parsed.fragments.length, 2);
});

test("instagram: parse de un cuerpo vacío o no string no lanza y no inventa fragmentos", () => {
  const { adapter } = loadInstagram();
  for (const raw of ["", null, undefined, 42, {}, [], "   "]) {
    const parsed = adapter.parse(raw, {});
    assert.equal(parsed.kind, "graphql");
    assert.deepEqual(plain(parsed.fragments), []);
    assert.equal(parsed.raw, "");
  }
});

// ------------------------------------------------------------------
// 3. extract
// ------------------------------------------------------------------

/** Nodo media crudo de Instagram (forma `/api/graphql`, sin envoltorio SSR). */
function mediaNode(overrides = {}) {
  return {
    pk: "3399887766",
    code: "ABC123",
    media_type: 1,
    taken_at: 1762550580,
    like_count: 7,
    comment_count: 1,
    user: { pk: "42", username: "maria.perez", full_name: "Maria Perez", is_verified: false },
    image_versions2: { candidates: [{ url: "https://cdn/1.jpg", width: 1080, height: 1080 }] },
    caption: { text: "Hola mundo" },
    ...overrides,
  };
}

/** Fragmento Relay con el media envuelto como lo sirve Instagram (SSR/xig). */
function mediaFragment(node = mediaNode()) {
  return { data: { xig_polaris_media: { if_not_gated_logged_out: node } } };
}

test("instagram: extract de un graphql sin fragmentos devuelve vacío", () => {
  const { adapter } = loadInstagram();
  const extracted = adapter.extract(
    { kind: "graphql", fragments: [], raw: "" },
    { operation: "graphql" }
  );
  // T6c: la bolsa de diagnóstico solo aporta el número de fragmentos.
  assert.deepEqual(plain(extracted), {
    natives: [],
    comments: [],
    diagnostics: { fragments: 0 },
  });
});

test("instagram: extract de basura nunca lanza y no devuelve nativos", () => {
  const { adapter } = loadInstagram();
  for (const parsed of [null, undefined, {}, { fragments: [null, 1, "x"] }, { kind: "graphql" }]) {
    const extracted = adapter.extract(parsed, {});
    assert.deepEqual(plain(extracted.natives), []);
    assert.ok(Array.isArray(extracted.comments), "comments debe ser siempre un array");
    assert.deepEqual(plain(extracted.comments), []);
  }
});

test("instagram: extract delega en IgPostExtractor.extractFromFragments", () => {
  const { adapter } = loadInstagram();
  const extracted = adapter.extract(
    { kind: "graphql", fragments: [mediaFragment()], raw: "" },
    { operation: "graphql", url: "https://www.instagram.com/p/ABC123/" }
  );

  assert.equal(extracted.natives.length, 1, "debe extraer exactamente un post");
  const native = extracted.natives[0];
  assert.equal(native.id, "3399887766");
  assert.equal(native.code, "ABC123");
  assert.equal(native.permalink_url, "https://www.instagram.com/p/ABC123");
  assert.deepEqual(plain(extracted.comments), [], "IG no trae comentarios por esta vía");
  // T6c: el diagnóstico solo cuenta fragmentos.
  assert.deepEqual(plain(extracted.diagnostics), { fragments: 1 });
});

test("instagram: extract replica el fallback cuando la normalización falla (la URL se envía igual)", () => {
  const { adapter, api } = loadInstagram();

  // `findMediaNodes` solo devuelve nodos que pasan su firma, así que la rama
  // del fallback solo se alcanza si `normalize` devuelve null. Se fuerza el
  // fallo para ejercitarla de forma determinista.
  const original = api.IgPostExtractor.normalize;
  api.IgPostExtractor.normalize = () => null;
  try {
    const extracted = adapter.extract(
      { kind: "graphql", fragments: [mediaFragment()], raw: "" },
      { operation: "graphql", url: "" }
    );

    assert.equal(extracted.natives.length, 1, "el fallback debe emitir el post");
    const fallback = extracted.natives[0];
    assert.equal(fallback.platform, "instagram");
    assert.equal(fallback.capture_failed, true);
    assert.equal(fallback.raw_data_available, false);
    assert.equal(fallback.status, "error");
    assert.equal(fallback.id, "3399887766");
    assert.equal(fallback.code, "ABC123");
    assert.equal(fallback.permalink_url, "https://www.instagram.com/p/ABC123/");
    assert.equal(fallback.post_url, fallback.permalink_url);

    // El requisito es explícito: el fallback debe poder salir hacia los sinks.
    assert.equal(adapter.validate(fallback, fallback.permalink_url).valid, true);
  } finally {
    api.IgPostExtractor.normalize = original;
  }
});

// ------------------------------------------------------------------
// 4. Caracterización de validate contra PostDispatcher._validateInstagram
// ------------------------------------------------------------------

const IG_URL = "https://www.instagram.com/p/ABC123/";

/**
 * Casos sintéticos cubriendo todas las ramas de la validación de Instagram.
 * `url` es el segundo argumento (a veces "" para forzar el permalink del post).
 */
const VALIDATE_CASES = [
  ["post valido mínimo", { id: "1", permalink_url: IG_URL }, ""],
  ["id solo en code", { code: "ABC123", permalink_url: IG_URL }, ""],
  ["id solo en post_user_id", { post_user_id: "42_3399", permalink_url: IG_URL }, ""],
  ["capture_failed se acepta a proposito", { id: "1", capture_failed: true, status: "error", raw_data_available: false }, IG_URL],
  ["status error sin capture_failed", { id: "1", status: "error" }, IG_URL],
  ["raw_data_available false sin capture_failed", { id: "1", raw_data_available: false }, IG_URL],
  ["sin id ni code", { permalink_url: IG_URL }, ""],
  ["id 'unknown'", { id: "unknown" }, IG_URL],
  ["sin URL", { id: "1" }, ""],
  ["dominio ajeno", { id: "1" }, "https://example.com/p/ABC123/"],
  ["host corto instagr.am", { id: "1" }, "https://instagr.am/p/ABC123/"],
  ["host sin esquema", { id: "1" }, "instagram.com/p/ABC123/"],
  ["primitiva: string", "basura", IG_URL],
  ["primitiva: numero", 42, IG_URL],
  ["primitiva: array", [], IG_URL],
  ["primitiva: boolean", true, ""],
  ["primitiva: string vacio", "", IG_URL],
];

test("instagram.validate: caracterizacion identica a PostDispatcher._validateInstagram", () => {
  const { adapter, dispatcher } = loadInstagram();

  for (const [name, post, url] of VALIDATE_CASES) {
    const propia = adapter.validate(post, url);
    const referencia = dispatcher._validateInstagram(post, url);
    assert.equal(
      propia.valid,
      referencia.valid,
      `${name}: valid distinto (propio=${propia.valid}, dispatcher=${referencia.valid})`
    );
    assert.equal(
      propia.reason,
      referencia.reason,
      `${name}: reason distinto (propio="${propia.reason}", dispatcher="${referencia.reason}")`
    );
    assert.equal(typeof propia.reason, "string", `${name}: reason debe ser string`);
  }
});

test("instagram.validate: null/undefined no lanzan (el dispatcher no los ve)", () => {
  const { adapter, dispatcher } = loadInstagram();

  // `validatePost` ataja el null antes de llegar a `_validateInstagram`, que
  // lanzaría; el adaptador forma parte del contrato y no puede lanzar (Art. V).
  assert.throws(() => dispatcher._validateInstagram(null, IG_URL));

  for (const post of [null, undefined]) {
    let resultado;
    assert.doesNotThrow(() => {
      resultado = adapter.validate(post, IG_URL);
    });
    assert.equal(resultado.valid, false);
    assert.equal(resultado.reason, "post vacio o no es un objeto");
  }
});

test("instagram.validate: entradas raras nunca lanzan", () => {
  const { adapter } = loadInstagram();
  for (const post of [[], {}, 0, "", true, () => {}, Symbol("x")]) {
    assert.doesNotThrow(() => adapter.validate(post, undefined));
    assert.equal(adapter.validate(post, undefined).valid, false);
  }
});

// ------------------------------------------------------------------
// 5. Caracterización de dedupKey contra PostDispatcher._dedupKey (sin reels FB)
// ------------------------------------------------------------------

const DEDUP_CASES = [
  ["URL con query y barra final", {}, "https://www.instagram.com/p/ABC123/?igsh=xyz"],
  ["URL con hash", {}, "https://www.instagram.com/p/ABC123/#top"],
  ["permalink_url gana al segundo argumento", { permalink_url: "https://www.instagram.com/p/AAA/" }, "https://www.instagram.com/p/BBB/"],
  ["post_url sin permalink", { post_url: "https://www.instagram.com/reel/XYZ/" }, ""],
  ["host corto instagr.am", {}, "https://instagr.am/p/ABC123/"],
  ["reel sin www", {}, "https://instagram.com/reel/XYZ/"],
  ["URL de página de etiqueta", { id: "1" }, "https://instagram.com/explore/tags/cuba/"],
  ["sin nada", {}, ""],
  ["URL que no parsea", {}, "no-es-una-url/"],
];

test("instagram.dedupKey: caracterizacion identica a PostDispatcher._dedupKey", () => {
  const { adapter, dispatcher } = loadInstagram();

  for (const [name, post, url] of DEDUP_CASES) {
    const propia = adapter.dedupKey(post, url);
    const referencia = dispatcher._dedupKey(post, url);
    assert.equal(
      propia,
      referencia,
      `${name}: clave distinta (propia="${propia}", dispatcher="${referencia}")`
    );
    assert.equal(typeof propia, "string", `${name}: la clave debe ser string`);
  }
});

test("instagram.dedupKey: los casos clave dan lo esperado por contrato", () => {
  const { adapter } = loadInstagram();
  assert.equal(
    adapter.dedupKey({}, "https://www.instagram.com/p/ABC123/?igsh=xyz"),
    "instagram.com/p/abc123"
  );
  assert.equal(
    adapter.dedupKey({ permalink_url: "https://www.instagram.com/p/ABC123/" }, ""),
    "instagram.com/p/abc123"
  );
  assert.equal(adapter.dedupKey({}, "https://instagr.am/p/ABC/"), "instagr.am/p/abc");
  assert.equal(adapter.dedupKey({}, ""), "");
});

test("instagram.dedupKey: la misma URL con y sin query deduplica igual", () => {
  const { adapter } = loadInstagram();
  const a = adapter.dedupKey({ permalink_url: "https://www.instagram.com/p/ABC123/" }, "");
  const b = adapter.dedupKey({}, "https://www.instagram.com/p/ABC123/?igsh=abc#x");
  assert.equal(a, b);
});

test("instagram.dedupKey: NO hereda la clave 'fb-reel:' de Facebook", () => {
  const { adapter } = loadInstagram();
  // Un id numérico de adjunto no debe producir una clave de reel de FB.
  const clave = adapter.dedupKey(
    { permalink_url: "https://www.instagram.com/reel/XYZ/", attachments: [{ type: "video", id: "999" }] },
    ""
  );
  assert.equal(clave, "instagram.com/reel/xyz");
  assert.equal(clave.indexOf("fb-reel:"), -1);
});

// ------------------------------------------------------------------
// 6. normalize: nativo del extractor -> post@2 valido segun el schema
// ------------------------------------------------------------------

/** Nativo tal como lo emite `IgPostExtractor.normalize` (esquema de reaper). */
function extractorNative(overrides = {}) {
  return {
    platform: "instagram",
    status: "ok",
    error: null,
    raw_data_available: true,
    final_url: "https://www.instagram.com/p/ABC123/",
    post_url: "https://www.instagram.com/p/ABC123/",
    scraped_at: "2026-11-11T09:00:00",
    code: "ABC123",
    id: "3399887766",
    post_user_id: "42_3399887766",
    permalink_url: "https://www.instagram.com/p/ABC123/",
    posted_at: "2026-11-08T12:43:00",
    user: {
      id: "42",
      username: "maria.perez",
      full_name: "Maria Perez",
      profile_pic_url: "https://cdn/avatar.jpg",
      is_verified: true,
      is_private: false,
    },
    location: null,
    thumbnail: "https://cdn/thumb.jpg",
    caption: null, // `accessibility_caption` en el extractor
    like_count: 5,
    comment_count: 2,
    link: null,
    text: "Hola #Cuba",
    media_type: "Photo",
    image_versions: [
      { url: "https://cdn/1080.jpg", width: 1080, height: 1080 },
      { url: "https://cdn/640.jpg", width: 640, height: 640 },
    ],
    video_versions: null,
    tagged_users: [],
    comments: [
      { text: "que bueno", user: { id: "7", username: "ana", is_verified: false } },
    ],
    feed: [],
    __typename: "regular_post",
    ...overrides,
  };
}

test("instagram.normalize: el nativo del extractor produce un post@2 valido segun el schema", () => {
  const { adapter } = loadInstagram();
  const post = adapter.normalize(extractorNative(), {
    now: "2026-11-11T10:00:00Z",
    via: "network",
    operation: "graphql",
    url: "https://www.instagram.com/p/ABC123/",
  });

  assert.ok(post, "normalize debe devolver un registro");
  assert.equal(
    validateSchema(post),
    true,
    `el registro debe validar con post@2: ${ajvErrors(validateSchema)}`
  );

  assert.equal(post.schema, "social-crawler/post@2");
  assert.equal(post.platform, "instagram");
  assert.equal(post.id, "3399887766");
  assert.equal(post.key, "instagram:3399887766");
  assert.equal(post.url, "https://www.instagram.com/p/ABC123/");
  assert.equal(post.kind, "post");
  assert.equal(post.captured_at, "2026-11-11T10:00:00Z");

  assert.equal(post.author.id, "42");
  assert.equal(post.author.handle, "maria.perez");
  assert.equal(post.author.name, "Maria Perez");
  assert.equal(post.author.url, "https://www.instagram.com/maria.perez");
  assert.equal(post.author.avatar, "https://cdn/avatar.jpg");
  assert.equal(post.author.verified, true);

  assert.equal(post.text, "Hola #Cuba");
  assert.equal(post.lang, null);
  assert.deepEqual(plain(post.metrics), { likes: 5, replies: 2, shares: null });
  assert.match(post.posted_at, UTC_RE);

  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "image");
  assert.equal(post.media[0].url, "https://cdn/1080.jpg");
  assert.equal(post.media[0].thumbnail_url, "https://cdn/640.jpg");
  assert.equal(post.media[0].width, 1080);
  assert.equal(post.media[0].height, 1080);

  assert.deepEqual(plain(post.hashtags), []);
  assert.deepEqual(plain(post.mentions), []);
  assert.equal(post.reply_to, null);
  assert.equal(post.original, null);
  assert.equal(post.context, null);
  assert.equal(post.sponsored, false);
  assert.equal(post.native, null, "native va a null salvo includeNative");

  assert.equal(post.comments.length, 1);
  assert.equal(post.comments[0].text, "que bueno");
  assert.equal(post.comments[0].author.handle, "ana");
  assert.equal(post.comments[0].likes, null);

  assert.equal(post.source.surface, null);
  assert.equal(post.source.via, "network");
  assert.equal(post.source.operation, "graphql");
  assert.equal(post.source.page_url, "https://www.instagram.com/p/ABC123/");
});

test("instagram.normalize: kind reel por media_type 2, por 'Reel' y por __typename", () => {
  const { adapter } = loadInstagram();

  const textoReel = adapter.normalize(extractorNative({ media_type: "Reel", __typename: "regular_reel" }));
  assert.equal(textoReel.kind, "reel");

  const numerico = adapter.normalize({ ...mediaNode({ media_type: 2 }), permalink_url: "https://www.instagram.com/reel/XYZ/" });
  assert.equal(numerico.kind, "reel");

  const porTypename = adapter.normalize(
    extractorNative({ media_type: "unknown(1)", __typename: "XIGGraphReel" })
  );
  assert.equal(porTypename.kind, "reel");
});

test("instagram.normalize: kind reel con media_type 2 y kind video si solo hay video_versions", () => {
  const { adapter } = loadInstagram();

  const reelNumerico = adapter.normalize(
    extractorNative({
      media_type: 2,
      __typename: "regular_post",
      image_versions: undefined,
      video_versions: [{ url: "https://cdn/v.mp4", width: 720, height: 1280 }],
    })
  );
  assert.equal(reelNumerico.kind, "reel", "media_type 2 es reel en IG");
  assert.equal(reelNumerico.media[0].type, "video");
  assert.equal(reelNumerico.media[0].url, "https://cdn/v.mp4");
  assert.equal(reelNumerico.media[0].thumbnail_url, "https://cdn/thumb.jpg");

  // Foto con versiones de vídeo y sin señal de reel -> "video".
  const videoSimple = adapter.normalize(
    extractorNative({
      media_type: "Photo",
      __typename: "regular_post",
      image_versions: undefined,
      video_versions: [{ url: "https://cdn/v.mp4", width: 720, height: 1280 }],
    })
  );
  assert.equal(videoSimple.kind, "video");
  assert.equal(validateSchema(videoSimple), true, ajvErrors(validateSchema));
});

test("instagram.normalize: carrusel -> un media por hijo, todos dentro del enum", () => {
  const { adapter } = loadInstagram();
  const post = adapter.normalize({
    pk: "3399887766",
    code: "CAR123",
    media_type: 8,
    carousel_media: [
      { pk: "1", media_type: 1, image_versions2: { candidates: [{ url: "https://cdn/a.jpg", width: 1080, height: 1080 }] } },
      { pk: "2", media_type: 2, video_versions: [{ url: "https://cdn/b.mp4", width: 720, height: 1280 }] },
    ],
    permalink_url: "https://www.instagram.com/p/CAR123/",
  });

  assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
  assert.deepEqual(plain(post.media).map((m) => m.type), ["image", "video"]);
  for (const m of plain(post.media)) {
    assert.ok(["image", "video", "gif", "audio", "link"].includes(m.type), `tipo fuera del enum: ${m.type}`);
  }
});

test("instagram.normalize: todo adjunto cae dentro del enum de media.type", () => {
  const { adapter } = loadInstagram();
  const post = adapter.normalize({
    id: "1",
    permalink_url: IG_URL,
    attachments: [
      { type: "Photo" },
      { type: "Video" },
      { type: "Reel" },
      { type: "GIF" },
      { type: "audio" },
      { type: "link" },
      { type: "cosa-rarisima" },
      {},
    ],
  });
  assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
  assert.deepEqual(
    plain(post.media).map((m) => m.type),
    ["image", "video", "video", "gif", "audio", "link", "link", "link"]
  );
});

test("instagram.normalize: caption objeto, caption string y text", () => {
  const { adapter } = loadInstagram();
  const base = { id: "1", permalink_url: IG_URL };

  assert.equal(adapter.normalize({ ...base, caption: { text: "pie real" } }).text, "pie real");
  assert.equal(adapter.normalize({ ...base, caption: "pie plano" }).text, "pie plano");
  assert.equal(adapter.normalize({ ...base, caption: null, text: "texto" }).text, "texto");
  assert.equal(adapter.normalize({ ...base, caption: {}, text: "" }).text, null);
  assert.equal(adapter.normalize({ ...base }).text, null);
});

test("instagram.normalize: ctx.via/now/includeNative se respetan y se sanean", () => {
  const { adapter } = loadInstagram();
  const native = extractorNative();

  const conDom = adapter.normalize(native, { via: "dom", now: "2026-11-11T10:00:00Z", includeNative: true });
  assert.equal(conDom.source.via, "dom");
  assert.equal(conDom.native, native, "includeNative devuelve el nativo por identidad");

  // `via` fuera del enum cae a "network" (si no, el schema rompe).
  const basura = adapter.normalize(native, { via: "telepatia", now: "ayer" });
  assert.equal(basura.source.via, "network");
  assert.match(basura.captured_at, UTC_RE);

  // Sin ctx no lanza y usa valores por defecto.
  const sinCtx = adapter.normalize(native);
  assert.equal(sinCtx.source.via, "network");
  assert.equal(sinCtx.source.operation, null);
  assert.equal(sinCtx.source.page_url, null);
  assert.match(sinCtx.captured_at, UTC_RE);
});

test("instagram.normalize: posted_at acepta epoch de segundos (taken_at) y no offset", () => {
  const { adapter } = loadInstagram();

  // `taken_at` crudo: epoch en segundos.
  const porTakenAt = adapter.normalize({ ...mediaNode(), permalink_url: IG_URL });
  assert.equal(porTakenAt.posted_at, new Date(1762550580 * 1000).toISOString());

  // Nativo del extractor: string sin offset (hora de La Habana, hipótesis).
  const sinOffset = adapter.normalize(extractorNative({ posted_at: "2026-11-08T12:43:00" }));
  assert.equal(sinOffset.posted_at, new Date("2026-11-08T12:43:00").toISOString());

  for (const basura of ["n/a", "", "   ", "ayer", {}, [], true]) {
    const post = adapter.normalize(extractorNative({ posted_at: basura }));
    assert.equal(post.posted_at, null, `posted_at=${JSON.stringify(basura)} debe ser null`);
  }
});

test("instagram.normalize: author.handle desde username y avatar desde profile_pic_url", () => {
  const { adapter } = loadInstagram();
  const post = adapter.normalize(
    extractorNative({ user: { id: "9", username: "@con.arroba", is_verified: false } })
  );
  assert.equal(post.author.handle, "con.arroba");
  assert.equal(post.author.url, "https://www.instagram.com/con.arroba");
  assert.equal(post.author.name, null);
  assert.equal(post.author.verified, false);
});

// ------------------------------------------------------------------
// 7. normalize: casos invalidos -> null sin lanzar
// ------------------------------------------------------------------

test("instagram.normalize: sin id o sin URL devuelve null", () => {
  const { adapter } = loadInstagram();

  assert.equal(adapter.normalize({ permalink_url: IG_URL }), null);
  assert.equal(adapter.normalize({ id: "1" }), null);
  assert.equal(adapter.normalize({ id: "1", permalink_url: "", post_url: "   " }), null);
  assert.equal(adapter.normalize({ id: "unknown", permalink_url: IG_URL }), null);
});

test("instagram.normalize: null, basura y arrays devuelven null sin lanzar", () => {
  const { adapter } = loadInstagram();
  for (const nativo of [
    null,
    undefined,
    42,
    "basura",
    [],
    [{ id: "1" }],
    {},
    { text: "sin id ni url" },
    { id: "", code: "", pk: "", permalink_url: IG_URL },
  ]) {
    assert.doesNotThrow(() => adapter.normalize(nativo, {}), `no debe lanzar con ${JSON.stringify(nativo)}`);
    assert.equal(adapter.normalize(nativo, {}), null);
  }
});

test("instagram.normalize: id cae a pk, code y shortcode, en ese orden", () => {
  const { adapter } = loadInstagram();
  assert.equal(adapter.normalize({ pk: "22", permalink_url: IG_URL }).id, "22");
  assert.equal(adapter.normalize({ code: "ABC", permalink_url: IG_URL }).id, "ABC");
  assert.equal(adapter.normalize({ shortcode: "XYZ", permalink_url: IG_URL }).id, "XYZ");
  assert.equal(adapter.normalize({ id: "1", pk: "22", permalink_url: IG_URL }).id, "1");
  assert.equal(adapter.normalize({ shortcode: "XYZ", permalink_url: IG_URL }).key, "instagram:XYZ");
});

// ------------------------------------------------------------------
// 8. Cadena completa: extract -> normalize -> schema
// ------------------------------------------------------------------

test("instagram: extract + normalize producen un post@2 valido desde un fragmento real-ish", () => {
  const { adapter } = loadInstagram();
  const ctx = { operation: "graphql", url: "https://www.instagram.com/p/ABC123/", via: "network" };

  const { natives } = adapter.extract(
    { kind: "graphql", fragments: [mediaFragment()], raw: "" },
    ctx
  );
  assert.equal(natives.length, 1);

  const post = adapter.normalize(natives[0], ctx);
  assert.ok(post, "el nativo extraido debe normalizar");
  assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
  assert.equal(post.key, "instagram:3399887766");
  assert.equal(post.url, "https://www.instagram.com/p/ABC123");
  assert.equal(post.text, "Hola mundo");
  assert.deepEqual(plain(post.metrics), { likes: 7, replies: 1, shares: null });
  assert.equal(post.media[0].type, "image");
  assert.equal(adapter.validate(natives[0], natives[0].permalink_url).valid, true);
});

// ------------------------------------------------------------------
// 9. legacyPayload: el nativo congelado, por identidad
// ------------------------------------------------------------------

test("instagram.legacyPayload: devuelve EXACTAMENTE el nativo, sin normalizar", () => {
  const { adapter } = loadInstagram();
  const native = extractorNative();
  const post = adapter.normalize(native);

  assert.equal(adapter.legacyPayload(native, post), native, "debe ser la misma referencia");
  assert.deepEqual(plain(adapter.legacyPayload(native, post)), plain(native));

  // El legacy conserva la forma del nativo (claves de reaper), no la canónica.
  assert.equal("key" in adapter.legacyPayload(native, post), false);
  assert.equal("schema" in adapter.legacyPayload(native, post), false);
  assert.equal(adapter.legacyPayload(native, post).__typename, "regular_post");
});

// ------------------------------------------------------------------
// 10. Entrega: filePrefix y linkOnly (SPEC-004 §4.5)
// ------------------------------------------------------------------

test("instagram: declara filePrefix \"ig\" (el sink no adivina la red)", () => {
  const { adapter } = loadInstagram();
  assert.equal(adapter.filePrefix, "ig");
  assert.equal(typeof adapter.linkOnly, "function");
});

test("instagram.linkOnly: concha vacía → URL del post", () => {
  const { adapter } = loadInstagram();

  // `capture_failed` es el caso real: no hay contenido, pero la URL debe llegar.
  const fallo = {
    platform: "instagram",
    id: "1",
    permalink_url: "https://www.instagram.com/p/ABC/",
    capture_failed: true,
  };
  assert.equal(adapter.linkOnly(fallo, null, fallo.permalink_url), fallo.permalink_url);

  // También sin `platform`: el dominio de la URL basta.
  assert.equal(
    adapter.linkOnly({ id: "2" }, null, "https://www.instagram.com/p/XYZ/"),
    "https://www.instagram.com/p/XYZ/"
  );
});

test("instagram.linkOnly: con contenido → null (se envía el JSON)", () => {
  const { adapter } = loadInstagram();

  const conVideo = {
    platform: "instagram",
    id: "1",
    permalink_url: "https://www.instagram.com/reel/A/",
    video_versions: [{ url: "https://cdn.example/v.mp4" }],
  };
  assert.equal(adapter.linkOnly(conVideo, null, conVideo.permalink_url), null);

  const conMetricas = {
    platform: "instagram",
    id: "2",
    permalink_url: "https://www.instagram.com/p/B/",
    like_count: 1200,
    user: { pk: "9", username: "quien" },
  };
  assert.equal(adapter.linkOnly(conMetricas, null, conMetricas.permalink_url), null);

  const conPie = {
    platform: "instagram",
    id: "3",
    permalink_url: "https://www.instagram.com/p/C/",
    caption: "un pie",
  };
  assert.equal(adapter.linkOnly(conPie, null, conPie.permalink_url), null);
});

test("instagram.linkOnly: comportamiento heredado de _esMeta (instagr.am sin platform → JSON)", () => {
  const { adapter } = loadInstagram();

  // La v2.16 no reconocía `instagr.am` en el regex de _esMeta: sin el campo
  // `platform` enviaba JSON. Se conserva tal cual (cero cambios de conducta).
  assert.equal(adapter.linkOnly({ id: "1" }, null, "https://instagr.am/p/X/"), null);

  // Con `platform` sí es Meta y va como enlace.
  assert.equal(
    adapter.linkOnly({ platform: "instagram", id: "1" }, null, "https://instagr.am/p/X/"),
    "https://instagr.am/p/X/"
  );
});

test("instagram.linkOnly: es pura y nunca lanza (JSON como camino seguro)", () => {
  const { adapter } = loadInstagram();

  // Igual que en Facebook: lo que no es un objeto cuenta como concha vacía.
  assert.doesNotThrow(() => adapter.linkOnly(null, null, "https://www.instagram.com/p/X/"));
  assert.doesNotThrow(() => adapter.linkOnly("no soy un post", null, "https://www.instagram.com/p/X/"));

  // El caso que sí debe caer en JSON.
  assert.equal(
    adapter.linkOnly({ caption: "un pie" }, null, "https://www.instagram.com/p/X/"),
    null
  );

  const bomba = {};
  Object.defineProperty(bomba, "permalink_url", {
    get() {
      throw new Error("boom");
    },
  });
  assert.doesNotThrow(() => adapter.linkOnly(bomba, null, "https://www.instagram.com/p/X/"));
  assert.equal(adapter.linkOnly(bomba, null, "https://www.instagram.com/p/X/"), null);
});
