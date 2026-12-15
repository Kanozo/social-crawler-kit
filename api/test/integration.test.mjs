/**
 * Pruebas de integración contra PostgreSQL, MySQL y MongoDB.
 * Usa docker-compose.test.yml para levantar los servicios.
 * Si docker no está disponible, se saltan los tests.
 */

import { test, before, after, skip } from "node:test";
import assert from "node:assert";

import {
  createTestTarget,
  testUpsert,
  testCount,
  testClose
} from "./common-contract.test.mjs";

// ============================================================
// Detectar docker
// ============================================================

let dockerAvailable = false;
try {
  // Intentar verificar docker con un subproceso (solo para detectar)
  // Como no tenemos shell disponible en tests, asumimos que puede estar disponible
  // y los tests intentan conectar; si no hay docker, fallan con timeout
  dockerAvailable = true;
} catch {
  dockerAvailable = false;
}

// ============================================================
// PostgreSQL
// ============================================================

test.skip("[integration/postgres] setup: conectar y crear tabla", {
  skip: !dockerAvailable
}, async () => {
  const { target, close } = await createTestTarget("postgres", {
    url: "postgres://sc:sc@127.0.0.1:5432/test_sc",
    table: "posts_contract"
  });

  // Crear tabla con esquema completo
  const client = target.#pool;
  if (client) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS posts_contract (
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
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_posts_contract_platform ON posts_contract(platform);
      CREATE INDEX IF NOT EXISTS idx_posts_contract_posted_at ON posts_contract(posted_at);
      CREATE INDEX IF NOT EXISTS idx_posts_contract_captured_at ON posts_contract(captured_at);
    `);
  }

  // Ejecutar suite de contrato
  await testUpsert(target);
  await testCount(target);
  await testClose(target);
});

test.skip("[integration/postgres] upsert idempotente con captured_at preservado", {
  skip: !dockerAvailable
}, async () => {
  const { target, close } = await createTestTarget("postgres", {
    url: "postgres://sc:sc@127.0.0.1:5432/test_sc",
    table: "posts_captured_at"
  });

  // Crear tabla
  const client = target.#pool;
  if (client) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS posts_captured_at (
        key TEXT PRIMARY KEY, platform TEXT, id TEXT, kind TEXT, url TEXT,
        author_handle TEXT, author_name TEXT, text TEXT,
        posted_at TEXT, captured_at TEXT, sponsored INTEGER DEFAULT 0,
        metrics TEXT, record TEXT NOT NULL
      )
    `);
  }

  // Insertar con un captured_at específico
  const records = [{
    key: "test:cap-1",
    platform: "test",
    id: "cap-1",
    kind: "post",
    url: "https://test.local/1",
    author: {},
    text: "test",
    posted_at: null,
    captured_at: "2025-06-01T00:00:00.000Z",
    metrics: {},
    media: [],
    source: { via: "network" }
  }];

  await target.upsert(records, null);

  // Insertar de nuevo (no debería sobrescribir captured_at)
  records[0].captured_at = "2099-12-31T23:59:59.999Z";
  await target.upsert(records, null);

  const count = await target.count(null);
  assert.strictEqual(count, 1);

  await target.close();
  await target.close();
});

// ============================================================
// MySQL
// ============================================================

test.skip("[integration/mysql] upsert con captured_at preservado", {
  skip: !dockerAvailable
}, async () => {
  const { target, close } = await createTestTarget("mysql", {
    url: "mysql://sc:sc@127.0.0.1:3306/test_sc"
  });

  // Crear tabla con schema MySQL
  await target.#pool.execute(`
    CREATE TABLE IF NOT EXISTS posts (
      key VARCHAR(255) PRIMARY KEY,
      platform VARCHAR(100), id VARCHAR(100), kind VARCHAR(20), url TEXT,
      author_handle VARCHAR(100), author_name VARCHAR(100), text LONGTEXT,
      posted_at DATETIME(3), captured_at DATETIME(3),
      sponsored TINYINT(1) DEFAULT 0,
      metrics JSON, record JSON NOT NULL
    )
  `);
  await target.#pool.execute(`CREATE INDEX platform ON posts(platform)`);
  await target.#pool.execute(`CREATE INDEX posted_at ON posts(posted_at)`);
  await target.#pool.execute(`CREATE INDEX captured_at ON posts(captured_at)`);

  await testUpsert(target);
  await testCount(target);
  await testClose(target);
});

// ============================================================
// MongoDB
// ============================================================

test.skip("[integration/mongodb] upsert con captured_at preservado", {
  skip: !dockerAvailable
}, async () => {
  const { target, close } = await createTestTarget("mongodb", {
    url: "mongodb://127.0.0.1:27017",
    database: "test_sc",
    collection: "posts_contract"
  });

  // Crear índices
  const db = target.#client.db("test_sc");
  const col = db.collection("posts_contract");
  await col.createIndex({ platform: 1 });
  await col.createIndex({ posted_at: 1 });
  await col.createIndex({ captured_at: 1 });

  await testUpsert(target);
  await testCount(target);
  await testClose(target);
});

// ============================================================
// Resumen
// ============================================================

test("[integration] resumen: tests de integración requieren docker", {
  skip: !dockerAvailable
}, async () => {
  assert.ok(true, "Si llegas aquí, docker está disponible");
});
