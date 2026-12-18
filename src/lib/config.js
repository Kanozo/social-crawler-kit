/**
 * config.js
 * =========
 * Configuracion por defecto de la extension Social Crawler (contrato v3,
 * SPEC-004 §4.3) y utilidades puras de migracion/validacion.
 *
 * Ningun secreto va aqui: token, chatId y apiKey los introduce el usuario en
 * el popup y viven solo en storage.local (Art. II de la constitucion).
 *
 * Este archivo no conoce plataformas ni sinks: solo describe la configuracion.
 */
/* global browser, SC */
const DEFAULT_CONFIG = {
  // Version del contrato de configuracion. Cambiarla exige ADR (Art. VII).
  configVersion: 3,
  enabled: true,
  platforms: {
    facebook: { enabled: true },
    instagram: { enabled: true },
    bluesky: { enabled: false },
    x: { enabled: false },
    threads: { enabled: false },
    pinterest: { enabled: false },
    mastodon: { enabled: false },
  },
  delivery: {
    telegram: {
      enabled: false,
      token: "",
      chatId: "",
      // "legacy" (payload congelado FB/IG, ADR-002) o "canonical" (post@2).
      payload: "legacy",
    },
    local: {
      enabled: false,
      // "per-post" | "per-platform" | "single" (ADR-003).
      layout: "per-platform",
      includeNative: true,
      flush: { everyN: 25, everyMs: 30000 },
      folder: "social-crawler",
    },
    api: {
      enabled: false,
      baseUrl: "http://127.0.0.1:8787",
      apiKey: "",
      targets: [],
      batchSize: 100,
      timeoutMs: 15000,
    },
  },
  session: {
    maxRetries: 3,
    retryBackoffSeconds: 5,
    // Delay (ms) antes de procesar cada post nuevo: aglutina los
    // comentarios paginados (CommentsListComponentsPaginationQuery)
    // que Facebook envia en operaciones separadas justo despues.
    settleMs: 6000,
    // Enriquecer captions de videos/reels descargando la URL de subtitulos.
    // Peticion propia a la red: desactivado por defecto (Art. I captura pasiva).
    // Activar solo con confirmacion explicita del propietario (SPEC-007 T7).
    fetchCaptions: false,
    ignoredOperations: [
      "MAWVerifyThreadCutover_ContactCapabilities2Query",
      "OhaiWebClientMessengerConfigsQuery",
    ],
  },
};

