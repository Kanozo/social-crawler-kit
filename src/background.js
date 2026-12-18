/**
 * background.js
 * =============
 * Orquestador de la extension Social Crawler (SPEC-003 §4.2).
 *
 * Un interceptor de red POR PLATAFORMA: cada adaptador registrado en
 * `SC.registry` declara sus URLs, sus metodos y como nombrar la operacion. El
 * core no conoce ninguna red: solo recorre el registro y delega.
 *
 *   webRequest.onBeforeRequest ──► handleRequest(details, platformId)
 *        ├─ filterResponseData: lee el cuerpo reenviandolo SIEMPRE (Art. V)
 *        └─ onstop ──► SC.pipeline.process(platformId, raw, ctx)
 *
 * Los caminos DOM (HTML_STORIES / IG_MEDIA) siguen aqui por ahora: el content
 * script generico es la tarea 7 de SPEC-003.
 */
/* global browser, PostExtractor, PostDispatcher, StatsManager, DEFAULT_CONFIG, TelegramClient, IgPostExtractor, HtmlUrlClassifier, SC, migrateConfigV3, validateConfig */

// ------------------------------------------------------------------
// CONFIGURACION
// ------------------------------------------------------------------

/** @type {object} Configuracion activa (cargada de storage o defaults) */
let activeConfig = null;

/** @type {boolean} Captura habilitada */
let captureEnabled = true;

/**
 * Listeners de red registrados, para poder quitarlos al reconfigurar
 * (`SET_CONFIG` / `SET_ENABLED`). Uno por plataforma habilitada.
 * @type {Array<{listener: Function, filter: object}>}
 */
let _networkListeners = [];

/** @type {Set<number>} Request IDs ya interceptados */
const processedRequests = new Set();
const PROCESSED_REQUESTS_MAX = 2000;

/**
 * Registra un requestId como procesado, acotando el set a PROCESSED_REQUESTS_MAX
 * (FIFO) para no crecer sin limites en sesiones largas (B-05).
 * @param {number} id
 */
function _processedRequestsAdd(id) {
  processedRequests.add(id);
  if (processedRequests.size > PROCESSED_REQUESTS_MAX) {
    const arr = Array.from(processedRequests);
    processedRequests.clear();
    for (const x of arr.slice(arr.length - PROCESSED_REQUESTS_MAX)) processedRequests.add(x);
  }
}

/** Cantidad de request IDs registrados como procesados (para tests). */
function processedRequestsSize() {
  return processedRequests.size;
}

/** @type {Object<string, number>} Conteos por operacion GraphQL */
let operationsSeen = {};

/** @type {Object<string, number>} Conteos por superficie */
let surfacesSeen = {};

/** @type {number|null} Timer de persistencia debounced */
let opsSurfacesTimer = null;

/** @type {object} Diagnostico de extraccion del ultimo lote procesado */
let diag = {
  operations: 0,
  fragments: 0,
  containers: 0,
  directStories: 0,
  posts: 0,
  rawLen: 0,
  lastOperation: "",
  lastSample: "",
};
let diagTimer = null;

// ------------------------------------------------------------------
// INICIALIZACION
// ------------------------------------------------------------------

