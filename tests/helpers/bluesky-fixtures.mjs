/**
 * Bluesky — Fixture helper para tests de T2 y T7 (integration).
 * ============================================================
 * Genera datos de prueba programáticos (T2-T5) y carga fixtures reales
 * desde tests/fixtures/bluesky/ (T7).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, "..", "fixtures", "bluesky");

// ------------------------------------------------------------------
// Carga de fixtures reales (T7)
// ------------------------------------------------------------------

/**
 * Carga un fixture real desde tests/fixtures/bluesky/<name>.json.
 *
 * @param {string} name - nombre del fixture (sin extensión).
 * @returns {{ body: string, meta: null }}
 */
export function loadBlueskyFixture(name) {
  const file = path.join(FIXTURES_DIR, `${name}.json`);
  try {
    const raw = fs.readFileSync(file, "utf-8");
    return { body: raw, meta: null };
  } catch (e) {
    if (e.code === "ENOENT") {
      throw new Error(
        `Fixture no encontrado: ${name} (buscado en ${file}). Ejecuta /recon primero.`
      );
    }
    throw e;
  }
}

/**
 * Lista los nombres de los fixtures reales disponibles.
 *
 * @returns {string[]}
 */
export function listBlueskyFixtures() {
  if (!fs.existsSync(FIXTURES_DIR)) return [];
  return fs
    .readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.replace(".json", ""));
}

// ------------------------------------------------------------------
// Generadores programáticos (T2-T5)
// ------------------------------------------------------------------

/**
 * Crea un item de feed con la estructura getFeed:
 * `{ post: {...}, reason?: {...}, feedContext?: "..." }`
 *
 * @param {object} [postData] - Campos adicionales del objeto `post`.
 * @returns {object} Item de feed.
 */
export function makeFeedItem(postData) {
  var post = {
    uri: "at://did:plc:abc/app.bsky.feed.post/xyz123",
    cid: "bafyreiconexistent",
    author: {
      did: "did:plc:abc",
      handle: "test.bsky.social",
      displayName: "Test User",
      avatar: "https://cdn.bsky.app/img/avatar/plain/abc123",
      labels: [],
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-11-18T04:47:16.923Z",
      langs: ["es"],
      text: "Texto del post de prueba",
    },
    likeCount: 42,
    replyCount: 3,
    repostCount: 1,
    quoteCount: 0,
    bookmarkCount: 5,
    indexedAt: "2026-11-18T04:47:16.923Z",
    labels: [],
    ...postData,
  };
  return { post: post, feedContext: null };
}

/**
 * Crea un item de repost:
 * `{ post: {...}, reason: { $type: "...#reasonRepost", ... }, feedContext }`
 *
 * @param {object} [postData] - Campos adicionales del objeto `post`.
 * @returns {object} Item de repost.
 */
export function makeRepostItem(postData) {
  var post = {
    uri: "at://did:plc:abc/app.bsky.feed.post/xyz123",
    cid: "bafyreiconexistent",
    author: {
      did: "did:plc:abc",
      handle: "test.bsky.social",
      displayName: "Test User",
      avatar: "",
      labels: [],
      verification: { verifications: [] },
    },
    record: {
      $type: "app.bsky.feed.post",
      createdAt: "2026-11-18T04:47:16.923Z",
      langs: ["es"],
      text: "Post re-posteado",
    },
    likeCount: 10,
    replyCount: 0,
    repostCount: 0,
    quoteCount: 0,
    bookmarkCount: 0,
    indexedAt: "2026-11-18T04:47:16.923Z",
    labels: [],
    ...postData,
  };
  return {
    post: post,
    reason: {
      $type: "app.bsky.feed.defs#reasonRepost",
      reason: "repost",
      repostedBy: { did: "did:plc:def", handle: "reposter.bsky.social" },
      repostedAt: "2026-11-18T05:00:00.000Z",
    },
    feedContext: "repost-context",
  };
}

/**
 * Crea una respuesta completa getFeed:
 * `{ feed: [item1, item2, ...] }`
 *
 * @param {object[]} [posts] - Array de items de feed.
 * @returns {object} Respuesta getFeed.
 */
export function makeFullResponse(posts) {
  return { feed: (posts || []).map(function (p) { return p; }) };
}
