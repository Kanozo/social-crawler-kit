/**
 * pipeline.js
 * ===========
 * Puente entre los adaptadores de plataforma y el dispatcher existente
 * (SPEC-003 §4.3, RF-1, RF-3, CA-2).
 *
 *   raw ──► adapter.parse ──► adapter.extract ──┬─► comments ──► bufferComments
 *                                               └─► natives ──► normalize ──► enqueue
 *
 * Reglas (constitución Art. V y Art. VI):
 *   - El núcleo NO conoce ninguna plataforma: todo lo específico vive en el
 *     adaptador, que se localiza por id en `SC.registry`.
 *   - Aquí NO se valida: la validación sigue dentro del dispatcher
 *     (`_processItem`), exactamente donde estaba. Moverla antes del *settle*
 *     cambiaría el comportamiento actual (tarea posterior de SPEC-003).
 *   - Un adaptador que lanza al parsear o al extraer no propaga el error: se
 *     devuelve un resumen vacío y el post simplemente no se captura.
 */
/* global SC, PostDispatcher */

(function () {
  'use strict';

  /**
   * Resumen de una pasada del pipeline.
   *
   * `diagnostics` es una bolsa GENÉRICA de diagnóstico: el núcleo no conoce su
   * significado. Empieza con `fragments` (fragmentos parseados, que sí se puede
   * contar sin saber de la plataforma) y encima se fusiona lo que declare el
   * adaptador en `extract().diagnostics` (por ejemplo `containers`,
   * `directStories`, …). Sin datos, siempre `{}` — nunca `undefined`.
   *
   * @param {string} platformId
   * @returns {{platform: string, natives: number, enqueued: number, comments: number, surfaces: Object<string, number>, diagnostics: Object}}
   */
  function emptySummary(platformId) {
    return {
      platform: platformId,
      natives: 0,
      enqueued: 0,
      comments: 0,
      surfaces: {},
      diagnostics: {},
    };
  }

  /**
   * Fusiona (shallow merge) el diagnóstico que declare el adaptador en la bolsa
   * del resumen.
   *
   * El núcleo NO interpreta las claves: es una bolsa libre por adaptador. Solo
   * se copian las claves propias del objeto; cualquier otra cosa (null, arrays,
   * primitivas) se ignora sin lanzar (Art. V).
   *
   * @param {Object} bag - Bolsa destino (`summary.diagnostics`).
   * @param {*} from - `extract().diagnostics` del adaptador.
   */
  function mergeDiagnostics(bag, from) {
    if (!from || typeof from !== "object" || Array.isArray(from)) return;
    var keys = Object.keys(from);
    for (var i = 0; i < keys.length; i++) {
      bag[keys[i]] = from[keys[i]];
    }
  }

  /**
   * Anota la superficie de un nativo en el resumen (diagnóstico).
   *
   * Es genérico: solo cuenta lo que el adaptador haya puesto en
   * `native.surface`. Las superficies en blanco no se cuentan.
   * @param {Object<string, number>} surfaces
   * @param {object} native
   */
  function countSurface(surfaces, native) {
    var surface = native && native.surface;
    if (typeof surface !== 'string') return;
    var key = surface.trim();
    if (!key) return;
    surfaces[key] = (surfaces[key] || 0) + 1;
  }

  /**
   * Devuelve el dispatcher si el script está cargado en este contexto.
   *
   * En los tests de adaptadores el dispatcher no se carga, así que se comprueba
   * con `typeof` (que no lanza con un global inexistente) en lugar de darlo por
   * hecho.
   * @returns {object|null}
   */
  function getDispatcher() {
    if (typeof PostDispatcher === 'undefined' || !PostDispatcher) return null;
    return PostDispatcher;
  }

  /**
   * URL pública de un nativo. Sin URL no hay nada que encolar: el dispatcher la
   * usa para deduplicar y para enviar el enlace cuando el JSON no sirve.
   * @param {object} native
   * @returns {string}
   */
  function nativeUrl(native) {
    if (!native || typeof native !== 'object') return '';
    return String(
      native.permalinkUrl || native.permalink_url || native.post_url || ''
    ).trim();
  }

  /**
   * Hostname de una URL, en minúsculas. Sin URL válida devuelve "" (nunca lanza).
   * @param {*} url
   * @returns {string}
   */
  function hostnameOf(url) {
    try {
      return new URL(String(url)).hostname.toLowerCase();
    } catch (_) {
      return '';
    }
  }

  /**
   * Indica si el hostname casa con alguno de los hosts del adaptador.
   *
   * Compara el hostname completo (no substring): `sub.example.com` no puede
   * colar como `example.com`. El prefijo `www.` es indiferente en ambos lados.
   *
   * @param {string[]} hosts
   * @param {string} hostname
   * @returns {boolean}
   */
  function hostMatches(hosts, hostname) {
    if (!Array.isArray(hosts) || !hostname) return false;
    var bare = hostname.replace(/^www\./, '');
    for (var i = 0; i < hosts.length; i++) {
      var host = String(hosts[i] || '').toLowerCase().replace(/^www\./, '');
      if (host && host === bare) return true;
    }
    return false;
  }

  /**
   * Pistas de entrega que el sink necesita para no conocer ninguna plataforma
   * (SPEC-004 §4.5, RF-3):
   *
   *   - `platform`: id del adaptador que casó por host. El *dispatch* lo exige
   *     en el item y así no hay que
   *     volver a buscar el adaptador;
   *   - `filePrefix`: acrónimo con que nombrar el fichero (`adapter.filePrefix`
   *     o, si no lo declara, el id del adaptador);
   *   - `linkOnly`: URL a enviar como mensaje si el adaptador decide que el JSON
   *     no sirve; `null` significa "siempre JSON".
   *
   * El adaptador se localiza por el HOSTNAME de la URL del post. Sin adaptador
   * (o si algo falla) devuelve `{ platform: null, filePrefix: null, linkOnly:
   * null }`: el sink usará su prefijo genérico y nunca inventará una red.
   *
   * @param {object} native - Payload nativo del adaptador.
   * @param {string} url - Permalink canónico del post.
   * @returns {{platform: string|null, filePrefix: string|null, linkOnly: string|null}}
   */
  function hintsFor(native, url) {
    function emptyHints() {
      return { platform: null, filePrefix: null, linkOnly: null };
    }

    try {
      var registry = SC && SC.registry;
      if (!registry || typeof registry.list !== 'function') return emptyHints();

      var hostname = hostnameOf(url);
      if (!hostname) return emptyHints();

      var adapters = registry.list() || [];
      for (var i = 0; i < adapters.length; i++) {
        var adapter = adapters[i];
        if (!adapter || !hostMatches(adapter.hosts, hostname)) continue;

        var prefix =
          typeof adapter.filePrefix === 'string' && adapter.filePrefix
            ? adapter.filePrefix
            : adapter.id || null;

        var linkOnly = null;
        if (typeof adapter.linkOnly === 'function') {
          try {
            linkOnly = adapter.linkOnly(native, null, url) || null;
          } catch (_) {
            // Un adaptador que lanza no puede romper la entrega (Art. V).
            linkOnly = null;
          }
        }

        return {
          platform: adapter.id || null,
          filePrefix: prefix,
          linkOnly: linkOnly,
        };
      }
    } catch (_) {
      return emptyHints();
    }

    return emptyHints();
  }

  /**
   * Acumula los comentarios paginados del adaptador en el buffer del
   * dispatcher, que después los fusiona con su post (`_mergeBufferedComments`).
   *
   * El contrato devuelve `[{ postId, postUrl, comments }]`; se tolera que falte
   * cualquier campo. Si el dispatcher no está cargado (tests puros de
   * adaptador) simplemente no se acumula nada.
   *
   * @param {object|null} dispatcher
   * @param {Array<object>} buckets
   * @returns {number} Comentarios acumulados.
   */
  function bufferComments(dispatcher, buckets) {
    if (!dispatcher || typeof dispatcher.bufferComments !== 'function') return 0;

    var total = 0;
    for (var i = 0; i < buckets.length; i++) {
      var bucket = buckets[i];
      if (!bucket || typeof bucket !== 'object') continue;
      var list = Array.isArray(bucket.comments) ? bucket.comments : [];
      if (list.length === 0) continue;
      try {
        dispatcher.bufferComments(bucket.postId, list, bucket.postUrl);
      } catch (_) {
        // Un buffer que falla no puede tumbar la captura (Art. V).
        continue;
      }
      total += list.length;
    }
    return total;
  }

  /**
   * Indica si al menos un sink está habilitado en la config dada.
   *
   * Si el sistema de sinks no está cargado (los tests antiguos de pipeline
   * no cargan `sinks.js`), se asume habilitado: no romper lo que ya funciona.
   *
   * Si los sinks existen pero ninguno tiene un adaptador registrado (no hay
   * plataforma que declare ese id de red), también se asume habilitado: no
   * bloquear el procesamiento cuando no hay adaptación para los sinks
   * registrados (backward-compatible).
   *
   * @param {object} [config]
   * @returns {boolean}
   */
  function anySinkEnabled(config) {
    var registry = SC && SC.registry;
    if (!registry || typeof registry.list !== 'function') return false;

    var sinks = SC.sinks;
    // Si el sistema de sinks no está cargado (tests antiguos de pipeline),
    // permitir el procesamiento para no romper lo existente (backward-compatible).
    if (!sinks || typeof sinks.enabled !== 'function') return true;

    var cfg = config || (typeof DEFAULT_CONFIG !== 'undefined' ? DEFAULT_CONFIG : null);
    var anySinkRegistered = false;

    var adapters = registry.list() || [];
    for (var i = 0; i < adapters.length; i++) {
      var id = adapters[i] && adapters[i].id;
      if (!id) continue;
      // Verificar que existe un sink con este id (no es una plataforma sin
      // adaptador de sink; backward-compatible).
      var sinkDef = sinks.get && sinks.get(id);
      if (!sinkDef) continue;
      anySinkRegistered = true;
      if (sinks.enabled(id, cfg)) return true;
    }

    // No hay adaptador que casque con ningún sink registrado: backward-compatible.
    if (!anySinkRegistered) return true;

    return false;
  }

  /**
   * Procesa un cuerpo de respuesta de una plataforma y lo entrega al
   * dispatcher.
   *
   * @param {string} platformId - Id del adaptador registrado (`SC.registry`).
   * @param {string} raw - Cuerpo crudo de la respuesta.
   * @param {object} [ctx] - Contexto del adaptador: `{ operation, url, surface, now, config }`.
   * @returns {{platform: string, natives: number, enqueued: number, comments: number, surfaces: Object<string, number>, diagnostics: Object}}
   *   `natives`: nativos extraídos; `enqueued`: llamadas a `enqueue`;
   *   `comments`: comentarios acumulados en el buffer; `surfaces`: conteo de
   *   nativos por `native.surface` (solo los que la declaran); `diagnostics`:
   *   bolsa libre con los contadores de diagnóstico (`fragments` propio más lo
   *   que declare el adaptador).
   */
  function process(platformId, raw, ctx) {
    var summary = emptySummary(platformId);

    // TAREA 7 (SPEC-004): sin sinks habilitados → no capturar (rf-4, CA-7).
    if (!anySinkEnabled(ctx && ctx.config)) return summary;

    try {
      var registry = SC && SC.registry;
      if (!registry || typeof registry.get !== 'function') return summary;

      var adapter = registry.get(platformId);
      if (!adapter || typeof adapter.parse !== 'function') return summary;

      var context = ctx && typeof ctx === 'object' ? ctx : {};
      var parsed = adapter.parse(raw, context);
      summary.diagnostics.fragments =
        parsed && Array.isArray(parsed.fragments) ? parsed.fragments.length : 0;

      var out = (adapter.extract(parsed, context)) || {};
      // Bolsa libre por adaptador: se fusiona ENCIMA de `fragments`.
      mergeDiagnostics(summary.diagnostics, out.diagnostics);
      var natives = Array.isArray(out.natives) ? out.natives : [];
      var buckets = Array.isArray(out.comments) ? out.comments : [];
      var dispatcher = getDispatcher();

      summary.comments = bufferComments(dispatcher, buckets);

      for (var i = 0; i < natives.length; i++) {
        var native = natives[i];
        if (!native || typeof native !== 'object') continue;

        summary.natives++;
        countSurface(summary.surfaces, native);

        var url = nativeUrl(native);
        if (!url) continue;

        // El registro canónico se calcula aquí, pero NO se usa para decidir si
        // el post se encola: `null` significa "no se pudo normalizar", no
        // "descartar". El sink legacy sigue funcionando con el nativo.
        var canonical = null;
        if (typeof adapter.normalize === 'function') {
          try {
            canonical = adapter.normalize(native, context) || null;
          } catch (_) {
            canonical = null;
          }
        }

        if (!dispatcher || typeof dispatcher.enqueue !== 'function') continue;
        // Las pistas de entrega viajan con el item para que el sink no tenga
        // que adivinar la plataforma (SPEC-004 §4.5).
        dispatcher.enqueue(native, url, canonical, hintsFor(native, url));
        summary.enqueued++;
      }
    } catch (_) {
      // Art. V / RF-3: un adaptador que lanza no llega ni a la página ni al
      // resto de plataformas. Sin `console.error`: no hay nada que depurar en
      // producción y el post solo se pierde.
      return emptySummary(platformId);
    }

    return summary;
  }

  /**
   * Procesa un array de posts planos del DOM al pipeline (SPEC-016 T4).
   *
   * Recorre los posts planos, los normaliza con `adapter.normalizeDom`, y los
   * encola en el dispatcher. Nunca lanza (Art. V).
   *
   * @param {string} platformId
   * @param {Array<object>} domPosts — Posts planos del DOM (formato del scanner).
   * @param {object} ctx — { via, page_url, config }.
   * @returns {{platform: string, posts: number, enqueued: number, skipped: number}}
   */
  function processDom(platformId, domPosts, ctx) {
    if (!platformId || !domPosts || !Array.isArray(domPosts)) return { platform: platformId, posts: 0, enqueued: 0, skipped: 0 };
    if (typeof SC === "undefined" || !SC || !SC.pipeline || !SC.pipeline.anySinkEnabled()) return { platform: platformId, posts: domPosts.length, enqueued: 0, skipped: domPosts.length };
    var adapter = SC.registry && SC.registry.get ? SC.registry.get(platformId) : null;
    if (!adapter || typeof adapter.normalizeDom !== "function") return { platform: platformId, posts: domPosts.length, enqueued: 0, skipped: domPosts.length };
    var dispatcher = PostDispatcher || (SC && SC.pipeline && SC.pipeline.getDispatcher && SC.pipeline.getDispatcher());
    var summary = { platform: platformId, posts: domPosts.length, enqueued: 0, skipped: 0 };
    try {
      for (var i = 0; i < domPosts.length; i++) {
        try {
          var canonical = adapter.normalizeDom(domPosts[i], ctx);
          if (!canonical) { summary.skipped++; continue; }
          if (!dispatcher) { summary.skipped++; continue; }
          var postUrl = canonical.url || null;
          dispatcher.enqueue(domPosts[i], postUrl, canonical, hintsFor(domPosts[i], postUrl));
          summary.enqueued++;
        } catch (_) {
          summary.skipped++;
        }
      }
    } catch (_) {
      /* Art. V: nunca lanza */
    }
    return summary;
  }

  SC.pipeline = SC.pipeline || {};
  SC.pipeline.process = process;
  SC.pipeline.hintsFor = hintsFor;
  SC.pipeline.anySinkEnabled = anySinkEnabled;
  SC.pipeline.processDom = processDom;
})();
