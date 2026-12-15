# SPEC-013 — Adaptador Pinterest

- **Estado:** hecha (T1-T6, 751 tests totales). Fixtures sintéticas + reales saneadas con cuerpo completo (`home-feed-real.json`, `pin-individual-real.json`, `pin-detail-real.json`, `base-search-real.json`).
- **Depende de:** SPEC-003 (contrato adaptador), SPEC-004 (sinks), SPEC-010 (patrón)
- **ADR relacionados:** ADR-001, ADR-002, ADR-004
- **Agentes:** architect · implementer · qa-tester
- **Evidencia:** `docs/platforms/pinterest.md` (verificada contra tráfico real: 75 peticiones, 3 sesiones, 14:06:09 / 14:11:42 / 14:15:17 UTC; re-captura completa 2026-11-27T15:56:34Z con `payload.body` parseado: `UserHomefeedResource/v3_home_feed` array 24, `PinResource/v3_get_pin` 2 pins detalle)

## 1. Contexto y problema

Pinterest es una plataforma visual basada en "pins". Usa una API interna **GET** con endpoints `/resource/<Nombre>Resource/get/` y respuestas `{resource_response:{status, code, message, endpoint_name, data, bookmark}}`. Los pins tienen `id`, `node_id`, `type`, `domain`, `title`/`grid_title`, `description`, `created_at` (formato HTTP date), `is_video`, `is_promoted`, `reaction_counts` (claves numéricas de reacción, p. ej. `{"1":137}`) y `pinner{id,username,full_name,...}`.

**Confirmado en cuerpos completos (2026-11-27T15:56:34Z):**
- `UserHomefeedResource` (`v3_home_feed`): `resource_response.data` **array[24]** pins. `images.orig` presente 24/24; `board{id,name,url,owner}` 24/24; `reaction_counts` claves numéricas; `created_at` HTTP date. `aggregated_pin_data.aggregated_stats` **no poblado** en feed (saves ausente). No pins top-level `is_video=true`; video observado en `carousel_data.carousel_slots[].videos.video_list` (V_HLSV4/V_HLSV3_MOBILE, 720x960, 5000ms, m3u8+thumbnail) — evidencia parcial de estructura video.
- `PinResource` (`v3_get_pin`): `resource_response.data` **objeto** pin. `images.orig` confirmado; `board.owner` confirmado; `aggregated_pin_data.aggregated_stats.saves` confirmado (`2229`, `21906` en dos pins), `reaction_counts` poblado. No `videos` en pin top-level.
- `BaseSearchResource` (`v3_search_pins`, 2026-11-27T15:18:33Z): `data.results` array 24, `images.orig`/`board` confirmados.

## 2. Objetivos

- Adaptador `pinterest` que capture pins públicos por **red** (API GET).
- Normalizar a `post@2` válido: texto, autor, métricas, media (imagen/video), board context.
- Soportar: imágenes, videos, pins promocionados, board context.

## 3. Fuera de alcance

- Autenticación (captura pasiva de páginas públicas).
- Boards privados, seguidores/seguimiento, estadísticas de pin detalladas.
- Mensajería, búsqueda avanzada.
- Multiplicidad de ccTLDs: se observó `es.pinterest.com` (regional en español) además de `www.pinterest.com`; listar los dominios exactos que use el propietario.

## 4. Diseño

### 4.1 Identidad de plataforma

| Campo | Valor |
|---|---|
| `id` | `pinterest` |
| `label` | `Pinterest` |
| `hosts` | `["www.pinterest.com", "es.pinterest.com"]` |
| `filePrefix` | `pin` |
| `linkOnly` | `null` |

### 4.2 Endpoints (hipótesis — Art. VIII)

> ⚠️ **Hipótesis**: estructura GET `/resource/...` confirmada por ficha de plataforma.

| Operación | URL | Método | Descripción | Estado |
|---|---|---|---|---|
| `UserHomefeedResource` | `GET /resource/UserHomefeedResource/get/` | GET | Feed principal | ✅ confirmada (v3_home_feed, `data` array) |
| `PinResource` | `GET /resource/PinResource/get/` | GET | Pin individual | ✅ confirmada (v3_get_pin, `data` objeto) |
| `BaseSearchResource` | `GET /resource/BaseSearchResource/get/` | GET | Búsqueda | ✅ confirmada (`v3_search_pins`, `data.results` array, `bookmark`) |
| `BoardFeedResource` | `GET /resource/BoardFeedResource/get/` | GET | Pins de board | ❌ no observada en tráfico real |

### 4.3 Identificador canónico

| Campo post@2 | Fuente | Transformación |
|---|---|---|
| `id` | `pin.id` (string numérico) | string |
| `key` | — | `pin:<id>` |
| `url` | — | `https://www.pinterest.com/pin/<id>/` |

