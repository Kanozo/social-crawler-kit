# Mastodon (fediverso) — 🟡 VERIFICADO PARCIALMENTE (recon 2026-12-02; adaptador 2026-12-04)

> Recon parcial sobre `mastodon.social` con la sesión del propietario. Endpoints, forma y casos
> límite salen de **cuerpos reales** capturados y saneados en `tests/fixtures/mastodon/` (6 fixtures).
> Sigue habiendo huecos marcados ❓: **búsqueda** (endpoint observado, sin fixture de cuerpo),
> **CW/`spoiler_text`** y `timelines/public`. Spec: [SPEC-021](../../specs/SPEC-021-adaptador-mastodon.md).

## Dominios y permisos
**Decisión 2026-12-02:** el propietario usa `https://mastodon.social/`; host estático `https://mastodon.social/*` (opción A). Instancias arbitrarias quedan para una fase futura (ADR-009).

- API: `https://mastodon.social/api/...` (mismo origen que la UI web).
- Medios: `https://files.mastodon.social/...` y, en estados federados, CDN de origen
  (`remote_url` puede apuntar a otro host, p. ej. `morel.us-east.host.bsky.network`).
  La captura no descarga medios: solo se guardan las URLs que ya vienen en el JSON.
- Permalink: `https://mastodon.social/@<acct-local>/<id>`; los estados remotos conservan su
  permalink de origen (`https://masto.es/@usuario/<id>`, `https://fed.brid.gy/r/...`).

**Visibilidad:** observada solo `public`. La UI ya pide `exclude_direct=true` en home y perfil.
`private`/`direct` no aparecieron en los cuerpos capturados; el adaptador los descarta en
`extract`/`normalize`/`validate` y se prueba con **fixtures sintéticos**
(`tests/unit/mastodon-visibility.test.mjs`).

## Vías de captura
**Red (única vía en esta fase).** Todas las respuestas observadas son **GET** con
`content-type: application/json; charset=utf-8`, sin NDJSON ni envoltorios (`for (;;);` no aparece).
La UI web oficial consume la API REST v1/v2 de la propia instancia.

| Endpoint | Método | Query observada | Devuelve | Fixture |
|---|---|---|---|---|
| `/api/v1/timelines/home` | GET | `exclude_direct=true` | `Status[]` | `home-reblog.json` |
| `/api/v1/timelines/tag/:tag` | GET | `local=false` | `Status[]` | `tag-timeline.json` |
| `/api/v1/statuses/:id` | GET | — | `Status` | `status-detail.json` |
| `/api/v1/statuses/:id/context` | GET | — | `{ancestors, descendants}` | `status-context.json` |
| `/api/v1/accounts/:id/statuses` | GET | `exclude_replies=true&exclude_direct=true` | `Status[]` | `account-statuses.json` |
| `/api/v1/trends/statuses` | GET | — | `Status[]` | `trends-statuses.json` |
| `/api/v2/search` | GET | `q`, `resolve=true`, `limit=11` | `{accounts,statuses,hashtags,collections}` | ❓ sin fixture de cuerpo |

Notas de recon:
- **`/api/v1/timelines/public` NO se observó.** La vista “Explorar” de la UI usa
  `trends/statuses`; la timeline pública queda **sin verificar** (puede exigir auth o estar deshabilitada).
- `trends/statuses` es una vía real y frecuente (Explorar); se añade como endpoint de primera clase.
- La búsqueda se observó en la UI (`/api/v2/search`), pero en esta captura no se guardó su cuerpo.
  La forma `{accounts,statuses,hashtags,collections}` es la documentada por la instancia y está
  pendiente de confirmar con un fixture.
- El `operation` para `source.operation` se deduce del path (`timelines/home`, `timelines/tag`,
  `statuses/:id`, `statuses/:id/context`, `accounts/:id/statuses`, `trends/statuses`).
- Paginación: cabecera `Link` con `max_id` (next) y `min_id` (prev). La extensión **no pagina**
  (Art. I): solo captura lo que la UI ya pidió.

## Forma de la respuesta
Entidad `Status` (objeto) o array de `Status` según el endpoint. Contexto y búsqueda son objetos
contenedores:

```
Status
├─ id, uri, url, created_at, edited_at
├─ visibility, sensitive, spoiler_text, language, indexable? (ver abajo)
├─ content (HTML), filtered[]
├─ account{ id, username, acct, display_name, url, uri, avatar, avatar_static,
│            note, followers_count, following_count, statuses_count,
│            indexable, feature_approval{automatic,manual,current_user}, … }
├─ replies_count, reblogs_count, favourites_count, quotes_count
├─ reblog: Status | null
├─ quote: { state: "accepted", quoted_status: Status } | null
├─ quote_approval{ automatic[], manual[], current_user }
├─ media_attachments[]{ id, type, url, preview_url, remote_url, meta.original{…}, description, blurhash }
├─ mentions[]{ id, username, acct, url }
├─ tags[]{ name, url }
├─ emojis[], tagged_collections[]
├─ card, poll
└─ application{ name, website } | null
```

