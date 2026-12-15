/**
 * threads-fixtures.mjs
 * ====================
 * Carga fixtures de Threads para pruebas del adaptador.
 *
 * Uso:
 *   import { loadThreadsFixture } from "./helpers/threads-fixtures.mjs";
 *   const { body, meta } = await loadThreadsFixture("home-feed");
 */
import { loadFixture } from "./fixtures.mjs";

/**
 * @param {string} name - nombre base de la fixture (sin extensión)
 * @returns {Promise<{ body: string, meta: object | null }>}
 */
export async function loadThreadsFixture(name) {
  return loadFixture("threads", name);
}
