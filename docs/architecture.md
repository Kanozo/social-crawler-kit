# Arquitectura

## 1. As-is (v2.16, Meta Crawler)

```
 facebook.com / instagram.com
        │  respuestas GraphQL (POST)                  HTML renderizado
        ▼                                                   ▼
 background.js ── webRequest.onBeforeRequest        content-script.js
   filterResponseData (lee y reenvía)                 recorre <script type="application/json">
        │                                              busca Story (FB) / media (IG)
        ▼                                                   │ runtime.sendMessage
 processGraphQLResponse  ◄──────── HTML_STORIES / IG_MEDIA ─┘
   ├─ ReelsParser (visor de Reels, stream incremental)
   ├─ PostExtractor (FB, 3.2k líneas)  /  IgPostExtractor (IG)
   └─ PostExtractor.extractCommentsFromFragments → PostDispatcher.bufferComments
        ▼
 PostDispatcher.enqueue ── dedup (clave canónica) ── settle (2.5 s) ── cola
        ▼   validatePost (FB y IG con reglas distintas) + enrichCaptions + merge comentarios
 TelegramClient.sendPost  → sendDocument "<fb|ig>-<id>.json"  (o sendMessage con la URL si el JSON es inservible)
        ▼
 StatsManager (storage.local: fb_stats)   popup.js (stats, config Telegram)
```
Scripts globales cargados por orden en `manifest.json` (`const GraphQLParser`, `const PostExtractor`, …).
Claves de storage: `fb_config`, `fb_stats`, `fb_operations`, `fb_surfaces`, `fb_diag`, `fb_seen_urls`, `fb_config_draft`.

Puntos donde el diseño actual **no escala a más redes** (ver `audit-baseline.md`):
`handleRequest` descarta todo lo que no sea POST; el filtro de URLs, `ALLOWED_HOSTS`, `validatePost`, `_dedupKey`
y la política "enviar solo la URL del reel" viven en core/dispatcher/telegram pero son lógica de Meta;
el esquema FB e IG difiere; la única salida es Telegram.

## 2. To-be (Social Crawler)

```
 ┌──────────── páginas de las redes ────────────┐
 │  red (GET/POST, JSON/NDJSON)    DOM / SSR    │
 └──────┬───────────────────────────────┬───────┘
        ▼                               ▼
 interceptor (delgado, Firefox)    content-script (genérico)
  1 listener por plataforma          carga scanner de la plataforma
  lee + reenvía SIEMPRE              emite mensajes SC_DOM
        └───────────────┬───────────────┘
                        ▼
              SC.registry  ──►  adaptador[platform]
                                 parse(raw)  → fragmentos
                                 extract()   → nativos      (puro, testeable en Node)
                                 normalize() → post@2       (puro)
                                 legacyPayload() (solo FB/IG)
                        ▼
              SC.pipeline: validate → dedup(platform:id) → settle → enrich
                        ▼
              SC.sinks.dispatch  (reintentos y estado POR sink)
               ├─ telegram   (legacy|canonical)
               ├─ local-json (IndexedDB → archivos: per-post | per-platform | single)
               └─ api        (HTTP → API de ingesta → SQLite | MySQL | PostgreSQL | MongoDB)
                        ▼
              SC.stats (global, por plataforma, por sink)  ←  popup
```

### Contrato de adaptador (resumen; detalle en SPEC-003)
```js
SC.registry.register({
  id: "bluesky", label: "Bluesky",
  hosts: ["bsky.app", ...],                   // permalinks válidos
  network: { urls: [...], methods: ["GET"], operation(details) {...}, ignored: [...] },
  dom: null | { matches: [...], scan(doc, emit) },
  parse(raw, ctx),  extract(fragments, ctx),  normalize(native, ctx),
  validate(post),   dedupKey(post),           legacyPayload?(native, post)
});
```
Reglas: funciones **puras** (sin `browser.*`, sin `fetch`), `extract` y `normalize` **nunca lanzan**
(devuelven `[]`/`null`), y todo se prueba con fixtures en Node.

### Estructura de módulos (objetivo)
```
src/lib/core/      namespace.js config.js stats.js registry.js pipeline.js dedup.js schema.js
src/lib/sinks/     sink-telegram.js sink-local-json.js sinks.js
src/lib/platforms/ facebook/ instagram/ x/ bluesky/ threads/ pinterest/
```
Los archivos actuales se **reubican** (no se reescriben) en SPEC-003: `post-extractor.js` y `reels-parser.js` →
`platforms/facebook/`, `ig-post-extractor.js` → `platforms/instagram/`.

### Flujo de entrega con dos sinks
Un post válido produce un registro; cada sink lo acepta de forma independiente. El estado
`{telegram: ok|fail, local: ok|fail}` se guarda con el registro para reintentar solo el que falló.
`delivery.telegram.enabled` y `delivery.local.enabled` se pueden combinar libremente.

### API de ingesta (ADR-006, SPEC-008)
```
extensión ──HTTPS/HTTP-local + Bearer──► api/ (Node, Fastify) ──► sqlite | postgres | mysql | mongodb
  guarda baseUrl + API key                valida post@2, upsert idempotente, credenciales de BD solo aquí
```
IndexedDB sigue siendo la cola y fuente de verdad: si la API no está disponible, los posts esperan y se reintenta.

### Pruebas (ver ADR-005)
| Capa | Qué | Dónde corre |
|---|---|---|
| Unit/fixtures | parse/extract/normalize, dedup, sinks (con dobles) | Node (`node --test`, `vm`) |
| Escáner DOM | `content-script` + scanners sobre página real | Chromium vía MCP (stub de `runtime`) |
| E2E | extensión completa | Firefox con `web-ext run` (manual/semiautomático) |
