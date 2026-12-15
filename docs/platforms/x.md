# X (Twitter) — verificado en tráfico real (2026-11-19)

> Recon con el Chrome del propietario (sesión real, `x.com/home`). Lo marcado **HIPÓTESIS** no se
> observó en tráfico real (Art. VIII) y debe confirmarse antes de depender de ello.
> Fixtures: `tests/fixtures/x/`. Spec: `specs/SPEC-011-adaptador-x.md`.

## 1. Dominios

- App: `x.com` (navegar a `twitter.com` redirige a `x.com`; el tráfico GraphQL sale por `x.com`).
- CDN de medios: `pbs.twimg.com` (imágenes, avatares) y `video.twimg.com` (vídeo/GIF). No hacen falta
  para capturar: los URLs vienen en el JSON. Si algún día se descargan medios, serían permisos aparte.
- Permisos de host propuestos para la extensión: `https://x.com/*` y `https://twitter.com/*`.

## 2. Vía de captura por red

- **Todas** las operaciones son `POST https://x.com/i/api/graphql/<queryId>/<OperationName>`.
- El nombre de la operación va en el **path** (2.º segmento tras `/graphql/`), no en el cuerpo ni en la query.
- `content-type: application/json`; cuerpo `{"variables":{…},"features":{…},"queryId":"<queryId>"}` (~2,3 KB).
- Respuesta `application/json` (no NDJSON) con `content-encoding: gzip`.
- Cabeceras de sesión presentes (`authorization`, `x-csrf-token`, `cookie`, `x-client-transaction-id`):
  **jamás** se guardan (Art. II). El interceptor solo necesita el cuerpo.

**Trampa observada:** los bundles de `abs.twimg.com/responsive-web/client-web/*HomeTimeline~bundle*.js`
llevan el nombre de la operación en el nombre del archivo. Un filtro por subcadena `HomeTimeline` captura
también ese `.js`. Hay que filtrar por path: `/i/api/graphql/` + nombre de operación.

**Ruido a ignorar:** `POST https://x.com/i/api/1.1/graphql/viewer_context.json` (form-urlencoded, telemetría;
no contiene tweets).

## 3. Operaciones observadas (queryId volátil)

| Operación | queryId observado | Ruta del array de instrucciones |
|---|---|---|
| `HomeTimeline` | `KmJCeZ__ef1fNos7tKN_fg` | `data.home.home_timeline_urt.instructions[]` |
| `TweetDetail` | `dQDdKtt882nl-Km98FJGSQ` | `data.threaded_conversation_with_injections_v2.instructions[]` |
| `SearchTimeline` | `vLHjqbDv7TPFMBkIIO1nOA` | `data.search_by_raw_query.search_timeline.timeline.instructions[]` |
| `UserOriginalsTimeline` | `ZFKu1DFS63hgrkLzR3Hsdw` | `data.user.result.timeline.timeline.instructions[]` |
| `TweetResultByRestId` | `U8lc5aomF5krJzZ9vJ9wxg` | — (visto, cuerpo no analizado) |
| `UserByScreenName` | `AMIBMjtxEEATh4z8V9GtRg` | — (visto, cuerpo no analizado) |
| `UsersByRestIds` | `ubfbnAM4qTlMTOYleYhXSg` | — (hidratación de autores; visto) |

> La operación de perfil **NO** se llama `UserTweets`: es `UserOriginalsTimeline` (verificado).
> El `queryId` cambia con los despliegues de X → el adaptador usa comodín y lee el nombre del path.

## 4. Recorrido de la respuesta

- `instructions[]` con tipos vistos: `TimelineClearCache` (sin `entries`), `TimelineAddEntries`,
  `TimelineTerminateTimeline`. Siempre iterar `entries` si existe.
- `entries[]` → `content.entryType` ∈ `TimelineTimelineItem` | `TimelineTimelineModule` | `TimelineTimelineCursor`.
- **Item**: `content.itemContent.{itemType:"TimelineTweet", tweetDisplayType, tweet_results.result}`.
- **Module** (conversaciones y "tweets relacionados"): `content.items[].item.itemContent.tweet_results.result`
  → **sin** envoltorio `content` dentro de cada item (trampa real: `item.itemContent`, no `item.content.itemContent`).
