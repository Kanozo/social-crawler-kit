# Pinterest — verificado en tráfico real (recon 2026-11-27)

Captura pasiva real de 75 peticiones en `/home/kano/.scratch/raw/pinterest/` (3 sesiones: 14:06:09, 14:11:42, 14:15:17 UTC) y re-captura completa en `/home/kano/.scratch/raw/pinterest-full2/` (41 archivos, `payload.body` completo, 2026-11-27T15:56:34Z). Fixtures reales saneadas en `tests/fixtures/pinterest/` (*-real.json).

## Dominios confirmados y permisos de host

- `www.pinterest.com` — feed, pin individual, búsqueda y recursos API.
- `es.pinterest.com` — versión regional en español (observado en re-captura completa).

**Recomendación:** declarar ambos hosts en el adaptador; los ccTLDs regionales que use el propietario se añaden como permiso opcional por instancia (los *match patterns* no admiten `pinterest.*`, hay que listar los exactos).

```json
"hosts": ["www.pinterest.com", "es.pinterest.com"]
```

## Vías de captura

**Red (GET, respuesta JSON):** `…/resource/<Nombre>Resource/get/?source_url=…&data=<json>&_=<ts>`
Respuesta envuelta: `{ resource_response: { status, code, message, endpoint_name, data, bookmark, ... } }`.

Endpoints reales observados (todos `GET`, `application/json; charset=utf-8`):

| Recurso | endpoint_name | Forma de `data` | Uso |
|---|---|---|---|
| `UserHomefeedResource` | `v3_home_feed` | **array[24]** de pins | Home feed |
| `PinResource` | `v3_get_pin` | **objeto** pin único | Pin individual/detalle |
| `BaseSearchResource` | `v3_search_pins` (observado en captura previa) | **objeto** con `results` array y `bookmark` | Búsqueda de pins |

**DOM/SSR:** las páginas de búsqueda (`/search/pins/?q=…`) sirven HTML (`text/html`) con scripts de la webapp; el estado embebido (`__PWS_INITIAL_PROPS__` / `__PWS_DATA__`) no se confirmó en las capturas (solo se vio el `<head>` con polyfills/runtime). Fixtures `search-cuba-real.json`/`search-fidel-real.json` son HTML SSR, no API JSON — **limitación conocida**.

## Forma de operación (confirmada, cuerpo completo)

- `resource_response.data` es un **array** de pins en `UserHomefeedResource` (`v3_home_feed`, 24 pins observados).
- `resource_response.data` es un **objeto pin** en `PinResource` (`v3_get_pin`).
- `BaseSearchResource` (`v3_search_pins`) devuelve `data` como objeto con `results` (array de pins) y `bookmark`. Confirmado en cuerpo completo re-capturado 2026-11-27T15:18:33Z (24 resultados).
- La operación se identifica por el segmento `<Nombre>Resource` del path.

## Campos reales observados en los pins (confirmado en cuerpo completo)

Confirmados en `home-feed-real.json` (24 pins) y `pin-individual-real.json` / `pin-detail-real.json`:

- `id` (string numérico, p. ej. `1080582504366396159`)
- `node_id` (base64)
- `type` (`"pin"`)
- `title` / `grid_title`
- `description`
- `created_at` (**HTTP date**, p. ej. `"Mon, 23 Nov 2026 07:17:37 +0000"`) — parseable con `Date.parse`
- `is_video` (boolean; `false` en todos los pins top-level observados)
- `is_promoted` (boolean)
- `reaction_counts` (objeto con **claves numéricas** de reacción, p. ej. `{"1":137}`; puede ser `{}`; **no** usar solo `.like`)
- `images.orig` (**confirmado**) — `{ url, width, height }` (p. ej. 800x1200, 1080x1920, heic/webp según pin). También presentes variantes `170x/236x/474x/736x`.
- `board` (**confirmado**) — `{ id, name, url, owner, pin_count, is_collaborative, collaborator_count, image_cover_url, ... }`
- `board.owner` (**confirmado**) — `{ id, username, full_name, is_verified_merchant, verified_identity, ... }`
- `pinner` (**confirmado**) — `{ id, username, full_name, image_medium_url, image_large_url, image_small_url, follower_count, is_verified_merchant, verified_identity, ... }`
- `aggregated_pin_data.aggregated_stats.saves` (**confirmado en PinResource detalle**): `saves=2229,done=0` y `saves=21906,done=6`. **En feed `v3_home_feed` no apareció poblado** en la muestra de 24 pins (0 con `aggregated_stats`). El adaptador debe leerlo cuando exista.
- `link` (URL externa cuando aplica)
- `rich_summary` (cuando hay link; `site_name`, `url`, `products`, `actions`)
- `alt_text`, `domain`, `tracking_params`, `story_pin_data`, `image_crop`, `dominant_color`, `image_signature`

