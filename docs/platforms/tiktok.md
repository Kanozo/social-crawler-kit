# TikTok — ❓ HIPÓTESIS (sin verificar en tráfico real)

> Verificar con `/recon tiktok` antes de implementar. Spec: SPEC-020.

## Dominios y permisos (hipótesis)
`www.tiktok.com` y subdominios; medios en dominios CDN (solo URLs).

## Vías de captura
- **Red**: GET con parámetros firmados (p. ej. `/api/recommend/item_list/`, `/api/post/item_list/`, `/api/search/general/full/`, `/api/comment/list/`).
- **DOM/SSR**: estado inicial en `__UNIVERSAL_DATA_FOR_REHYDRATION__`.

## Forma esperada (a confirmar)
`itemList[]`/`item_list[]` con `id`, `desc`, `createTime` (epoch s), `author{uniqueId,nickname,avatarThumb,verified}`, `stats{diggCount,commentCount,shareCount,playCount,collectCount}`, `video{cover,playAddr}`, `textExtra[]` (hashtags/menciones).

## Mapeo propuesto a `post@2`
`id` · `url = https://www.tiktok.com/@<uniqueId>/video/<id>` · `kind: video` · `metrics.likes=diggCount, replies=commentCount, shares=shareCount, views=playCount, saves=collectCount` · `posted_at = createTime`.

## Casos límite
Anti-automatización fuerte: reconocimiento muy cauteloso (Art. X, parar ante bloqueo). Contenido restringido por región, duetos/stitches, anuncios.

## Fixtures
Ninguno todavía.