Contenedores:
- **Contexto**: `{ ancestors: Status[], descendants: Status[] }` (en la captura `ancestors` vacío
  y 2 `descendants`).
- **Búsqueda**: `{ accounts: Account[], statuses: Status[], hashtags: Tag[], collections: [] }`.

## Identidad y permalink
- **Identidad global**: `status.uri` (URL canónica del estado en su instancia de origen).
  Clave de dedup propuesta: `mastodon:<uri>`.
- **Permalink visible**: `status.url`. Puede ser `null` en el **wrapper de un reblog**.
- El `id` es **local a la instancia** y no sirve para deduplicar entre instancias.
- Los estados federados pueden traer `uri`/`url` de otro host (`masto.es`, `mastodon.green`,
  `neopaquita.es`, `bsky.brid.gy`/`fed.brid.gy`). No se normaliza el host: la `uri` es la identidad.

## Reblogs: el wrapper no es el post
Un reblog llega como un `Status` **exterior** cuyo `reblog` contiene el estado real:

| Campo del wrapper | Valor observado |
|---|---|
| `url` | `null` |
| `content` | `""` (vacío) |
| `uri` | `…/statuses/<id>/activity` (sufijo `/activity`) |
| `account` | el **booster** (quien impulsa) |
| `reblog` | el `Status` real, completo |

**Regla:** para un reblog, `url`, `text`, `author` y la identidad (`uri`) se toman del objeto
**`reblog`**, no del wrapper. El wrapper solo aporta el booster (`account`) y su `created_at`.
Usar el wrapper para `url`/`text` produce un post vacío y sin enlace.

## Quotes (Mastodon 4.4)
Un quote llega como `quote: { state: "accepted", quoted_status: { …Status… } }` en el estado
exterior. Además, el `content` del estado exterior **empieza** con un bloque de cita en HTML:

```html
<p class="quote-inline">RE: <a href="…">…</a></p><p>Texto propio…</p>
```

**Regla:** excluir el `<p class="quote-inline">…</p>` del `text` visible; el estado citado se mapea
a `original` desde `quote.quoted_status`. `state` puede ser `accepted` (observado); otros estados
(`pending`, `rejected`, `revoked`) no se observaron y deben tratarse como “sin quote” si no hay
`quoted_status`.

## Mapeo a `post@2` (evidencia)
| Campo `post@2` | Origen | Fixture |
|---|---|---|
| `id` | `status.id` (local) | todos |
| `key` | `mastodon:<uri>`; en reblog, `<reblog.uri>` | `home-reblog` |
| `url` | `status.url`; en reblog, `reblog.url` | `home-reblog`, `status-detail` |
| `kind` | `reblog` → `repost`; `quote` → `quote`; `in_reply_to_id` → `reply`; resto `post` | `home-reblog`, `trends-statuses`, `tag-timeline` |
| `author` | `account` (`id`, `acct`, `display_name`, `url`, `avatar`) | todos |
| `text` | `content` sin HTML; en quote, sin el bloque `quote-inline` | `trends-statuses` |
| `lang` | `language` | `tag-timeline` |
| `posted_at` | `created_at` (ya ISO-8601 UTC) | todos |
| `metrics` | `favourites_count`, `replies_count`, `reblogs_count`, `quotes_count` | todos |
| `media` | `media_attachments[]` (`image`, `gifv`→`gif`; `description`→`alt`) | `status-detail`, `trends-statuses` |
| `hashtags` | `tags[].name` | `home-reblog`, `tag-timeline`, `trends-statuses` |
| `mentions` | `mentions[]{id, acct, username, url}` | `tag-timeline`, `status-context` |
| `reply_to` | `null` en fase 1 (`in_reply_to_id` se conserva en `native`) | `tag-timeline` |
| `original` | `reblog` o `quote.quoted_status` | `home-reblog`, `trends-statuses` |
| `native` | `Status` recortado | todos |

Campos nuevos observados que conviene conservar en `native`:
- `edited_at` (ISO-8601 o `null`).
- `quotes_count` (entero; a menudo `0`).
- `quote_approval{ automatic[], manual[], current_user }`.
- `tagged_collections[]` (vacío en la captura).
- `application{ name, website }` (p. ej. “Mastodon for Android”).
- **En `account` (no en `Status`)**: `indexable` (bool) y `feature_approval{…}`. No confundirlos
  con campos del estado.

