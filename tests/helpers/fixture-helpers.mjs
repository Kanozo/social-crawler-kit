/**
 * fixture-helpers.mjs
 * ===================
 * Utilidades para tests de adaptadores (SPEC-003, SPEC-010+).
 *
 * Uso:
 *   import { buildAdapterCtx, makeNative } from "../helpers/fixture-helpers.mjs";
 */

/**
 * Construye el objeto `ctx` que se pasa a parse()/extract()/normalize().
 * @param {object} [opts]
 * @returns {{ url: string, config: object, platform: string }}
 */
export function buildAdapterCtx(opts = {}) {
  return {
    url: opts.url || "https://example.com/test",
    config: opts.config || {},
    platform: opts.platform || "test",
  };
}

/**
 * Crea un objeto `native` básico para pruebas de normalize().
 * @param {object} data - campos nativos a incluir
 * @returns {object}
 */
export function makeNative(data) {
  return { ...data };
}

/**
 * Valida un post contra el schema post@2.
 * @param {object} post - post@2 a validar
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validatePost(post) {
  // Schema inline mínimo para validación rápida sin dependencias
  const errors = [];

  if (typeof post !== "object" || post === null) {
    return { valid: false, errors: ["no es un objeto"] };
  }

  if (post.schema !== "social-crawler/post@2") {
    errors.push('schema debe ser "social-crawler/post@2"');
  }

  if (typeof post.platform !== "string" || post.platform.trim() === "") {
    errors.push("platform es obligatorio y no vacío");
  }

  if (typeof post.id !== "string" || post.id.trim() === "") {
    errors.push("id es obligatorio y no vacío");
  }

  if (typeof post.key !== "string" || !post.key.includes(":")) {
    errors.push("key debe ser platform:id");
  }

  if (typeof post.url !== "string" || post.url.trim() === "") {
    errors.push("url es obligatorio y no vacío");
  }

  if (typeof post.captured_at !== "string" || !post.captured_at.endsWith("Z")) {
    errors.push("captured_at debe ser ISO-8601 UTC");
  }

  if (!post.author || typeof post.author !== "object") {
    errors.push("author es un objeto");
  }

  if (post.author && (typeof post.author.id !== "string" && post.author.id !== null)) {
    errors.push("author.id debe ser string o null");
  }

  if (typeof post.metrics !== "object" || post.metrics === null) {
    errors.push("metrics es un objeto");
  }

  if (typeof post.media !== "object" || !Array.isArray(post.media)) {
    errors.push("media es un array");
  }

  if (typeof post.source !== "object" || !post.source || !post.source.via) {
    errors.push("source.via es obligatorio (network|dom|ssr)");
  }

  return { valid: errors.length === 0, errors };
}
