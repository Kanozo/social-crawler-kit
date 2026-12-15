#!/usr/bin/env node
/**
 * adapter-new.mjs
 * ===============
 * Generador de esqueleto para un adaptador de plataforma.
 *
 * Uso:
 *   node scripts/adapter-new.mjs <id> [--label "Nombre"]
 *
 * Genera la estructura base bajo `src/lib/platforms/<id>/` con plantillas
 * que el desarrollador rellena tras el /recon.
 *
 * Ejemplo:
 *   node scripts/adapter-new.mjs bluesky --label "Bluesky"
 */
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");

// ------------------------------------------------------------------
// ARGUMENTOS
// ------------------------------------------------------------------

function parseArgs(argv) {
  const args = argv.slice(2);
  if (!args[0] || args[0] === "--help" || args[0] === "-h") {
    console.error(`Uso: node scripts/adapter-new.mjs <id> [--label "Nombre"]

Genera la estructura base de un adaptador de plataforma en:
  src/lib/platforms/<id>/
  tests/fixtures/<id>/
  tests/unit/<id>-(parser|extract|normalize|validate|dedup).test.mjs

Ejemplo:
  node scripts/adapter-new.mjs bluesky --label "Bluesky"`);
    process.exit(args[0] === "--help" || args[0] === "-h" ? 0 : 2);
  }

  const id = args[0];
  let label = id;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--label" && args[i + 1]) {
      label = args[i + 1];
      i++;
    }
  }

  // Validar id: solo letras minúsculas, dígitos y guiones
  if (!/^[a-z][a-z0-9-]*$/.test(id)) {
    console.error(`error: <id> debe contener solo letras minúsculas, dígitos y guiones (p. ej. "bluesky")`);
    process.exit(2);
  }

  return { id, label };
}

// ------------------------------------------------------------------
// PLANTILLAS
// ------------------------------------------------------------------

function tpl(src, id, label) {
  return src
    .replace(/__ID__/g, id)
    .replace(/__LABEL__/g, label)
    .replace(/__LABEL_LOWER__/g, id);
}

// ---------- src/lib/platforms/<id>/index.js ----------

const TPL_INDEX = `/**
 * __LABEL__ — Adaptador
 * ======================
 * Registra el adaptador de __ID__ en SC.registry.
 *
 * Espec: SPEC-NNN.
 */
/* global SC */

(function () {
  "use strict";

  import parser from "./parser.js";
  import extract from "./extract.js";
  import normalize from "./normalize.js";
  import validate from "./validate.js";
  import dedupKey from "./dedup-key.js";
  import legacy from "./legacy.js";

  SC.registry.register({
    id: "__ID__",
    label: "__LABEL__",
    hosts: ["placeholder.__ID__.com"], // ← REEMPLAZAR tras /recon
    filePrefix: "__ID__",
    network: {
      urls: ["https://placeholder.__ID__.com/"],
      methods: ["GET"],
      operation() {
        return "placeholder";
      },
      ignored: [],
    },
    dom: null, // ← Rellenar tras /recon si aplica
    parse: parser,
    extract: extract,
    normalize: normalize,
    validate: validate,
    dedupKey: dedupKey,
    legacyPayload: legacy,
  });

  console.log(\`[SC] adaptador "\${__ID__}" registrado\`);
})();
`;

// ---------- src/lib/platforms/<id>/parser.js ----------

const TPL_PARSER = `/**
 * parser.js — parse(raw, ctx) → { kind, fragments, raw }
 * ======================================================
 * Adaptador de __LABEL__.
 *
 * Tarea: rellenar con la lógica real de parseo de la respuesta de la red.
 */

/**
 * Parsea el cuerpo crudo de la respuesta.
 * @param {string} raw - Cuerpo crudo.
 * @param {object} [ctx] - Contexto del pipeline.
 * @returns {{ kind: string, fragments: object[], raw: string }}
 */
export default function parse(raw, ctx) {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { kind: "unknown", fragments: [], raw: "" };
  }

  // TODO: implementar parseo real
  return { kind: "placeholder", fragments: [], raw: raw };
}
`;

