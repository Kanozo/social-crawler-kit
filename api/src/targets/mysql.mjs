/**
 * Implementación MySQL del destino de ingesta.
 * Driver: mysql2/promise.
 * Tabla `posts` con upsert por `key` y conservación de `captured_at`.
 */

import mysql from "mysql2/promise";
import BaseTarget from "./interface.mjs";

const TABLE_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validateTableName(name) {
  const t = name || "posts";
  if (!TABLE_REGEX.test(t)) {
    throw new Error("nombre de tabla no válido");
  }
  return t;
}

export default class MysqlTarget extends BaseTarget {
  /** @type {mysql.Pool | null} */
  #pool = null;
  /** @type {string} */
  #table = "posts";

  init(targetCfg) {
    this.#table = validateTableName(targetCfg.table || "posts");
    this.#pool = mysql.createPool({
      connectionLimit: 10,
      uri: targetCfg.url,
      multipleStatements: false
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

    for (const rec of records) {
      try {
        const key = rec.key;
        if (!key) {
          failed.push({ key: "<sin-key>", error: "campo 'key' ausente" });
          continue;
        }

        const author = rec.author || {};
        const metrics = rec.metrics || {};
        const sponsored = rec.sponsored ? 1 : 0;
        const capturedAt = rec.captured_at || new Date().toISOString();

        await this.#pool.execute(
          `INSERT INTO \`${this.#table}\` (
            key, platform, id, kind, url,
            author_handle, author_name, text,
            posted_at, captured_at, sponsored, metrics, record
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            platform = VALUES(platform),
            id = VALUES(id),
            kind = VALUES(kind),
            url = VALUES(url),
            author_handle = VALUES(author_handle),
            author_name = VALUES(author_name),
            text = VALUES(text),
            posted_at = VALUES(posted_at),
            sponsored = VALUES(sponsored),
            metrics = VALUES(metrics),
            record = VALUES(record),
            captured_at = IF(captured_at IS NULL, VALUES(captured_at), captured_at)`,
          [
            key,
            rec.platform || null,
            rec.id || null,
            rec.kind || "post",
            rec.url || null,
            author.handle || null,
            author.name || null,
            rec.text || null,
            rec.posted_at || null,
            capturedAt,
            sponsored,
            typeof metrics === "object" ? JSON.stringify(metrics) : null,
            typeof rec === "object" ? JSON.stringify(rec) : null
          ]
        );
        upserted++;
      } catch (err) {
        failed.push({ key: rec.key || "<sin-key>", error: err.message });
      }
    }

    return { upserted, failed };
  }

  async count(targetCfg) {
    const cfg = targetCfg || this.#targetCfg;
    if (!this.#pool) this.init(cfg);

    const [rows] = await this.#pool.execute(`SELECT count(*) AS c FROM \`${this.#table}\``);
    return parseInt(rows[0].c, 10);
  }

  async close() {
    if (this.#pool) {
      await this.#pool.end();
      this.#pool = null;
    }
  }
}
