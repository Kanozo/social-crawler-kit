# SPEC-010 — Adaptador Bluesky

> - **Estado:** aprobada
> - **Depende de:** SPEC-003 (contrato adaptador), SPEC-004 (sinks), SPEC-008 (API ingesta)
> - **ADR relacionados:** ADR-001, ADR-002, ADR-004
> - **Agentes:** architect · implementer · platform-recon · qa-tester

## 1. Contexto y problema

Social Crawler tiene cimientos multi-plataforma (SPEC-003), sinks intercambiables (SPEC-004/005/008) y esquema canónico `post@2` (ADR-002), pero **ningún adaptador de red nueva** implementado. Bluesky es la primera red fuera de Meta: usa AT Protocol con API pública (XRPC) y un DOM construido en React que difiere de Facebook/Instagram en selectores y en el uso de `innerText` vs `textContent`.

## 2. Objetivos

- Implementar el adaptador `bluesky` siguiendo el contrato de SPEC-003 §4.1.
- Capturar posts públicos de Bluesky por **red** (`getFeed`, `getPostThread`) y por **DOM** (content-script).
- Normalizar posts a `post@2` válido contra `schemas/post.v2.schema.json`.
- Soportar los tipos de embed: imágenes, video nativo, enlace externo, quote (`record`), y carousel.
- Extraer hashtags y menciones del `record.text` usando regex.

## 3. Fuera de alcance

- Autenticación del usuario (JWT, cookies, refresh tokens).
- Búsqueda de usuarios/posts (`searchPosts` — 501 no implementada en API pública).
- Chats privados (`chat.bsky.*`).
- Notificaciones (`notification.*`).
- Graphs (siguiendo/seguidores/bloqueos).
- Perfiles de usuario (`getProfile`) — solo como metadata del autor.
- Reply threads anidados (replies se capturan por DOM, no por `getPostThread?depth>0`).
- Contenido bloqueado por labels/NSFW (no se probó).

## 4. Diseño

### 4.1. Identidad de plataforma

| Campo | Valor |
|---|---|
| `id` | `bluesky` |
| `label` | `Bluesky` |
| `hosts` | `["bsky.app"]` |
| `filePrefix` | `bluesky` (nombre de fichero para Telegram sink) |
| `linkOnly` | `null` (los posts Bluesky siempre van como JSON) |

### 4.2. Endpoints de red (GET, verificados)

