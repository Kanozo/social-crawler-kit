/**
 * Implementación SQLite del destino de ingesta.
 * Usa better-sqlite3 (síncrono, rápido, simple).
 * Tabla `posts` con upsert por `key` y conservación de `captured_at`.
 */

import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import BaseTarget from "./interface.mjs";

export default class SqliteTarget extends BaseTarget {
  /** @type {Database} */
  #db = null;
  /** @type {object} */
  #targetCfg = null;

  init(targetCfg) {
    this.#targetCfg = targetCfg;
    const path = targetCfg.path || "./data/social-crawler.db";
    mkdirSync(dirname(path), { recursive: true });
    this.#db = new Database(path);

    // Configuración de optimización
    this.#db.pragma("journal_mode = WAL");
    this.#db.pragma("synchronous = NORMAL");
    this.#db.pragma("foreign_keys = ON");

    // Crear tabla si no existe
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS posts (
        key        TEXT PRIMARY KEY,
        platform   TEXT,
        id         TEXT,
        kind       TEXT,
        url        TEXT,
        author_handle TEXT,
        author_name TEXT,
        text       TEXT,
        posted_at  TEXT,
        captured_at TEXT,
        sponsored  INTEGER DEFAULT 0,
        metrics    TEXT,
        record     TEXT NOT NULL
      )
    `);

    // Índices
    this.#db.exec(`
      CREATE INDEX IF NOT EXISTS idx_posts_platform ON posts(platform);
      CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts(posted_at);
      CREATE INDEX IF NOT EXISTS idx_posts_captured_at ON posts(captured_at);
    `);

    // Preparar statements para upsert
    this.#insertStmt = this.#db.prepare(`
      INSERT INTO posts (
        key, platform, id, kind, url,
        author_handle, author_name, text,
        posted_at, captured_at, sponsored, metrics, record
      ) VALUES (
        @key, @platform, @id, @kind, @url,
        @author_handle, @author_name, @text,
        @posted_at, @captured_at, @sponsored, @metrics, @record
      )
      ON CONFLICT(key) DO UPDATE SET
        platform = excluded.platform,
        id = excluded.id,
        kind = excluded.kind,
        url = excluded.url,
        author_handle = excluded.author_handle,
        author_name = excluded.author_name,
        text = excluded.text,
        posted_at = excluded.posted_at,
        sponsored = excluded.sponsored,
        metrics = excluded.metrics,
        record = excluded.record
    `);

    this.#countStmt = this.#db.prepare("SELECT count(*) as c FROM posts");

    return this;
  }

  /**
   * @param {Array} records - Array de registros post@2
   * @param {object} targetCfg
   * @returns {{ upserted: number, failed: Array<{key: string, error: string}> }}
   */
  async upsert(records, targetCfg) {
    const cfg = targetCfg || this.#targetCfg;
    if (!this.#db) this.init(cfg);

    let upserted = 0;
    const failed = [];

    for (const rec of records) {
      try {
        // Extraer campos del post@2
        const key = rec.key;
        if (!key) {
          failed.push({ key: "<sin-key>", error: "campo 'key' ausente" });
          continue;
        }

        const author = rec.author || {};
        const metrics = rec.metrics || {};
        const sponsored = rec.sponsored ? 1 : 0;

        this.#insertStmt.run({
          key,
          platform: rec.platform || null,
          id: rec.id || null,
          kind: rec.kind || "post",
          url: rec.url || null,
          author_handle: author.handle || null,
          author_name: author.name || null,
          text: rec.text || null,
          posted_at: rec.posted_at || null,
          captured_at: rec.captured_at || new Date().toISOString(),
          sponsored,
          metrics: JSON.stringify(metrics),
          record: JSON.stringify(rec)
        });
        upserted++;
      } catch (err) {
        failed.push({ key: rec.key || "<sin-key>", error: err.message });
      }
    }

    return { upserted, failed };
  }

  async count(targetCfg) {
    const cfg = targetCfg || this.#targetCfg;
    if (!this.#db) this.init(cfg);
    const row = this.#countStmt.get();
    return row.c;
  }

  async close() {
    if (this.#db) {
      this.#db.close();
      this.#db = null;
    }
  }
}
