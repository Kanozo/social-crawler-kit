/**
 * graphql-parser.js
 * =================
 * Parser de respuestas GraphQL de Facebook.
 *
 * Maneja dos formatos:
 *   - JSON estandar (un objeto o array).
 *   - NDJSON (una linea JSON por linea de texto).
 *
 * Facebook usa Incremental Delivery (@defer/@stream) que entrega
 * fragments NDJSON. Este parser los reensambla en fragmentos completos.
 */
/* global */
const GraphQLParser = {
  /**
   * Parsea el body crudo de una respuesta GraphQL.
   *
   * @param {string} bodyRaw - Body de la response HTTP.
   * @returns {Array<object>} Array de fragmentos JSON parseados.
   */
  parse(bodyRaw) {
    if (!bodyRaw || !bodyRaw.trim()) return [];

    const trimmed = bodyRaw.trim();

    // Intentar JSON estandar primero
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch (_) {
      // No es JSON valido, intentar NDJSON
    }

    // NDJSON: una linea JSON por linea
    const results = [];
    const lines = trimmed.split("\n");
    for (const line of lines) {
      const lineTrimmed = line.trim();
      if (!lineTrimmed) continue;
      try {
        results.push(JSON.parse(lineTrimmed));
      } catch (_) {
        // Linea incompleta o formato desconocido — ignorar
      }
    }

    return results;
  },
};
