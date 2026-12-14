/**
 * Carga y valida la configuración de la API.
 * Lee `api.config.json` (o `api.config.local.json` si existe) desde process.cwd().
 * Interpola `${VAR}` y `${VAR:-default}` con process.env.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const CONFIG_FILES = ["api.config.local.json", "api.config.json"];

function interpolate(str) {
  if (typeof str !== "string") return str;
  return str.replace(/\$\{([^}]+)\}/g, (_, expr) => {
    const [varName, ...rest] = expr.split(":- ");
    const envVal = process.env[varName];
    if (envVal !== undefined) return envVal;
    const def = rest.length > 0 ? rest.join(":- ") : "";
    return def;
  });
}

function interpolateDeep(obj) {
  if (obj === null || typeof obj !== "object") {
    return interpolate(obj);
  }
  if (Array.isArray(obj)) {
    return obj.map(interpolateDeep);
  }
  const result = {};
  for (const [k, v] of Object.entries(obj)) {
    result[k] = interpolateDeep(v);
  }
  return result;
}

function loadConfig() {
  let config;
  for (const file of CONFIG_FILES) {
    const p = resolve(process.cwd(), file);
    if (existsSync(p)) {
      config = JSON.parse(readFileSync(p, "utf8"));
      break;
    }
  }
  if (!config) {
    // Devuelve defaults de desarrollo para que el server arranque sin config
    config = {
      listen: { host: "127.0.0.1", port: 8787 },
      limits: { bodyMB: 5, ratePerMin: 120 },
      keys: [],
      targets: {}
    };
  }

  config = interpolateDeep(config);

  // Validación mínima
  if (!config.listen || typeof config.listen.host !== "string") {
    throw new Error("config.listen.host es obligatorio");
  }
  if (typeof config.listen.port !== "number") {
    throw new Error("config.listen.port es obligatorio");
  }
  if (!Array.isArray(config.keys)) {
    throw new Error("config.keys debe ser un array");
  }
  // Normaliza keys: calcula hash SHA-256 si solo se proporciona `value`
  config.keys = config.keys.map((k, i) => {
    const entry = { id: k.id || `key-${i}` };
    if (k.sha256) {
      entry.sha256 = k.sha256;
    } else if (k.value) {
      entry.sha256 = createHash("sha256").update(k.value).digest("hex");
    } else {
      throw new Error(`config.keys[${i}]: requiere sha256 o value`);
    }
    entry.scopes = Array.isArray(k.scopes) ? k.scopes : [];
    return entry;
  });
  if (!config.targets || typeof config.targets !== "object") {
    throw new Error("config.targets debe ser un objeto");
  }

  return config;
}

export default { loadConfig };