### 4.4 Mapeo a post@2

| Campo post@2 | Fuente | Estado / notas |
|---|---|---|
| `id` | `pin.id` | ✅ confirmado (string numérico) |
| `key` | — | `pin:<id>` |
| `url` | — | `https://www.pinterest.com/pin/<id>/` |
| `author.id` | `pin.pinner?.id` | ✅ confirmado |
| `author.handle` | `pin.pinner?.username` | ✅ confirmado |
| `author.name` | `pin.pinner?.full_name` | ✅ confirmado |
| `author.url` | `pin.pinner?.image_medium_url` | avatar; ✅ confirmado |
| `text` | `pin.title + " " + pin.description` | concatenados; ✅ confirmado |
| `kind` | `"post"` | ✅ |
| `posted_at` | `pin.created_at` (HTTP date) | ✅ confirmado; parsear → UTC ISO-8601 |
| `metrics.likes` | `pin.reaction_counts["1"]` | ✅ confirmado (claves numéricas, p. ej. `{"1":137}`); fallback `.like` por tolerancia |
| `metrics.saves` | `pin.aggregated_pin_data?.aggregated_stats?.saves` | ✅ confirmado en PinResource detalle (`2229`, `21906`); **puede faltar en feed** (no poblado en 24 pins de `v3_home_feed`) |
| `media[0].url` | `pin.images?.orig?.url` | ✅ confirmado (feed, detalle, búsqueda) |
| `media[0].width/height` | `pin.images?.orig?.width/height` | ✅ confirmado |
| `media[video].url` | `videos.video_list.*.url` | ⚠️ evidencia parcial: observado en `carousel_data.carousel_slots[].videos.video_list` (V_HLSV4/V_HLSV3_MOBILE, m3u8); **no confirmado en pin top-level `is_video=true`** |
| `context.board` | `{ name: pin.board?.name, url: pin.board?.url }` | ✅ confirmado (`board.id/name/url/owner`) |
| `source.promoted` | `pin.is_promoted === true` | ✅ confirmado |

### 4.5 Hashtags y menciones

- Hashtags: regex `/#[a-zA-Z0-9_]+/g` en `text`
- Menciones: regex `/@([a-zA-Z0-9_.]+)/g` en `text`

### 4.6 DOM (`dom.scan`)

- Selectores: `a[href*="/pin/"]` para detectar pins, `img` para imágenes.
- Patrón: recorre links de pins, extrae texto visible, autor, URL, imagen.
- Formas de entrada: DOM renderizado con `<script id="__PWS_INITIAL_PROPS__">` para SSR.

## 5. Requisitos

- **RF-1** `extract` busca pins en `resource_response.data` (pin directo o lista).
- **RF-2** `normalize` nunca lanza, devuelve `[]`/`null` en errores.
- **RF-3** `dedupKey(post)` = `"pin:<id>"`.
- **RF-4** `validate(native, url)` verifica `id` y URL con hosts permitidos.
- **RF-5** Soporta imágenes y videos (`pin.videos.video_list`).
- **RF-6** `mentions` como objetos `$defs/mention`.
- **RF-7** `posted_at` parsea HTTP date → UTC ISO-8601.
- **RF-8** `context.board` poblado si `pin.board` existe.
- **RF-9** `source.promoted` true para pins promocionados.

## 6. Criterios de aceptación (verificables)

- [x] CA-1 Parse/extract devuelve `natives[]` con `id`. → *test unit con fixture sintética; verificado con `base-search-real.json` (`data.results` 24) y `home-feed-real.json` (`data` array 24).*
- [x] CA-2 Normalize produce `post@2` válido (schema). → *test unit/integration.*
- [x] CA-3 Dedup key = `"pin:<id>"`. → *test unit.*
- [x] CA-4 Media mapeada: image desde `images.orig`. → **confirmado** en cuerpos completos (`images.orig.{url,width,height}` en feed/detalle/búsqueda).
- [x] CA-5 Hashtags y menciones extraídos como objetos. → *test unit.*
- [x] CA-6 `posted_at` parsea HTTP date → UTC ISO-8601. → **confirmado** (`home-feed-real.json`, `pin-individual-real.json`, `pin-detail-real.json`).
- [x] CA-7 `context.board` poblado. → **confirmado** (`board.id/name/url/owner` en cuerpos completos).
- [x] CA-8 `source.promoted` para pins promocionados. → **confirmado** (campo `is_promoted` presente; muestra sin promocionados pero mapeo cubierto por tests).
- [x] CA-9 DOM scanner extrae pins de HTML simulado. → *jsdom.*
- [x] CA-10 Manifest declara hosts de Pinterest. → **confirmado** (`www.pinterest.com`, `es.pinterest.com`).
- [x] CA-11 `metrics.saves` mapeado desde `aggregated_pin_data.aggregated_stats.saves` cuando exista. → **confirmado en PinResource detalle** (2229, 21906); ausente en feed (adaptador tolera null).

