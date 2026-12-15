# YouTube — ❓ HIPÓTESIS (sin verificar en tráfico real)

> Verificar con `/recon youtube` antes de implementar. Spec: SPEC-020.

## Dominios y permisos (hipótesis)
`www.youtube.com`, `m.youtube.com`, `music.youtube.com` (decidir alcance); API `https://www.youtube.com/youtubei/v1/*`.

## Vías de captura
- **Red** (POST JSON): `youtubei/v1/browse`, `search`, `next` (relacionados y comentarios por continuación), `player` (metadatos).
- **DOM/SSR**: `ytInitialData` y `ytInitialPlayerResponse` en el HTML inicial.

## Forma esperada (a confirmar)
Árboles de *renderers* (`videoRenderer`, `richItemRenderer`, `lockupViewModel`, `shortsLockupViewModel`, `commentViewModel`…) con `videoId`, `title.runs`, `ownerText`, `viewCountText`, `publishedTimeText` (relativo), `lengthText`. Los nombres cambian con frecuencia.

## Mapeo propuesto a `post@2`
`id = videoId` · `url = https://www.youtube.com/watch?v=<id>` (Shorts: `/shorts/<id>`) · `kind: video` · `metrics.views` parseando textos localizados · `posted_at` solo si hay fecha absoluta (si es relativa → `null`, no inventar).

## Casos límite
Textos de métricas localizados ("1,2 M"), fechas relativas, anuncios, Shorts, directos/estrenos, vídeos privados/eliminados.

## Fixtures
Ninguno todavía.
