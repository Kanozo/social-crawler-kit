#!/usr/bin/env node
/**
 * sanitize-fixture.mjs
 * Redacta secretos/datos de sesión de capturas (JSON, NDJSON o HTML con JSON embebido).
 * Opera sobre TEXTO (no re-serializa JSON) para no alterar ids numéricos grandes ni el formato.
 *
 * HTML (SPEC-034 §4.2.3): si la entrada es HTML, primero RECORTA del DOM los
 * <script>, <style>, <noscript> y comentarios, y elimina atributos de evento
 * (on*) y URLs javascript:, dejando la estructura (roles/aria) intacta; luego
 * aplica las mismas reglas de redacción que al JSON.
 *
 * Uso:
 *   node scripts/sanitize-fixture.mjs <entrada> <salida>      redacta y escribe
 *   node scripts/sanitize-fixture.mjs --check <archivo|dir>   exit 1 si hay algo sin redactar
 */
import fs from "node:fs";
import path from "node:path";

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

/** Reglas: [nombre, regex, reemplazo] */
export const RULES = [
  ["telegram-bot-token", /(?<![0-9])\d{8,10}:AA[A-Za-z0-9_-]{30,}/g, "REDACTED_TELEGRAM_TOKEN"],
  ["bearer", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g, "Bearer REDACTED"],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "REDACTED_JWT"],
  [
    "json-key",
    new RegExp(`("(?:${SENSITIVE_KEYS.map(esc).join("|")})"\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*"|-?\\d+(?:\\.\\d+)?|true|false|null)`, "gi"),
    '$1"REDACTED"',
  ],
  [
    "url-or-form-param",
    new RegExp(`\\b(${SENSITIVE_PARAMS.map(esc).join("|")})=(?!REDACTED\\b)([^&"'\\s\\\\]+)`, "g"),
    "$1=REDACTED",
  ],
];

export function redact(text) {
  const counts = {};
  let out = text;
  for (const [name, re, repl] of RULES) {
    out = out.replace(re, (...args) => {
      // Idempotencia: si el valor ya es REDACTED no cuenta ni cambia.
      const whole = args[0];
      const replaced = whole.replace(new RegExp(re.source, re.flags.replace("g", "")), repl);
      if (replaced === whole) return whole;
      counts[name] = (counts[name] || 0) + 1;
      return replaced;
    });
  }
  return { out, counts };
}

/**
 * Recorta del HTML todo lo ejecutable o con datos de sesión: bloques
 * <script>/<style>/<noscript>, comentarios, atributos on* y javascript:.
 * Devuelve { out, counts } con los mismos contadores que `redact`.
 */
export function sanitizeHtml(text) {
  const counts = {};
  const cut = (name, re, repl) => {
    const hits = text.match(new RegExp(re.source, re.flags));
    if (!hits) return;
    counts[name] = (counts[name] || 0) + hits.length;
    text = text.replace(re, repl);
  };

  cut("script-block", /<script\b[\s\S]*?<\/script\s*>/gi, "");
  cut("style-block", /<style\b[\s\S]*?<\/style\s*>/gi, "");
  cut("noscript-block", /<noscript\b[\s\S]*?<\/noscript\s*>/gi, "");
  cut("comment", /<!--[\s\S]*?-->/g, "");
  // Atributos de evento: on*="..." u on*='...' o on*=token.
  cut("on-attr", /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  cut("js-url", /(?<=\b(?:href|src|action|formaction)\s*=\s*["']?)\s*javascript:[^"'\s>]*/gi, "#");
  // Preloads de scripts ya recortados: no sirven en una fixture.
  cut("script-link", /<link\b[^>]*\b(?:as\s*=\s*["']?script|rel\s*=\s*["']?(?:modulepreload|preload)["']?)[^>]*>/gi, "");

  const { out, counts: redactCounts } = redact(text);
  for (const [k, v] of Object.entries(redactCounts)) counts[k] = (counts[k] || 0) + v;
  return { out, counts };
}

/** ¿Parece HTML (por extensión o contenido)? */
export function looksLikeHtml(name, text) {
  return /\.html?$/i.test(name) || /^\s*(?:<!doctype|<html|<body|<div|<main)/i.test(text.slice(0, 200));
}

function listFiles(p) {
  const st = fs.statSync(p);
  if (st.isFile()) return [p];
  const res = [];
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (e.name === ".gitkeep" || e.name === "node_modules") continue;
    const full = path.join(p, e.name);
    if (e.isDirectory()) res.push(...listFiles(full));
    else res.push(full);
  }
  return res;
}

function main(argv) {
  const args = argv.slice(2);
  if (args[0] === "--check") {
    const target = args[1];
    if (!target || !fs.existsSync(target)) {
      console.error("Uso: --check <archivo|directorio> (no existe: " + target + ")");
      return 2;
    }
    let bad = 0;
    for (const f of listFiles(target)) {
      const { out, counts } = redact(fs.readFileSync(f, "utf8"));
      if (Object.keys(counts).length) {
        bad++;
        console.error(`✗ ${f}: sin redactar → ${JSON.stringify(counts)}`);
      }
    }
    if (bad) {
      console.error(`${bad} archivo(s) con datos sensibles. Pásalos por sanitize-fixture.mjs.`);
      return 1;
    }
    console.log("✓ fixtures limpios");
    return 0;
  }
  const [input, output] = args;
  if (!input || !output) {
    console.error("Uso: sanitize-fixture.mjs <entrada> <salida>  |  --check <archivo|dir>");
    return 2;
  }
  const text = fs.readFileSync(input, "utf8");
  const { out, counts } = looksLikeHtml(input, text)
    ? sanitizeHtml(text)
    : redact(text);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, out);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.error(`Redactado: ${total} valor(es) ${JSON.stringify(counts)} → ${output}`);
  console.error("REVISA el resultado a ojo (datos personales de terceros, ids del espectador) antes de commitear.");
  return 0;
}

import { fileURLToPath } from "node:url";
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv));
}