/** Copia profunda por JSON (nada de la config es un tipo no serializable). */
function _cloneConfig(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * Fusion profunda de una config de usuario sobre los defaults, sin mutar
 * ninguno de los dos. Claves ausentes en el usuario se conservan de los
 * defaults (nunca reemplazo total) (B-07).
 *
 * Se duplica aqui a proposito: `background.js` es un script de fondo que ya
 * declara su propia version y `config.js` debe poder usarse sin el.
 *
 * @param {object} user
 * @param {object} defaults
 * @returns {object} configuracion fusionada (copia nueva)
 */
function deepMergeConfigDefaults(user, defaults) {
  const out = _cloneConfig(defaults || {});
  for (const key of Object.keys(user || {})) {
    const val = user[key];
    const def = out[key];
    if (
      val && typeof val === "object" && !Array.isArray(val) &&
      def && typeof def === "object" && !Array.isArray(def)
    ) {
      out[key] = deepMergeConfigDefaults(val, def);
    } else {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Devuelve un numero valido o el valor por defecto.
 * Negativo, no numerico, NaN o Infinity cuentan como invalidos.
 *
 * @param {*} value
 * @param {number} fallback
 * @returns {number}
 */
function _nonNegativeNumber(value, fallback) {
  return typeof value === "number" && isFinite(value) && value >= 0 ? value : fallback;
}

/** @param {*} value @returns {boolean} si es un objeto plano (no array ni null) */
function _isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Sanea una configuracion v3 (SPEC-004 T1). Nunca lanza: devuelve siempre una
 * configuracion completa y fusionada con los defaults.
 *
 * Reglas de saneado:
 *   - `delivery.telegram.payload` desconocido → "legacy" (ADR-002).
 *   - `delivery.local.layout` desconocido → "per-platform" (ADR-003).
 *   - Reintentos y tiempos negativos o no numericos → su valor por defecto.
 *
 * @param {object} config
 * @returns {object} configuracion saneada (copia nueva)
 */
function validateConfig(config) {
  const entrada = _isPlainObject(config) ? config : {};
  const out = _cloneConfig(deepMergeConfigDefaults(entrada, DEFAULT_CONFIG));

  // Estructuras que la fusion puede haber dejado con el tipo equivocado.
  if (!_isPlainObject(out.platforms)) out.platforms = _cloneConfig(DEFAULT_CONFIG.platforms);
  if (!_isPlainObject(out.delivery)) out.delivery = _cloneConfig(DEFAULT_CONFIG.delivery);
  if (!_isPlainObject(out.delivery.telegram)) out.delivery.telegram = _cloneConfig(DEFAULT_CONFIG.delivery.telegram);
  if (!_isPlainObject(out.delivery.local)) out.delivery.local = _cloneConfig(DEFAULT_CONFIG.delivery.local);
  if (!_isPlainObject(out.delivery.api)) out.delivery.api = _cloneConfig(DEFAULT_CONFIG.delivery.api);
  if (!_isPlainObject(out.session)) out.session = _cloneConfig(DEFAULT_CONFIG.session);

  const telegram = out.delivery.telegram;
  if (telegram.payload !== "legacy" && telegram.payload !== "canonical") {
    telegram.payload = "legacy";
  }

  const local = out.delivery.local;
  if (!["per-post", "per-platform", "single"].includes(local.layout)) {
    local.layout = "per-platform";
  }
  if (!_isPlainObject(local.flush)) local.flush = _cloneConfig(DEFAULT_CONFIG.delivery.local.flush);
  local.flush.everyN = _nonNegativeNumber(local.flush.everyN, DEFAULT_CONFIG.delivery.local.flush.everyN);
  local.flush.everyMs = _nonNegativeNumber(local.flush.everyMs, DEFAULT_CONFIG.delivery.local.flush.everyMs);

  const api = out.delivery.api;
  api.batchSize = _nonNegativeNumber(api.batchSize, DEFAULT_CONFIG.delivery.api.batchSize);
  api.timeoutMs = _nonNegativeNumber(api.timeoutMs, DEFAULT_CONFIG.delivery.api.timeoutMs);

  const session = out.session;
  session.maxRetries = _nonNegativeNumber(session.maxRetries, DEFAULT_CONFIG.session.maxRetries);
  session.retryBackoffSeconds = _nonNegativeNumber(
    session.retryBackoffSeconds,
    DEFAULT_CONFIG.session.retryBackoffSeconds
  );
  session.settleMs = _nonNegativeNumber(session.settleMs, DEFAULT_CONFIG.session.settleMs);

  // listas y textos que el resto del codigo recorre sin comprobar el tipo
  if (!Array.isArray(session.ignoredOperations)) session.ignoredOperations = [];
  if (!Array.isArray(api.targets)) api.targets = [];
  if (typeof api.baseUrl !== "string") api.baseUrl = DEFAULT_CONFIG.delivery.api.baseUrl;
  if (typeof local.folder !== "string" || !local.folder) {
    local.folder = DEFAULT_CONFIG.delivery.local.folder;
  }

  // SPEC-031 §4.8: seccion aditiva `navigation` (opcional; ausente = defaults,
  // no cambia configVersion). Se recorta a los topes del ADR-010: techos, no
  // objetivos (bajar si, subir no). Solo existe si el usuario la definio.
  if (_isPlainObject(out.navigation)) {
    const nav = out.navigation;
    const clampNum = (v, min, max, dflt) =>
      typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt;
    nav.minDelayMs = clampNum(nav.minDelayMs, 1500, 3000, 1500);
    nav.maxDelayMs = clampNum(nav.maxDelayMs, 1500, 3000, 3000);
    if (nav.maxDelayMs < nav.minDelayMs) nav.maxDelayMs = nav.minDelayMs;
    nav.maxDurationMs = clampNum(nav.maxDurationMs, 60000, 600000, 600000);
    nav.maxScrolls = Math.round(clampNum(nav.maxScrolls, 1, 80, 80));
    nav.stallMs = clampNum(nav.stallMs, 3000, 15000, 8000);
    nav.destinations = _sanitizeNavigationDestinations(nav.destinations);
  }

  return out;
}

/**
 * Sanea la lista de destinos publicos de navegacion (SPEC-031 §4.8, ADR-010
 * §1b: unica excepcion a la prohibicion de URLs). Maximo 50; `label` no vacio
 * (<= 80); `url` literal https (<= 500), sin userinfo ni fragmento, con host
 * igual o subdominio del dominio de la entryUrl de esa plataforma. Entradas
 * invalidas se descartan; nunca se "corrigen" ni se completan.
 *
 * @param {*} raw
 * @returns {Array<{id:string, platform:string, label:string, url:string}>}
 */
function _sanitizeNavigationDestinations(raw) {
  if (!Array.isArray(raw)) return [];
  const platforms =
    typeof SC !== "undefined" && SC && SC.navigation && SC.navigation.model
      ? SC.navigation.model.NAVIGATION_PLATFORMS
      : null;
  const out = [];
  const seenIds = new Set();
  for (const item of raw) {
    if (out.length >= 50) break;
    if (!_isPlainObject(item)) continue;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    const url = typeof item.url === "string" ? item.url.trim() : "";
    const platform = typeof item.platform === "string" ? item.platform : "";
    if (platforms && !platforms[platform]) continue;
    if (!label || label.length > 80) continue;
    if (!url || url.length > 500) continue;
    let ok = false;
    try {
      const u = new URL(url);
      if (u.protocol === "https:" && !u.username && !u.password && !u.hash) {
        if (platforms) {
          const base = new URL(platforms[platform].entryUrl).hostname;
          const domain = base.replace(/^www\./, "");
          ok = u.hostname === base || u.hostname === domain || u.hostname.endsWith("." + domain);
        } else {
          ok = true; // modelo no cargado (test unitario de config solo): saneado estructural
        }
      }
    } catch (e) {
      ok = false;
    }
    if (!ok) continue;
    let id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
    if (!id || seenIds.has(id)) {
      const base = `dst-${out.length + 1}`;
      id = base;
      let n = 1;
      while (seenIds.has(id)) id = `${base}-${n++}`;
    }
    seenIds.add(id);
    out.push({ id, platform, label, url });
  }
  return out;
}

/**
 * Extrae las credenciales de Telegram de una config guardada, admitiendo las
 * dos formas historicas:
 *   - v3: `delivery.telegram.{token, chatId}`
 *   - plana heredada: `telegram.{token, chatId}` en la raiz
 *
 * La forma nueva tiene prioridad. Solo cuenta si token Y chatId no estan vacios.
 *
 * @param {object} stored
 * @returns {{token: string, chatId: string}|null}
 */
function _legacyTelegramCredentials(stored) {
  const candidatas = [
    stored && stored.delivery && stored.delivery.telegram,
    stored && stored.telegram,
  ];
  for (const candidata of candidatas) {
    if (!_isPlainObject(candidata)) continue;
    const token = typeof candidata.token === "string" ? candidata.token.trim() : "";
    const chatId = typeof candidata.chatId === "string" ? candidata.chatId.trim() : "";
    if (token && chatId) return { token, chatId };
  }
  return null;
}

/**
 * Migra la configuracion guardada al contrato v3 (SPEC-004 §4.3, CA-5).
 *
 * - Si ya tiene `configVersion === 3` no se toca (`migrated: false`).
 * - Si hay credenciales de Telegram (forma nueva o plana heredada) se habilita
 *   el sink Telegram conservando token y chatId (preserva el comportamiento
 *   actual de v2.16).
 * - Si no hay credenciales, todos los sinks quedan deshabilitados.
 * - Siempre se fusiona en profundidad con `DEFAULT_CONFIG` y se valida.
 * - `migrated` solo es `true` cuando habia credenciales que conservar: es lo
 *   unico que merece persistirse (`sc_config_v3 = 1`).
 * - Nunca lanza: entrada nula o basura devuelve una copia de los defaults.
 *
 * @param {object|null} stored - Contenido de `sc_config` en storage.
 * @returns {{config: object, migrated: boolean}}
 */
function migrateConfigV3(stored) {
  try {
    if (!_isPlainObject(stored)) {
      return { config: _cloneConfig(DEFAULT_CONFIG), migrated: false };
    }

    // Ya en v3: se devuelve tal cual (no se altera ni se revalida).
    if (stored.configVersion === 3) {
      return { config: stored, migrated: false };
    }

    const credenciales = _legacyTelegramCredentials(stored);
    const merged = deepMergeConfigDefaults(stored, DEFAULT_CONFIG);
    merged.configVersion = 3;

    if (credenciales) {
      merged.delivery.telegram.token = credenciales.token;
      merged.delivery.telegram.chatId = credenciales.chatId;
      merged.delivery.telegram.enabled = true;
    } else {
      // Sin credenciales no hay nada que entregar: arrancar todo apagado.
      merged.delivery.telegram.enabled = false;
    }

    // Solo se considera migracion cuando hay algo que conservar (credenciales).
    // Sin ellas la config resultante es la de fabrica y no hay nada que
    // persistir: se vuelve a calcular en cada arranque sin efectos.
    return { config: validateConfig(merged), migrated: !!credenciales };
  } catch (_) {
    return { config: _cloneConfig(DEFAULT_CONFIG), migrated: false };
  }
}
