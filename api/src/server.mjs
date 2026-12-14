/**
 * Servidor Fastify — punto de entrada de la API de ingesta.
 * Lee config, registra plugins y rutas, escucha en 127.0.0.1:8787.
 * Maneja graceful shutdown (SIGTERM/SIGINT).
 */

import Fastify from "fastify";
import fastifyCors from "fastify-cors";
import fastifyRateLimit from "fastify-rate-limit";
import pino from "pino";

import configModule from "./config.mjs";
import authModule from "./auth.mjs";
import { initTargets, closeTargets } from "./targets/registry.mjs";

const authPlugin = authModule.authPlugin;

const VERSION = "1.0.0";

async function createServer() {
  const config = configModule.loadConfig();

  // Logger: sin secretos (no loguea bodies, headers de auth, ni strings de conexión)
  const logger = pino({
    level: config.logLevel || "info",
    transport:
      process.env.NODE_ENV !== "production"
        ? { target: "pino/file", targetOptions: { destination: 1 } }
        : undefined,
    redact: {
      paths: ["authorization", "x-api-key", "*connectionString*", "*password*"],
      remove: true
    }
  });

  const app = Fastify({
    logger,
    bodyLimit: (config.limits?.bodyMB || 5) * 1024 * 1024
  });

  // Exponer config en el instancia para que las rutas lo usen
  app.config = { ...config, version: VERSION };

  // CORS: solo localhost
  await app.register(fastifyCors, {
    origin: ["http://127.0.0.1:" + config.listen.port, "http://localhost:" + config.listen.port],
    methods: ["GET", "POST"]
  });

  // Rate limiting
  await app.register(fastifyRateLimit, {
    max: config.limits?.ratePerMin || 120,
    timeWindow: 60000, // 1 minuto
    keyGenerator: (req) => {
      const ip = req.ip || req.raw.socket.remoteAddress || "unknown";
      return ip;
    },
    skip: (req) => req.routeOptions.url === "/v1/health"
  });

  // Autenticación (se registra antes de las rutas que la requieren)
  await app.register(authPlugin);

  // Inicializar destinos de bases de datos
  const targets = new Map();
  if (config.targets && typeof config.targets === "object" && Object.keys(config.targets).length > 0) {
    for (const [id, cfg] of Object.entries(config.targets)) {
      try {
        const { createTarget } = await import("./targets/registry.mjs");
        const target = createTarget(cfg.kind, cfg);
        target.init(cfg);
        targets.set(id, target);
      } catch (err) {
        logger.warn({ target: id, error: err.message }, `Destino "${id}" no disponible (driver no instalado o config inválida)`);
      }
    }
  }
  app.targets = targets;

  // Registrar rutas
  const routeFiles = await import.meta.glob("./src/routes/*.mjs", { eager: false });
  for (const mod of Object.values(routeFiles)) {
    const routeModule = await mod();
    const routeDef = routeModule.default || routeModule;
    if (routeDef.register) {
      await app.register(routeDef.register || routeDef, {});
    }
  }

  // Manejador de errores global: sin exponer stack traces
  app.setErrorHandler((error, request, reply) => {
    logger.error({ err: error.message }, "Error interno");
    return reply.status(500).send({
      ok: false,
      code: "E_INTERNAL",
      error: "Error interno del servidor"
    });
  });

  return { app, targets };
}

// Arranque
async function main() {
  const { app, targets } = await createServer();

  const { host, port } = app.config.listen;

  try {
    await app.listen({ host, port });
    app.log.info(`API escuchando en http://${host}:${port}`);
  } catch (err) {
    app.log.error(err, "Error al iniciar la API");
    await closeTargets(targets);
    process.exit(1);
  }

  // Graceful shutdown
  const shutdown = async () => {
    app.log.info("Shutting down...");
    try {
      await app.close();
    } catch (err) {
      app.log.error(err, "Error al cerrar el servidor");
    }
    const closeErrors = await closeTargets(targets);
    if (closeErrors.length > 0) {
      app.log.warn({ errors: closeErrors }, "Errores al cerrar destinos");
    }
    process.exit(0);
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main();
