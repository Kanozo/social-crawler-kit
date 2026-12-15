# Reddit — ❓ HIPÓTESIS (sin verificar en tráfico real)

> Verificar con `/recon reddit` antes de implementar. Spec: SPEC-020.

## Dominios y permisos (hipótesis)
`www.reddit.com`, `old.reddit.com` (y `*.reddit.com`); medios en `i.redd.it`/`v.redd.it`/`preview.redd.it` (solo URLs, no se descargan).

## Vías de captura
- **DOM**: la UI nueva usa elementos personalizados `shreddit-post` (atributos como permalink, autor, puntuación, nº de comentarios, fecha) y carga más contenido con parciales HTML.
- **Red**: parciales `/svc/shreddit/...` (HTML) y GraphQL propio; la UI clásica y las URL con sufijo `.json` devuelven JSON.
- Decidir en el reconocimiento qué vía es más estable (probable: DOM + JSON clásico).

## Forma esperada (a confirmar)
JSON clásico: `data.children[].data` con `name` (t3_…), `id`, `title`, `selftext`, `author`, `subreddit`, `permalink`, `created_utc`, `score`, `num_comments`, `url`, `over_18`, `is_video`, `media`, `crosspost_parent_list`.

## Mapeo propuesto a `post@2`
`id` · `url = https://www.reddit.com` + `permalink` · `text = title + selftext` · `context = {type:"community", name:subreddit}` · `metrics.likes = score`, `replies = num_comments` · `original` desde crosspost.

## Casos límite
Posts eliminados/removidos, NSFW, anuncios (`promoted`), crossposts, comentarios (hilo) y sus profundidades.

## Fixtures
Ninguno todavía.