async function init() {
  // ------------------------------------------------------------------
  // MIGRACION one-shot v2.16 (claves fb_*) -> v3 (claves sc_*).
  // Si existe información bajo fb_* y aún no se migró, se copia a sc_*
  // y se marca sc_migrated=1. Las claves fb_* NO se borran en esta versión
  // para no perder datos del usuario si algo fallara.
  // ------------------------------------------------------------------
  const legacy = await browser.storage.local.get([
    "fb_config", "fb_operations", "fb_surfaces", "fb_diag",
  ]);
  const estado = await browser.storage.local.get(["sc_migrated"]);
  const hayLegado =
    legacy.fb_config || legacy.fb_operations || legacy.fb_surfaces || legacy.fb_diag;
  if (hayLegado && !estado.sc_migrated) {
    const aMigrar = { sc_migrated: 1 };
    if (legacy.fb_config)  aMigrar.sc_config  = legacy.fb_config;
    if (legacy.fb_operations) aMigrar.sc_operations = legacy.fb_operations;
    if (legacy.fb_surfaces)   aMigrar.sc_surfaces   = legacy.fb_surfaces;
    if (legacy.fb_diag)       aMigrar.sc_diag       = legacy.fb_diag;
    await browser.storage.local.set(aMigrar);
  }

  const stored = await browser.storage.local.get([
    "sc_config", "sc_operations", "sc_surfaces", "sc_diag",
  ]);

  // ------------------------------------------------------------------
  // MIGRACION one-shot de config al contrato v3 (SPEC-004 §4.3, CA-5).
  // migrateConfigV3 no borra nada: si habia token y chatId de Telegram deja
  // el sink habilitado; si no, todo arranca deshabilitado. Solo se persiste
  // cuando hubo migracion (sc_config_v3=1); la config v3 ya guardada se usa
  // tal cual.
  // ------------------------------------------------------------------
  const migracion = migrateConfigV3(stored.sc_config);
  activeConfig = validateConfig(migracion.config);
  if (migracion.migrated) {
    await browser.storage.local.set({ sc_config: activeConfig, sc_config_v3: 1 });
  }
  captureEnabled = activeConfig.enabled !== false;
  operationsSeen = stored.sc_operations || {};
  surfacesSeen = stored.sc_surfaces || {};
  diag = stored.sc_diag || diag;

  // Un listener de red por plataforma habilitada (SPEC-003 §4.2, RNF-1).
  registerNetworkListeners(activeConfig);

  await PostDispatcher.init(activeConfig);
}

// ------------------------------------------------------------------
// INTERCEPTOR POR PLATAFORMA (SPEC-003 §4.2)
// ------------------------------------------------------------------

/**
 * Devuelve el espacio de nombres `SC` si esta cargado en este contexto.
 *
 * Algunos tests cargan `background.js` con una lista parcial de scripts y sin
 * el nucleo: en ese caso no hay registro que recorrer y no debe lanzar.
 *
 * @returns {object|null}
 */
function getCore() {
  try {
    return typeof SC !== "undefined" && SC ? SC : null;
  } catch (_) {
    return null;
  }
}

/**
 * Quita los listeners de red registrados por esta sesion.
 *
 * En Firefox MV2 `removeListener` acepta el filtro como segundo argumento; se
 * prueba con el y, si la implementacion no lo admite, se ignora el error: el
 * listener se volveria a registrar de todos modos.
 */
function unregisterNetworkListeners() {
  for (const entry of _networkListeners) {
    try {
      browser.webRequest.onBeforeRequest.removeListener(entry.listener, entry.filter);
    } catch (_) {
      /* el listener pudo desaparecer con el contexto */
    }
  }
  _networkListeners = [];
}

/**
 * Registra (o re-registra) un listener de `webRequest.onBeforeRequest` por
 * cada plataforma HABILITADA que declare red.
 *
 * Se llama al arrancar y cada vez que cambia la configuracion: desactivar una
 * plataforma en el popup elimina su listener (RNF-1). Si `SC` no esta
 * disponible en el contexto (tests que cargan una parte de los scripts), no
 * hace nada y no lanza.
 *
 * @param {object} config - Configuracion activa (`SC.registry.enabled`).
 */
