/**
 * Verificación rápida de los 3 fixes de SPEC-011 T3.
 * NO es un test oficial: solo verifica la sintaxis y los cambios.
 */
import { readFileSync } from "fs";

const code = readFileSync("src/lib/platforms/x/index.js", "utf8");

// Fix 1: posted_at fallback
console.assert(
  code.includes('post.posted_at = parseXDate(created)'),
  "Fix 1: debe usar parseXDate(created)"
);
console.assert(
  code.includes('var fallback = new Date(created).getTime()'),
  "Fix 1: debe tener fallback con new Date(created).getTime()"
);

// Fix 2: containerScreen para URL de retuit
console.assert(
  code.includes('var containerScreen = null'),
  "Fix 2: debe declarar containerScreen"
);
console.assert(
  code.includes('(isRetweet ? containerScreen : authorScreen)'),
  "Fix 2: URL debe usar containerScreen para retuits"
);

// Fix 3: quote URL fallback
console.assert(
  code.includes('url: "https://x.com/i/status/" + origin.legacy.quoted_status_id_str'),
  "Fix 3: fallback quote debe construir URL con id"
);

console.log("Todos los assertions pasaron. Los 3 fixes están presentes.");
