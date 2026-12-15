/**
 * delivery-characterization.test.mjs — tabla de oro de la entrega (SPEC-004 T4).
 * ============================================================================
 * Congela el comportamiento observable de `TelegramClient.sendPost` ANTES de
 * mover la política "solo enlace" y el acrónimo de fichero a los adaptadores:
 *
 *   - decisión: `"link"` (`sendMessage`) o `"json"` (`sendDocument`);
 *   - si es enlace, la URL exacta que se envía como texto;
 *   - si es JSON, el nombre de fichero exacto y los bytes exactos del cuerpo.
 *
 * La tabla se escribió observando el código de la v2.16 (tarea 3 de SPEC-004:
 * `_reelUrlFor` + `_isUselessReel` + `_isEmptyShell` + `_esMeta` +
 * `_platformPrefix`). Después del refactor de la tarea 4 el MISMO test debe
 * seguir verde sin tocar un solo valor esperado: es el criterio de
 * no-regresión de CA-1 mientras no existan golden files reales.
 *
 * Cómo se consigue que valga antes y después:
 *   - si `SC.pipeline.hintsFor` existe (post-refactor), las pistas de entrega
 *     (`filePrefix`, `linkOnly`) viajan como 4.º argumento a `sendPost`;
 *   - si no existe (pre-refactor), `sendPost` decide por su cuenta como siempre.
 *
 * No hay red: `fetch` es un doble inyectado y la cola serializada se anula.
 *
 * Reparto de la tabla: 12 casos `link` y 14 casos `json` (26 en total).
 */

import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { loadExtension } from "../helpers/load-extension.mjs";

/**
 * Orden de carga de `manifest.json` (sin `background.js`): los adaptadores se
 * registran solos y `SC.pipeline.hintsFor` los localiza por host.
 */
const SCRIPTS = [
  "lib/core/namespace.js",
  "lib/core/registry.js",
  "lib/config.js",
  "lib/platforms/facebook/graphql-parser.js",
  "lib/platforms/facebook/post-extractor.js",
  "lib/platforms/facebook/reels-parser.js",
  "lib/platforms/instagram/ig-post-extractor.js",
  "lib/platforms/instagram/index.js",
  "lib/post-dispatcher.js",
  "lib/core/pipeline.js",
  "lib/sinks/sinks.js",
  "lib/sinks/sink-telegram.js",
  "lib/stats.js",
  "lib/platforms/facebook/index.js",
];

/** Credenciales ficticias (Art. II: nada con forma de token real). */
const CREDS = { token: "token-de-prueba", chatId: "-100777" };

const QUIET_CONSOLE = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

/**
 * Carga los scripts con un `fetch` doble y neutraliza la cola de envíos.
 * @returns {{ctx: object, TelegramClient: object, calls: Array<{url: string, opts: object}>}}
 */
function setup() {
  const calls = [];
  const fetchDouble = async (url, opts) => {
    calls.push({ url, opts });
    return { status: 200, text: async () => '{"ok":true,"result":{}}' };
  };

  const { ctx } = loadExtension({
    scripts: SCRIPTS,
    globals: { fetch: fetchDouble, console: QUIET_CONSOLE },
  });

  const TelegramClient = vm.runInContext("TelegramClient", ctx);
  TelegramClient._interSendMs = 0;
  TelegramClient._sleep = async () => {};

  return { ctx, TelegramClient, calls };
}

/**
 * Pistas de entrega del adaptador, si el pipeline ya las sabe calcular.
 * @param {object} ctx contexto `vm`
 * @param {object} post payload (el `legacy` que recibe el sink)
 * @param {string} postUrl permalink canónico
 * @returns {{filePrefix: string|null, linkOnly: string|null}|undefined}
 */
function hintsFor(ctx, post, postUrl) {
  const pipeline = ctx.SC && ctx.SC.pipeline;
  if (!pipeline || typeof pipeline.hintsFor !== "function") return undefined;
  return pipeline.hintsFor(post, postUrl);
}

