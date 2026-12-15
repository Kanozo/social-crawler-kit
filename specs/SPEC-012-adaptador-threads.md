# SPEC-012 — Adaptador Threads (Meta)

- **Estado:** hecha (T1-T6). **Revalidada 2026-11-30 con cuerpos reales**: adaptador corregido contra 106 posts en 11 respuestas; 8 fixtures reales saneadas y verificadas en `tests/fixtures/threads/`; `npm test` 785/785. DOM sigue siendo hipótesis (Art. VIII).
- **Depende de:** SPEC-003 (contrato adaptador), SPEC-004 (sinks), SPEC-010 (patrón Bluesky)
- **ADR relacionados:** ADR-001, ADR-002, ADR-004
- **Agentes:** architect · implementer · qa-tester
- **Evidencia:** `docs/platforms/threads.md` (✅ verificado con bodies reales 2026-11-30; capturas crudas en `.scratch/raw/threads-real/`, Art. VIII). Recon metadata previo: 2026-11-27.

## 1. Contexto y problema

Threads es la red de texto corto de Meta. Usa GraphQL (como Instagram/Facebook), no AT Protocol. La estructura de datos es similar a IG: colecciones de `thread_items[].post` con campos `pk`, `code`, `caption.text`, `user{pk,username}`, `taken_at`, métricas en `text_post_app_info`.

## 2. Objetivos

- Adaptador `threads` que capture posts públicos por **red** (GraphQL).
- Fallback por **DOM** para cuando la red no exponga el cuerpo.
- Normalizar a `post@2` válido: texto, autor, métricas, media, hashtags, menciones, reply/repost/quote.

## 3. Fuera de alcance

- Autenticación (captura pasiva de páginas públicas).
- Stories, DMs, notifications, graphs.
- Fediverso (Mastodon/ActivityPub): se captura como post normal si aparece.

## 4. Diseño

### 4.1 Identidad de plataforma

| Campo | Valor |
|---|---|
| `id` | `threads` |
| `label` | `Threads` |
| `hosts` | `["threads.net", "www.threads.net", "threads.com", "www.threads.com"]` |
| `filePrefix` | `th` |
| `linkOnly` | `null` |

### 4.2 Endpoints / operaciones observadas

> **Verificado en dos pasos**: metadata de red (2026-11-27, browse MCP, Chrome usuario) y
> **cuerpos reales** (2026-11-30: 11 respuestas / 106 posts en `.scratch/raw/threads-real/`, Art. VIII).
> En las requests de posts del 30-11 **no aparece `doc_id`**: la operación viaja en
> `fb_api_req_friendly_name` dentro de `request_post_data`. Los `doc_id` de la tabla son del
> recon del 27-11 y se conservan como registro histórico, no como forma canónica.

| Operación observada (friendly name) | URL | Método | `doc_id` | Variables observadas (metadata) | Estado |
|---|---|---|---|---|---|
| `BarcelonaFeedPaginationDirectQuery` | `POST https://www.threads.com/graphql/query` | POST | `30551183294481544` | `after,before,data{feed_state,feed_view_info,pagination_source,reason,session_id},first=10,last=null,variant="for_you"`, flags Relay `__relay_internal__pv__Barcelona*` | **Metadata observada**; body respuesta omitido. Request incluía `feed_state.last_n_items.thread_items[].post{id,view_state_item_type}` (17 items, solo IDs/tipo vista) |
| `BarcelonaProfileThreadsTabRefetchableDirectQuery` | `POST https://www.threads.com/graphql/query` | POST | `28780502168316101` | `userID="68931226851", after,before=null,first=10,last=null,allow_page_info_for_lox_user=false,has_profile_inline_ghost_posts=true,...` | **Metadata observada**; body respuesta omitido |
| `BarcelonaPostPageDirectRepliesRefetchQuery` | `POST https://www.threads.com/graphql/query` | POST | `29263611296599658` | `postID="4039621961927563444", first=4, after(cursor), sortOrder="TOP", filterType=null, prioritizedReplyID=null,...` (3 requests) | **Metadata observada**; body respuesta omitido |
| `BarcelonaPostPageThreadViewSectionInlineExpansionQuery` | `POST https://www.threads.com/graphql/query` | POST | `28550563614617508` | `permalinkPostID="4039621961927563444", postID="4039680696931592887", after=null, expansionType="default",...` (2 requests) | **Metadata observada**; body respuesta omitido |
| `useBarcelonaBatchedDynamicPostCountsSubscriptionQuery` | `POST https://www.threads.com/graphql/query` | POST | `39332564219721461` | `post_ids` | **Metadata observada**; contadores, fuera de alcance de contenido |
| `BarcelonaNotificationBadgeContextQueryDirectQuery` | `POST https://www.threads.com/graphql/query` | POST | — | — | **Metadata observada**; notificaciones, fuera de alcance |