function registerNetworkListeners(config) {
  unregisterNetworkListeners();

  let adapters = [];
  try {
    const core = getCore();
    const registry = core ? core.registry : null;
    if (!registry || typeof registry.list !== "function") return;
    adapters = registry.list() || [];
  } catch (_) {
    return;
  }

  for (const adapter of adapters) {
    const network = adapter && adapter.network;
    if (!network || !Array.isArray(network.urls) || network.urls.length === 0) continue;

    let habilitado = false;
    try {
      habilitado = getCore().registry.enabled(adapter.id, config);
    } catch (_) {
      habilitado = false;
    }
    if (!habilitado) continue;

    const platformId = adapter.id;
    const listener = (details) => handleRequest(details, platformId);
    // Copia del filtro: se reutiliza para removeListener y no debe cambiar.
    const filter = { urls: network.urls.slice() };

    try {
      browser.webRequest.onBeforeRequest.addListener(
        listener,
        filter,
        ["blocking", "requestBody"]
      );
      _networkListeners.push({ listener, filter });
    } catch (_) {
      // Una plataforma que no se puede registrar no puede tumbar el arranque.
    }
  }
}

function trackOperation(operation) {
  if (!operation) return;
  operationsSeen[operation] = (operationsSeen[operation] || 0) + 1;
  scheduleOpsSurfacesPersist();
}

/**
 * Cuenta una superficie. El pipeline ya agrupa los nativos por superficie, asi
 * que se le pasa el total de una vez; el resto de llamadas cuenta de una en una.
 * @param {string} surface
 * @param {number} [count=1]
 */
function trackSurface(surface, count) {
  if (!surface) return;
  const n = typeof count === "number" && count > 0 ? count : 1;
  surfacesSeen[surface] = (surfacesSeen[surface] || 0) + n;
  scheduleOpsSurfacesPersist();
}

function scheduleOpsSurfacesPersist() {
  if (opsSurfacesTimer) return;
  opsSurfacesTimer = setTimeout(() => {
    opsSurfacesTimer = null;
    browser.storage.local.set({ sc_operations: operationsSeen, sc_surfaces: surfacesSeen });
  }, 1500);
}

/**
 * Decodifica un cuerpo de respuesta entregado en chunks (ArrayBuffer) sin
 * corromper caracteres multibyte que se corten entre chunks (B-01).
 * Usa un solo TextDecoder con stream:true y un decode() final al cerrar.
 * @param {ArrayBuffer[]} chunks
 * @returns {string}
 */
function _decodeStream(chunks) {
  const decoder = new TextDecoder(undefined, { stream: true });
  const partes = chunks.map((c) => decoder.decode(c, { stream: true }));
  return partes.join("") + decoder.decode();
}

/**
 * Fusion profunda de una config de usuario sobre los defaults, sin mutar
 * ninguno de los dos. Claves ausentes en el usuario se conservan de los
 * defaults (nunca reemplazo total) (B-07).
 * @param {object} user
 * @param {object} defaults
 * @returns {object} configuracion fusionada (copia nueva)
 */
function deepMergeConfig(user, defaults) {
  const out = JSON.parse(JSON.stringify(defaults || {}));
  for (const key of Object.keys(user || {})) {
    const val = user[key];
    const def = out[key];
    if (
      val && typeof val === "object" && !Array.isArray(val) &&
      def && typeof def === "object" && !Array.isArray(def)
    ) {
      out[key] = deepMergeConfig(val, def);
    } else {
      out[key] = val;
    }
  }
  return out;
}

// ------------------------------------------------------------------
// INTERCEPTACION DE RESPUESTAS
// ------------------------------------------------------------------

/**
 * Intercepta una respuesta de red de una plataforma y lee su cuerpo sin
 * bloquear la pagina (SPEC-003 §4.2, Art. V).
 *
 * Cada listener registrado en `registerNetworkListeners` llama aqui con su
 * `platformId`: el interceptor es generico y la forma de la respuesta la
 * conoce el adaptador. Se descarta la peticion si la captura esta apagada, si
 * el metodo no es de los que declara el adaptador (arregla B-03: X, Bluesky y
 * Pinterest usan GET) o si la operacion esta en la lista de ignoradas.
 *
 * @param {object} details - Objeto de `webRequest.onBeforeRequest`.
 * @param {string} platformId - Id del adaptador en `SC.registry`.
 * @returns {object} Siempre `{}`: el cuerpo se reenvia desde el filtro.
 */