- **Cursor**: `content.{cursorType:"Top"|"Bottom", value}`. `entryId` = `cursor-top-…` / `cursor-bottom-…`.
- `entryId` de item = `tweet-<id>`; los anuncios usan `promoted-tweet-<id>-<hash>`.
- `result.__typename`: `Tweet` (mayoría) | `TweetWithVisibilityResults` (envuelve el tweet en `.tweet`)
  | `TweetTombstone` (**HIPÓTESIS**: no se observó ninguno).
- `tweetDisplayType` visto: `Tweet` (feeds) y `SelfThread` (respuestas del mismo autor en `TweetDetail`).

## 5. Forma del tweet (`legacy` + `core`)

Campos verificados (valores reales de muestra):

- `rest_id`, `legacy.id_str`, `legacy.conversation_id_str`
- `legacy.created_at`: `"Thu Nov 19 13:13:25 +0000 2026"` → el offset viene **explícito** (UTC en el tráfico visto).
- `legacy.full_text`: texto **truncado** si el tweet es largo (termina en `https://t.co/…`).
- `legacy.lang`: `"es"`, `"en"`, `"zxx"` (solo medios), `"qht"`.
- `legacy.favorite_count`, `retweet_count`, `reply_count`, `quote_count`, `bookmark_count` (enteros).
- `legacy.is_quote_status`, `legacy.quoted_status_id_str`, `legacy.quoted_status_permalink.{display,expanded,url}`.
- `legacy.in_reply_to_status_id_str`, `in_reply_to_screen_name`, `in_reply_to_user_id_str`.
- `legacy.retweeted_status_result.result` → **tweet original completo** cuando el contenedor es un retuit;
  el `full_text` del contenedor empieza por `"RT @autor: …"` y el autor del contenedor es quien retuitea.
- `legacy.possibly_sensitive`.
- `views.count` (**string**, p. ej. `"1792"`) y `views.state` ∈ `Enabled` | `EnabledWithCount`.
  Cuando el estado es `Enabled` no hay contador → `metrics.views = null`.
- `note_tweet.note_tweet_results.result.{id,text}` → texto **completo** de tweets largos
  (muestra real: `legacy.full_text` 300 chars vs `note_tweet` 315; en otro caso 287 vs 410).
- `legacy.entities` y `legacy.extended_entities`: `hashtags[]{text,indices}`, `user_mentions[]{screen_name,name,id_str,indices}`, `urls[]{url,expanded_url,display_url}`, `media[]`.

### Autor (OJO: cambió respecto a las hipótesis de X)

Los usuarios ya **no** traen `legacy`. La forma real es:

```json
"core": { "user_results": { "result": {
  "__typename": "User", "rest_id": "1576958939815714818", "is_blue_verified": true,
  "core": { "created_at": "Mon Oct 03 15:35:24 +0000 2022", "name": "Symbol Of Hope", "screen_name": "Zla_thyno" },
  "avatar": { "image_url": "https://pbs.twimg.com/profile_images/2013881855028649984/igo0MSJe_normal.jpg" },
  "verification": { "verified": false, "verified_type": "Government" },
  "relationship_counts": { "followers": 7103, "following": 6462 }
} } }
```

- `verification.verified` es `false` incluso en cuentas con `is_blue_verified: true`; hay que mirar **ambos**
  (`is_blue_verified` para la insignia azul, `verification.verified`/`verified_type` para organizaciones).
- `screen_name` vive en `result.core.screen_name`; `name` en `result.core.name`.

### Media (`type` real)

- `photo` → `media_url_https` (`.jpg`), `original_info.{width,height}`, `sizes.{large,small,thumb}`,
  `expanded_url` (`…/photo/1`), `media_key` con prefijo `3_`.