Endpoint alternativo observado: `POST https://www.threads.com/api/graphql`. Responses GraphQL relevantes: `text/javascript; charset=utf-8`.

#### 4.2.1 Rutas verificadas en bodies reales (2026-11-30)

| Friendly name | Endpoint | Ruta hasta el post |
|---|---|---|
| `BarcelonaFeedPaginationDirectQuery` | `/api/graphql` | `data.feedData.edges[].node.text_post_app_thread.thread_items[].post` |
| `BarcelonaProfileThreadsTabRefetchableDirectQuery` | `/graphql/query` | `data.mediaData.edges[].node.thread_items[].post` |
| `BarcelonaSearchResultsRefetchableQuery` | `/graphql/query` | `data.searchResults.edges[].node.thread.thread_items[].post` |
| `BarcelonaPostPageDirectRepliesRefetchQuery` | `/api/graphql` | `data.media.text_post_app_info.direct_replies.edges[].node.posts.edges[].node` |

Cada item de `thread_items[]` es `{post, parent_post_unavailable_reason, __typename}`.
Además, 151/352 bodies llevan el prefijo `for (;;);`, que `parse` elimina antes de JSON.parse.
El extractor recorre estas rutas con un DFS acotado (profundidad ≤ 18, ≤ 50 000 nodos),
dedup por `pk`/`id`/`code`, omite subárboles de share/carrusel/tokens y nunca lanza (Art. V).
Se conserva la compatibilidad con las formas sintéticas antiguas (`viewer.thread_items`,
`user.thread_items`, `thread_items[]`, `edges[].node`).

### 4.3 Identificador canónico

| Campo post@2 | Fuente | Transformación |
|---|---|---|
| `id` | `pk` del post | string |
| `key` | — | `th:<pk>` |
| `url` | `permalink` (observado) | fallback: `https://www.threads.com/@<username>/post/<code>` |

### 4.4 Mapeo a post@2 (decidido con evidencia real)

| Campo post@2 | Fuente observada | Notas |
|---|---|---|
| `id` / `key` | `pk` | `th:<pk>` |
| `url` | `permalink` | fallback `@<username>/post/<code>` |
| `author.id` / `handle` / `name` | `user.pk` / `user.username` / `user.full_name` | |
| `author.url` / `avatar` / `verified` | `@<username>` / `user.profile_pic_url` / `user.is_verified` | `author.url` es el perfil, **no** el avatar (corrección 2026-11-30) |
| `text` | `caption.text` | `text_post_app_info.content` ausente en 0/106 → nunca se usa |
| `kind` | `post`, `repost`, `quote`, `reply` | repost gana si hay repost y quote a la vez |
| `posted_at` | `taken_at` (epoch segundos) | UTC ISO-8601; heurística `> 1e12 ⇒ ms` sigue siendo hipótesis |
| `lang` | `detected_language` | |
| `metrics.likes` / `replies` / `reposts` / `quotes` | `like_count` / `tpa.direct_reply_count` / `tpa.repost_count` / `tpa.quote_count` | |
| `metrics.shares` | `tpa.reshare_count` | `view_count`/`play_count` ausentes |
| `media[]` | `carousel_media[]`, `video_versions[]`, `image_versions2.candidates[]` | carrusel completo, o vídeo con thumbnail, o imagen; sin duplicar imagen+vídeo |
| `media[].alt` / `duration_ms` | `accessibility_caption` / — | `duration_ms` es `null` (campo ausente) |
| `reply_to` | `tpa.is_reply` + `tpa.reply_to_post_id` | clave `th:<id>`; compat con campos de primer nivel |
| `original` | `tpa.share_info.reposted_post` / `quoted_post` | objeto post directo en real; también `{post:{...}}` por compat |
| `native` | post original | saneado: se eliminan `logging_info_token`, `organic_tracking_token` y `video_dash_manifest` (también en carrusel) |

