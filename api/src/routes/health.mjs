/**
 * GET /v1/health — Estado del servicio.
 * No requiere autenticación.
 * Con auth → añade lista de destinos.
 */

export default {
  name: "health",
  async register(fastify) {
    fastify.get("/v1/health", async (request) => {
      const resp = { ok: true, version: fastify.config.version || "1.0.0" };

      // Si hay auth, añade detalles de targets
      if (request.apiKey) {
        resp.targets = [];
        for (const [id, target] of fastify.targets) {
          try {
            const cfg = fastify.config.targets[id];
            await target.count(cfg);
            resp.targets.push({ id, kind: cfg.kind, ok: true });
          } catch {
            resp.targets.push({ id, kind: fastify.config.targets[id]?.kind || "unknown", ok: false });
          }
        }
      }

      return resp;
    });
  }
};