/**
 * Ejecuta un envío y devuelve solo lo observable.
 * @param {ReturnType<typeof setup>} env
 * @param {object} post
 * @param {string} postUrl
 */
async function observe(env, post, postUrl) {
  env.calls.length = 0;
  await env.TelegramClient.sendPost(post, postUrl, CREDS, hintsFor(env.ctx, post, postUrl));

  assert.equal(env.calls.length, 1, "un post = un envío");
  const [call] = env.calls;

  if (/\/sendMessage$/.test(call.url)) {
    const body = JSON.parse(call.opts.body);
    return { mode: "link", chatId: body.chat_id, url: body.text };
  }

  const form = call.opts.body;
  const doc = form.get("document");
  return {
    mode: "json",
    chatId: form.get("chat_id"),
    fileName: doc && doc.name ? doc.name : null,
    content: doc ? await doc.text() : null,
  };
}

// ------------------------------------------------------------------
// TABLA DE ORO
// ------------------------------------------------------------------

/** Post normal de Facebook con texto y métricas. */
const FB_POST = {
  id: "1001",
  platform: "facebook",
  text: "Hola mundo",
  author: { id: "u1", name: "Autora", url: "https://www.facebook.com/autora" },
  permalink_url: "https://www.facebook.com/posts/1001",
  reaction_count: 5,
  comments_count: 1,
};

/** Reel de Instagram con vídeo, pie y métricas. */
const IG_POST = {
  platform: "instagram",
  id: "1900001",
  code: "C19",
  user: { pk: "77", username: "quien" },
  caption: "un pie",
  like_count: 1200,
  permalink_url: "https://www.instagram.com/reel/C19/",
  video_versions: [{ url: "https://cdn.example/v.mp4", width: 720, height: 1280 }],
};

