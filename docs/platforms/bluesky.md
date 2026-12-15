# Bluesky — ❓ HIPÓTESIS (sin verificar en tráfico real)

> Todo lo de abajo es conocimiento previo del protocolo AT. Verificar con `/recon bluesky` antes de implementar.
> Es la red **más fácil** (API pública y documentada) → primera en implementarse para validar la arquitectura (SPEC-010).

## Dominios y permisos (hipótesis)
- App: `bsky.app`. API (XRPC): `public.api.bsky.app` y `api.bsky.app` (sin sesión), y con sesión el **PDS del usuario**
  (`*.host.bsky.network`, `bsky.social`, o un PDS propio). Un PDS propio **no se puede cubrir** sin `<all_urls>` → limitación a documentar.
- Permisos de host propuestos: `https://bsky.app/*`, `https://*.bsky.app/*`, `https://*.bsky.network/*`, `https://bsky.social/*`.

## Vías de captura
- **Red**: **GET** `…/xrpc/<NSID>?…` con respuesta JSON simple. El nombre de operación = NSID (en el path).
  NSIDs probables: `app.bsky.feed.getTimeline`, `getAuthorFeed`, `getPostThread`, `getPosts`, `getFeed`, `getListFeed`, `searchPosts`, `getActorLikes`, `getQuotes`.
- **DOM**: probablemente innecesario (la app renderiza desde XRPC).

## Forma esperada
- Feeds: `feed[].post` (+ `reply`, `reason` para reposts). Hilos: `thread.post` / `replies[]`.
- `post`: `uri` (`at://<did>/app.bsky.feed.post/<rkey>`), `cid`, `author{did,handle,displayName,avatar,labels}`, `record{text,createdAt,facets,embed,langs,reply}`,
  `embed` (vista: `images#view`, `video#view`, `external#view`, `record#view`, `recordWithMedia#view`), `replyCount`, `repostCount`, `likeCount`, `quoteCount`, `indexedAt`.
- `facets[].features[]`: `app.bsky.richtext.facet#tag` (hashtag), `#mention` (did), `#link`.

## Mapeo propuesto a `post@2`
`id = rkey` (o `uri` completo como clave estable) · `url = https://bsky.app/profile/<handle|did>/post/<rkey>` · `posted_at = record.createdAt` ·
`metrics.likes/replies/reposts/quotes` directos · `media` desde `embed` · `original` desde `embed.record` · `reply_to` desde `record.reply.parent`.

## Casos límite a comprobar
Posts bloqueados/no encontrados (`#blockedPost`, `#notFoundPost`), reposts (`reason`), etiquetas de contenido, handles que cambian (clave por **did+rkey**), múltiples apariciones del mismo post en feeds distintos.

## Estado de fixtures
Ninguno todavía → ver `tests/fixtures/bluesky/` tras `/recon`.
