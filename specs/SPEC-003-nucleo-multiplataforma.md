# SPEC-003 — Núcleo multi-plataforma y esquema canónico

- **Estado:** en curso (T1–T7 hechas; T8 movida a SPEC-004; CA-1/CA-3/CA-5 pendientes de fixtures reales de SPEC-002)
- **Depende de:** SPEC-002, SPEC-007
- **ADR relacionados:** ADR-001, ADR-002, ADR-004
- **Agentes:** architect · implementer

## 1. Contexto y problema

Hoy el core conoce a Facebook e Instagram de forma hardcodeada: `ALLOWED_HOSTS`, `validatePost`, `_dedupKey`, la política "enviar solo la URL del reel" y el interceptador de red viven en `background.js` / `post-dispatcher.js` / `telegram-client.js` con lógica de Meta. Eso no escala a más redes (X, Bluesky, Threads, Pinterest…). Además, X/Bluesky/Pinterest usan GET y el interceptador actual ignora todo lo que no sea POST (B-03).

## 2. Objetivos

- Un núcleo (`lib/core`) que **no conozca plataformas**; las plataformas se registran mediante el contrato de adaptador.
- Un contrato de adaptador claro (`parse → extract → normalize → validate → dedup`) con funciones puras, testeables en Node sin navegador.
- Esquema canónico `social-crawler/post@2` (`schemas/post.v2.schema.json`).
- Migrar FB e IG a ese contrato **sin alterar su payload legacy** (contrato congelado con *reaper*, ADR-002).
- Soportar adaptadores GET (arregla B-03).

## 3. Fuera de alcance

- Reescribir los extractores de FB/IG: se **mueven** a `lib/platforms/<id>/` sin cambiar su contenido (salvo un `index.js` adaptador).
- Crear adaptadores reales de redes nuevas (esa es SPEC-010+).
- Implementar sinks (Telegram refactor, JSON local, API) — eso es SPEC-004/005.
- El content script genérico con scanner por plataforma (plan paso 6, delegado al implementer según prioridad).

## 4. Diseño

### 4.1 Registro y contrato

```js
SC.registry.register(adapter)   // valida forma del adaptador; ids únicos
SC.registry.get(id) / list() / enabled(config)

adapter = {
  id, label,
  hosts: string[],                       // permalinks válidos (sustituye ALLOWED_HOSTS)
  network: null | {                     // null en adaptadores solo-DOM (mensajería)
    urls: string[],                      // match patterns para webRequest
    methods: ["GET"|"POST"...],
    operation(details): string,          // nombre legible de la operación (path, query o cuerpo)
    ignored: string[]                    // operaciones a ignorar (puede ampliarse por config)
  },
  dom: null | { matches: string[], scan(doc, emit) },
  parse(raw, ctx): ParsedResponse,        // JSON, NDJSON, streams…
  extract(parsed, ctx): Extracted,        // nunca lanza
  normalize(native, ctx): post@2 | null,  // nunca lanza
  validate(post, url): {valid, reason},
  dedupKey(post, url): string,            // "<platform>:<id>" salvo excepciones (FB reels)
  legacyPayload?(native, post): object,   // solo FB/IG
  filePrefix?: string,                    // "fb", "ig", …; por defecto adapter.id (SPEC-004)
  linkOnly?(native, post, url): string | null  // URL si va como enlace; null → JSON (SPEC-004)
}

ParsedResponse = { kind: "graphql"|"reels"|"ndjson"|"json"|"html", fragments: object[], raw: string }
Extracted      = { natives: object[], comments: Array<{ postId, postUrl, comments }> }
```

`ctx = { operation, url, surface, now }`.

**Afinado en la implementación (2026-11-09):** `parse` devuelve `ParsedResponse` (y no un array
pelado) porque Facebook tiene dos formatos en la misma URL —Relay JSON y el stream incremental del
visor de Reels— que se parsean distinto y `extract` necesita saber cuál llegó. `extract` devuelve
`Extracted` porque los comentarios paginados viajan en operaciones aparte y deben entrar al *buffer*
del dispatcher antes de fusionarse con su post; devolverlos por un canal explícito evita que
`extract` tenga que llamar a nada (sigue siendo pura).