function handleRequest(details, platformId) {
  if (!captureEnabled) return {};

  let adapter = null;
  try {
    adapter = SC && SC.registry ? SC.registry.get(platformId) : null;
  } catch (_) {
    adapter = null;
  }
  const network = adapter && adapter.network;
  if (!network) return {};

  if (processedRequests.has(details.requestId)) return {};

  // Metodos declarados por el adaptador (RF-2): Facebook e Instagram son POST,
  // las redes nuevas pueden ser GET.
  const methods = Array.isArray(network.methods) ? network.methods : [];
  if (!methods.includes(String(details.method || "").toUpperCase())) return {};

  // Nombre legible de la operacion: lo decide el adaptador (en Facebook viaja
  // en el cuerpo del POST; en otras redes, en el path).
  let operation = "";
  try {
    operation = (typeof network.operation === "function" && network.operation(details)) || "";
  } catch (_) {
    operation = "";
  }

  // Operaciones ignoradas: las que declara el adaptador (siempre) y las que
  // anade el usuario en la config (SPEC-003 §4.1, "puede ampliarse por config").
  const ignoredByAdapter = Array.isArray(network.ignored) ? network.ignored : [];
  if (operation && ignoredByAdapter.includes(operation)) return {};

  const ignoredByConfig =
    activeConfig && activeConfig.session ? activeConfig.session.ignoredOperations : null;
  if (ignoredByConfig && ignoredByConfig.includes(operation)) return {};

  // Activar filtro de respuesta para leer el body
  let filter;
  try {
    filter = browser.webRequest.filterResponseData(details.requestId);
  } catch (_) {
    return {};
  }

  let chunks = [];
  // Un TextDecoder por petición con stream:true para no corromper caracteres
  // multibyte (acentos/emoji) que se cortan entre chunks (B-01).
  let decoder = new TextDecoder(undefined, { stream: true });

  filter.ondata = (event) => {
    // Reenviar SIEMPRE y primero: sin filter.write() la respuesta se suspende
    // y la red deja de cargar (feed bloqueado, Art. V).
    filter.write(event.data);
    try {
      chunks.push(decoder.decode(event.data, { stream: true }));
    } catch (_) {
      // Un decoder que falla no puede condicionar lo que ve la pagina: se
      // empieza de cero con el texto de esta respuesta.
      chunks = [];
      decoder = new TextDecoder(undefined, { stream: true });
    }
  };

  filter.onstop = () => {
    _processedRequestsAdd(details.requestId);

    // Un fallo de parseo, de decoder o de adaptador jamas puede condicionar lo
    // que ve la pagina (Art. V): el procesamiento no se espera y no propaga.
    try {
      const rawBody = chunks.join("") + decoder.decode();
      processResponse(platformId, rawBody, {
        operation,
        url: details.url,
        via: "network",
      });
    } catch (_) { /* la pagina sigue cargando */ }

    // Cerrar el filtro: libera el resto de la respuesta hacia la pagina.
    try {
      filter.close();
    } catch (_) { /* empty */ }
  };

  filter.onerror = () => {
    // Si el filtro falla, asegurar que la pagina no quede bloqueada.
    try {
      filter.disconnect();
    } catch (_) { /* empty */ }
  };

  return {};
}

// ------------------------------------------------------------------
// PROCESAMIENTO DE LA RESPUESTA
// ------------------------------------------------------------------

/**
 * Entrega un cuerpo de respuesta al pipeline de su plataforma y anota el
 * resultado en el diagnostico.
 *
 * No devuelve promesa ni se espera: quien llama es el `onstop` del filtro, que
 * debe cerrar el filtro aunque el parseo falle (Art. V). Un pipeline que lanza
 * —o que devuelve una promesa rechazada— se traga aqui.
 *
 * @param {string} platformId
 * @param {string} rawBody - Cuerpo crudo ya decodificado.
 * @param {{operation: string, url: string, via: string}} ctx
 */
