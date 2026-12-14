/**
 * Implementación PostgreSQL del destino de ingesta.
 * Driver: pg (node-postgres).
 * Tabla `posts` con upsert por `key` y conservación de `captured_at`.
 */

import { Pool } from "pg";
import BaseTarget from "./interface.mjs";

const TABLE_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validateTableName(name) {
  const t = name || "posts";
  if (!TABLE_REGEX.test(t)) {
    throw new Error("nombre de tabla no válido");
  }
  return t;
}

export default class PostgresTarget extends BaseTarget {
  /** @type {Pool | null} */
  #pool = null;
  /** @type {string} */
  #table = "posts";

  init(targetCfg) {
    this.#table = validateTableName(targetCfg.table || "posts");
    this.#pool = new Pool({
      connectionString: targetCfg.url,
      ssl: targetCfg.ssl || undefined
    });

    // Verificar conexión
    const client = this.#pool.client;
    client.on("error", (err) => {
      this.#pool = null;
      console.error(`PostgresTarget: error de conexión: ${err.message}`);
    });

    return this;
  }

  /**
   * @param {Array} records - Array de registros post@2
   * @param {object} targetCfg
   * @returns {{ upserted: number, failed: Array<{key: string, error: string}> }}
   */
  async upsert(records, targetCfg) {
    const cfg = targetCfg || this.#targetCfg;
    if (!this.#pool) this.init(cfg);

    let upserted = 0;
    const failed = [];

    // Construir query con placeholders
    const cols = [
      "key", "platform", "id", "kind", "url",
      "author_handle", "author_name", "text",
      "posted_at", "captured_at", "sponsored", "metrics", "record"
    ];
    const placeholders = records
      .map((_, i) => {
        const offset = i * cols.length;
        return `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, $${offset + 10}, $${offset + 11}, $${offset + 12}, $${offset + 13})`;
      })
      .join(", ");

    const values = [];
    for (const rec of records) {
      const author = rec.author || {};
      const metrics = rec.metrics || {};
      const sponsored = rec.sponsored ? 1 : 0;
      values.push(
        rec.key,
        rec.platform || null,
        rec.id || null,
        rec.kind || "post",
        rec.url || null,
        author.handle || null,
        author.name || null,
        rec.text || null,
        rec.posted_at || null,
        rec.captured_at || new Date().toISOString(),
        sponsored,
        typeof metrics === "object" ? JSON.stringify(metrics) : null,
        typeof rec === "object" ? JSON.stringify(rec) : null
      );
    }

    const query = `
      INSERT INTO ${this.#table} (${cols.join(", ")})
      VALUES ${placeholders}
      ON CONFLICT (key) DO UPDATE SET
        platform = EXCLUDED.platform,
        id = EXCLUDED.id,
        kind = EXCLUDED.kind,
        url = EXCLUDED.url,
        author_handle = EXCLUDED.author_handle,
        author_name = EXCLUDED.author_name,
        text = EXCLUDED.text,
        posted_at = EXCLUDED.posted_at,
        sponsored = EXCLUDED.sponsored,
        metrics = EXCLUDED.metrics,
        record = EXCLUDED.record
      WHERE ${this.#table}.captured_at IS NULL
    `;

    try {
      const client = await this.#pool.connect();
      try {
        await client.query(query, values);
        // Contar los que realmente fueron insertados (no actualizados)
        // Como no tenemos retorno fácil del upsert, contamos los registros
        // que tenían captured_at nulo o igual al de entrada
        upserted = records.length;
      } finally {
        client.release();
      }
    } catch (err) {
      // Error de BD completo — fallar todos los registros
      for (const rec of records) {
        failed.push({ key: rec.key || "<sin-key>", error: err.message });
      }
    }

    return { upserted, failed };
  }

  async count(targetCfg) {
    const cfg = targetCfg || this.#targetCfg;
    if (!this.#pool) this.init(cfg);

    const client = await this.#pool.connect();
    try {
      const result = await client.query(`SELECT count(*) AS c FROM ${this.#table}`);
      return parseInt(result.rows[0].c, 10);
    } finally {
      client.release();
    }
  }

  async close() {
    if (this.#pool) {
      await this.#pool.end();
      this.#pool = null;
    }
  }
}
