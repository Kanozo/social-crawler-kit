/**
 * Helper para tests: crea un servidor Fastify con config en memoria.
 * - Usa una clave "test-key" cuyo hash SHA-256 se calcula.
 * - SQLite en memoria (:memory:).
 * - Puerto configurable.
 * - Carga targets y rutas dinámicamente.
 */

import { createHash } from "node:crypto";
import Fastify from "fastify";
import fastifyCors from "fastify-cors";
import fastifyRateLimit from "fastify-rate-limit";
import pino from "pino";

import { authPlugin } from "../src/auth.mjs";

const VERSION = "1.0.0";
const TEST_KEY = "test-key";
const TEST_KEY_HASH = createHash("sha256").update(TEST_KEY).digest("hex");

const TEST_CONFIG = {
  listen: { host: "127.0.0.1", port: 18787 },
  limits: { bodyMB: 5, ratePerMin: 1000 },
  keys: [
    {
      id: "test",
      sha256: TEST_KEY_HASH,
      scopes: ["ingest"]
    }
  ],
  targets: {
    "sqlite-local": {
      kind: "sqlite",
      path: ":memory:"
    }
  },
  version: VERSION
};

async function createServer(port) {
  const config = {
    ...TEST_CONFIG,
    listen: { ...TEST_CONFIG.listen, port: port || TEST_CONFIG.listen.port }
  };

  const logger = pino({
    level: "warn", // Silenciar logs en tests
    transport: undefined
  });

  const app = Fastify({
    logger,
    bodyLimit: 5 * 1024 * 1024
  });

  app.config = config;

  await app.register(fastifyCors, {
    origin: ["http://127.0.0.1", "http://localhost"],
    methods: ["GET", "POST"]
  });

  await app.register(fastifyRateLimit, {
    max: 1000,
    timeWindow: 60000,
    keyGenerator: () => "test"
  });

  await app.register(authPlugin);

  // Inicializar destinos
  const targets = new Map();
  for (const [id, cfg] of Object.entries(config.targets)) {
    const { createTarget } = await import("../src/targets/registry.mjs");
    const target = createTarget(cfg.kind, cfg);
    target.init(cfg);
    targets.set(id, target);
  }
  app.targets = targets;

  // Registrar rutas (dinámicamente)
  const routeFiles = await import.meta.glob("../src/routes/*.mjs");
  for (const mod of Object.values(routeFiles)) {
    const def = (await mod()).default || (await mod());
    if (def.register) {
      await app.register(def.register, {});
    }
  }

  await app.ready();

  return app;
}

export { createServer };
