#!/usr/bin/env node
/**
 * CLI para gestión de claves y destinos de la API de ingesta.
 *
 * Comandos:
 *   create-key          → Genera clave random (32 bytes), imprime SHA-256 + valor
 *   revoke-key <id>     → Remueve una clave del config por su id
 *   list-keys           → Lista IDs y scopes (sin valores ni hashes)
 *   test-target <id>    → Prueba conexión a un destino dado su ID
 *   migrate             → Aplica migraciones de esquema (si existen)
 *
 * Uso: node cli.mjs <comando> [args]
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash as ch } from "node:crypto";
import minimist from "minimist";

// ============================================================
// Helpers de config
// ============================================================

function getConfigPath() {
  const cwd = process.cwd();
  for (const name of ["api.config.local.json", "api.config.json"]) {
    const p = resolve(cwd, name);
    if (existsSync(p)) return p;
  }
  return resolve(cwd, "api.config.json");
}

function loadConfig() {
  const p = getConfigPath();
  if (!existsSync(p)) {
    console.error(`Config no encontrada en ${p}`);
    process.exit(1);
  }
  return {
    path: p,
    config: JSON.parse(readFileSync(p, "utf8"))
  };
}

function saveConfig(path, config) {
  writeFileSync(path, JSON.stringify(config, null, 2) + "\n", "utf8");
}

// ============================================================
// Comandos
// ============================================================

function cmdCreateKey() {
  // Generar clave aleatoria de 32 bytes (256 bits)
  const raw = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(raw).digest("hex");

  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("   Nueva clave API generada");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log();
  console.log(`  CLAVE (valor):    ${raw}`);
  console.log(`  SHA-256 (hash):   ${hash}`);
  console.log();
  console.log("⚠️  Esta clave se mostrará SOLO UNA vez.");
  console.log("    Guarde el valor y use el SHA-256 en api.config.json.");
  console.log("    Nunca vuelva a ver este valor.");
  console.log();
  console.log("Ejemplo de config:");
  console.log(`  { "id": "extension-1", "sha256": "${hash}", "scopes": ["ingest"] }`);
}

function cmdRevokeKey(args) {
  const id = args._[1];
  if (!id) {
    console.error("Uso: node cli.mjs revoke-key <id>");
    process.exit(1);
  }

  const { path, config } = loadConfig();
  const before = config.keys.length;
  config.keys = config.keys.filter(k => k.id !== id);

  if (config.keys.length === before) {
    console.error(`Clave con id="${id}" no encontrada.`);
    process.exit(1);
  }

  saveConfig(path, config);
  console.log(`Clave "${id}" removida.`);
}

function cmdListKeys() {
  const { config } = loadConfig();
  const keys = config.keys || [];

  if (keys.length === 0) {
    console.log("No hay claves configuradas.");
    return;
  }

  console.log(`Claves configuradas (${keys.length}):`);
  console.log("───────────────────────────────────────");
  for (const k of keys) {
    console.log(`  id:     ${k.id}`);
    console.log(`  scopes: [${(k.scopes || []).join(", ")}]`);
    console.log();
  }
}

function cmdTestTarget(args) {
  const id = args._[1];
  if (!id) {
    console.error("Uso: node cli.mjs test-target <id>");
    process.exit(1);
  }

  const { config } = loadConfig();
  const targetCfg = config.targets?.[id];

  if (!targetCfg) {
    console.error(`Destino "${id}" no encontrado en config.`);
    process.exit(1);
  }

  console.log(`Probando destino "${id}" (${targetCfg.kind})...`);

  // Instanciar el driver correcto
  let target;
  try {
    switch (targetCfg.kind) {
      case "sqlite": {
        const { default: SqliteTarget } = await import("./src/targets/sqlite.mjs");
        target = new SqliteTarget();
        break;
      }
      case "postgres": {
        const { default: PostgresTarget } = await import("./src/targets/postgres.mjs");
        target = new PostgresTarget();
        break;
      }
      case "mysql": {
        const { default: MysqlTarget } = await import("./src/targets/mysql.mjs");
        target = new MysqlTarget();
        break;
      }
      case "mongodb": {
        const { default: MongoDBTarget } = await import("./src/targets/mongodb.mjs");
        target = new MongoDBTarget();
        break;
      }
      default:
        console.error(`Tipo de destino no soportado: ${targetCfg.kind}`);
        process.exit(1);
    }

    target.init(targetCfg);

    // Probar con count()
    await target.count(targetCfg);

    console.log(`  ✅ Conexión exitosa.`);
  } catch (err) {
    // No exponer cadena de conexión en el error
    const msg = err.message;
    if (msg.includes("password") || msg.includes("connection") || msg.includes("url")) {
      console.error("  ❌ Error de conexión (no se muestran credenciales).");
    } else {
      console.error(`  ❌ ${msg}`);
    }
    process.exit(1);
  } finally {
    if (target) {
      await target.close();
    }
  }
}

function cmdMigrate() {
  console.log("No hay migraciones pendientes. El esquema se crea automáticamente en init().");
}

// ============================================================
// Main
// ============================================================

const USAGE = `
Social Crawler API — CLI

Uso: node cli.mjs <comando> [args]

Comandos:
  create-key              Genera clave random (32 bytes) + SHA-256
  revoke-key <id>         Remueve clave del config por id
  list-keys               Lista IDs y scopes (sin valores)
  test-target <id>        Prueba conexión a un destino
  migrate                 Aplica migraciones de esquema

`;

async function main() {
  const args = minimist(process.argv.slice(2), {
    string: ["_"],
    unknown: (flag) => {
      if (flag.startsWith("-")) {
        console.error(`Opción desconocida: ${flag}`);
        console.error(USAGE);
        process.exit(1);
      }
      return true;
    }
  });

  const command = args._[0];

  switch (command) {
    case "create-key":
      cmdCreateKey();
      break;
    case "revoke-key":
      cmdRevokeKey(args);
      break;
    case "list-keys":
      cmdListKeys();
      break;
    case "test-target":
      await cmdTestTarget(args);
      break;
    case "migrate":
      cmdMigrate();
      break;
    default:
      console.error(USAGE);
      process.exit(1);
  }
}

main();
