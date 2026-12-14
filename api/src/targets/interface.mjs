/**
 * Interfaz común para todos los destinos de la API.
 * Cada motor implementa: init(), upsert(), count(), close().
 */

export default {
  /**
   * @param {object} targetCfg - Configuración específica del destino
   */
  init(targetCfg) {
    throw new Error("init() no implementado");
  },

  /**
   * Inserta o actualiza registros por `key` (upsert idempotente).
   * `captured_at` no se sobrescribe.
   *
   * @param {Array} records - Array de registros post@2
   * @param {object} targetCfg - Configuración del destino
   * @returns {{ upserted: number, failed: Array<{key: string, error: string}> }}
   */
  async upsert(records, targetCfg) {
    throw new Error("upsert() no implementado");
  },

  /**
   * Retorna el número de registros almacenados.
   *
   * @param {object} targetCfg - Configuración del destino
   * @returns {number}
   */
  async count(targetCfg) {
    throw new Error("count() no implementado");
  },

  /**
   * Cierra la conexión/libera recursos.
   */
  async close() {
    throw new Error("close() no implementado");
  }
};
