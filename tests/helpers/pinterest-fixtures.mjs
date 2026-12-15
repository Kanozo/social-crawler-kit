/**
 * Pinterest — Fixture helper para los tests del adaptador (SPEC-013).
 * ==================================================================
 * Carga fixtures reales de `tests/fixtures/pinterest/` con el helper común de
 * `fixtures.mjs` (que además lee el `.meta.json` de saneamiento).
 *
 * Uso:
 *   const response = await loadPinterestFixture("home-feed");
 *   const parsed = adapter.parse(JSON.stringify(response), { operation: "HomeFeed" });
 */

import { loadFixture } from "./fixtures.mjs";

/**
 * Carga y parsea una fixture de Pinterest.
 *
 * El cuerpo de `tests/fixtures/pinterest/<name>.json` es la respuesta completa
 * (JSON), tal como la dejó el saneador.
 *
 * @param {string} name - nombre base de la fixture (sin extensión).
 * @returns {Promise<{data: object, body: string, meta: object|null}>}
 *   `data` es la respuesta ya parseada; `body` el texto crudo (para `parse`);
 *   `meta` el `.meta.json` de saneamiento, o `null` si no existe.
 */
export async function loadPinterestFixture(name) {
  const { body, meta } = await loadFixture("pinterest", name);
  let data;
  try {
    data = JSON.parse(body);
  } catch (e) {
    throw new Error(`Fixture Pinterest "${name}" no es JSON válido: ${e.message}`);
  }
  return { data, body, meta };
}
