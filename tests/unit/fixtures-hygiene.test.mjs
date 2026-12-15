/**
 * fixtures-hygiene.test.mjs
 * =========================
 * Verifica que **ningún fixture** contiene patrones sensibles (tokens, cookies,
 * cabeceras de sesión, chatIds reales).
 *
 * Usa las mismas reglas de sanitización que `scripts/sanitize-fixture.mjs`.
 * Si un fixture no está saneado o queda contenido sensible, el test falla.
 *
 * Espec: SPEC-002 CA-5.
 */
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listFixtures } from "../helpers/fixtures.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

// --- Reglas de detección (sincronizadas con sanitize-fixture.mjs) ---

const SENSITIVE_KEYS = [
  "fb_dtsg", "fb_dtsg_ag", "lsd", "jazoest", "access_token", "accessJwt", "refreshJwt", "token",
  "csrf_token", "csrftoken", "ct0", "auth_token", "authorization", "cookie", "set-cookie",
  "sessionid", "session_id", "x-csrf-token", "email", "email_address", "phone", "phone_number", "birthday",
];

const SENSITIVE_PARAMS = [
  "fb_dtsg", "lsd", "jazoest", "__user", "av", "c_user", "xs", "access_token", "csrf_token",
  "csrftoken", "ct0", "auth_token", "twid", "sessionid", "ds_user_id",
];

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const SENSITIVE_PATTERNS = [
  // Telegram bot tokens
  /(?<![0-9])\d{8,10}:AA[A-Za-z0-9_-]{30,}/g,
  // Bearer tokens
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
  // JWTs
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

/** Verifica si un texto contiene patrones sensibles (sin las reglas de key-value). */
function hasSensitivePatterns(text) {
  // Eliminar las ocurrencias ya saneadas
  const cleaned = text.replace(/REDACTED/g, "X");

  for (const re of SENSITIVE_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(cleaned)) {
      return true;
    }
  }
  return false;
}

/** Verifica si un texto contiene claves sensibles en formato JSON. */
function hasSensitiveKeys(text) {
  // Verificar si hay valores reales (no REDACTED) para claves sensibles
  const jsonRe = new RegExp(
    `("(?:${SENSITIVE_KEYS.map(esc).join("|")})"\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*")`,
    "gi"
  );
  let match;
  while ((match = jsonRe.exec(text)) !== null) {
    const value = match[2].replace(/^"|"$/g, "");
    // Si el valor es REDACTED, no es sensible
    if (value !== "REDACTED" && !value.startsWith("REDACTED")) {
      return true;
    }
  }
  return false;
}

/** Verifica si un texto contiene parámetros sensibles en URLs. */
function hasSensitiveParams(text) {
  const paramRe = new RegExp(
    `\\b(${SENSITIVE_PARAMS.map(esc).join("|")})=(?!REDACTED\\b)([^&"'\\s\\\\]+)`,
    "g"
  );
  let match;
  while ((match = paramRe.exec(text)) !== null) {
    // Si el valor es REDACTED, no es sensible
    if (match[2] !== "REDACTED") {
      return true;
    }
  }
  return false;
}

test("fixture-hygiene: todos los fixtures están saneados", function () {
  const fixtures = listFixtures();
  const failures = [];

  for (const fixture of fixtures) {
    const base = path.join(repoRoot, "tests", "fixtures", fixture.platform, fixture.name);
    const jsonPath = base + ".json";
    const metaPath = base + ".meta.json";

    // Verificar el cuerpo del fixture
    if (fs.existsSync(jsonPath)) {
      const text = fs.readFileSync(jsonPath, "utf8");
      if (hasSensitivePatterns(text) || hasSensitiveKeys(text) || hasSensitiveParams(text)) {
        failures.push(`${fixture.platform}/${fixture.name}.json`);
      }
    }

    // Verificar el meta también
    if (fs.existsSync(metaPath)) {
      const text = fs.readFileSync(metaPath, "utf8");
      if (hasSensitivePatterns(text) || hasSensitiveKeys(text) || hasSensitiveParams(text)) {
        failures.push(`${fixture.platform}/${fixture.name}.meta.json`);
      }
    }
  }

  if (failures.length > 0) {
    assert.fail(`Fixtures con contenido sensible: ${failures.join(", ")}`);
  }
});

test("fixture-hygiene: todos los fixtures tienen meta.json", function () {
  const fixtures = listFixtures();
  const missing = fixtures.filter((f) => {
    const metaPath = path.join(repoRoot, "tests", "fixtures", f.platform, `${f.name}.meta.json`);
    return !fs.existsSync(metaPath);
  });

  if (missing.length > 0) {
    assert.fail(`Fixtures sin meta.json: ${missing.map((f) => `${f.platform}/${f.name}`).join(", ")}`);
  }
});

test("fixture-hygiene: meta.json tiene campos obligatorios", function () {
  const fixtures = listFixtures();
  const missingFields = [];
  const REQUIRED_FIELDS = ["platform", "name", "captured_at", "source", "method", "covers", "sanitized"];

  for (const fixture of fixtures) {
    const metaPath = path.join(repoRoot, "tests", "fixtures", fixture.platform, `${fixture.name}.meta.json`);
    if (!fs.existsSync(metaPath)) continue;

    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));

    for (const field of REQUIRED_FIELDS) {
      if (meta[field] === undefined || meta[field] === null) {
        missingFields.push(`${fixture.platform}/${fixture.name}.${field}`);
      }
    }

    if (meta.sanitized !== true) {
      missingFields.push(`${fixture.platform}/${fixture.name}.sanitized no es true`);
    }
  }

  if (missingFields.length > 0) {
    assert.fail(`meta.json sin campos obligatorios: ${missingFields.join(", ")}`);
  }
});
