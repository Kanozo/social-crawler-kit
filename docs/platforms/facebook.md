# Facebook — ✅ en producción (extraído del código v2.16)

## Dominios y permisos
`*.facebook.com`, `*.fbcdn.net` (medios y subtítulos). `ALLOWED_HOSTS`: facebook.com, www./m./web.facebook.com, fb.com, fb.watch, fbcdn.net.

## Vías de captura
- **Red** (POST): `https://*.facebook.com/{api/graphql,batched_sidecar,webgraphql,graphql}*`.
  Nombre de operación en el **cuerpo** (`fb_api_req_friendly_name`), con `doc_id` en la URL como respaldo.
  Operaciones ignoradas por defecto: `MAWVerifyThreadCutover_ContactCapabilities2Query`, `OhaiWebClientMessengerConfigsQuery` (mensajería).
- **DOM**: `<script type="application/json">` con nodos `Story` (`post_id` + `comet_sections`), nodos de Reel planos (`short_form_video_context`, `fb_reel_react_button`, `creation_story`, `video`, `feedback+post_id`) e índice de actores/miniaturas de la página.

## Formas de respuesta
JSON o NDJSON (`GraphQLParser.parse`). Visor de Reels (`FBUnifiedVideoContainerQuery`): stream incremental con `$defer$`/`$stream$` → `ReelsParser` (fusiona por `post_id`).
Cinco patrones de extracción en `PostExtractor.extract`: SERP, highlights, edges relay, nodo único `data.node`, fallback DFS.

## Identidad y dedup
`post_id`; para **reels** el id de **vídeo** (`/reel/<id>`) y la clave `fb-reel:<id>`. Resto: URL canónica sin query ni barra final.

## Superficies (`_detectSurface` / `HtmlUrlClassifier`)
feed, timeline, group, profile, page, search, video, post, `fb Reels`.

## Salida legacy (CONGELADA — contrato con *reaper*)
`id, posted_at (La Habana), post_url, permalink_url, author{id,name,url,avatar,…}, text, attachments[], comments[],
reaction_count, share_count, comments_count, reactions[], hashtags, mentions, group, original_post, is_sponsored,
surface, graphql_operation`. Fichero Telegram: `fb-<id>.json`.

## Casos límite conocidos
Tarjetas vacías (se envía solo el enlace), reels sin autor, `posted_at` ausente en tarjetas de Reels, comentarios en operaciones separadas,
shares donde el contenido real llega en `attached_story` (`_promoteSelfAttachedPost`).

## Fragilidad
Alta: nombres de nodos Relay (`comet_sections.*`) cambian sin aviso. Los fixtures de esta plataforma son críticos para detectar regresiones.
