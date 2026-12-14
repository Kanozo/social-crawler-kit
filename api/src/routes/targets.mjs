/**
 * Endpoints de gestión de destinos.
 * GET /v1/targets/:id/count  → { count }
 * POST /v1/targets/:id/test  → { ok, error? }
 */

export default {
  name: "targets",
  async register(fastify) {
    // GET /v1/targets/:id/count
    fastify.get("/v1/targets/:id/count",
      { preValidation: async (request, reply) => {
        if (!request.apiKey || !request.apiKey.scopes.includes("ingest")) {
          return reply.status(403).send({
            ok: false,
            code: "E_SCOPE",
            error: "Scope 'ingest' requerido"
          });
        }
      }},
      async (request, reply) => {
        const id = request.params.id;
        const target = fastify.targets.get(id);

        if (!target) {
          return reply.status(404).send({
            ok: false,
            code: "E_TARGET_UNKNOWN",
            error: `Destino "${id}" no encontrado`
          });
        }

        try {
          const cfg = fastify.config.targets[id];
          const count = await target.count(cfg);
          return { count };
        } catch (err) {
          fastify.log.error({ target: id, error: err.message }, "Error al contar registros");
          return reply.status(502).send({
            ok: false,
            code: "E_DB",
            error: "Error de conexión a la base de datos"
          });
        }
      }
    );

    // POST /v1/targets/:id/test
    fastify.post("/v1/targets/:id/test",
      { preValidation: async (request, reply) => {
        if (!request.apiKey || !request.apiKey.scopes.includes("ingest")) {
          return reply.status(403).send({
            ok: false,
            code: "E_SCOPE",
            error: "Scope 'ingest' requerido"
          });
        }
      }},
      async (request, reply) => {
        const id = request.params.id;
        const target = fastify.targets.get(id);

        if (!target) {
          return reply.status(404).send({
            ok: false,
            code: "E_TARGET_UNKNOWN",
            error: `Destino "${id}" no encontrado`
          });
        }

        try {
          const cfg = fastify.config.targets[id];

          // Intentar un conteo para verificar la conexión
          await target.count(cfg);

          return { ok: true };
        } catch (err) {
          // No exponer detalles de conexión
          fastify.log.error({ target: id, error: err.message }, "Error al probar destino");
          return reply.status(502).send({
            ok: false,
            code: "E_DB",
            error: "Error de conexión a la base de datos"
          });
        }
      }
    );
  }
};