function processResponse(platformId, rawBody, ctx) {
  // Un cuerpo vacio no tiene nada que parsear: no se cuenta en el diagnostico
  // (mismo criterio que la v2.16).
  if (!rawBody || !rawBody.trim()) return;

  let result;
  try {
    if (!SC || !SC.pipeline || typeof SC.pipeline.process !== "function") return;
    result = SC.pipeline.process(platformId, rawBody, Object.assign({}, ctx, { config: activeConfig }));
  } catch (_) {
    return;
  }

  if (result && typeof result.then === "function") {
    result
      .then((res) => trackPipelineResult(res, rawBody, ctx))
      .catch(() => {});
    return;
  }

  trackPipelineResult(result, rawBody, ctx);
}

/**
 * Vuelca el resumen del pipeline en el diagnostico y en los contadores que ve
 * la popup (`sc_operations`, `sc_surfaces`, `sc_diag`).
 *
 * @param {object} res - Resumen de `SC.pipeline.process`.
 * @param {string} rawBody
 * @param {{operation: string, url: string, via: string}} ctx
 */
function trackPipelineResult(res, rawBody, ctx) {
  try {
    const summary = res && typeof res === "object" ? res : {};
    const operation = (ctx && ctx.operation) || "";

    trackOperation(operation);

    diag.operations++;
    diag.posts += typeof summary.natives === "number" ? summary.natives : 0;
    diag.rawLen = rawBody.length;
    diag.lastOperation = operation;
    diag.lastSample = rawBody.slice(0, 500);

    // T6c: los contadores heredados de la v2.16 salen de la bolsa genérica
    // `diagnostics` del pipeline (el adaptador decide qué aporta). Si un
    // adaptador no emite la clave, esa fila de la popup simplemente no sube:
    // nunca se inventa un valor.
    const diagnostics = summary.diagnostics;
    if (diagnostics && typeof diagnostics === "object") {
      for (const key of ["fragments", "containers", "directStories"]) {
        const value = diagnostics[key];
        if (typeof value === "number" && isFinite(value)) diag[key] += value;
      }
    }

    scheduleDiagPersist();

    const surfaces = summary.surfaces;
    if (surfaces && typeof surfaces === "object") {
      for (const surface of Object.keys(surfaces)) {
        trackSurface(surface, surfaces[surface]);
      }
    }
  } catch (_) {
    // El diagnostico es informativo: nunca puede tumbar la captura (Art. V).
  }
}

function scheduleDiagPersist() {
  if (diagTimer) return;
  diagTimer = setTimeout(() => {
    diagTimer = null;
    browser.storage.local.set({ sc_diag: diag });
  }, 1500);
}

