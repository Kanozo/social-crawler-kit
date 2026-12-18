/**
 * fixtures.mjs
 * ============
 * Carga fixtures de pruebas desde tests/fixtures/<plataforma>/<nombre>.<ext>
 * junto con su <nombre>.meta.json cuando existe.
 *
 * Uso:
 *   import { loadFixture, listFixtures } from "./helpers/fixtures.mjs";
 *   const { body, meta } = await loadFixture("facebook", "feed-page");
 *
 * `body` es el texto crudo del archivo (JSON, NDJSON o HTML con JSON embebido).
 * `meta` es el objeto parseado de .meta.json, o null si no existe.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const FIXTURES_DIR = path.join(repoRoot, "tests", "fixtures");

const EXTS = [".json", ".ndjson", ".html.json"];

/** Ruta del archivo de fixture, probando las extensiones soportadas. */
function fixturePath(platform, name) {
  for (const ext of EXTS) {
    const p = path.join(FIXTURES_DIR, platform, `${name}${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** Ruta del .meta.json asociado, si existe. */
function metaPath(platform, name) {
  const p = path.join(FIXTURES_DIR, platform, `${name}.meta.json`);
  return fs.existsSync(p) ? p : null;
}

/**
 * @param {string} platform - id de la plataforma (p. ej. "facebook", "instagram")
 * @param {string} name - nombre base de la fixture (sin extensión)
 * @returns {Promise<{ body: string, meta: object | null }>}
 */
export async function loadFixture(platform, name) {
  const p = fixturePath(platform, name);
  if (!p) {
    const err = new Error(
      `no se encontró la fixture "${name}" para la plataforma "${platform}" en ${FIXTURES_DIR}`
    );
    err.code = "ENOENT";
    err.platform = platform;
    err.name = name;
    throw err;
  }
  const body = fs.readFileSync(p, "utf8");
  let meta = null;
  const mp = metaPath(platform, name);
  if (mp) {
    try {
      meta = JSON.parse(fs.readFileSync(mp, "utf8"));
    } catch (_) {
      meta = null;
    }
  }
  return { body, meta };
}

/** Lista todas las rutas de fixture disponibles bajo tests/fixtures. */
export function listFixtures() {
  const res = [];
  if (!fs.existsSync(FIXTURES_DIR)) return res;
  for (const platform of fs.readdirSync(FIXTURES_DIR, { withFileTypes: true })) {
    if (!platform.isDirectory()) continue;
    const dir = path.join(FIXTURES_DIR, platform.name);
    // fixtures al vuelo y también en un nivel de subdirectorios (p. ej.
    // facebook/dom/login-wall.html de SPEC-034)
    const walk = (sub, rel) => {
      for (const f of fs.readdirSync(sub, { withFileTypes: true })) {
        if (f.isDirectory()) walk(path.join(sub, f.name), path.join(rel, f.name));
        else if (f.name.endsWith(".meta.json") || f.name === ".gitkeep") continue;
        else res.push({ platform: platform.name, name: path.join(rel, f.name).replace(/\\/g, "/").replace(/\.(json|ndjson|html\.json|html)$/, "") });
      }
    };
    walk(dir, "");
  }
  return res;
}