const CASOS = [
  // ----------------------------------------------------------------
  // Facebook
  // ----------------------------------------------------------------
  {
    name: "FB post normal con texto",
    post: FB_POST,
    postUrl: "https://www.facebook.com/posts/1001",
    expect: {
      mode: "json",
      fileName: "fb-1001.json",
      body: {
        permalink: "https://www.facebook.com/posts/1001",
        id: "1001",
        platform: "facebook",
        text: "Hola mundo",
        author: { id: "u1", name: "Autora", url: "https://www.facebook.com/autora" },
        permalink_url: "https://www.facebook.com/posts/1001",
        reaction_count: 5,
        comments_count: 1,
      },
    },
  },
  {
    name: "FB reel con permalink y sin autor → URL normalizada del reel",
    post: {
      id: "2002",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/reel/2222",
      author: { id: "unknown", name: "Unknown" },
    },
    postUrl: "https://www.facebook.com/reel/2222",
    expect: { mode: "link", url: "https://www.facebook.com/reel/2222" },
  },
  {
    name: "FB reel desde m.facebook.com con query → /reel/<id> canónico",
    post: {
      id: "1010",
      platform: "facebook",
      permalink_url: "https://m.facebook.com/reel/101010/?ref=share",
    },
    postUrl: "https://m.facebook.com/reel/101010/?ref=share",
    expect: { mode: "link", url: "https://www.facebook.com/reel/101010" },
  },
  {
    name: "FB reel sin permalink, adjunto de vídeo con id numérico",
    post: {
      id: "3003",
      platform: "facebook",
      post_url: "https://www.facebook.com/3003/",
      attachments: [{ type: "video", id: "3333" }],
    },
    postUrl: "https://www.facebook.com/3003/",
    expect: { mode: "link", url: "https://www.facebook.com/reel/3333" },
  },
  {
    name: "FB reel sin autor pero con métricas → JSON (no se pierden los likes)",
    post: {
      id: "4004",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/reel/4444",
      author: { id: "unknown", name: "Unknown" },
      reaction_count: 38000,
      attachments: [{ type: "video", id: "4444" }],
    },
    postUrl: "https://www.facebook.com/reel/4444",
    expect: {
      mode: "json",
      fileName: "fb-4004.json",
      body: {
        permalink: "https://www.facebook.com/reel/4444",
        id: "4004",
        platform: "facebook",
        permalink_url: "https://www.facebook.com/reel/4444",
        author: { id: "unknown", name: "Unknown" },
        reaction_count: 38000,
        attachments: [{ type: "video", id: "4444" }],
      },
    },
  },
  {
    name: "FB reel con autor, texto y vídeo real → JSON",
    post: {
      id: "5005",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/reel/5555",
      text: "mira esto",
      author: { id: "7", name: "Ana" },
      attachments: [{ type: "reel", id: "5555", url: "https://video.example/x.mp4" }],
    },
    postUrl: "https://www.facebook.com/reel/5555",
    expect: {
      mode: "json",
      fileName: "fb-5005.json",
      body: {
        permalink: "https://www.facebook.com/reel/5555",
        id: "5005",
        platform: "facebook",
        permalink_url: "https://www.facebook.com/reel/5555",
        text: "mira esto",
        author: { id: "7", name: "Ana" },
        attachments: [{ type: "reel", id: "5555", url: "https://video.example/x.mp4" }],
      },
    },
  },
  {
    name: "FB tarjeta de feed vacía (autor real, sin contenido) → URL del post",
    post: {
      id: "6006",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/groups/1/posts/6006/",
      author: { id: "8", name: "Grupo", url: "https://www.facebook.com/groups/1" },
    },
    postUrl: "https://www.facebook.com/groups/1/posts/6006/",
    expect: { mode: "link", url: "https://www.facebook.com/groups/1/posts/6006/" },
  },
  {
    name: "FB reel con adjunto de vídeo vacío → URL del reel",
    post: {
      id: "7007",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/reel/7777",
      attachments: [
        {
          type: "video",
          id: "7777",
          url: null,
          permalink_url: null,
          thumbnail_url: "",
          caption: "",
        },
      ],
    },
    postUrl: "https://www.facebook.com/reel/7777",
    expect: { mode: "link", url: "https://www.facebook.com/reel/7777" },
  },
  {
    name: "FB reel con adjunto de vídeo vacío pero con texto → JSON",
    post: {
      id: "8008",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/reel/8888",
      text: "texto",
      attachments: [
        {
          type: "video",
          id: "8888",
          url: null,
          permalink_url: null,
          thumbnail_url: "",
          caption: "",
        },
      ],
    },
    postUrl: "https://www.facebook.com/reel/8888",
    expect: {
      mode: "json",
      fileName: "fb-8008.json",
      body: {
        permalink: "https://www.facebook.com/reel/8888",
        id: "8008",
        platform: "facebook",
        permalink_url: "https://www.facebook.com/reel/8888",
        text: "texto",
        attachments: [
          {
            type: "video",
            id: "8888",
            url: null,
            permalink_url: null,
            thumbnail_url: "",
            caption: "",
          },
        ],
      },
    },
  },
  {
    name: "FB foto con id numérico y sin contenido → URL del post (el id de foto no es un reel)",
    post: {
      id: "9009",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/photo/?fbid=9009",
      attachments: [{ type: "Photo", id: "9109" }],
    },
    postUrl: "https://www.facebook.com/photo/?fbid=9009",
    expect: { mode: "link", url: "https://www.facebook.com/photo/?fbid=9009" },
  },
  {
    name: "FB adjunto de vídeo vacío sin reel deducible → URL del post",
    post: {
      id: "1818",
      platform: "facebook",
      post_url: "https://www.facebook.com/1818/",
      attachments: [{ type: "video", id: "vid-1" }],
    },
    postUrl: "https://www.facebook.com/1818/",
    expect: { mode: "link", url: "https://www.facebook.com/1818/" },
  },
  {
    name: "FB id 'unknown' con post_id → nombre de fichero por post_id",
    post: {
      id: "unknown",
      post_id: "1111",
      platform: "facebook",
      text: "hola",
      permalink_url: "https://www.facebook.com/posts/1111",
    },
    postUrl: "https://www.facebook.com/posts/1111",
    expect: {
      mode: "json",
      fileName: "fb-1111.json",
      body: {
        permalink: "https://www.facebook.com/posts/1111",
        id: "unknown",
        post_id: "1111",
        platform: "facebook",
        text: "hola",
        permalink_url: "https://www.facebook.com/posts/1111",
      },
    },
  },
  {
    name: "FB id con caracteres no admitidos → saneado del nombre de fichero",
    post: {
      id: "A/b:c d",
      platform: "facebook",
      text: "x",
      permalink_url: "https://www.facebook.com/posts/abc",
    },
    postUrl: "https://www.facebook.com/posts/abc",
    expect: {
      mode: "json",
      fileName: "fb-A_b_c_d.json",
      body: {
        permalink: "https://www.facebook.com/posts/abc",
        id: "A/b:c d",
        platform: "facebook",
        text: "x",
        permalink_url: "https://www.facebook.com/posts/abc",
      },
    },
  },
  {
    name: "FB sin id → nombre de fichero con el último segmento de la URL",
    post: {
      platform: "facebook",
      text: "x",
      permalink_url: "https://www.facebook.com/slug-final/",
    },
    postUrl: "https://www.facebook.com/slug-final/",
    expect: {
      mode: "json",
      fileName: "fb-slug-final.json",
      body: {
        permalink: "https://www.facebook.com/slug-final/",
        platform: "facebook",
        text: "x",
        permalink_url: "https://www.facebook.com/slug-final/",
      },
    },
  },
  {
    name: "FB permalink de otro dominio pero postUrl de Facebook → prefijo y JSON normal",
    post: {
      id: "1414",
      platform: "facebook",
      permalink_url: "https://example.com/photo/1414",
      text: "texto externo",
    },
    postUrl: "https://www.facebook.com/posts/1414",
    expect: {
      mode: "json",
      fileName: "fb-1414.json",
      body: {
        permalink: "https://www.facebook.com/posts/1414",
        id: "1414",
        platform: "facebook",
        permalink_url: "https://example.com/photo/1414",
        text: "texto externo",
      },
    },
  },
  {
    name: "FB el payload conserva el orden: permalink primero y luego el post tal cual",
    post: {
      id: "1515",
      platform: "facebook",
      text: "x",
      permalink: "https://example.com/pisa",
      permalink_url: "https://www.facebook.com/posts/1515",
    },
    postUrl: "https://www.facebook.com/posts/1515",
    expect: {
      mode: "json",
      fileName: "fb-1515.json",
      body: {
        permalink: "https://example.com/pisa",
        id: "1515",
        platform: "facebook",
        text: "x",
        permalink_url: "https://www.facebook.com/posts/1515",
      },
    },
  },
  {
    name: "FB autor de relleno con texto → JSON",
    post: {
      id: "1616",
      platform: "facebook",
      permalink_url: "https://www.facebook.com/posts/1616",
      author: { id: "unknown", name: "Unknown" },
      text: "algo",
    },
    postUrl: "https://www.facebook.com/posts/1616",
    expect: {
      mode: "json",
      fileName: "fb-1616.json",
      body: {
        permalink: "https://www.facebook.com/posts/1616",
        id: "1616",
        platform: "facebook",
        permalink_url: "https://www.facebook.com/posts/1616",
        author: { id: "unknown", name: "Unknown" },
        text: "algo",
      },
    },
  },
  {
    name: "FB adjunto de reel con id no numérico → JSON (no se inventa un /reel/)",
    post: {
      id: "1717",
      platform: "facebook",
      post_url: "https://www.facebook.com/1717/",
      attachments: [{ type: "reel", id: "abc123", url: "https://video.example/v.mp4" }],
    },
    postUrl: "https://www.facebook.com/1717/",
    expect: {
      mode: "json",
      fileName: "fb-1717.json",
      body: {
        permalink: "https://www.facebook.com/1717/",
        id: "1717",
        platform: "facebook",
        post_url: "https://www.facebook.com/1717/",
        attachments: [{ type: "reel", id: "abc123", url: "https://video.example/v.mp4" }],
      },
    },
  },

  // ----------------------------------------------------------------
  // Instagram
  // ----------------------------------------------------------------
  {
    name: "IG reel con video_versions → JSON (las versiones de vídeo no son un adjunto vacío)",
    post: IG_POST,
    postUrl: "https://www.instagram.com/reel/C19/",
    expect: {
      mode: "json",
      fileName: "ig-1900001.json",
      body: {
        permalink: "https://www.instagram.com/reel/C19/",
        platform: "instagram",
        id: "1900001",
        code: "C19",
        user: { pk: "77", username: "quien" },
        caption: "un pie",
        like_count: 1200,
        permalink_url: "https://www.instagram.com/reel/C19/",
        video_versions: [{ url: "https://cdn.example/v.mp4", width: 720, height: 1280 }],
      },
    },
  },
  {
    name: "IG con image_versions y sin pie → JSON",
    post: {
      platform: "instagram",
      id: "2000002",
      user: { pk: "78", username: "otra" },
      permalink_url: "https://www.instagram.com/p/C20/",
      image_versions: [{ url: "https://cdn.example/i.jpg", width: 1, height: 1 }],
    },
    postUrl: "https://www.instagram.com/p/C20/",
    expect: {
      mode: "json",
      fileName: "ig-2000002.json",
      body: {
        permalink: "https://www.instagram.com/p/C20/",
        platform: "instagram",
        id: "2000002",
        user: { pk: "78", username: "otra" },
        permalink_url: "https://www.instagram.com/p/C20/",
        image_versions: [{ url: "https://cdn.example/i.jpg", width: 1, height: 1 }],
      },
    },
  },
  {
    name: "IG con like_count y sin texto ni media → JSON (las métricas no son una concha vacía)",
    post: {
      platform: "instagram",
      id: "2300004",
      user: { pk: "9", username: "u" },
      permalink_url: "https://www.instagram.com/p/C23/",
      like_count: 3,
    },
    postUrl: "https://www.instagram.com/p/C23/",
    expect: {
      mode: "json",
      fileName: "ig-2300004.json",
      body: {
        permalink: "https://www.instagram.com/p/C23/",
        platform: "instagram",
        id: "2300004",
        user: { pk: "9", username: "u" },
        permalink_url: "https://www.instagram.com/p/C23/",
        like_count: 3,
      },
    },
  },
  {
    name: "IG capture_failed → URL del post (requisito explícito de la v2.16)",
    post: {
      platform: "instagram",
      id: "2100003",
      code: "C21",
      permalink_url: "https://www.instagram.com/p/C21/",
      post_url: "https://www.instagram.com/p/C21/",
      status: "error",
      raw_data_available: false,
      capture_failed: true,
    },
    postUrl: "https://www.instagram.com/p/C21/",
    expect: { mode: "link", url: "https://www.instagram.com/p/C21/" },
  },
  {
    name: "IG concha vacía en instagr.am con platform → URL del post",
    post: {
      platform: "instagram",
      id: "2400005",
      permalink_url: "https://instagr.am/p/C24/",
    },
    postUrl: "https://instagr.am/p/C24/",
    expect: { mode: "link", url: "https://instagr.am/p/C24/" },
  },
  {
    name: "IG con video_versions vacío y sin pie → URL del post",
    post: {
      platform: "instagram",
      id: "2600007",
      user: { pk: "1", username: "x" },
      permalink_url: "https://www.instagram.com/p/C26/",
      video_versions: [{ url: "" }],
    },
    postUrl: "https://www.instagram.com/p/C26/",
    expect: { mode: "link", url: "https://www.instagram.com/p/C26/" },
  },
  {
    name: "IG concha vacía sin platform (dominio de Instagram) → URL del post",
    post: {
      id: "2700008",
      permalink_url: "https://www.instagram.com/p/C27/",
      user: { pk: "2", username: "y" },
    },
    postUrl: "https://www.instagram.com/p/C27/",
    expect: { mode: "link", url: "https://www.instagram.com/p/C27/" },
  },
  {
    name: "IG con adjuntos de vídeo numerados y sin autor → conserva la URL de reel deducida",
    post: {
      id: "2500006",
      permalink_url: "https://www.instagram.com/p/C25/",
      attachments: [{ type: "video", id: "2500006" }],
    },
    postUrl: "https://www.instagram.com/p/C25/",
    expect: { mode: "link", url: "https://www.facebook.com/reel/2500006" },
  },
];