| Operación | URL base | Descripción | Verificado |
|---|---|---|---|
| `getFeed` | `GET /xrpc/app.bsky.feed.getFeed?feed=<uri>&limit=30` | Feed personalizado o sistema (What's Hot) | ✅ 200 |
| `getTimeline` | `GET /xrpc/app.bsky.feed.getTimeline?limit=30` | Timeline "Siguiendo" (requiere auth) | ✅ 401 sin auth |
| `getPostThread` | `GET /xrpc/app.bsky.feed.getPostThread?uri=<uri>&depth=0&parentHeight=0` | Post individual + replies | ✅ 200 |
| `getAuthorFeed` | `GET /xrpc/app.bsky.feed.getAuthorFeed?actor=<handle>&limit=20` | Posts de un usuario | ✅ 200 |
| `getProfile` | `GET /xrpc/app.bsky.actor.getProfile?actor=<handle>` | Perfil público (solo metadata del autor) | ✅ 200 |

**API base:** `https://public.api.bsky.app` (pública, no requiere auth). La PDS del usuario (`velvetfoot.us-east.host.bsky.network`) es variable y solo accesible con auth.

### 4.3. Patrones de URL (`network.urls`)

```js
[
  "https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed*",
  "https://public.api.bsky.app/xrpc/app.bsky.feed.getTimeline*",
  "https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread*",
  "https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed*",
  "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile*"
]
```

**Métodos:** `["GET"]` (todos los endpoints de Bluesky son GET).

### 4.4. Identificador canónico

| Campo post@2 | Fuente API | Transformación |
|---|---|---|
| `id` | rkey de `post.uri` | `at://did:plc:.../app.bsky.feed.post/<rkey>` → `<rkey>` |
| `key` | — | `bluesky:<rkey>` (cumple patrón `^[a-z][a-z0-9_-]*:.+$`) |
| `url` | `post.uri` + `author.handle` | `https://bsky.app/profile/<handle>/post/<rkey>` |

### 4.5. Mapeo a post@2 (normalize)

#### 4.5.1. Campos obligatorios

| Campo post@2 | Fuente | Notas |
|---|---|---|
| `schema` | literal | `"social-crawler/post@2"` |
| `platform` | literal | `"bluesky"` |
| `id` | `post.uri` (rkey) | Ej: `3n2kqudghn225` |
| `key` | `bluesky:` + rkey | — |
| `url` | `author.handle` + rkey | Permalink `bsky.app` |
| `kind` | `reason.reason` + `record.embed.$type` | Ver §4.5.3 |
| `author.id` | `post.author.did` | Ej: `did:plc:udnac33pmf2iwcblpeai5a5p` |
| `author.handle` | `post.author.handle` | Ej: `udnac33pmf2iwcblpeai5a5p.bsky.social` |
| `author.name` | `post.author.displayName` | — |
| `author.url` | — | `https://bsky.app/profile/<handle>` |
| `author.avatar` | `post.author.avatar` | CDN URL o `null` |
| `author.verified` | `post.author.verification.verifications.length > 0` | `true`/`false` |
| `text` | `post.record.text` | `null` si ausente |
| `lang` | `post.record.langs[0]` | `null` si `langs` vacío |
| `posted_at` | `post.record.createdAt` | ISO-8601 directo (ya UTC) |
| `captured_at` | `Date.now()` | UTC ISO-8601 en momento de captura |
| `metrics.likes` | `post.likeCount` | `null` si ausente |
| `metrics.replies` | `post.replyCount` | `null` si ausente |
| `metrics.reposts` | `post.repostCount` | `null` si ausente |
| `metrics.quotes` | `post.quoteCount` | `null` si ausente |
| `metrics.saves` | `post.bookmarkCount` | `null` si ausente |
| `metrics.shares` | `null` | Bluesky no expone shares |
| `metrics.views` | `null` | Bluesky no expone vistas |

#### 4.5.2. Embeds → `media[]`

| `record.embed.$type` | `media[].type` | `media[].url` | `media[].thumbnail_url` | `media[].width/height` | Observación |
|---|---|---|---|---|---|
| `app.bsky.embed.images` | `"image"` | CDN `img/feed_fullsize/plain/<did>/<cid>` | CDN `img/feed_thumbnail/plain/<did>/<cid>` | `aspectRatio` | Múltiples items en `embed.images[]` |
| `app.bsky.embed.video` | `"video"` | Playlist `video.bsky.app/watch/<did>/<cid>/playlist.m3u8` | `video.bsky.app/watch/<did>/<cid>/thumbnail.jpg` | `aspectRatio` | `duration_ms: null` |
| `app.bsky.embed.external` | `"link"` | `embed.external.uri` | `embed.external.thumb` | — | Título en `media[].title` |
| `app.bsky.embed.record` | `"quote"` | — | — | — | Ver §4.5.4 |
| `app.bsky.embed.recordWithMedia` | mixto | — | — | — | Combinar media del embed principal + quote |

#### 4.5.3. `kind` mapeo

| Condición | `kind` post@2 | Motivo |
|---|---|---|
| Post normal (`item.reason` ausente, `record.reply` ausente) | `"post"` | Post original |
| `item.reason.reason === "repost"` | `"post"` | El repost comparte el mismo post; se deduplica |
| `record.reply` presente | `"post"` | Bluesky no distingue reply en kind; se marca `reply_to` |
| `record.embed.$type === "app.bsky.embed.record"` | `"post"` | Quote es un post con embed; se marca `original` |

> **Nota:** Bluesky no tiene un tipo de post "repost" separado — es el mismo post con un campo `reason` diferente. Por eso `kind` es siempre `"post"`; el repost se identifica en `source` y en el dispatcher.

#### 4.5.4. `reply_to` y `original`

| Campo | Condición | Valor |
|---|---|---|
| `reply_to` | `post.record.reply` presente | `{ url: permalink del parent, key: "bluesky:<parent-rkey>" }` |
| `original` | `post.record.embed.$type === "app.bsky.embed.record"` | `{ url: quotedUri, platform: "bluesky", id: quoted-rkey }` |

> **Hipótesis** (Art. VIII): `post.record.reply.parent.uri` contiene la URI del post padre. Se extrae el rkey para `reply_to.key`. No se verificó con `getPostThread?depth>0` (devolvió reply vacío con depth=0).

#### 4.5.5. `hashtags`

- Extraídos de `record.text` con regex: `/#[a-zA-Z0-9_]+/g`
- Array de strings: `["#Cuba", "#BSky"]`

#### 4.5.6. `mentions`

- Extraídos de `record.text` con regex: `/@([a-zA-Z0-9][a-zA-Z0-9._-]*\.[a-z]{2,})/g`
- Cada mención se convierte en un objeto conforme a `$defs/mention` del schema post@2:

```json
{
  "id": null,
  "handle": "handle.bsky.social",
  "name": null,
  "url": "https://bsky.app/profile/handle.bsky.social"
}
```

> **Nota:** `id` (DID) y `name` (displayName) no están disponibles sin resolver el perfil del usuario. Se dejan como `null`. El `handle` se extrae del match.

#### 4.5.7. `source`

| Campo | Valor para red | Valor para DOM |
|---|---|---|
| `surface` | `"feed"` | `"feed"` o `"profile"` |
| `via` | `"network"` | `"dom"` |
| `operation` | `"getFeed"` / `"getPostThread"` | — |
| `page_url` | `"https://bsky.app/"` | URL actual del navegador |

> **Nota:** `surface: "feed"` — el enum de post@2 para context es `["group","board","community","page","hashtag","search","other"]`. `surface` es un string libre (no enum), así que `"feed"` es válido.

#### 4.5.8. `native`

- Para captura por red: `post` objeto completo (sin tokens ni cookies).
- Para captura por DOM: `null` (no hay estructura JSON disponible).

#### 4.5.9. `sponsored`

- Siempre `false` (Bluesky no tiene indicador de sponsored en la API).

### 4.6. Content-script (DOM fallback)

> **⚠️ Hipótesis** (Art. VIII): selectores no verificados en DOM real. Se validarán en Chromium vía MCP.

| Elemento | Selector | Campo post@2 |
|---|---|---|
| Feed item wrapper | `[data-testid^="feedItem-by-"]` | — |
| Post text | `[data-testid="postText"]` | `text` (usar `innerText`, no `textContent`) |
| Author name | `[data-testid="actorName"]` | `author.name` |
| Author handle | `[data-testid="actorName"]` (href) | `author.handle` |
| Post link | `<a>` con href `/post/<rkey>` | `url`, `id` |
| Like count | `[data-testid="likeCount"]` | `metrics.likes` |
| Reply count | `[data-testid="replyBtn"][aria-label]` | `metrics.replies` (extraer número del aria-label) |
| Repost count | `[data-testid="repostBtn"][aria-label]` | `metrics.reposts` |
| Image | `<img>` dentro del post | `media[].type: "image"` (URL del src) |

**Trampa detectada:** Bluesky renderiza texto en `innerText`, no en `textContent` (React).

### 4.7. Deduplicación

- `dedupKey(post, url)` = `"bluesky:<rkey>"`
- Dos posts con el mismo URI comparten el mismo rkey → misma key → deduplicados.

### 4.8. Validación

- `validate(native, url)` retorna `{ valid: true }` si:
  - `post.uri` existe y coincide con `at://<did>/app.bsky.feed.post/<rkey>`
  - `post.cid` existe (multihash `bafyrei...`)
  - `url` coincide con `https://bsky.app/profile/<handle>/post/<rkey>`
- Retorna `{ valid: false, reason: "..." }` si no cumple.

## 5. Requisitos

- **RF-1** `parse(raw, ctx)` y `extract(parsed, ctx)` devuelven un `Extracted` válido con `natives[]`.
- **RF-2** `normalize(native, ctx)` devuelve un `post@2` válido contra `post.v2.schema.json`.
- **RF-3** `dedupKey(post)` = `"bluesky:<rkey>"` — mismo rkey produce misma key.
- **RF-4** `validate(native, url)` verifica URI, CID y URL de permalink.
- **RF-5** La función `normalize` nunca lanza — devuelve `null` en caso de datos inconsistentes.
- **RF-6** `extract` nunca lanza — devuelve `natives: []` si no hay datos válidos.
- **RF-7** Las funciones `parse`, `extract`, `normalize`, `validate`, `dedupKey` son **puras** (sin `browser.*`, sin `fetch`).
- **RF-8** Las menciones se representan como objetos `{handle, url, id: null, name: null}` conforme a `$defs/mention` del schema.
- **RF-9** `posted_at` usa `record.createdAt` directamente (ya es ISO-8601 UTC en la API de Bluesky).
- **RF-10** `linkOnly` retorna `null` — los posts Bluesky siempre se envían como JSON.

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 `parse(raw)` y `extract(fragments)` devuelven `natives[]` con al menos `{id, permalink_url, text, createdAt, langs, embed}` por post. → *test unit Node con fixtures JSON de getFeed*
- [ ] CA-2 `normalize(native, ctx)` produce un objeto que pasa `validateSchema()` contra `post.v2.schema.json`. → *test unit Node con 5 ejemplos JSON mapeados manualmente*
- [ ] CA-3 Dos posts con el mismo URI devuelven la misma `key` = `"bluesky:<rkey>"`. → *test unit: misma URI, misma key; URIs distintas, key distinta*
- [ ] CA-4 Embeds mapeados: imágenes → `media[].type: "image"` con CDN URLs; video → `media[].type: "video"` con playlist; external → `media[].type: "link"` con uri/title; quote → `original` con quotedUri. → *test unit con fixture por tipo de embed*
- [ ] CA-5 `validate(native, url)` retorna `{valid: true}` para URIs bien formadas y `{valid: false}` para URIs inválidas. → *test unit con 5 URIs válidas + 3 inválidas*
- [ ] CA-6 `dedupKey(post)` = `"bluesky:<rkey>"`. → *test unit: 3 posts con 2 URIs duplicadas → 2 keys únicas*
- [ ] CA-7 Hashtags extraídos con regex de `record.text`. → *test unit: texto con 3 hashtags → array de 3 strings*
- [ ] CA-8 Menciones extraídas como objetos `{handle, url, id: null, name: null}`. → *test unit: texto con `@handle.bsky.social` → objeto mention válido*
- [ ] CA-9 Content-script extrae `text` de `[data-testid="postText"]` usando `innerText`. → *escáner DOM en Chromium via MCP con página bsky.app real*
- [ ] CA-10 `source.via` = `"network"` para captura por red, `"dom"` para captura por DOM. → *test unit con fixture + mock ctx*

## 7. Plan de tareas

### T1: Estructura base del adaptador
- Crear `src/lib/platforms/bluesky/index.js`
- Definir `hosts`, `network`, `dom` (null por ahora), `parse`, `extract`, `normalize`, `validate`, `dedupKey`, `filePrefix: "bluesky"`, `linkOnly: () => null`
- Registrar en `SC.registry`
- Tests unitarios con fixtures dummy
- **Tests:** 6-8 casos de forma del adaptador

### T2: Parse/extract de getFeed
- Parser de JSON/NDJSON de `getFeed` → `ParsedResponse`
- Extractor de `post` objects del array `feed` → `natives[]`
- Tests con 3-5 posts reales de la captura (imagen, texto, video, quote, carousel)
- **Tests:** 10-12 casos (posts válidos + malformed)

### T3: Normalize — mapeo a post@2
- Mapeo URI → id/key/url
- Mapeo record → text/lang/posted_at
- Mapeo author → author.post@2 (id=did, url=bsky.app/profile/<handle>)
- Mapeo embeds → media[] (4 tipos: image, video, link, quote)
- Mapeo metrics (likes, replies, reposts, quotes, saves)
- Mapeo `reply_to` y `original`
- Mapeo `source` (via, surface, operation)
- Mapeo `hashtags` y `mentions`
- Tests contra los 5 ejemplos JSON
- **Tests:** 15-20 casos

### T4: Deduplicación y validación
- `dedupKey(post)` = `"bluesky:<rkey>"`
- `validate(native, url)` = verifica URI pattern + CID + URL
- Tests de caracterización contra los 5 ejemplos
- **Tests:** 8-10 casos

### T5: Content-script (DOM fallback)
- Detección por hostname (`bsky.app`)
- Scanner de feed items (`[data-testid^="feedItem-by-"]`)
- Extracción de texto usando `innerText`
- Extracción de likes/replies/reposts de aria-labels y data-testid
- Tests en Chromium vía MCP (escáner DOM)
- **Tests:** 6-8 casos DOM + 2 tests MCP

### T6: Legacy payload
- `legacyPayload(native, post)` — formato simplificado para Telegram
- Para Bluesky: JSON con estructura plana (sin nested embeds complejos)
- Solo si se requiere compatibilidad con consumers existentes (no es prioritario)
- **Tests:** 3-5 casos

### T7: Integration tests + fixtures
- Generar fixtures reales de 5 tipos de post (imagen, video, quote, carousel, texto con hashtags/menciones)
- E2E en Firefox: extensión completa → adaptador Bluesky → pipeline → Telegram/JSON local
- Validación contra fixtures reales
- **Tests:** 3-5 casos E2E

## 8. Estrategia de pruebas

### 8.1. Unit (Node)
- `tests/unit/bluesky-parse.test.mjs` — parse/extract de getFeed
- `tests/unit/bluesky-normalize.test.mjs` — normalize a post@2 + validateSchema
- `tests/unit/bluesky-dedup.test.mjs` — dedupKey + validate
- `tests/unit/bluesky-text.test.mjs` — hashtags y menciones regex

### 8.2. Fixtures
- `tests/fixtures/bluesky/` — JSON reales de las capturas (saneados)
  - `feed-text.json` — post texto simple
  - `feed-image.json` — post con imagen
  - `feed-video.json` — post con video nativo
  - `feed-quote.json` — post con quote embed
  - `feed-carousel.json` — post con múltiples imágenes
  - `feed-hashtags-mentions.json` — post con hashtags y menciones
- Sanear con `scripts/sanitize-fixture.mjs` (redactar tokens/cookies)

### 8.3. Escáner DOM (Chromium MCP)
- Probar `dom.scan()` sobre página bsky.app real
- Verificar que text, likes, author se extraen correctamente
- Verificar `innerText` vs `textContent`

### 8.4. E2E (Firefox)
- Compilar extensión con adaptador Bluesky
- Navegar a bsky.app → feed → verificar posts capturados
- Validar contra Telegram sink y JSON local sink
- Verificar deduplicación (mismo post aparece una sola vez)

## 9. Riesgos y preguntas abiertas

| Riesgo | Impacto | Mitigación |
|---|---|---|
| API `searchPosts` no implementada (501) | No se puede buscar usuarios | Fallback a DOM + navegación manual |
| Timeline requiere auth (401) | No se puede capturar feed privado | Solo feed público por red; DOM para perfil del usuario |
| CORS bloquea fetch desde bsky.app | No se puede usar fetch en content-script | Usar `webRequest` interceptor (red) como principal |
| Texto en `innerText` no `textContent` | DOM no extrae texto correctamente | Usar `innerText` siempre (ya documentado) |
| `getPostThread?depth=0` devuelve reply vacío | No se captura thread completo con metadata del parent | `reply_to` se construye directamente de `record.reply.parent.uri` sin llamada extra |
| Reposts usan `reason` no `reply` | Diferente estructura que otros platforms | Se deduplican (mismo post); `kind` siempre `"post"` |
| Carousel no encontrado en muestra inicial | Posible que exista pero es raro | Implementado en CA-4; fixture con 5 posts confirmados |
| `mentions` sin DID resuelto | `id` y `name` siempre `null` | Aceptable — `handle` y `url` están disponibles |
| Selectores DOM no verificados | Scanner DOM puede fallar | Se validan en Chromium MCP (CA-9); se ajustan si es necesario |
| `posted_at` ya UTC en API Bluesky | No requiere conversión de Havana | Documentado en §4.5.1 — usar directo |

## 10. Registro

- 2026-11-18 — **Creada** (architect): basada en fichas de plataforma de Bluesky (79 posts de feed, 108 de búsqueda, 30 de perfil, 51 de hilo). Endpoints verificados: `getFeed` (200), `getPostThread` (200), `getAuthorFeed` (200), `getProfile` (200). Formas de embed verificadas: images, video, external, record, recordWithMedia. Carousel verificado en 5 posts. Hashtags y menciones verificados en texto. Repost structure identificada (`reason.reason === "repost"`). Videos nativos: estructura blob + playlist confirmada. `searchPosts` 501. Timeline 401 sin auth. `innerText` vs `textContent` verificado. CDN URLs patrón `<did>/<cid>` confirmado.