// ------------------------------------------------------------------
// COMANDOS DESDE LA POPUP
// ------------------------------------------------------------------

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_STATS") {
    StatsManager.get().then((stats) => sendResponse({ stats }));
    return true;
  }

  if (message.type === "GET_ERRORS") {
    StatsManager.getErrors().then((errors) => sendResponse({ errors }));
    return true;
  }

  if (message.type === "GET_CONFIG") {
    sendResponse({ config: activeConfig || DEFAULT_CONFIG });
    return true;
  }

  if (message.type === "SC_DOM") {
    if (typeof SC === "undefined" || !SC || !SC.pipeline || typeof SC.pipeline.processDom !== "function") {
      sendResponse({ ok: false, error: "SC.pipeline.processDom no disponible" });
      return true;
    }
    SC.pipeline.processDom(message.platform, message.posts || [], {
      via: "dom",
      page_url: message.url || "",
      config: activeConfig,
    });
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "SET_CONFIG") {
    // Fusion profunda (B-07) + saneado en un unico sitio (SPEC-004 §4.3).
    // La config que llega del popup puede ser parcial: nunca se reemplaza.
    const fusionada = deepMergeConfig(message.config, DEFAULT_CONFIG);
    fusionada.configVersion = 3; // el contrato activo es siempre v3
    activeConfig = validateConfig(fusionada);
    captureEnabled = activeConfig.enabled !== false;
    // RNF-1: re-registrar quita los listeners previos y solo deja los de las
    // plataformas habilitadas en la nueva configuracion.
    registerNetworkListeners(activeConfig);
    PostDispatcher.init(activeConfig).catch(() => {}); // async: no bloquea la respuesta
    browser.storage.local.set({ sc_config: activeConfig }).catch(() => { /* silencioso */ });
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "SET_ENABLED") {
    captureEnabled = message.enabled;
    activeConfig.enabled = message.enabled;
    activeConfig.configVersion = 3;
    registerNetworkListeners(activeConfig);
    sendResponse({ ok: true, enabled: captureEnabled });
    browser.storage.local.set({ sc_config: activeConfig }).catch(() => { /* silencioso */ });
    return true;
  }

  if (message.type === "RESET_STATS") {
    StatsManager.reset().then(async () => {
      operationsSeen = {};
      surfacesSeen = {};
      diag = { operations:0, fragments:0, containers:0, directStories:0, posts:0, rawLen:0, lastOperation:"", lastSample:"" };
      await browser.storage.local.set({ sc_operations: {}, sc_surfaces: {}, sc_diag: diag });
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === "GET_DIAG") {
    sendResponse({ diag, seenCount: PostDispatcher.seenSize() });
    return true;
  }

  if (message.type === "CLEAR_SEEN") {
    PostDispatcher.clearSeen().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "TEST_TELEGRAM") {
    const token = message.token;
    const chatId = message.chatId;
    TelegramClient.test(token, chatId).then((result) => sendResponse({ result }));
    return true;
  }

  if (message.type === "EXPORT_LOCAL") {
    // Esperar el resultado REAL del flush (SPEC-014 CA-5, ADR-008): el popup
    // debe distinguir "fichero generado" de "sin registros / sin descargas" y
    // de un fallo del sink. `return true` mantiene el canal asincrono abierto.
    var sinkLocal = null;
    try {
      sinkLocal = SC && SC.sinks && SC.sinks.get ? SC.sinks.get('local') : null;
    } catch (err) {
      sendResponse({ ok: false, error: 'Sink local no disponible: ' + (err && err.message ? err.message : String(err)) });
      return true;
    }

    if (!sinkLocal || typeof sinkLocal.flush !== 'function') {
      sendResponse({ ok: false, error: 'Sink local no disponible' });
      return true;
    }

    Promise.resolve()
      .then(function () { return sinkLocal.flush('single'); })
      .then(function (result) {
        if (result === true) {
          sendResponse({ ok: true, result: 'exported', message: 'Exportación JSON generada' });
        } else if (result === null || result === undefined) {
          sendResponse({ ok: false, error: 'Sin registros para exportar o la API de descargas no está disponible' });
        } else {
          sendResponse({ ok: false, error: 'Resultado inesperado del flush: ' + String(result) });
        }
      })
      .catch(function (err) {
        sendResponse({ ok: false, error: 'No se pudo exportar el JSON local: ' + (err && err.message ? err.message : String(err)) });
      });
    return true;
  }

  if (message.type === "TEST_API") {
    // Validar que la API URL es válida y accesible (SPEC-006, ADR-006).
    var apiUrl = message.url || "";
    var apiKey = message.apiKey || "";

    if (!apiUrl || !apiKey) {
      sendResponse({ ok: false, error: "Falta URL o API key" });
      return true;
    }

    // Validar URL: http solo para localhost, https para remoto (ADR-006).
    try {
      var parsed = new URL(apiUrl);
      if (parsed.protocol === "http:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
        sendResponse({ ok: false, error: "URL remota exige HTTPS" });
        return true;
      }
    } catch (_) {
      sendResponse({ ok: false, error: "URL inválida" });
      return true;
    }

    // Intentar GET /v1/health con la API key.
    // fetch solo funciona desde background (no content script).
    fetch(apiUrl + "/v1/health", {
      headers: { "Authorization": "Bearer " + apiKey },
    }).then(function (r) { return r.json(); }).then(function (data) {
      if (data.ok) {
        sendResponse({ ok: true, targets: data.targets || [] });
      } else {
        sendResponse({ ok: false, error: "API no responde correctamente" });
      }
    }).catch(function (err) {
      sendResponse({ ok: false, error: "No se puede conectar: " + err.message });
    });
    return true;
  }

  if (message.type === "HTML_STORIES") {
    processHtmlStories(message.url, message.stories, message.actorIndex);
    sendResponse({ ok: true });
    return true;
  }

  if (message.type === "IG_MEDIA") {
    processIgMedia(
      message.url,
      message.mediaRoots || message.mediaRoot
    );
    sendResponse({ ok: true });
    return true;
  }

  // NAVEGACION ACOTADA (SPEC-031, ADR-010): NAV_* del popup y navigation:*
  // del motor (validando sender.tab.id). El inicio es SIEMPRE manual:
  // init() (abajo) solo carga el store; nunca reanuda tareas.
  if (message.type.indexOf("NAV_") === 0 || message.type.indexOf("navigation:") === 0) {
    if (typeof SC !== "undefined" && SC.navigation && SC.navigation.manager) {
      SC.navigation.manager
        .handleMessage(message, sender)
        .then((r) => sendResponse(r || {}))
        .catch(() => sendResponse({ ok: false, error: "navigation_internal" }));
      return true;
    }
    sendResponse({ ok: false, error: "navigation_unavailable" });
    return true;
  }
});