// ------------------------------------------------------------------
// TESTS
// ------------------------------------------------------------------

test("tabla de oro: la decisión, la URL, el nombre de fichero y los bytes no cambian", async () => {
  const env = setup();

  for (const caso of CASOS) {
    const got = await observe(env, caso.post, caso.postUrl);
    const label = caso.name;

    assert.equal(got.chatId, CREDS.chatId, `${label}: chat de destino`);

    if (caso.expect.mode === "link") {
      assert.equal(got.mode, "link", `${label}: debía ir como enlace`);
      assert.equal(got.url, caso.expect.url, `${label}: URL del enlace`);
      continue;
    }

    assert.equal(got.mode, "json", `${label}: debía ir como JSON`);
    assert.equal(got.fileName, caso.expect.fileName, `${label}: nombre de fichero`);
    assert.deepEqual(JSON.parse(got.content), caso.expect.body, `${label}: cuerpo`);
    assert.equal(
      got.content,
      JSON.stringify(caso.expect.body, null, 2),
      `${label}: bytes exactos del cuerpo`
    );
  }
});

test("tabla de oro: cobertura de decisiones (12 enlaces / 14 JSON)", () => {
  const links = CASOS.filter((c) => c.expect.mode === "link").length;
  const jsons = CASOS.filter((c) => c.expect.mode === "json").length;

  assert.equal(links, 12);
  assert.equal(jsons, 14);
  assert.equal(CASOS.length, 26);
});