// ---------- src/lib/platforms/<id>/extract.js ----------

const TPL_EXTRACT = `/**
 * extract.js — extract(fragments, ctx) → { natives, comments, diagnostics }
 * =========================================================================
 * Adaptador de __LABEL__.
 *
 * Tarea: rellenar con la lógica real de extracción de posts nativos.
 */

/**
 * Extrae posts y comentarios de los fragmentos parseados.
 * @param {{ kind: string, fragments: object[] }} parsed
 * @param {object} [ctx] - Contexto del pipeline.
 * @returns {{ natives: object[], comments: object[], diagnostics: object }}
 */
export default function extract(parsed, ctx) {
  if (!parsed || typeof parsed !== "object") {
    return { natives: [], comments: [], diagnostics: {} };
  }

  const fragments = Array.isArray(parsed.fragments) ? parsed.fragments : [];

  // TODO: implementar extracción real
  return {
    natives: [],
    comments: [],
    diagnostics: { fragments: fragments.length },
  };
}
`;

// ---------- src/lib/platforms/<id>/normalize.js ----------

const TPL_NORMALIZE = `/**
 * normalize.js — normalize(native, ctx) → post@2 | null
 * ======================================================
 * Adaptador de __LABEL__.
 *
 * Tarea: rellenar con la lógica de mapeo al esquema canónico post@2.
 */

/**
 * Normaliza un post nativo al registro canónico post@2.
 * @param {object} native - Post nativo de la plataforma.
 * @param {object} [ctx] - Contexto del pipeline.
 * @returns {object|null}
 */
export default function normalize(native, ctx) {
  if (!native || typeof native !== "object") return null;

  // TODO: implementar normalización real

  return null;
}
`;

// ---------- src/lib/platforms/<id>/validate.js ----------

const TPL_VALIDATE = `/**
 * validate.js — validate(post, url) → { valid, reason }
 * =====================================================
 * Adaptador de __LABEL__.
 *
 * Tarea: rellenar con las reglas de validación específicas de la red.
 */

/**
 * Valida si un post merece ser enviado a los sinks.
 * @param {object} post - Post a validar (post@2 o esquema nativo).
 * @param {string} url - URL del post.
 * @returns {{ valid: boolean, reason: string }}
 */
export default function validate(post, url) {
  if (!post || typeof post !== "object") {
    return { valid: false, reason: "post vacío o no es un objeto" };
  }

  // TODO: implementar validación real
  return { valid: true, reason: "" };
}
`;

// ---------- src/lib/platforms/<id>/dedup-key.js ----------

const TPL_DEDUP = `/**
 * dedup-key.js — dedupKey(post, url) → string
 * =============================================
 * Adaptador de __LABEL__.
 *
 * Tarea: rellenar con la lógica de clave de deduplicación específica.
 */

/**
 * Calcula la clave de deduplicación de un post.
 * @param {object} post - Post a deduplicar.
 * @param {string} url - URL del post.
 * @returns {string} Clave, o "" si no hay nada identificable.
 */
export default function dedupKey(post, url) {
  // TODO: implementar lógica de deduplicación real
  const id = post && post.id;
  if (id) return "__ID__:" + id;
  return "";
}
`;

// ---------- src/lib/platforms/<id>/legacy.js ----------

const TPL_LEGACY = `/**
 * legacy.js — legacyPayload(native, post) → object | null
 * ========================================================
 * Adaptador de __LABEL__.
 *
 * Tarea: rellenar si la plataforma tiene un payload legacy (solo FB/IG por ahora).
 *        Si no aplica, devolver null siempre.
 */

/**
 * Payload legacy para compatibilidad con consumidores externos.
 * @param {object} native - Post nativo de la plataforma.
 * @param {object} [_post] - Registro canonico post@2 (no se usa).
 * @returns {object|null}
 */
export default function legacyPayload(native, _post) {
  // Si esta plataforma no tiene payload legacy, devolver null.
  return null;
}
`;

