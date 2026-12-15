# SPEC-016 — Captura DOM genérica (`SC_DOM`)

- **Estado:** hecha
- **Depende de:** SPEC-015 (gate de entrega no-Meta), SPEC-010, SPEC-011
- **ADR relacionados:** ADR-001, ADR-004, ADR-005
- **Agentes:** architect · implementer · parser-dev · qa-tester
- **Evidencia:** `src/content-script.js`, `src/manifest.json` (`content_scripts`), escáneres de X y Bluesky.

## 1. Contexto y problema

La vía DOM está muerta por tres motivos:
1. `content_scripts` del manifest carga **solo** `content-script.js`, así que en el content script `SC` es `undefined` y `detectPlatforms()` siempre devuelve `[]`: ningún `dom.scan` se ejecuta (afecta a X, Bluesky y al refuerzo DOM de FB/IG).
2. No hay handler `SC_DOM` en `background.js`: aunque se emitieran, los posts DOM no entran al pipeline.
3. El escáner de Bluesky emite `emit("SC_DOM", post)` (firma incompatible con `content-script.js`, que espera `emit(postsArray)`); X ya emite `emit(postsArray)`.

Además no existe un camino DOM → `post@2`.

## 2. Objetivos

- Cablear la captura DOM de X y Bluesky de punta a punta (content script → background → pipeline → sinks).
- Contrato único: escáner `emit(postsArray)`; el background normaliza con el adaptador.

## 3. Fuera de alcance

- DOM de Facebook/Instagram (sus adaptadores dependen de extractores pesados; hoy también está muerto por el punto 1). Se deja fuera y se documenta.
- Descarga de medios (Art. I).
- DOM de futuras redes (usarán el mismo contrato).

## 4. Diseño

### 4.1 Contrato de adaptador (ampliación)

Campo opcional `normalizeDom(domPost, ctx): post@2 | null` (puro, nunca lanza). `ctx = { via: "dom", surface, page_url, now }`. Ausente → la plataforma no tiene vía DOM.

### 4.2 Escáner (content script)

- `dom.scan(doc, emit)` llama a `emit(posts)` **una vez** con el array (X ya lo cumple; corregir Bluesky).
- Forma del post plano: `{ platform, via: "dom", id, url, text, author: { name, handle }, posted_at, metrics: { … }, media: [ { type, url } ], socialContext? }`.

### 4.3 Carga en el content script

`manifest.content_scripts[0].js` = `["lib/core/namespace.js", "lib/core/registry.js", "lib/platforms/bluesky/index.js", "lib/platforms/x/index.js", "content-script.js"]` (orden de ADR-001). `matches` se mantiene (fb, ig, bsky, x, twitter); en fb/ig no hay adaptador DOM registrado → no escanea.

### 4.4 Mensaje, handler y normalización

- `emit(adapter, posts, url)` → `runtime.sendMessage({ type: "SC_DOM", platform, url, posts })`.
- `background.js`:
  ```js
  if (message.type === "SC_DOM") {
    SC.pipeline.processDom(message.platform, message.posts, {
      via: "dom", page_url: message.url, config: activeConfig
    });
    sendResponse({ ok: true });
    return true;
  }
  ```
- `SC.pipeline.processDom(platformId, domPosts, ctx)` (nuevo, en `lib/core/pipeline.js`): guardas (`SC.pipeline.anySinkEnabled`); `adapter = SC.registry.get(platformId)`; si `!adapter.normalizeDom` → no hace nada; por cada post: `canonical = adapter.normalizeDom(post, ctx)`; si `null` → skip; `PostDispatcher.enqueue(post, canonical.url || post.url, canonical, SC.pipeline.hintsFor(post, canonical.url || post.url))`. Devuelve `{ platform, posts, enqueued, skipped }`. Nunca lanza (Art. V).

### 4.5 `normalizeDom` por plataforma

- **X:** mapea el stub de §4.2 a `post@2`: `id` numérico, `key: "x:<id>"`, `url`, `author`, `text`, `posted_at`, `metrics`, `media`, `kind: "post"`, `source.via = "dom"`.
- **Bluesky:** `id`/`rkey` desde la URL, `key: "bluesky:<rkey>"`, `author { handle, name, url }`, `text`, `metrics`, `images → media[{type:"image"}]`, `source.via = "dom"`.

## 5. Requisitos

- **RF-1** El content script carga core + adaptadores DOM antes de ejecutar.
- **RF-2** Contrato `emit(postsArray)` único; Bluesky corregido.
- **RF-3** Handler `SC_DOM` normaliza y encola por adaptador vía `SC.pipeline.processDom`.
- **RF-4** `normalizeDom` es puro y nunca lanza.
- **RF-5** Sin `normalizeDom` → el post se ignora (no rompe).
- **RNF-1** Todo error se traga (Art. V).
- **RNF-2** Sin dependencias nuevas.

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 `normalizeDom` de X produce `post@2` válido (schema) desde un stub DOM. → *test*
- [ ] CA-2 `normalizeDom` de Bluesky idem. → *test*
- [ ] CA-3 Handler `SC_DOM`: mensaje con stub → `SC.sinks.dispatch` recibe `post@2` (stub de sinks). → *test background + pipeline*
- [ ] CA-4 El escáner de Bluesky emite un array (`emit(posts)`), no `("SC_DOM", post)`. → *test jsdom*
- [ ] CA-5 `manifest.content_scripts` incluye core + bsky + x y `web-ext lint` sigue en 0 errores. → *comando*
- [ ] CA-6 Sin `normalizeDom`, el handler no emite y no lanza. → *test*

## 7. Plan de tareas

1. [ ] `normalizeDom` de X + tests.
2. [ ] `normalizeDom` de Bluesky + tests.
3. [ ] Corregir la firma `emit` del escáner de Bluesky + test jsdom.
4. [ ] `SC.pipeline.processDom` + handler `SC_DOM` en background + test (stub de sinks).
5. [ ] `manifest.content_scripts` con core + adaptadores; lint 0.
6. [ ] Integración X DOM de punta a punta con sinks stub.

## 8. Estrategia de pruebas

- Unit `normalizeDom` (X, Bluesky) con stubs de DOM.
- Handler `SC_DOM` con `SC.registry` + adaptador real + `SC.sinks` stub (assert de dispatch).
- jsdom para el escáner de Bluesky (emit array).
- Regresión: suite actual verde; `web-ext lint` 0.

## 9. Riesgos y preguntas abiertas

- Cargar adaptadores en el content script los ejecuta en cada página (registro inocuo). Mitigación: solo bsky + x (ligeros); FB/IG fuera.
- El DOM de FB/IG sigue muerto (documentado). ¿Se aborda en otra spec?
- Dedup DOM: el dispatcher deduplica por URL canónica, no por `key`; aceptable (permalinks únicos).
- Depende de SPEC-015: sin el gate, el DOM tampoco se entrega.

## 10. Registro

- 2026-11-23 — Creada por el architect tras cerrar SPEC-011 y detectar los huecos del camino DOM.