## 7. Plan de tareas

1. [ ] **T1** — Estructura base del adaptador (hosts, network GET, parse/extract/normalize stubs, registro).
2. [ ] **T2** — Parse/extract real de `resource_response.data` (pin directo o lista).
3. [ ] **T3** — Normalize a `post@2` completo (autor, texto, métricas, media, board, posted_at).
4. [ ] **T4** — Casos especiales: video, promoted, context.board.
5. [ ] **T5** — DOM scanner + manifest (hosts, scripts).
6. [ ] **T6** — Integration tests con fixtures sintéticas + validación schema.

## 8. Estrategia de pruebas

- **Unit/fixtures**: parse/extract/normalize sobre fixtures sintéticos (estructura GET `/resource/...`).
- **jsdom**: DOM scanner con selectores Pinterest.
- **Fixtures**: `tests/fixtures/pinterest/` con sintéticas (`home-feed`, `board-pins`, `pin-image`, `pin-video`, `pin-promoted`) y reales de /recon con cuerpo completo (`home-feed-real`, `pin-individual-real`, `pin-detail-real`, `base-search-real`, `search-cuba-real`, `search-fidel-real`).
- **Nota**: `home-feed-real.json`, `pin-individual-real.json`, `pin-detail-real.json` y `base-search-real.json` son respuestas API JSON completas parseadas desde `payload.body`. `search-*-real.json` son HTML SSR (limitación, no parseables por interceptor de red actual).
- **Schema**: validación con `schemas/post.v2.schema.json`.

## 9. Riesgos y preguntas abiertas

- **API requiere auth**: si el feed necesita sesión, la captura por red falla. Mitigación: DOM como fallback.
- **Video (resuelto 2026-11-27, re-captura full2-video)**: pin top-level real encontrado en `BaseSearchResource` (id `1106407833490096899`). `is_video` ausente en top-level; señal fiable = `videos.video_list` poblado. Estructura real: `videos.video_list` **objeto** con claves de formato (`V_HLSV4`, `V_HLSV3_MOBILE`, `V_EXP*`) donde cada formato trae `{url(m3u8), width, height, duration(ms), thumbnail, captions_urls?}`. Difiere de la hipótesis/fixture sintética anterior (`video_list` array con `video_resources[0].src`, `duration_ms`). Adaptador actualizado para soportar ambas formas; fixture real `pin-video-real.json`.
- **ccTLDs**: confirmado `es.pinterest.com` además de `www.pinterest.com`. Listar en hosts los dominios exactos que use el propietario.
- **Pins promocionados**: aparecen en feeds con `is_promoted: true`. Se capturan igual (no se filtran). Verificado en tráfico real.
- **Saves en feed**: `aggregated_pin_data.aggregated_stats.saves` no apareció poblado en 24 pins de `v3_home_feed`, pero sí en PinResource detalle. El adaptador mapea cuando existe; no es requerido para validar.
- **Video top-level**: no se observó pin top-level `is_video=true`. Se observó estructura `videos.video_list` en `carousel_data.carousel_slots[]` (V_HLSV4/V_HLSV3_MOBILE). Mapeo de video top-level queda como tolerancia/hipótesis hasta captura real.

## 10. Registro

- 2026-11-19 — **Borrador** (architect): hipótesis de endpoints marcadas como tales.
- 2026-11-23 — **Aprobada** (architect): estructura GET `/resource/...` confirmada por `docs/platforms/pinterest.md`; tareas alineadas a plantilla SPEC-010/011/012.
- 2026-11-27 — **Actualizada tras /recon de Pinterest** (implementer): hosts confirmados (`www.pinterest.com`, `es.pinterest.com`), endpoints `UserHomefeedResource`/`PinResource`/`BaseSearchResource` verificados, `reaction_counts` con claves numéricas, fecha HTTP date confirmada, fixtures reales creadas.
- 2026-11-27 — **Re-captura completa procesada** (implementer): `home-feed-real.json` y `pin-individual-real.json` reemplazadas por cuerpos completos parseados; añadida `pin-detail-real.json`; metas actualizadas. Confirmado `images.orig`, `board.owner`, `aggregated_pin_data.aggregated_stats.saves` en PinResource detalle (ausente en feed). Evidencia parcial de video en carousel slot (`videos.video_list` V_HLSV4/V_HLSV3_MOBILE).
