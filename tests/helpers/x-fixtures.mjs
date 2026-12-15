/**
 * X (Twitter) — Fixture helper para los tests del adaptador (SPEC-011).
 * ===================================================================
 * Carga fixtures reales de `tests/fixtures/x/` con el helper común de
 * `fixtures.mjs` (que además lee el `.meta.json` de saneamiento).
 *
 * Uso:
 *   const response = await loadXFixture("home-timeline");
 *   const parsed = adapter.parse(JSON.stringify(response), { operation: "HomeTimeline" });
 */

import { loadFixture } from "./fixtures.mjs";

/**
 * Carga y parsea una fixture de X.
 *
 * El cuerpo de `tests/fixtures/x/<name>.json` es la respuesta GraphQL completa
 * (JSON), tal como la dejó el saneador.
 *
 * @param {string} name - nombre base de la fixture (sin extensión).
 * @returns {Promise<{data: object, body: string, meta: object|null}>}
 *   `data` es la respuesta ya parseada; `body` el texto crudo (para `parse`);
 *   `meta` el `.meta.json` de saneamiento, o `null` si no existe.
 */
export async function loadXFixture(name) {
  const { body, meta } = await loadFixture("x", name);
  let data;
  try {
    data = JSON.parse(body);
  } catch (e) {
    throw new Error(`Fixture X "${name}" no es JSON válido: ${e.message}`);
  }
  return { data, body, meta };
}
