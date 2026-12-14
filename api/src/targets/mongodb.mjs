/**
 * Implementación MongoDB del destino de ingesta.
 * Driver: mongodb (MongoDB Node.js Driver).
 * Colección `posts` (nombre configurable) con upsert por `_id = key`.
 * captured_at se conserva con $setOnInsert.
 */

import { MongoClient } from "mongodb";
import BaseTarget from "./interface.mjs";

const COLLECTION_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

function validateCollectionName(name) {
  const t = name || "posts";
  if (!COLLECTION_REGEX.test(t)) {
    throw new Error("nombre de colección no válido");
  }
  return t;
}

export default class MongoDBTarget extends BaseTarget {
  /** @type {MongoClient | null} */
  #client = null;
  /** @type {string} */
  #collectionName = "posts";
  /** @type {string} */
  #dbName = "social_crawler";

  init(targetCfg) {
    this.#collectionName = validateCollectionName(targetCfg.collection || "posts");
    this.#dbName = targetCfg.database || "social_crawler";
    this.#client = new MongoClient(targetCfg.url);
    return this;
  }

  /**
   * @param {Array} records - Array de registros post@2
   * @param {object} targetCfg
   * @returns {{ upserted: number, failed: Array<{key: string, error: string}> }}
   */
  async upsert(records, targetCfg) {
    const cfg = targetCfg || this.#targetCfg;
    if (!this.#client) this.init(cfg);

    const db = this.#client.db(this.#dbName);
    const col = db.collection(this.#collectionName);

    let upserted = 0;
    const failed = [];

    for (const rec of records) {
      try {
        const key = rec.key;
        if (!key) {
          failed.push({ key: "<sin-key>", error: "campo 'key' ausente" });
          continue;
        }

        const capturedAt = rec.captured_at || new Date();

        // $setOnInsert garantiza que captured_at solo se escribe en insert,
        // no se sobrescribe en upsert (si ya existe, se conserva).
        await col.updateOne(
          { key },
          {
            $set: {
              platform: rec.platform || null,
              id: rec.id || null,
              kind: rec.kind || "post",
              url: rec.url || null,
              author_handle: (rec.author || {}).handle || null,
              author_name: (rec.author || {}).name || null,
              text: rec.text || null,
              posted_at: rec.posted_at || null,
              sponsored: rec.sponsored ? true : false,
              metrics: rec.metrics || {},
              record: rec
              // captured_at NO se pone aquí — $setOnInsert lo maneja solo en INSERT
            },
            $setOnInsert: { captured_at: capturedAt }
          },
          { upsert: true }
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
    if (!this.#client) this.init(cfg);

    const db = this.#client.db(this.#dbName);
    const col = db.collection(this.#collectionName);
    return col.countDocuments();
  }

  async close() {
    if (this.#client) {
      await this.#client.close();
      this.#client = null;
    }
  }
}
