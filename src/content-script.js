/**
 * content-script.js
 * =================
 * Content script genérico que carga los scanners de plataforma desde
 * `SC.registry` y emite los posts encontrados al background.
 *
 * Flujo:
 *   1. Detectar plataformas (hostname → SC.registry)
 *   2. Para cada plataforma con adapter.dom:
 *      - ejecutar adapter.dom.scan(document, emit)
 *   3. emit() llama a browser.runtime.sendMessage con los posts encontrados
 *
 * Cada plataforma provee su propia función de escaneo a través del adaptador
 * (dom.scan). El core no conoce el formato de los nodos de ninguna red.
 *
 * Se dispara al cargar la página y al detectar cambios de navegación (SPA),
 * vía MutationObserver con control de URL.
 */
(function () {
  "use strict";

  if (window.__scCrawlerInjected) return;
  window.__scCrawlerInjected = true;

  var runtime =
    globalThis.browser && globalThis.browser.runtime
      ? globalThis.browser.runtime
      : globalThis.chrome && globalThis.chrome.runtime;

  if (!runtime || !runtime.sendMessage) return;

  /**
   * Mapa de tipo de mensaje por plataforma.
   * Los handlers del background esperan estos tipos exactos.
   * @type {Object<string, string>}
   */
  var SC_DOM_TYPES = {
    "facebook": "HTML_STORIES",
    "instagram": "IG_MEDIA",
  };

  /**
   * Detecta qué plataformas están cargadas en esta página.
   *
   * Compara el hostname actual con los `hosts` de cada adaptador registrado.
   * Normaliza tanto el hostname como los hosts quitando `www.` y poniendo
   * en minúsculas para evitar falsos negativos.
   *
   * @returns {object[]} Adaptadores cuya plataforma coincide con la página.
   */
  function detectPlatforms() {
    var hostname = window.location.hostname.toLowerCase().replace(/^www\./, "");
    var platforms = [];

    if (!SC || !SC.registry || typeof SC.registry.list !== "function") return platforms;

    var adapters;
    try {
      adapters = SC.registry.list();
    } catch (_) {
      return platforms;
    }
    for (var i = 0; i < adapters.length; i++) {
      var adapter = adapters[i];
      if (!adapter || !adapter.hosts || !Array.isArray(adapter.hosts)) continue;

      var bareHostname = hostname;
      for (var j = 0; j < adapter.hosts.length; j++) {
        var host = String(adapter.hosts[j]).toLowerCase().replace(/^www\./, "");
        if (host === bareHostname) {
          platforms.push(adapter);
          break;
        }
      }
    }
    return platforms;
  }

  /**
   * Emite un lote de stories/media al background via `runtime.sendMessage`.
   *
   * Los stories se pasan tal cual al background: los handlers
   * (processHtmlStories, processIgMedia) necesitan el formato crudo
   * para extraer y normalizar los posts. Art. V: nunca lanza, se traga
   * cualquier error.
   *
   * @param {object} adapter - Adaptador detectado.
   * @param {Array} posts - Stories/media emitidos por el scanner.
   * @param {string} url - URL de la página.
   */
  function emit(adapter, posts, url) {
    var type = SC_DOM_TYPES[adapter.id] || "SC_DOM";
    try {
      runtime.sendMessage({
        type: type,
        platform: adapter.id,
        url: url,
        stories: posts,
      });
    } catch (_) {
      /* Art. V: nunca lanza */
    }
  }

  /**
   * Escanea todas las plataformas detectadas en esta página.
   *
   * Para cada plataforma con `dom.scan` (no null), ejecuta el scanner
   * pasándole el documento y la función emit. Si el scanner devuelve
   * un array de posts, se emiten al background.
   */
  function scanPlatforms() {
    var platforms = detectPlatforms();
    if (platforms.length === 0) return;

    var url = window.location.href;
    for (var i = 0; i < platforms.length; i++) {
      var adapter = platforms[i];
      var dom = adapter && adapter.dom;
      if (!dom || typeof dom.scan !== "function") continue;

      try {
        var posts = dom.scan(document, function (posts) {
          emit(adapter, posts, url);
        });
        if (Array.isArray(posts) && posts.length > 0) {
          emit(adapter, posts, url);
        }
      } catch (_) {
        /* Art. V: nunca lanza */
      }
    }
  }

  // Ejecutar al cargar (el script se carga en document_idle)
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scanPlatforms);
  } else {
    scanPlatforms();
  }

  // Observar cambios de navegación (SPA)
  var lastUrl = window.location.href;
  var observer = null;
  try {
    observer = new MutationObserver(function () {
      var currentUrl = window.location.href;
      if (currentUrl !== lastUrl) {
        lastUrl = currentUrl;
        scanPlatforms();
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  } catch (_) {
    /* MutationObserver no disponible */
  }
})();