### 4.5 Hashtags y menciones

- Hashtags: regex `/#[a-zA-Z0-9_]+/g` en `caption.text` → **array de strings** (dedup case-insensitive).
- Menciones: `tpa.text_fragments.fragments[]` (`mention_fragment.mentioned_user` con
  `username` e `id` en la muestra); fallback regex `/@([a-zA-Z0-9_.]+)/` en `caption.text`.
- Formato objeto `$defs/mention`: `{ handle, name: null, id, url }` (dedup por handle).

### 4.6 DOM (`dom.scan`)

> **Hipótesis (Art. VIII)**: no inspeccionado en el recon de cuerpos del 30-11.
- Selectores: `[data-testid="postText"]`, `[data-testid="username"]`
- Patrón similar a Bluesky: recorre items del feed, extrae texto, autor, URL, métricas.
- Formas de entrada: array de posts en JSON embebido en `<script type="application/json">`.

## 5. Requisitos

- **RF-1** `extract` busca posts en `thread_items[]` y estructuras Relay.
- **RF-2** `normalize` nunca lanza, devuelve `[]`/`null` en errores.
- **RF-3** `dedupKey(post)` = `"th:<pk>"`.
- **RF-4** `validate(native, url)` verifica `pk` y URL con hosts permitidos.
- **RF-5** Soporta imágenes, videos, carousels.
- **RF-6** `mentions` como objetos `$defs/mention`.
- **RF-7** `posted_at` parsea epoch segundos → UTC ISO-8601.
- **RF-8** `original` poblado para citas y retuits.
- **RF-9** `kind` mapeado: `repost` para retuits, `quote` para citas, `post` para normal.

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 Parse/extract devuelve `natives[]` con `pk`. → *test unit con fixture sintética*
- [ ] CA-2 Normalize produce `post@2` válido (schema). → *test unit*
- [ ] CA-3 Dedup key = `"th:<pk>"`. → *test unit*
- [ ] CA-4 Media mapeada: image/video. → *test unit*
- [ ] CA-5 Hashtags y menciones extraídos como objetos. → *test unit*
- [ ] CA-6 `posted_at` epoch → UTC ISO-8601. → *test unit*
- [ ] CA-7 `original` poblado para citas/retuits. → *test unit*
- [ ] CA-8 `kind` = `"repost"` para retuits, `"quote"` para citas. → *test unit*
- [ ] CA-9 DOM scanner extrae posts de HTML simulado. → *jsdom*
- [ ] CA-10 Manifest declara hosts de Threads. → *comando*

## 7. Plan de tareas

1. [ ] **T1** — Estructura base del adaptador (hosts, network stubs, parse/extract/normalize stubs, registro).
2. [ ] **T2** — Parse/extract real de `thread_items[]` + DFS Relay (posts, imágenes, métricas).
3. [ ] **T3** — Normalize a `post@2` completo (autor, texto, métricas, media, hashtags, menciones, posted_at).
4. [ ] **T4** — Casos especiales: retuit (`kind:"repost"`), cita (`original` poblado), `kind:"quote"`.
5. [ ] **T5** — DOM scanner + manifest (hosts, scripts).
6. [ ] **T6** — Integration tests con fixtures sintéticas + validación schema.

## 8. Estrategia de pruebas

- **Unit/fixtures**: parse/extract/normalize sobre fixtures sintéticos (estructura Relay/Threads) y, desde 2026-11-30, sobre payloads construidos **solo con campos observados** en `tests/unit/threads-real-evidence.test.mjs` (rutas reales, prefijo `for (;;);`, permalink, media, repost/quote/reply, saneado).
- **jsdom**: DOM scanner con selectores aún **hipotéticos** (no inspeccionados en el recon de cuerpos).
- **Fixtures**: `tests/fixtures/threads/` conserva las sintéticas (`home-feed`, `user-posts`, `post-image`, `post-video`, `post-quote`, `post-repost`) y añade 8 reales saneadas con `.meta.json` conforme al contrato de `fixtures-hygiene.test.mjs`: `feed-real`, `profile-real`, `search-real`, `post-image-real`, `post-video-real`, `post-carousel-real`, `post-repost-real`, `post-quote-real`. `node scripts/sanitize-fixture.mjs --check tests/fixtures/threads` limpio y `npm test` 785/785.
- **Schema**: validación con `schemas/post.v2.schema.json`.
- **Suite**: `npm test` 785/785 en verde (2026-11-30).

