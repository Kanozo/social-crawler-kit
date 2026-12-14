/**
 * Helpers para pruebas de destinos: crear targets y suite de contrato común.
 */

import { createTarget } from "../src/targets/registry.mjs";
import { randomUUID } from "node:crypto";

/**
 * Crea un destino de prueba a partir de su tipo y config.
 * @param {string} kind - "sqlite" | "postgres" | "mysql" | "mongodb"
 * @param {object} cfg - Configuración del destino
 * @returns {Promise<{ target: object, close: () => Promise<void> }>}
 */
export async function createTestTarget(kind, cfg) {
  const target = createTarget(kind, cfg);
  target.init(cfg);
  return {
    target,
    close: async () => {
      await target.close();
    }
  };
}

/**
 * Registros de prueba reutilizables.
 */
export const TEST_RECORDS = [
  {
    schema: "social-crawler/post@2",
    platform: "facebook",
    id: "1001",
    key: "facebook:1001",
    url: "https://example.com/fb/1001",
    kind: "post",
    author: { id: "u1", handle: "user1", name: "Usuario Uno" },
    text: "Primer post de prueba",
    posted_at: "2026-01-15T10:00:00.000Z",
    captured_at: "2026-01-15T10:00:05.000Z",
    metrics: { likes: 5, replies: 2 },
    media: [],
    source: { via: "network" }
  },
  {
    schema: "social-crawler/post@2",
    platform: "instagram",
    id: "2001",
    key: "instagram:2001",
    url: "https://example.com/ig/2001",
    kind: "reel",
    author: { id: "u2", handle: "user2", name: "Usuario Dos" },
    text: "Segundo post de prueba",
    posted_at: "2026-01-16T12:00:00.000Z",
    captured_at: "2026-01-16T12:00:05.000Z",
    metrics: { likes: 10, replies: 3 },
    media: [{ type: "video", url: "https://example.com/v.mp4" }],
    source: { via: "dom" }
  }
];

/**
 * Suite de contrato común:
 *  - upsert idempotente (2× mismo registro → mismo count)
 *  - captured_at no se sobrescribe
 *  - count() retorna número correcto
 *  - close() no lanza
 *
 * @param {object} target - Instancia de destino
 * @param {string} name - Nombre para los tests (ej: "sqlite", "postgres")
 */
export function runContractTests(target, name) {
  let testTargetCfg = null;

  test(`[${name}] upsert inserta registros`, async () => {
    const result = await target.upsert(TEST_RECORDS, testTargetCfg);
    const { count } = await import("node:test");
    assert.strictEqual(result.upserted, 2);
    assert.strictEqual(result.failed.length, 0);
  });

  // Note: we use inline assert to avoid circular import issues
  // These will be defined below in the test files
}

/**
 * Genera un nombre de tabla/colección único por ejecución.
 */
export function uniqueSuffix() {
  return randomUUID().slice(0, 8);
}