test("sin adaptador para el host: prefijo \"post\" y sin política de enlace (fallback documentado)", async () => {
  const env = setup();

  // Host del que ningún adaptador se declara dueño: el sink no puede adivinar
  // la red, así que usa el prefijo genérico. Este caso NO es alcanzable en
  // producción: el dispatcher valida el host antes de encolar.
  const post = {
    id: "9999",
    text: "x",
    permalink_url: "https://example.com/p/9999",
    author: { id: "1", name: "Quien" },
  };

  const got = await observe(env, post, "https://example.com/p/9999");

  assert.equal(got.mode, "json");
  assert.equal(got.fileName, "post-9999.json");
});

test("divergencia documentada: un IG en instagr.am sin `platform` ficha como ig- (antes fb-)", async () => {
  const env = setup();

  // La v2.16 deducía el acrónimo del TEXTO de la URL y no conocía `instagr.am`,
  // así que publicaba un post de Instagram como `fb-<id>.json`. Ahora el
  // prefijo lo declara el adaptador (el host sí casa con Instagram).
  const post = {
    id: "2800009",
    permalink_url: "https://instagr.am/p/C28/",
    image_versions: [{ url: "https://cdn.example/i.jpg" }],
  };

  const got = await observe(env, post, "https://instagr.am/p/C28/");

  assert.equal(got.mode, "json");
  assert.equal(got.fileName, "ig-2800009.json");
  assert.deepEqual(JSON.parse(got.content), {
    permalink: "https://instagr.am/p/C28/",
    id: "2800009",
    permalink_url: "https://instagr.am/p/C28/",
    image_versions: [{ url: "https://cdn.example/i.jpg" }],
  });
});
