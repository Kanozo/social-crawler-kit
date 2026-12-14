/**
 * Fábrica de destinos: instancia el driver correcto según `kind`.
 * Drivers opcionales: pg, mysql2, mongodb (solo disponibles si instalados).
 */

import SqliteTarget from "./sqlite.mjs";
import PostgresTarget from "./postgres.mjs";
import MysqlTarget from "./mysql.mjs";
import MongoDBTarget from "./mongodb.mjs";

/**
 * @param {string} kind - "sqlite" | "postgres" | "mysql" | "mongodb"
 * @param {object} targetCfg - Configuración del destino
 * @returns {import("./interface.mjs").default}
 */
export function createTarget(kind, targetCfg) {
  switch (kind) {
    case "sqlite":
      return new SqliteTarget();
    case "postgres":
      return new PostgresTarget();
    case "mysql":
      return new MysqlTarget();
    case "mongodb":
      return new MongoDBTarget();
    default:
      throw new Error(`tipo de destino desconocido: ${kind}`);
  }
}

/**
 * Inicializa todos los destinos de la configuración.
 * @param {object} targetsCfg - Objeto de destinos: { "id": { kind, ...cfg } }
 * @returns {Promise<Map<string, import("./interface.mjs").default>>}
 */
export async function initTargets(targetsCfg) {
  const map = new Map();

  for (const [id, cfg] of Object.entries(targetsCfg)) {
    const target = createTarget(cfg.kind, cfg);
    try {
      target.init(cfg);
      map.set(id, target);
    } catch (err) {
      // Si el driver no está instalado, marcar como no disponible
      console.error(`Destino "${id}": ${err.message}`);
    }
  }

  return map;
}

/**
 * Cierra todos los destinos.
 * @param {Map<string, import("./interface.mjs").default>} targets
 */
export async function closeTargets(targets) {
  const errors = [];
  for (const [id, target] of targets) {
    try {
      await target.close();
    } catch (err) {
      errors.push({ id, error: err.message });
    }
  }
  return errors;
}