// ---------- src/lib/platforms/<id>/README.md ----------

const TPL_README = `# Adaptador: __LABEL__

**Plataforma:** __ID__
**Estado:** Esqueleto (sin fixtures)
**Espec:** SPEC-NNN

## Resumen

Adaptador de la red __LABEL__ para Social Crawler.

## Tareas pendientes

1. Ejecutar \`/recon\` en __LABEL__ → generar fixtures saneados.
2. Rellenar \`parser.js\` con la lógica de parseo de respuestas de la red.
3. Rellenar \`extract.js\` con la extracción de posts nativos.
4. Rellenar \`normalize.js\` para mapear al esquema post@2.
5. Rellenar \`validate.js\` con las reglas de validación.
6. Rellenar \`dedup-key.js\` con la clave de deduplicación.
7. Si aplica, rellenar \`legacy.js\` para payload legacy.
8. Actualizar \`index.js\`: \`hosts\`, \`network\`, \`dom\`, \`filePrefix\`.
9. Escribir tests unitarios contra los fixtures.

## Notas

- Los adaptadores son puros: no usan \`browser.\`, \`fetch\`, ni dependencias externas.
- \`extract()\` y \`normalize()\` **nunca lanzan**: devuelven \`[]\`/ \`null\` en error.
`;

// ---------- tests/unit/<id>-parser.test.mjs ----------

function testTpl(name) {
  return `/**
 * ${name}.test.mjs
 * ================
 * Test del adaptador de __LABEL__.
 *
 * TODO: completar con casos reales tras /recon.
 */
import test from "node:test";
import assert from "node:assert";

test("TODO: ${name} de __LABEL__", () => {
  assert.equal(true, true, "placeholder");
});
`;
}

// ------------------------------------------------------------------
// GENERACIÓN DE ARCHIVOS
// ------------------------------------------------------------------

const SRC_FILES = [
  ["index.js", TPL_INDEX],
  ["parser.js", TPL_PARSER],
  ["extract.js", TPL_EXTRACT],
  ["normalize.js", TPL_NORMALIZE],
  ["validate.js", TPL_VALIDATE],
  ["dedup-key.js", TPL_DEDUP],
  ["legacy.js", TPL_LEGACY],
  ["README.md", TPL_README],
];

const TEST_UNIT_FILES = [
  "parser", "extract", "normalize", "validate", "dedup",
].map((t) => [`${t}.test.mjs`, testTpl(t)]);

function main(argv) {
  const { id, label } = parseArgs(argv);
  const platformsDir = path.join(repoRoot, "src", "lib", "platforms", id);
  const fixturesDir = path.join(repoRoot, "tests", "fixtures", id);
  const testsDir = path.join(repoRoot, "tests", "unit");

  // Crear directorios
  fs.mkdirSync(platformsDir, { recursive: true });
  fs.mkdirSync(fixturesDir, { recursive: true });

  // Escribir archivos fuente
  for (const [filename, content] of SRC_FILES) {
    const filepath = path.join(platformsDir, filename);
    fs.writeFileSync(filepath, tpl(content, id, label));
    console.log(`✓ ${path.relative(repoRoot, filepath)}`);
  }

  // Crear .gitkeep en fixtures
  const gitkeep = path.join(fixturesDir, ".gitkeep");
  fs.writeFileSync(gitkeep, "");
  console.log(`✓ ${path.relative(repoRoot, gitkeep)}`);

  // Escribir tests unitarios
  for (const [filename, content] of TEST_UNIT_FILES) {
    const filepath = path.join(testsDir, filename.replace("__ID__", id));
    fs.writeFileSync(filepath, tpl(content, id, label));
    console.log(`✓ ${path.relative(repoRoot, filepath)}`);
  }

  console.error(
    `\n⚡ esqueleto generado para "${label}" (${id}).` +
    "\n⚡ Reemplaza los TODOs tras /recon."
  );
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  process.exit(main(process.argv));
}
