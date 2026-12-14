/**
 * POST /v1/posts — Recibe registros post@2 para persistencia.
 * Requiere auth con scope `ingest`.
 * Valida con AJV contra post.v2.schema.json.
 * Persiste en todos los destinos configurados.
 */

import Ajv from "ajv";
import addFormats from "ajv-formats";
import schema from "../../schemas/post.v2.schema.json" with { type: "json" };

const MAX_RECORDS = 200;

// Schema array: body contiene { targets: string[], records: [post@2, ...] }
const bodySchema = {
  type: "object",
  required: ["records"],
  additionalProperties: false,
  properties: {
    targets: {
      type: "array",
      items: { type: "string" },
      maxItems: 10
    },
    records: {
      type: "array",
      items: schema,
      maxItems: MAX_RECORDS
    }
  }
};

export default {
  name: "posts",
  async register(fastify) {
    // Configurar AJV
    const ajv = new Ajv({ allErrors: true, strict: false });
    addFormats(ajv);
    const validateBody = ajv.compile(bodySchema);
    const validateRecord = ajv.compile(schema);

    // Validador de scope
    const requireIngest = async (request, reply) => {
      if (!request.apiKey || !request.apiKey.scopes.includes("ingest")) {
        return reply.status(403).send({
          ok: false,
          code: "E_SCOPE",
          error: "Scope 'ingest' requerido"
        });
      }
    };

    fastify.post("/v1/posts",
      { preValidation: requireIngest },
      async (request, reply) => {
        const body = request.body;

        // Validar estructura del body
        if (!validateBody(body)) {
          const errors = ajv.errorsText(validateBody.errors, { dataVar: "body" });
          return reply.status(400).send({
            ok: false,
            code: "E_VALIDATION",
            error: errors
          });
        }

        const { records } = body;

        // Límite de registros
        if (records.length > MAX_RECORDS) {
          return reply.status(413).send({
            ok: false,
            code: "E_TOO_LARGE",
            error: `Máximo ${MAX_RECORDS} registros por lote`
          });
        }

        // Validar cada registro contra el schema post@2
        const validationErrors = [];
        for (let i = 0; i < records.length; i++) {
          if (!validateRecord(records[i])) {
            const errs = ajv.errorsText(validateRecord.errors, {
              dataVar: `records[${i}]`
            });
            validationErrors.push(errs);
          }
        }

        if (validationErrors.length > 0) {
          return reply.status(400).send({
            ok: false,
            code: "E_VALIDATION",
            error: validationErrors[0]
          });
        }

        // Determinar destinos: targets del body o todos los configurados
        const targetIds = body.targets || Object.keys(fastify.config.targets || {});

        const results = {};
        const targets = fastify.targets;

        for (const tid of targetIds) {
          const target = targets.get(tid);
          if (!target) {
            results[tid] = { upserted: 0, failed: [] };
            continue;
          }

          try {
            const cfg = fastify.config.targets[tid];
            const result = await target.upsert(records, cfg);
            results[tid] = result;
          } catch (err) {
            // Error de BD: no exponer cadenas de conexión
            fastify.log.error({ target: tid, error: err.message }, "Error al persistir en destino");
            results[tid] = {
              upserted: 0,
              failed: records.map(r => ({ key: r.key || "<sin-key>", error: "E_DB" }))
            };
          }
        }

        return { results };
      }
    );
  }
};