**Única excepción a la pureza (documentada):** `parse` del adaptador de Facebook mantiene una
ventana acotada (4 cuerpos) de respuestas del visor de Reels, porque Facebook reparte un mismo reel
en varios cuerpos consecutivos (mitad de video en uno, de contenido en otro) y solo se puede
reconstruir mirándolos juntos — es lo que hace la v2.16 con `reelsRawBuffer`. La ventana vive dentro
del adaptador, nunca en el core.

### 4.2 Interceptor

Un listener por plataforma **habilitada**, con `filter = {urls: adapter.network.urls}` y `adapter.network.methods`. Lectura con decoder en streaming (SPEC-007 T1) y `filter.write` siempre. Cambiar `platforms.<id>.enabled` re-registra los listeners. Un único `processBody(platformId, raw, details)` → `parse → extract → normalize → pipeline`.

### 4.3 Pipeline

`validate → dedup → settle → (enrich) → sinks`. El dedup usa `adapter.dedupKey`; el *settle* y el buffer de comentarios pasan a ser opciones del adaptador (solo FB las usa).

### 4.4 Esquema canónico

`schemas/post.v2.schema.json` (incluido en el kit). `SC.schema.validate(post)` en tests (no en producción).

### 4.5 Migración de FB e IG

- `lib/platforms/facebook/{post-extractor,reels-parser,graphql-parser,url-classifier}.js` y `lib/platforms/instagram/ig-post-extractor.js`: **mover, no reescribir**; un `index.js` adapta al contrato.
- `normalize(native)` produce `post@2`; `legacyPayload(native, post)` devuelve el payload original **idéntico** (golden files de SPEC-002).
- `validate`, `dedupKey`, `ALLOWED_HOSTS`, reglas "solo URL" salen de dispatcher/telegram a estos adaptadores.

## 5. Requisitos

- **RF-1** Registrar un adaptador de prueba (ficticio) y que capture un post sin tocar el core (test).
- **RF-2** Adaptadores GET funcionan (arregla B-03).
- **RF-3** Un adaptador que lanza no afecta a los demás ni a la página.
- **RNF-1** Desactivar una plataforma elimina su listener y su content script no emite.

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 Golden files del legacy FB/IG **idénticos** antes/después de la migración. → *diff de golden files en tests* — **pendiente**: necesita las capturas de SPEC-002.
- [x] CA-2 Test del adaptador ficticio (GET + NDJSON) en verde. → *tests/unit/pipeline.test.mjs + tests/unit/background-interceptor.test.mjs*
- [ ] CA-3 `post@2` valida con el schema para todos los fixtures FB/IG. → *requiere fixtures reales de SPEC-002* — **pendiente**; hoy solo hay formas sintéticas.
- [x] CA-4 El core (`lib/core`, `lib/sinks`) no contiene cadenas `facebook`/`instagram`/`fb-`/`ig-`. → *test en tests/unit/pipeline.test.mjs*
- [ ] CA-5 Prueba manual en Firefox: FB e IG capturan como en v2.16. → *npm run start:firefox* — **pendiente** (la hace el propietario).

## 7. Plan de tareas (pequeñas, ordenadas, cada una deja los tests en verde)

1. [x] `namespace.js`, `registry.js` + tests.
2. [x] Reubicar archivos de FB/IG (sin cambios de contenido) y ajustar `manifest.json`.
3. [x] Adaptador FB, parte 1: registro (`hosts`, `network.operation`), `parse` (Relay + Reels), `extract` (posts + comentarios).
4. [x] Adaptador FB, parte 2: `normalize` a `post@2`, `validate`, `dedupKey`, `legacyPayload`.
5. [x] Adaptador IG sobre el mismo contrato.
6. [x] Pipeline y nuevo `background.js` (interceptor por plataforma, GET incluido).
7. [x] Content script genérico que carga el scanner por plataforma. Implementado: content-script.js como mecanismo genérico de carga de scanners desde SC.registry; adaptadores de FB e IG con `dom.scan` propios; handlers del background reciben stories/media en formato crudo sin cambios.
8. [ ] Quitar de dispatcher/telegram la lógica de Meta (o dejarla delegando) — **se hace en SPEC-004** (el dispatcher se reescribe allí junto con los sinks). El contrato de entrega (`filePrefix`, `linkOnly`) está definido en SPEC-004 §4.5.

