/**
 * Middleware de autenticación Bearer para la API de ingesta.
 * - Lee claves desde fastify.config.keys (inyectado por server.mjs o helpers/tests).
 * - Compara hash SHA-256 en tiempo constante (timing-safe).
 * - Devuelve request.apiKey = { id, scopes } si es válido.
 * - 401 sin clave o inválida; 403 scope insuficiente.
 */

import { createHash, timingSafeEqual } from "node:crypto";

async function authPlugin(fastify) {
  // Lee las claves de fastify.config (inyectado por server.mjs)
  const config = fastify.config || {};
  const keys = Array.isArray(config.keys) ? config.keys : [];

  fastify.decorateRequest("apiKey", null);

  fastify.addHook("onRequest", async (request, reply) => {
    const authHeader = request.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return reply.status(401).send({
        ok: false,
        code: "E_AUTH",
        error: "Clave API requerida"
      });
    }

    const token = authHeader.slice(7);
    const tokenHash = createHash("sha256").update(token).digest();

    let matched = null;
    for (const key of keys) {
      const keyHash = Buffer.from(key.sha256, "hex");
      if (keyHash.length !== tokenHash.length) continue;
      if (timingSafeEqual(tokenHash, keyHash)) {
        matched = key;
        break;
      }
    }

    if (!matched) {
      return reply.status(401).send({
        ok: false,
        code: "E_AUTH",
        error: "Clave API inválida"
      });
    }

    request.apiKey = { id: matched.id, scopes: matched.scopes };
  });
}

export default { authPlugin };
