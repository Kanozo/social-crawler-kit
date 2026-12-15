# Threads — ✅ Verificado con cuerpos reales (2026-11-30)

> Recon previo (2026-11-27): solo metadata, sin cuerpos (ver historial abajo).
> **2026-11-30**: se capturaron y analizaron 11 respuestas con posts completos (106 posts)
> (capturas `20261130T123114Z`/`123115Z` en `.scratch/raw/threads-real/`; crudo, ignorado por git).
> Las formas de abajo están
> verificadas en bodies reales (Art. VIII). Las 8 fixtures reales saneadas están en
> `tests/fixtures/threads/` (`feed-real`, `profile-real`, `search-real`, `post-image-real`,
> `post-video-real`, `post-carousel-real`, `post-repost-real`, `post-quote-real`), cada una con
> su `.meta.json`; pasan `tests/unit/fixtures-hygiene.test.mjs` y
> `node scripts/sanitize-fixture.mjs --check tests/fixtures/threads`. Las pruebas de forma real
> viven en `tests/unit/threads-real-evidence.test.mjs` y `npm test` pasa (785/785).

## Estado de verificación

| Aspecto | Estado | Evidencia |
|---|---|---|
| Endpoints GraphQL | **Observado** | `POST /api/graphql` y `POST /graphql/query` en `www.threads.com` |
| `fb_api_req_friendly_name` | **Observado** | Viaja en `request_post_data` (no en la URL); `doc_id` **no** aparece en estas requests |
| Rutas de posts en la respuesta | **Observado** | Ver tabla siguiente |
| Forma del post (`pk`, `code`, `caption.text`, `user`, `taken_at`, `text_post_app_info`, media) | **Observado** | 106 posts en 11 bodies |
| Prefijo `for (;;);` | **Observado** | 151/352 bodies |
| DOM/SSR | **Hipótesis** | No inspeccionado en este recon (selector `[data-testid="postText"]` sigue siendo hipótesis) |

## Operaciones y rutas verificadas

| Operación | Endpoint | Ruta hasta el post |
|---|---|---|
| `BarcelonaFeedPaginationDirectQuery` | `/api/graphql` | `data.feedData.edges[].node.text_post_app_thread.thread_items[].post` |
| `BarcelonaProfileThreadsTabRefetchableDirectQuery` | `/graphql/query` | `data.mediaData.edges[].node.thread_items[].post` |
| `BarcelonaSearchResultsRefetchableQuery` | `/graphql/query` | `data.searchResults.edges[].node.thread.thread_items[].post` (también se contempla `node.thread_items`) |
| `BarcelonaPostPageDirectRepliesRefetchQuery` | `/api/graphql` | `data.media.text_post_app_info.direct_replies.edges[].node.posts.edges[].node` |

Cada item de `thread_items[]` es `{post, parent_post_unavailable_reason, __typename}`.
El adaptador recorre estas rutas con un DFS acotado (profundidad ≤ 18, ≤ 50 000 nodos),
dedup por `pk/id/code` y sin lanzar nunca (Art. V). Mantiene compat con las formas
sintéticas antiguas (`viewer.thread_items`, `user.thread_items`, `thread_items[]`, `edges[].node`).

## Forma real del post (campos observados)

```
pk, id, code, taken_at (epoch segundos), permalink, caption{pk,text}, user{pk,id,username,
full_name,profile_pic_url,is_verified}, like_count,
text_post_app_info{direct_reply_count,repost_count,quote_count,reshare_count,
  share_info{reposted_post,quoted_post}, text_fragments{fragments[]},
  is_reply,reply_to_post_id,reply_to_author},
image_versions2{candidates[]}, video_versions[{url,width,height,type}],
carousel_media[], accessibility_caption, detected_language, media_type
```

**Ausentes en los 106 posts**: `text_post_app_info.content`, `duration_ms`,
`view_count`/`play_count`. Por eso `text` sale de `caption.text`, `shares` de
`reshare_count` y `duration_ms` es siempre `null`.

- `is_reply` y `reply_to_post_id` están **dentro de** `text_post_app_info` (el adaptador
  acepta también la variante de primer nivel por compatibilidad).
- `share_info.reposted_post` / `quoted_post` son **objetos post directos** en real;
  las fixtures antiguas usan `{post:{...}}`. Se soportan ambas. Si hay repost y quote a la vez,
  gana el **repost** (regla determinista documentada).
- `mention_fragment.mentioned_user` trae `username` e `id` (no `pk` en la muestra).
- Hay tokens/firmas en el nativo (`logging_info_token`, `organic_tracking_token`,
  `video_dash_manifest`): se eliminan del `native` guardado, también en cada item de carrusel.

## Mapeo a `post@2` (decidido)

`id = pk` · `key = th:<pk>` · `url = permalink` (o `@<username>/post/<code>`) ·
`author.url = https://www.threads.com/@<handle>` y `author.avatar = profile_pic_url` ·
`posted_at` = `taken_at` UTC (segundos; si > 1e12 se trata como ms) ·
`metrics.shares = reshare_count` · `hashtags` = **array de strings** ·
`mentions` desde `text_fragments` (fallback regex) · media: carrusel completo, o 1 vídeo
con thumbnail, o 1 imagen (sin duplicar imagen+video del mismo post).

**Hipótesis** (marcadas, no afirmadas por la evidencia): la heurística `> 1e12 ⇒ ms`
para `taken_at` (solo se observaron segundos) y los selectores del escáner DOM.

## Permisos

`NETWORK_URLS` incluye `api/graphql` y `graphql/query` en `threads.net` y `threads.com`.
`HOSTS` (permalinks) se mantiene igual. No se añaden permisos nuevos al manifest:
los host permissions ya cubren ambos dominios.

## Fixtures

Los bodies crudos quedan en `.scratch/raw/threads-real/` (nunca se commitean).

Fixtures reales saneadas (2026-11-30), con `.meta.json` (`name` = basename, `method: "POST"`,
`platform`, `description`, `captured_at`, `source`, `operation`, `surface`, `post_count`, `covers`,
`sanitized: true`, `notes`):

| Fixture | Superficie / cobertura |
|---|---|
| `feed-real.json` | `BarcelonaFeedPaginationDirectQuery` (8 posts: texto, vídeo, repost) |
| `profile-real.json` | `BarcelonaProfileThreadsTabRefetchableDirectQuery` (10 posts, `mediaData`, carruseles) |
| `search-real.json` | `BarcelonaSearchResultsRefetchableQuery` (16 posts, `searchResults`) |
| `post-image-real.json` | imagen (`media_type 1`), `accessibility_caption`, hashtag |
| `post-video-real.json` | vídeo (`media_type 2`), `video_versions` + thumbnail |
| `post-carousel-real.json` | carrusel (`media_type 8`, 5 imágenes) |
| `post-repost-real.json` | repost (`share_info.reposted_post`) |
| `post-quote-real.json` | cita (`share_info.quoted_post`) |

Se conservan las fixtures sintéticas antiguas por compatibilidad de tests. La forma real también
se cubre con payloads construidos solo con campos observados en
`tests/unit/threads-real-evidence.test.mjs`. Verificación: JSON parseado, `--check` limpio, sin
tokens residuales y `npm test` 785/785. Los selectores del escáner DOM siguen siendo **hipótesis**
(Art. VIII): no inspeccionados en este recon.