## 8. Estrategia de pruebas

- Unit/fixtures en Node (`node --test`) contra `tests/fixtures/<plataforma>/`.
- Golden files del legacy FB/IG capturados en SPEC-002.
- E2E manual en Firefox con `npm run start:firefox` (CA-5).

## 9. Riesgos y preguntas abiertas

- Regresión silenciosa del legacy → golden files obligatorios antes de mover (CA-1).
- Orden de carga de scripts → test que carga el manifest completo en `vm`.
- **Nota de arquitectura:** SPEC-002 (dependencia) está en curso, pendiente de fixtures reales. CA-3 requiere esas fixtures; hasta entonces se avanza con el adaptador ficticio (CA-2) y la estructura sin romper el legado existente.
- **`posted_at` en UTC (cerrado, 2026-11-17):** Se asume `America/Havana` y se convierte a UTC ISO-8601 en el adaptador (`normalize`). Los extractors entregan la hora local sin offset; el adaptador usa `new Date(horaLocal).toISOString()` para producir el valor UTC canónico. Se implementa en el adaptador de cada plataforma (FB y luego IG).

## 10. Registro

- 2026-11-09 — creada como borrador por `architect`.
- 2026-11-09 — revisada y aprobada por `architect` (formato alineado a `specs/_templates/spec.md`; nota de dependencia SPEC-002 añadida).
- 2026-11-09 — `architect`: contrato afinado (`parse` → `ParsedResponse`, `extract` → `Extracted`) y excepción documentada de la ventana de 4 cuerpos del visor de Reels. Plan de 7 → 8 tareas (partida del adaptador FB en T3/T4). Añadida la decisión abierta sobre `posted_at` en UTC.
- 2026-11-09 — `implementer`: T1 (`d72c137`), T2 (`62047ee`), T3 (`26d0d87`), T4 (`44d6563`). `npm test`: 120 pasan / 0 fallan. Lint: 0 errores.
- 2026-11-11 — `implementer`: T5 adaptador IG (`8223af5`), T6a pipeline + CA-2 (`53c7741`), T6b interceptor por plataforma + GET (`db44682`), T6c contadores de diagnóstico (`0c5daf8`). `npm test`: 183 pasan / 0 fallan. Lint: 0 errores. **T7 aplazada** (necesita fixtures). **T8 movida a SPEC-004**.
- 2026-11-11 — Cambios de comportamiento vs v2.16, todos verificados con test: un listener por plataforma en vez de uno con las 6 URLs; GET soportado si el adaptador lo declara (FB/IG siguen en POST); desactivar una plataforma re-registra listeners en caliente; los errores de parseo ya no van a `console.error`.
- 2026-11-11 — `architect`: `npm test` pasa a `node --test tests/` y `engines` a `>=20` (`c7d64e0`): el glob entrecomillado no funcionaba en Node 20. `.bin/web-ext` está corrupto en este entorno; el lint se ejecuta con `node node_modules/web-ext/bin/web-ext.js lint -s src`.
- 2026-11-17 — `implementer`: T7 (`5573fe4`). Content script genérico que carga scanners desde SC.registry. FB: `dom.scan` con `collectStories` + `collectEntityIndex`. IG: `dom.scan` con `collectMediaNodes` + `unwrapMedia`. Emit pasa stories/media tal cual (formato crudo esperado por handlers). Tests: 14 casos. `npm test`: 340/0. Lint: 0 errores.