- `video` → `media_url_https` = miniatura; `video_info.{duration_millis, aspect_ratio:[w,h], variants[]}`.
  Las `variants` incluyen `application/x-mpegURL` (m3u8) y varias `video/mp4` con `bitrate`; hay que elegir
  un mp4 (el de mayor bitrate) y no el m3u8. `media_key` con prefijo `13_`.
- `animated_gif` → `video_info.variants[]` con un único `video/mp4` y `bitrate: 0`;
  `media_key` con prefijo `16_`.
- Puede haber **varias** medias (se observaron 4 fotos y 3 vídeos en un mismo tweet).

## 6. Casos especiales

| Caso | Cómo se detecta | Comportamiento propuesto |
|---|---|---|
| Tweet largo | `note_tweet` presente | `text` = `note_tweet.note_tweet_results.result.text` |
| Retuit | `legacy.retweeted_status_result.result` | `kind:"repost"`, autor/texto/media del original |
| Cita | `legacy.is_quote_status` + `quoted_status_id_str` | `kind:"quote"`, `original` relleno |
| Cita sin contenido | `is_quote_status` sin `quoted_status_result` (observado) | `kind:"quote"`, `original` con id/url y `text:null` |
| Respuesta | `legacy.in_reply_to_status_id_str` | `kind:"reply"`, `reply_to` relleno |
| Anuncio | `itemContent.promotedMetadata` (entryId `promoted-tweet-…`) | `sponsored:true` (no se descarta) |
| Visibilidad restringida | `__typename:"TweetWithVisibilityResults"` | desenvolver `.tweet` |
| Tombstone | `__typename:"TweetTombstone"` | descartar (**HIPÓTESIS**, no observado) |

## 7. Vía de captura por DOM (verificada en la página)

| Dato | Selector / fuente |
|---|---|
| Tweet | `article[data-testid="tweet"]` |
| Texto | `[data-testid="tweetText"]` (`innerText`) |
| Autor | `[data-testid="User-Name"]` → `innerText` = `"Nombre\n@handle\n·\n3h"`; enlaces `a[href="/<handle>"]` |
| Permalink / hora | `a[href*="/status/"]`; `<time datetime="2026-11-19T14:23:49.000Z">` (ISO UTC en el atributo) |
| Contadores | `[data-testid="like"|"reply"|"retweet"]` con `aria-label` **localizado**: `"104 Me gusta. Me gusta"`, `"44 Respuestas. Respuesta"`, `"129 reposts. Repostear"` |
| Foto | `[data-testid="tweetPhoto"] img` |
| Vídeo | `[data-testid="videoComponent"]` / `[data-testid="videoPlayer"]` |
| Contexto social | `[data-testid="socialContext"]` (p. ej. `"SyR reposteó"`) |

- **No** existe `data-testid="views"` ni contadores por `testid` propio: hay que parsear el primer número del
  `aria-label`, que cambia con el idioma de la UI. El `datetime` del `<time>` sí es ISO UTC fiable.
- Tampoco existen los testids `UserName` ni `User-Name-Text`: el correcto es **`User-Name`**.

## 8. Riesgos e hipótesis abiertas

1. **Codificación**: las respuestas llegan con `accept-encoding: gzip, deflate, br, zstd`. Confirmar en
   Firefox (E2E) que `filterResponseData` entrega bytes ya decodificados con `zstd`; si no, el
   `TextDecoder` produce basura. **HIPÓTESIS** (no verificable fuera de Firefox).
2. **`queryId` volátil**: cambia con los despliegues; usar comodín y leer la operación del path.
3. **Tombstones**: forma documentada pero no observada. Fixture marcada como sintética.
4. **`quote_count`/otros contadores**: en alguna respuesta la herramienta de captura redactó valores
   numéricos; en las fixtures se sustituyeron por `0` (anotado en cada `meta.json`).
5. **Idioma de la UI** afecta a los `aria-label` del DOM (contadores). Parsear el primer número, no la palabra.
6. **Citas sin `quoted_status_result`**: hay que tolerar `original` incompleto.