## Video — confirmado con pin real (re-captura 2026-11-27T18:11:23Z)

- **Pin de video top-level real encontrado** en `BaseSearchResource` (`v3_search_pins`, búsqueda "cuba video"): id `1106407833490096899` (`/pin/1106407833490096899/`, pinner `yanetmartinezcordero`).
- `is_video` **no está presente** en el pin top-level observado (undefined/ausente); la señal fiable es `videos.video_list` con contenido.
- **Estructura real de `videos`:** `videos.video_list` es un **objeto** (no array) con claves de formato:
  - `V_HLSV4`, `V_HLSV3_MOBILE` (observados; también se han visto `V_EXP3..7` en otros pins de la captura).
  - Cada formato: `{ url: "https://v1.pinimg.com/videos/iht/hls/...m3u8", width, height, duration, thumbnail, captions_urls? }`. `duration` está en **ms**.
  - `videos` también incluye `node_id` e `id`.
- **Evidencia adicional:** en `RelatedModulesResource` aparecieron pins con `is_video:false` pero `videos.video_list` poblado (objeto, V_HLSV4). En `carousel_data.carousel_slots` también hay `videos.video_list` (confirmado previamente).
- **Diferencia vs fixture sintética antigua:** la fixture sintética `pin-video.json` modelaba `videos.video_list` como **array** con `video_resources[0].src` y `duration_ms`; la estructura real es objeto de formatos con `url`/`duration`. El adaptador soporta ambas (compatibilidad hacia atrás).
- **Fixture real:** `tests/fixtures/pinterest/pin-video-real.json` (+ `.meta.json`).

## Formato de fecha

HTTP date: `"Mon, 23 Nov 2026 07:17:37 +0000"`. Se parsea a UTC ISO-8601 en el adaptador (`parsePinterestDate` usa `Date.parse`).

## Métodos

Solo `GET` observado. No hay POST en Pinterest (cierre de B-03 de SPEC-003).

## Casos límite y notas

- Pins promocionados (`is_promoted: true`) aparecen en el feed; se capturan igual (no se filtran, se marca `sponsored`).
- `reaction_counts` usa claves numéricas de tipo de reacción; el adaptador toma `"1"` como likes (y fallback `.like` por tolerancia).
- `created_at` puede faltar legítimamente en algunas tarjetas; no es motivo de rechazo.
- `aggregated_pin_data.aggregated_stats.saves` puede faltar en feed; el adaptador lo mapea a `metrics.saves` cuando exista.
- HTML de búsqueda no es JSON API parseable por el interceptor de red actual; se documenta como limitación.

## Fixtures

| Fixture | Fuente | captured_at | Contenido |
|---|---|---|---|
| `home-feed-real.json` | `UserHomefeedResource` `v3_home_feed` | 2026-11-27T15:56:34Z | Feed completo (array 24 pins), cuerpo completo parseado |
| `pin-individual-real.json` | `PinResource` `v3_get_pin` | 2026-11-27T15:56:34Z | Pin individual completo, saves/reactions/board poblados |
| `pin-detail-real.json` | `PinResource` `v3_get_pin` | 2026-11-27T15:56:34Z | Pin individual completo alternativo, saves altos |
| `base-search-real.json` | `BaseSearchResource` `v3_search_pins` | 2026-11-27T15:18:33Z | Búsqueda completa (`data.results`, 24 pins) |
| `search-cuba-real.json` | `/search/pins/?q=cuba` | 2026-11-27T14:06:09Z | Página HTML de búsqueda (SSR, limitación) |
| `search-fidel-real.json` | `es.pinterest.com/search/pins/` | 2026-11-27T14:15:17Z | Página HTML regional (SSR, limitación) |
