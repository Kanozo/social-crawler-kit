/**
 * load-extension.mjs — carga los scripts clásicos de la extensión en un contexto `vm`
 * respetando el orden de manifest.json (ADR-001), con dobles mínimos de `browser`, timers, etc.
 *
 *   const { api, browser, ctx } = loadExtension();
 *   api.GraphQLParser.parse("...")
 *
 * `api` expone todas las declaraciones de primer nivel (const/let/var/function/class) de los scripts.
 */
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, "..", "..");

/** src/ si existe (post-SPEC-001); si no, la raíz (layout original). */
export function extensionRoot() {
  if (process.env.SC_SRC) return path.resolve(process.env.SC_SRC);
  const src = path.join(repoRoot, "src");
  return fs.existsSync(path.join(src, "manifest.json")) ? src : repoRoot;
}

/**
 * Lista de scripts de background del manifest, en el orden de carga real de la
 * extensión (ADR-001: el orden importa).
 *
 * Centralizarla evita que cada test mantenga su propia copia a mano: al añadir
 * un script al manifest, los tests lo cargan solos.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.includeBackground=true] incluir `background.js`
 *   (los tests que solo prueban los módulos lo excluyen para no arrancar el
 *   orquestador y su `init()`).
 * @param {string} [opts.root] raíz de la extensión (por defecto `extensionRoot()`).
 * @returns {string[]}
 */
export function backgroundScripts(opts = {}) {
  const root = opts.root ? path.resolve(opts.root) : extensionRoot();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const scripts = manifest.background.scripts.slice();
  if (opts.includeBackground === false) {
    return scripts.filter((s) => path.basename(s) !== "background.js");
  }
  return scripts;
}

export function makeBrowserStub(initialStorage = {}) {
  const store = { ...initialStorage };
  const noopEvent = { addListener() {}, removeListener() {}, hasListener: () => false };
  return {
    _store: store,
    storage: {
      local: {
        async get(keys) {
          if (keys == null) return { ...store };
          const list = Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys);
          const out = {};
          for (const k of list) if (k in store) out[k] = store[k];
          return out;
        },
        async set(obj) { Object.assign(store, JSON.parse(JSON.stringify(obj))); },
        async remove(keys) { for (const k of [].concat(keys)) delete store[k]; },
        async clear() { for (const k of Object.keys(store)) delete store[k]; },
      },
    },
    runtime: { onMessage: noopEvent, sendMessage: async () => ({}) },
    webRequest: { onBeforeRequest: noopEvent, filterResponseData() { throw new Error("filterResponseData no disponible en tests"); } },
  };
}

/**
 * @param {object} [opts]
 * @param {string[]} [opts.scripts] lista explícita (relativa a la raíz de la extensión). Por defecto: background.scripts del manifest SIN background.js.
 * @param {object}   [opts.globals] globales extra (p. ej. fetch doble)
 * @param {object}   [opts.storage] contenido inicial de storage.local
 */
export function loadExtension(opts = {}) {
  const root = extensionRoot();
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const scripts =
    opts.scripts ||
    backgroundScripts({ includeBackground: false, root });

  const browser = makeBrowserStub(opts.storage);
  const sandbox = {
    console,
    browser,
    URL, URLSearchParams, TextDecoder, TextEncoder,
    setTimeout, clearTimeout, setInterval, clearInterval,
    structuredClone, Blob, FormData,
    AbortController,
    fetch: async () => { throw new Error("fetch no permitido en tests: inyecta un doble en opts.globals"); },
    // module: necesario para scripts que hacen `module.exports = ...` (sink-local.js, sink-local-idb.js).
    module: { exports: {} },
    ...opts.globals,
  };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const declared = new Set();
  for (const rel of scripts) {
    const file = path.join(root, rel);
    const code = fs.readFileSync(file, "utf8");
    vm.runInContext(code, ctx, { filename: rel });
    for (const m of code.matchAll(/^(?:const|let|var|function\*?|async function|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      declared.add(m[1]);
    }
  }

  // const/let/class de primer nivel no cuelgan del objeto global: se leen evaluándolos en el contexto.
  const api = {};
  for (const name of declared) {
    try { api[name] = vm.runInContext(name, ctx); } catch (_) { /* no accesible */ }
  }
  return { api, browser, ctx, root, manifest, scripts };
}

/** Copia "plana" (JSON) de un valor creado dentro del vm: evita fallos de deepEqual por prototipos de otro realm. */
export const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

/**
 * Lee una declaración de primer nivel del contexto `vm` EN ESTE MOMENTO.
 *
 * `api` se rellena al cargar los scripts, así que un `let` que después se
 * reasigna (p. ej. `operationsSeen` dentro de `init()`) sigue apuntando al
 * valor viejo. Para observar el valor vivo se evalúa el nombre en el contexto.
 *
 * @param {object} ctx contexto devuelto por `loadExtension`
 * @param {string} name
 * @returns {*}
 */
export function readGlobal(ctx, name) {
  try {
    return vm.runInContext(name, ctx);
  } catch (_) {
    return undefined;
  }
}
