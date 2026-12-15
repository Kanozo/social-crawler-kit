# Instagram — ✅ en producción (extraído del código v2.16)

## Dominios y permisos
`*.instagram.com` (+ `instagr.am` en `ALLOWED_HOSTS`).

## Vías de captura
- **Red** (POST): `https://*.instagram.com/api/graphql*` y `https://*.instagram.com/graphql/*`.
- **DOM**: `<script type="application/json">`; búsqueda recursiva por **firma de campos**: `pk|code|id numérico` + `media_type|image_versions2|display_uri|video_versions`. Acepta el envoltorio SSR `if_not_gated_logged_out`, el nodo directo y `{media}`.

## Identidad
`id = pk`, `code` (shortcode), `post_user_id = "<user_pk>_<media_pk>"`. Permalink canónico `https://www.instagram.com/p/<code>/` (Reels: `/reel/<code>/`).
`taken_at` ausente en items de feed → decodificar desde `pk` (epoch IG 1314220021721).

## Reglas al recorrer
Saltar siempre `carousel_media`, `comments_connection`, `polaris_ordered_timeline_connection`. Tope de 10 nodos por bloque. Dedup por `pk` en el bloque y por clave en el dispatcher.

## Salida legacy (CONGELADA)
`platform:"instagram", status, error, raw_data_available, final_url, post_url, scraped_at, code, id, post_user_id, permalink_url, posted_at,
user{id,username,full_name,profile_pic_url,is_verified,is_private}, location, thumbnail, caption(accessibility), like_count, comment_count, link, text,
media_type, image_versions, video_versions, tagged_users, comments, feed, __typename, carousel_media_count?`. Fichero: `ig-<id>.json`.

## Casos límite
Sin sesión no hay métricas; miniatura de reels con búsqueda jerárquica y escaneo profundo; si la normalización falla se envía solo la URL (`capture_failed`).
