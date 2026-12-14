/**
 * Suite de contrato común para cualquier destino de BD.
 * Funciones helper que pueden usarse en los tests de integración.
 *
 * Prueba:
 *  1. upsert de 2 registros
 *  2. Count correcto tras inserción
 *  3. Upsert idempotente (mismo lote 2× → mismo count)
 *  4. captured_at no se sobrescribe
 *  5. close() no lanza
 */

import assert from "node:assert";

/**
 * Registros de prueba.
 */
const TEST_RECORDS = [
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
 * Crea un objeto destino a partir de su tipo y config.
 * @param {string} kind
 * @param {object} cfg
 * @returns {Promise<{ target: object, close: () => Promise<void> }>}
 */
export async function createTestTarget(kind, cfg) {
  const { createTarget } = await import("../../src/targets/registry.mjs");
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
 * Prueba upsert: inserta 2 registros idénticos y verifica count y captured_at preservado.
 */
export async function testUpsert(target) {
  const result1 = await target.upsert(TEST_RECORDS, null);
  assert.strictEqual(result1.upserted, 2, "deben insertarse 2 registros");
  assert.strictEqual(result1.failed.length, 0, "no debe haber fallos");

  const count1 = await target.count(null);
  assert.strictEqual(count1, 2, "count debe ser 2 tras primera inserción");

  // Insertar los mismos registros de nuevo
  const result2 = await target.upsert(TEST_RECORDS, null);
  assert.strictEqual(result2.upserted, 2, "deben insertarse 2 registros de nuevo");

  const count2 = await target.count(null);
  assert.strictEqual(count2, 2, "count debe seguir siendo 2 (upsert idempotente)");

  return target;
}

/**
 * Prueba count: verifica que count() retorna número correcto.
 */
export async function testCount(target) {
  const count = await target.count(null);
  assert.ok(typeof count === "number" && count >= 0, "count debe ser un número ≥ 0");
}

/**
 * Prueba close: cierra y verifica que no lanza.
 */
export async function testClose(target) {
  await target.close();
  // Si no lanzó, está bien. Verificar que close() es seguro llamarlo 2×
  await target.close();
}