## 9. Riesgos y preguntas abiertas

- **API requiere auth**: si el feed necesita sesión, la captura por red falla. Mitigación: DOM como fallback (hipótesis).
- **Estructura similar a IG**: reutilizar ideas del extractor IG (búsqueda por firma de campos), **sin importar su código** (Constitución VI).
- **Fediverso**: posts de instancias Mastodon federadas a Threads aparecerán con estructura distinta. Se capturan como post normal si hay `pk`/`code`.
- **Fixtures reales (2026-11-30)**: 8 bodies reales saneados y registrados en `tests/fixtures/threads/` (ver §8); `.scratch/raw/threads-real/` sigue siendo el crudo ignorado por git. La forma real también se cubre con payloads unitarios derivados de la evidencia. Art. VIII satisfecho para red; DOM sigue siendo hipótesis.
- **Hipótesis residuales**: heurística `taken_at > 1e12 ⇒ ms` (solo se vieron segundos) y selectores del escáner DOM. El resto de rutas/campos están verificados en bodies reales.

## 10. Registro

- 2026-11-19 — **Borrador** (architect): hipótesis de endpoints REST marcadas como tales.
- 2026-11-23 — **Aprobada** (architect): estructura Relay/GraphQL confirmada por `docs/platforms/threads.md`; tareas alineadas a plantilla SPEC-010/011.
- 2026-11-27 — **Recon metadata de red** (browse MCP, Chrome usuario, sesión autenticada): observados `POST /graphql/query` y `POST /api/graphql` en `www.threads.com`; friendly names/doc_ids/vars para feed (`BarcelonaFeedPaginationDirectQuery`, 30551183294481544), perfil (`BarcelonaProfileThreadsTabRefetchableDirectQuery`, 28780502168316101, userID 68931226851), replies (`BarcelonaPostPageDirectRepliesRefetchQuery`, 29263611296599658, postID 4039621961927563444, 3 reqs), inline expansion (`BarcelonaPostPageThreadViewSectionInlineExpansionQuery`, 28550563614617508, 2 reqs), contadores/notificaciones. Responses `text/javascript; charset=utf-8` con **cuerpos omitidos por la herramienta**; no se obtuvieron payloads de posts. Scripts de recon guardados en `scripts/recon_threads.py`. Fixtures reales siguen pendientes (Art. VIII).
- 2026-11-30 — **Corrección por evidencia real** (implementer; revalidación de T1-T6, sin cambio de estado): 11 respuestas con 106 posts completos en `.scratch/raw/threads-real/` (capturas `123114Z`/`123115Z`). Se confirmaron las cuatro rutas (`feedData`, `mediaData`, `searchResults`, `direct_replies`), los friendly names, `for (;;);` (151/352 bodies) y la forma del post; `doc_id` no aparece en estas requests de posts. Se corrigió: parse con prefijo, `/graphql/query` en `NETWORK_URLS`, DFS acotado con las rutas reales + dedup, `permalink`, `caption.text`, autor (url de perfil/verified/avatar), `detected_language`, `reshare_count`→shares, `accessibility_caption`, carrusel y vídeo con thumbnail, repost/quote como objeto directo o `{post}`, `reply_to` desde `text_post_app_info`, hashtags como strings, menciones desde `text_fragments` y saneado de tokens del nativo. Ausencias confirmadas: `tpa.content`, `duration_ms`, `view_count`/`play_count`. `npm test`: 785/785. La evidencia se cubre en `tests/unit/threads-real-evidence.test.mjs`. DOM marcado como hipótesis. `docs/platforms/threads.md` actualizado a ✅ verificado.
- 2026-11-30 — **Fixtures reales saneadas** (implementer): 8 bodies reales registrados en `tests/fixtures/threads/` (`feed-real`, `profile-real`, `search-real`, `post-image-real`, `post-video-real`, `post-carousel-real`, `post-repost-real`, `post-quote-real`), cada uno con `.meta.json` (`name`, `method: "POST"` y campos del contrato). Redactado un `session_id` residual en `feed-real.json`. Verificado: JSON válido, `--check` limpio, sin tokens residuales y `npm test` 785/785. Art. VIII cubierto para red; selectores DOM permanecen como hipótesis.