// El gestor de navegación carga su store al arrancar el background (sin
// autoarrancar tareas: running → paused con background_restart, SPEC-031 §4.3).
if (typeof SC !== "undefined" && SC.navigation && SC.navigation.manager) {
  SC.navigation.manager.init().catch(() => { /* la navegacion no tumba la captura (Art. V) */ });
}


// ------------------------------------------------------------------
// PROCESAMIENTO DE STORIES DEL HTML RENDERIZADO (refuerzo)
// ------------------------------------------------------------------

/**
 * Procesa nodos Story leidos del DOM por el content script.
 * Replica el camino de reaper: el parser del tipo de pagina usa los
 * bloques <script type="application/json"> como fuente de posts.
 *
 * @param {string} pageUrl - URL de la pagina navegada.
 * @param {Array<object>} stories - Nodos Story.
 * @param {object} actorIndex - Mapa actorId -> {name,url,avatar} de la pagina.
 */
function processHtmlStories(pageUrl, stories, actorIndex) {
  if (!captureEnabled) return;
  if (!SC || !SC.pipeline || !SC.pipeline.anySinkEnabled || !SC.pipeline.anySinkEnabled(activeConfig)) return;
  if (!Array.isArray(stories) || stories.length === 0) return;

  const parser = HtmlUrlClassifier.classify(pageUrl || "");
  let surface = "feed";
  if (parser === "GroupParser") surface = "group";
  else if (parser === "ProfileParser") surface = "profile";
  else if (parser === "SearchParser" || parser === "HashtagParser") surface = "search";
  else if (parser === "ReelParser" || parser === "VideoParser") surface = "video";
  else if (parser === "PostParser" || parser === "PhotoParser") surface = "post";

  const posts = PostExtractor.extractHtmlStories(stories, surface, actorIndex);

  diag.posts += posts.length;
  diag.lastOperation = "html";
  diag.lastSample = JSON.stringify({ parser, surface, count: stories.length }).slice(0, 500);
  scheduleDiagPersist();

  for (const post of posts) {
    const postUrl = post.permalinkUrl || post.permalink_url || "";
    if (!postUrl) continue;
    trackSurface(post.surface);
    PostDispatcher.enqueue(post, postUrl);
  }
}