## Media observada
- `image`: `url`, `preview_url`, `meta.original{width,height,size,aspect}`, `description`
  (puede ser `null`), `blurhash`.
- `gifv`: `url` apunta a un `.mp4`; `meta.original` trae `width`, `height`, `frame_rate`,
  `duration` y `bitrate`. Mapear a `gif`.
- `image` repetida 3 veces en un estado (carrusel simple, sin `carousel` explícito).
- `video` y `audio` **no** se observaron.
- `remote_url` puede apuntar a un CDN federado; `preview_remote_url`/`text_url` pueden ser `null`.

## Paginación y duplicados
- `Link` con `max_id` (next) y `min_id` (prev). No se pagina desde la extensión.
- El mismo estado puede aparecer en home, tag, trends y perfil; el dedup por `uri` lo colapsa.
- En reblogs, **no** usar la `uri` del wrapper (`…/activity`): la identidad es `reblog.uri`.

## Casos límite
| Caso | Estado | Evidencia |
|---|---|---|
| Reblog (wrapper) | ✅ verificado | `home-reblog.json` |
| Quote 4.4 (`quote-inline`) | ✅ verificado | `trends-statuses.json` |
| Reply (`in_reply_to_id`, mentions) | ✅ verificado | `tag-timeline.json`, `status-context.json` |
| Media `image` / `gifv` / carrusel | ✅ verificado | `status-detail.json`, `trends-statuses.json` |
| `edited_at` | ✅ verificado | `tag-timeline.json` |
| Estado federado (otro host, brid.gy) | ✅ verificado | `home-reblog.json`, `tag-timeline.json`, `trends-statuses.json` |
| `public` | ✅ verificado | todos |
| `private` / `direct` | ❓ no observados; exclusión hipótesis | — |
| CW / `spoiler_text` | ❓ `spoiler_text:""` y `sensitive:false` en toda la captura | — |
| `timelines/public` | ❓ no observado (la UI usa `trends/statuses`) | — |
| Búsqueda (`/api/v2/search`) | ❓ endpoint observado, sin cuerpo | — |
| `video` / `audio` | ❓ no observados | — |
| Estado borrado / tombstone | ❓ no observado | — |

## Correcciones a las hipótesis anteriores
- **Timeline pública**: la ficha antigua asumía `/api/v1/timelines/public` como vía principal. **No se
  observó**; en su lugar aparece `trends/statuses` (Explorar). No implementar `public` sin evidencia.
- **Reblog**: la hipótesis decía “`original` desde `reblog`” y `url = status.url || status.uri`. El
  wrapper real tiene `url:null`, `content:""` y `uri` con `/activity`; hay que tomar `url`, `text`,
  `author` y `uri` del objeto `reblog`. `status.uri` como fallback daría una URL `/activity` inválida.
- **Quote**: no es un campo plano; es `quote{state, quoted_status}` y el `content` incluye el bloque
  `quote-inline`, que hay que recortar del texto.
- **Visibilidad**: `exclude_direct=true` ya lo aplica la UI; aun así el adaptador debe filtrar
  `private`/`direct` en defensa en profundidad.

## Fixtures
| Fixture | Qué cubre |
|---|---|
| `home-reblog.json` | `timelines/home`; wrapper de reblog (`url:null`, `content:""`, `uri` `/activity`) + estado simple con hashtags |
| `tag-timeline.json` | `timelines/tag` (`presentacion`, etiqueta inferida del contenido); texto largo, `edited_at`, reply con `mentions` |
| `status-detail.json` | `statuses/:id`; media `image`, `application`, `quote_approval`, `tagged_collections` |
| `status-context.json` | `statuses/:id/context`; `{ancestors,descendants}` con 2 respuestas |
| `account-statuses.json` | `accounts/:id/statuses`; estado simple de una cuenta |
| `trends-statuses.json` | `trends/statuses`; quote aceptada con `quote-inline`, `gifv`, 3 imágenes, estado federado brid.gy |

Cada fixture tiene su `.meta.json` con `platform`, `name`, `captured_at`, `source: "network"`,
`method: "GET"`, `covers`, `sanitized: true`, `url`, `operation` y notas.
Verificación: `node scripts/sanitize-fixture.mjs --check tests/fixtures/mastodon` → 0.

## Pendientes de recon
1. **Búsqueda**: capturar un cuerpo de `/api/v2/search` y confirmar `statuses`/`collections`.
2. **CW**: encontrar un estado con `spoiler_text` no vacío o `sensitive: true`.
3. **`timelines/public`**: confirmar si la instancia la sirve y si exige auth.
4. **`private`/`direct`**: fixtures sintéticos para probar el filtro (no se pueden capturar
   estados privados de terceros por Art. III/Art. X).
5. **`video`/`audio`**: confirmar `meta.original` y mapeo.
