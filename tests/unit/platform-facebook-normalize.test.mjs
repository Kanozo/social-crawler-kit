import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { loadExtension, plain, repoRoot } from "../helpers/load-extension.mjs";

/**
 * Adaptador de Facebook, tarea 4 de SPEC-003: `normalize` a `post@2`,
 * `validate`, `dedupKey` y `legacyPayload` propios.
 *
 * `validate` y `dedupKey` son una EXTRACCION del comportamiento de la v2.16,
 * asi que la mayor parte de este archivo es caracterizacion: se comparan lado
 * a lado contra `PostDispatcher.validatePost` / `PostDispatcher._dedupKey`.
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

/** Sin el dispatcher: prueba que el adaptador ya no depende de el. */
const SCRIPTS_SIN_DISPATCHER = SCRIPTS.filter(
  (s) => s !== "lib/post-dispatcher.js" && s !== "lib/stats.js"
);

/** Carga el adaptador de Facebook (y el dispatcher de referencia). */
function loadFacebook(scripts = SCRIPTS) {
  const { api, ctx } = loadExtension({ scripts });
  const adapter = ctx.SC.registry.get("facebook");
  assert.ok(adapter, "index.js debe registrar el adaptador con id 'facebook'");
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
// 1. Caracterizacion de validate contra PostDispatcher.validatePost
// ------------------------------------------------------------------

const AUTHOR = { id: "100001", name: "Maria Perez", url: "https://www.facebook.com/maria.perez" };

/**
 * Casos sinteticos cubriendo todas las ramas de la validacion de Facebook.
 * `url` es el segundo argumento (a veces "" para forzar el permalink del post).
 */
const VALIDATE_CASES = [
  ["post valido con autor real y texto", { id: "1", text: "hola", author: AUTHOR }, "https://www.facebook.com/maria.perez/posts/1"],
  ["post valido solo con adjuntos", { id: "1", attachments: [{ type: "Photo" }], author: AUTHOR }, "https://www.facebook.com/maria.perez/posts/1"],
  ["post valido por la URL del propio post", { id: "1", text: "x", permalink_url: "https://www.facebook.com/maria.perez/posts/1", author: AUTHOR }, ""],
  ["sin id", { text: "hola", author: AUTHOR }, "https://www.facebook.com/maria.perez/posts/1"],
  ["id 'unknown'", { id: "unknown", text: "hola", author: AUTHOR }, "https://www.facebook.com/maria.perez/posts/1"],
  ["id 'null'", { id: "null", text: "hola", author: AUTHOR }, "https://www.facebook.com/maria.perez/posts/1"],
  ["sin URL", { id: "1", text: "hola", author: AUTHOR }, ""],
  ["URL de dominio ajeno", { id: "1", text: "hola", author: AUTHOR }, "https://example.com/x"],
  // El caso "URL de Instagram" vive aparte: el dispatcher enruta los posts de
  // IG a `_validateInstagram` y el adaptador de Facebook no conoce Instagram
  // (divergencia intencional, ver el test dedicado mas abajo).
  ["autor de relleno con posted_at", { id: "1", author: { id: "unknown", name: "Unknown" }, posted_at: "2026-11-08T12:43:00" }, "https://www.facebook.com/x/posts/1"],
  ["autor de relleno sin posted_at", { id: "1", author: { id: "unknown", name: "Unknown" } }, "https://www.facebook.com/x/posts/1"],
  ["autor sin id ni identidad", { id: "1", author: { name: "N" } }, "https://www.facebook.com/x/posts/1"],
  ["autor Unknown y sin url/avatar", { id: "1", author: { id: "9", name: "Unknown" } }, "https://www.facebook.com/x/posts/1"],
  ["sin cuerpo, sin metricas ni autor", { id: "1", author: { id: "unknown", name: "N" } }, "https://www.facebook.com/x/posts/1"],
  ["video con solo captions_url y autor Unknown", { id: "1", attachments: [{ type: "Video", captions_url: "https://cdn/x.vtt" }], author: { id: "9", name: "Unknown" } }, "https://www.facebook.com/x/posts/1"],
  [
    "original_post con vanity distinta del autor y sin cuerpo",
    {
      id: "1",
      author: { id: "9", name: "Alice", url: "https://www.facebook.com/alice" },
      original_post: { id: "2", text: "" },
    },
    "https://www.facebook.com/bob/posts/2",
  ],
  [
    "original_post con la misma vanity y sin cuerpo",
    {
      id: "1",
      author: { id: "9", name: "Alice", url: "https://www.facebook.com/alice" },
      original_post: { id: "2", text: "" },
    },
    "https://www.facebook.com/alice/posts/2",
  ],
  ["host sin esquema", { id: "1", text: "hola", author: AUTHOR }, "facebook.com/maria.perez/posts/1"],
  ["fb.watch", { id: "1", text: "hola", author: AUTHOR }, "https://fb.watch/abc/"],
  ["no es un objeto", null, "https://www.facebook.com/x/posts/1"],
  ["es un string", "basura", "https://www.facebook.com/x/posts/1"],
  ["es un numero", 42, ""],
];

test("facebook.validate: caracterizacion identica a PostDispatcher.validatePost (rama FB)", () => {
  const { adapter, dispatcher } = loadFacebook();

  for (const [name, post, url] of VALIDATE_CASES) {
    const propia = adapter.validate(post, url);
    const referencia = dispatcher.validatePost(post, url);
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

test("facebook.validate: divergencia INTENCIONAL con la rama de Instagram del dispatcher", () => {
  const { adapter, dispatcher } = loadFacebook();
  const post = { platform: "instagram", id: "1", capture_failed: true };
  const url = "https://www.instagram.com/p/ABC/";

  // El dispatcher enruta a _validateInstagram; el adaptador de FB no conoce IG.
  assert.equal(dispatcher.validatePost(post, url).valid, true);
  const propia = adapter.validate(post, url);
  assert.equal(propia.valid, false);
  assert.match(propia.reason, /^dominio no permitido: https:\/\/www\.instagram\.com\//);
});

test("facebook.validate: no lanza con entradas raras", () => {
  const { adapter } = loadFacebook();
  for (const post of [undefined, null, [], {}, 0, "", true, () => {}]) {
    assert.doesNotThrow(() => adapter.validate(post, undefined));
    assert.equal(adapter.validate(post, undefined).valid, false);
  }
});

// ------------------------------------------------------------------
// 2. Caracterizacion de dedupKey contra PostDispatcher._dedupKey
// ------------------------------------------------------------------

const DEDUP_CASES = [
  ["reel por permalink", { permalink_url: "https://www.facebook.com/reel/123" }, ""],
  ["reel por web.facebook.com con query y barra", { permalink_url: "https://web.facebook.com/reel/2075166653360745/?s=x" }, ""],
  ["reel desde adjunto de video numerico", { attachments: [{ type: "Video", id: "999" }] }, ""],
  ["reel desde adjunto con type 'reel'", { attachments: [{ type: "reel", id: "1001" }] }, ""],
  ["adjunto de video con id no numerico", { attachments: [{ type: "video", id: "abc" }] }, ""],
  ["una foto NO genera clave de reel", { permalink_url: "https://www.facebook.com/u/posts/1", attachments: [{ type: "Photo", id: "888" }] }, ""],
  ["URL con query, hash, barra final y www", {}, "https://www.facebook.com/maria.perez/posts/1/?ref=embed#top"],
  ["URL en el segundo argumento", { id: "1" }, "https://m.facebook.com/groups/42/posts/7/"],
  ["post_url sin permalink", { post_url: "https://www.facebook.com/maria.perez/posts/9" }, ""],
  ["sin nada", {}, ""],
  ["URL que no parsea", {}, "no-es-una-url/"],
];

test("facebook.dedupKey: caracterizacion identica a PostDispatcher._dedupKey (rama FB)", () => {
  const { adapter, dispatcher } = loadFacebook();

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

test("facebook.dedupKey: los casos clave dan lo esperado por contrato", () => {
  const { adapter } = loadFacebook();
  assert.equal(
    adapter.dedupKey({ permalink_url: "https://www.facebook.com/reel/2075166653360745" }, ""),
    "fb-reel:2075166653360745"
  );
  assert.equal(adapter.dedupKey({ attachments: [{ type: "Video", id: "999" }] }, ""), "fb-reel:999");
  assert.equal(
    adapter.dedupKey({}, "https://www.facebook.com/maria.perez/posts/1/?ref=x#y"),
    "facebook.com/maria.perez/posts/1"
  );
  assert.equal(adapter.dedupKey({}, ""), "");
});

// ------------------------------------------------------------------
// 3. normalize: nativo completo -> post@2 valido segun el schema
// ------------------------------------------------------------------

/** Nativo sintetico con todas las superficies del esquema de reaper. */
function fullNative() {
  return {
    id: "122231620508585205",
    text: "Hola #Cuba, gracias @pepe",
    author: {
      id: "100001",
      name: "Maria Perez",
      url: "https://www.facebook.com/maria.perez",
      avatar: "https://scontent.xx.fbcdn.net/v/avatar.jpg",
      is_verified: true,
    },
    posted_at: 1762550580, // epoch en segundos
    permalink_url: "https://www.facebook.com/maria.perez/posts/122231620508585205",
    post_url: "https://www.facebook.com/maria.perez/posts/122231620508585205",
    attachments: [
      {
        type: "Photo",
        id: "77",
        url: "https://scontent.xx.fbcdn.net/v/photo.jpg",
        width: 1080,
        height: 720,
        caption: "una foto",
      },
    ],
    reaction_count: 5,
    comments_count: 2,
    share_count: 1,
    comments: [
      {
        id: "c1",
        author: { id: "2", name: "Ana", profile_url: "https://www.facebook.com/ana" },
        text: "que bueno",
        created_at: 1762550600,
        reaction_count: 1,
        replies_count: 0,
        depth: 0,
      },
    ],
    hashtags: [{ tag: "Cuba", id: "1", url: "https://www.facebook.com/hashtag/cuba" }],
    mentions: [{ id: "3", url: "https://www.facebook.com/pepe" }],
    group: { id: "g1", name: "Grupo de prueba", url: "https://www.facebook.com/groups/g1" },
    original_post: {
      id: "orig1",
      permalink_url: "https://www.facebook.com/otro/posts/orig1",
      text: "original",
      author: { id: "5", name: "Otro", url: "https://www.facebook.com/otro" },
      posted_at: "2026-11-08T12:43:00",
    },
    is_sponsored: false,
    surface: "group",
  };
}

test("facebook.normalize: el nativo completo produce un post@2 valido segun el schema", () => {
  const { adapter } = loadFacebook();
  const post = adapter.normalize(fullNative(), {
    now: "2026-11-11T10:00:00Z",
    via: "network",
    operation: "FeedQuery",
    url: "https://www.facebook.com/groups/g1",
  });

  assert.ok(post, "normalize debe devolver un registro");
  assert.equal(
    validateSchema(post),
    true,
    `el registro debe validar con post@2: ${ajvErrors(validateSchema)}`
  );

  assert.equal(post.schema, "social-crawler/post@2");
  assert.equal(post.platform, "facebook");
  assert.equal(post.id, "122231620508585205");
  assert.equal(post.key, "facebook:122231620508585205");
  assert.equal(post.url, "https://www.facebook.com/maria.perez/posts/122231620508585205");
  assert.equal(post.kind, "post");
  assert.equal(post.captured_at, "2026-11-11T10:00:00Z");

  assert.equal(post.author.id, "100001");
  assert.equal(post.author.handle, "maria.perez");
  assert.equal(post.author.name, "Maria Perez");
  assert.equal(post.author.verified, true);
  assert.equal(post.author.avatar, "https://scontent.xx.fbcdn.net/v/avatar.jpg");

  assert.equal(post.text, "Hola #Cuba, gracias @pepe");
  assert.equal(post.lang, null);
  assert.deepEqual(plain(post.metrics), { likes: 5, replies: 2, shares: 1 });
  assert.equal(post.media.length, 1);
  assert.equal(post.media[0].type, "image");
  assert.equal(post.media[0].width, 1080);
  assert.equal(post.media[0].height, 720);
  assert.equal(post.media[0].alt, "una foto");
  assert.deepEqual(plain(post.hashtags), ["Cuba"]);
  assert.equal(post.mentions.length, 1);
  assert.equal(post.mentions[0].id, "3");
  assert.equal(post.mentions[0].handle, null);
  assert.equal(post.reply_to, null);
  assert.equal(post.sponsored, false);
  assert.equal(post.native, null, "native va a null salvo includeNative");

  assert.equal(post.original.platform, "facebook");
  assert.equal(post.original.id, "orig1");
  assert.equal(post.original.author.handle, "otro");
  assert.equal(post.comments.length, 1);
  assert.equal(post.comments[0].id, "c1");
  assert.equal(post.comments[0].author.handle, "ana");
  assert.equal(post.comments[0].likes, 1);
  assert.equal(post.comments[0].replies_count, 0);
  assert.equal(post.comments[0].depth, 0);

  assert.equal(post.context.type, "group");
  assert.equal(post.context.id, "g1");
  assert.equal(post.context.name, "Grupo de prueba");

  assert.equal(post.source.surface, "group");
  assert.equal(post.source.via, "network");
  assert.equal(post.source.operation, "FeedQuery");
  assert.equal(post.source.page_url, "https://www.facebook.com/groups/g1");
});

test("facebook.normalize: ctx.via/now/includeNative se respetan y se sanean", () => {
  const { adapter } = loadFacebook();
  const native = fullNative();

  const conDom = adapter.normalize(native, {
    via: "dom",
    now: "2026-11-11T10:00:00Z",
    includeNative: true,
  });
  assert.equal(conDom.source.via, "dom");
  assert.equal(conDom.native, native, "includeNative devuelve el nativo por identidad");

  // `via` fuera del enum cae a "network" (si no, el schema rompe).
  const basura = adapter.normalize(native, { via: "telepatia", now: "ayer" });
  assert.equal(basura.source.via, "network");
  assert.match(basura.captured_at, UTC_RE, "un ctx.now invalido se sustituye por la hora actual");

  // Sin ctx no lanza y usa valores por defecto.
  const sinCtx = adapter.normalize(native);
  assert.equal(sinCtx.source.via, "network");
  assert.equal(sinCtx.source.operation, null);
  assert.equal(sinCtx.source.page_url, null);
  assert.match(sinCtx.captured_at, UTC_RE);
});

test("facebook.normalize: kind reel por permalink de reel y por superficie Reels", () => {
  const { adapter } = loadFacebook();

  const porUrl = adapter.normalize({
    ...fullNative(),
    permalink_url: "https://www.facebook.com/reel/123",
    surface: "feed",
    attachments: [],
  });
  assert.equal(porUrl.kind, "reel");

  const porSuperficie = adapter.normalize({ ...fullNative(), surface: "fb Reels", attachments: [] });
  assert.equal(porSuperficie.kind, "reel");
});

test("facebook.normalize: kind video cuando hay adjunto de video", () => {
  const { adapter } = loadFacebook();
  const post = adapter.normalize({
    ...fullNative(),
    surface: "feed",
    // id no numerico: con id numerico manda la regla de dedup de reels
    // (ver el test siguiente).
    attachments: [{ type: "Video", id: "v-999", url: "https://cdn/v.mp4", duration_ms: 12345 }],
  });
  assert.equal(post.kind, "video");
  assert.equal(post.media[0].type, "video");
  assert.equal(post.media[0].duration_ms, 12345);
  assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
});

test("facebook.normalize: un adjunto de video con id numerico clasifica como reel (regla de dedupKey)", () => {
  const { adapter } = loadFacebook();
  // Consecuencia literal de §4.4: `kind` es "reel" si `dedupKey` empieza por
  // `fb-reel:`, y `dedupKey` reconstruye la clave desde el id de un adjunto
  // video/reel numerico. Es el mismo criterio que usa el dispatcher.
  const post = adapter.normalize({
    ...fullNative(),
    surface: "feed",
    attachments: [{ type: "Video", id: "999", url: "https://cdn/v.mp4" }],
  });
  assert.equal(adapter.dedupKey({ attachments: [{ type: "Video", id: "999" }] }, ""), "fb-reel:999");
  assert.equal(post.kind, "reel");
  assert.equal(post.media[0].type, "video");
});

test("facebook.normalize: todo adjunto cae dentro del enum de media.type", () => {
  const { adapter } = loadFacebook();
  const nativo = {
    ...fullNative(),
    attachments: [
      { type: "Photo" },
      { type: "Video" },
      { type: "reel" },
      { type: "GIF" },
      { type: "audio" },
      { type: "link" },
      { type: "album" },
      { type: "cosa-rarisima" },
      { type: "" },
      {},
    ],
  };
  const post = adapter.normalize(nativo);
  assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
  const tipos = plain(post.media).map((m) => m.type);
  for (const t of tipos) {
    assert.ok(["image", "video", "gif", "audio", "link"].includes(t), `tipo fuera del enum: ${t}`);
  }
  assert.deepEqual(tipos, ["image", "video", "video", "gif", "audio", "link", "link", "link", "link", "link"]);
});

test("facebook.normalize: author.handle nunca es profile.php y acepta el esquema de comentarios", () => {
  const { adapter } = loadFacebook();
  const numerico = adapter.normalize({
    ...fullNative(),
    author: { id: "123", name: "N", url: "https://www.facebook.com/profile.php?id=123" },
  });
  assert.equal(numerico.author.handle, null);
  assert.equal(numerico.author.url, "https://www.facebook.com/profile.php?id=123");

  const comentario = adapter.normalize({
    ...fullNative(),
    comments: [
      { id: "c1", author: { id: "2", name: "Ana", profile_url: "https://www.facebook.com/ana" } },
      { id: "c2", author: null },
    ],
  });
  assert.equal(comentario.comments[0].author.url, "https://www.facebook.com/ana");
  assert.equal(comentario.comments[1].author.id, null);
  assert.equal(validateSchema(comentario), true, ajvErrors(validateSchema));
});

test("facebook.normalize: metricas y comentarios sin datos caen a null (no a 0 ni a NaN)", () => {
  const { adapter } = loadFacebook();
  const post = adapter.normalize({
    ...fullNative(),
    reaction_count: undefined,
    comments_count: null,
    share_count: "no-es-un-numero",
    comments: [{ id: "c1", reaction_count: "x", replies_count: null, depth: "y" }],
  });
  assert.deepEqual(plain(post.metrics), { likes: null, replies: null, shares: null });
  assert.equal(post.comments[0].likes, null);
  assert.equal(post.comments[0].replies_count, null);
  assert.equal(post.comments[0].depth, null);
  assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
});

// ------------------------------------------------------------------
// 4. normalize: casos invalidos -> null sin lanzar
// ------------------------------------------------------------------

test("facebook.normalize: sin URL devuelve null", () => {
  const { adapter } = loadFacebook();
  const nativo = fullNative();
  delete nativo.permalink_url;
  delete nativo.post_url;
  assert.equal(adapter.normalize(nativo), null);
  assert.equal(adapter.normalize({ ...fullNative(), permalink_url: "", post_url: "   " }), null);
});

test("facebook.normalize: null, basura y nativos sin id devuelven null sin lanzar", () => {
  const { adapter } = loadFacebook();
  for (const nativo of [
    null,
    undefined,
    42,
    "basura",
    [],
    [{ id: "1" }],
    {},
    { text: "sin id ni url" },
    { id: "unknown", permalink_url: "https://www.facebook.com/x/posts/1" },
    { id: "", permalink_url: "https://www.facebook.com/x/posts/1" },
  ]) {
    assert.doesNotThrow(() => adapter.normalize(nativo, {}), `no debe lanzar con ${JSON.stringify(nativo)}`);
    assert.equal(adapter.normalize(nativo, {}), null);
  }
});

// ------------------------------------------------------------------
// 5. posted_at: numeros, ISO con Z, sin offset y basura
// ------------------------------------------------------------------

test("facebook.normalize: posted_at en epoch de segundos y de milisegundos", () => {
  const { adapter } = loadFacebook();
  const seg = adapter.normalize({ ...fullNative(), posted_at: 1762550580 });
  assert.equal(seg.posted_at, new Date(1762550580 * 1000).toISOString());

  const ms = adapter.normalize({ ...fullNative(), posted_at: 1762550580000 });
  assert.equal(ms.posted_at, new Date(1762550580000).toISOString());
  assert.equal(seg.posted_at, ms.posted_at, "segundos y milisegundos deben coincidir");
});

test("facebook.normalize: posted_at ISO con Z, sin offset y basura", () => {
  const { adapter } = loadFacebook();

  const conZ = adapter.normalize({ ...fullNative(), posted_at: "2026-11-08T12:43:00Z" });
  assert.equal(conZ.posted_at, "2026-11-08T12:43:00.000Z");

  const conOffset = adapter.normalize({ ...fullNative(), posted_at: "2026-11-08T12:43:00-05:00" });
  assert.equal(conOffset.posted_at, "2026-11-08T17:43:00.000Z");

  // Hipotesis: string sin offset = hora local del navegador (en la practica es
  // la hora de La Habana que emite `PostExtractor._parseTimestamp`).
  const sinOffset = adapter.normalize({ ...fullNative(), posted_at: "2026-11-08T12:43:00" });
  assert.equal(sinOffset.posted_at, new Date("2026-11-08T12:43:00").toISOString());

  for (const basura of ["n/a", "", "   ", "ayer", {}, [], true]) {
    const post = adapter.normalize({ ...fullNative(), posted_at: basura });
    assert.equal(post.posted_at, null, `posted_at=${JSON.stringify(basura)} debe ser null`);
  }
});

test("facebook.normalize: posted_at y created_at siempre son UTC valido o null", () => {
  const { adapter } = loadFacebook();
  const valores = [
    1762550580,
    1762550580000,
    "2026-11-08T12:43:00Z",
    "2026-11-08T12:43:00",
    "2026-11-08 12:43:00",
    "n/a",
    null,
    undefined,
    0,
    "",
  ];
  for (const v of valores) {
    const post = adapter.normalize({
      ...fullNative(),
      posted_at: v,
      comments: [{ id: "c1", created_at: v }],
    });
    const fechas = [post.posted_at, post.comments[0].created_at];
    for (const f of fechas) {
      assert.ok(f === null || UTC_RE.test(f), `fecha no canonica para ${JSON.stringify(v)}: ${f}`);
    }
    assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
  }
});

// ------------------------------------------------------------------
// 6. legacyPayload: el nativo congelado, por identidad
// ------------------------------------------------------------------

test("facebook.legacyPayload: devuelve EXACTAMENTE el nativo, sin normalizar", () => {
  const { adapter } = loadFacebook();
  const native = fullNative();
  const post = adapter.normalize(native);

  assert.equal(adapter.legacyPayload(native, post), native, "debe ser la misma referencia");
  assert.deepEqual(plain(adapter.legacyPayload(native, post)), plain(native));

  // El legacy conserva la forma del nativo (p. ej. `text` vacio y claves
  // propias del esquema de reaper), no la canonica.
  const vacio = { id: "1", text: "", permalink_url: "https://www.facebook.com/x/posts/1", author: { id: "9", name: "N" } };
  const legacy = adapter.legacyPayload(vacio, adapter.normalize(vacio));
  assert.equal(legacy.text, "");
  assert.equal("key" in legacy, false);
  assert.equal("schema" in legacy, false);
});

// ------------------------------------------------------------------
// 7. Independencia del dispatcher (SPEC-003 §4.5)
// ------------------------------------------------------------------

test("facebook: normalize/validate/dedupKey/legacyPayload funcionan sin cargar PostDispatcher", () => {
  const { adapter, api } = loadFacebook(SCRIPTS_SIN_DISPATCHER);
  assert.equal(api.PostDispatcher, undefined, "el adaptador no debe depender del dispatcher");

  const native = fullNative();
  const post = adapter.normalize(native);
  assert.equal(validateSchema(post), true, ajvErrors(validateSchema));
  assert.equal(adapter.validate(native, native.permalink_url).valid, true);
  assert.equal(
    adapter.dedupKey({ permalink_url: "https://www.facebook.com/reel/123" }, ""),
    "fb-reel:123"
  );
  assert.equal(adapter.legacyPayload(native, post), native);
});