// ------------------------------------------------------------------
// PROCESAMIENTO DE MEDIA DE INSTAGRAM (refuerzo por HTML)
// ------------------------------------------------------------------

/**
 * Procesa los nodos media de Instagram leidos del DOM por el content script.
 * Replica el camino de reaper: los bloques <script type="application/json">
 * son la fuente, y los nodos se localizan por firma de campos.
 *
 * @param {string} pageUrl - URL de la pagina navegada.
 * @param {object|Array<object>} mediaRoots - Nodo(s) media de Instagram.
 */
function processIgMedia(pageUrl, mediaRoots) {
  if (!captureEnabled) return;
  if (!SC || !SC.pipeline || !SC.pipeline.anySinkEnabled || !SC.pipeline.anySinkEnabled(activeConfig)) return;
  const list = Array.isArray(mediaRoots) ? mediaRoots : [mediaRoots];
  const seenIds = new Set();

  for (const mediaRoot of list) {
    if (!mediaRoot || typeof mediaRoot !== "object") continue;

    const post = IgPostExtractor.normalize(mediaRoot, pageUrl || "");
    if (!post || (!post.id && !post.post_url)) {
      StatsManager.increment("failed");
      StatsManager.addError(
        "instagram",
        pageUrl || "",
        "No se pudo normalizar el media de Instagram",
        "instagram"
      );
      // Si el nodo trae forma de identificar el post, se encola igualmente
      // para que salga su URL hacia Telegram. Antes se perdia en silencio.
      _enqueueIgFallback(mediaRoot, pageUrl || "");
      continue;
    }

    // Dedup: el mismo media puede venir en varios scripts del DOM.
    const key = post.id || post.post_url;
    if (seenIds.has(key)) continue;
    seenIds.add(key);

    diag.posts++;
    diag.lastOperation = "ig_html";
    diag.lastSample = JSON.stringify({
      type: post.__typename,
      id: post.id,
      code: post.code,
    }).slice(0, 500);
    scheduleDiagPersist();

    trackSurface(post.media_type === "Reel" ? "ig_reel" : "ig_post");
    PostDispatcher.enqueue(post, post.permalink_url || post.post_url);
  }
}

/**
 * Encola un post de Instagram que no se pudo normalizar, para que al menos
 * salga su URL hacia Telegram.
 *
 * El requisito es explicito: cuando la captura del post falla, se envia la
 * URL. Sin esto el post se perdia en silencio y nunca llegaba a destino.
 * `linkOnly` del adaptador detecta que no hay contenido y el sink manda el
 * enlace en lugar del JSON.
 *
 * @param {object} mediaRoot - Nodo original, tal cual lo dio el content script.
 * @param {string} pageUrl - URL de la pagina navegada.
 */
function _enqueueIgFallback(mediaRoot, pageUrl) {
  try {
    const code =
      mediaRoot && (mediaRoot.code || mediaRoot.shortcode || mediaRoot.short_code);
    const pk = mediaRoot && (mediaRoot.pk || mediaRoot.id);
    const permalink =
      (code && `https://www.instagram.com/p/${code}/`) ||
      (String(pageUrl || "").indexOf("instagram.com") === 0 ? pageUrl : "") ||
      "";

    if (!permalink) return; // sin ninguna referencia no hay nada que enviar

    const post = {
      platform: "instagram",
      id: pk ? String(pk) : code ? String(code) : undefined,
      code: code || undefined,
      permalink_url: permalink,
      post_url: permalink,
      status: "error",
      raw_data_available: false,
      capture_failed: true,
    };
    PostDispatcher.enqueue(post, permalink);
  } catch (_) {
    /* si falla el fallback, el post ya quedo registrado en Stats */
  }
}

// ------------------------------------------------------------------
// ARRANQUE
// ------------------------------------------------------------------

init();
