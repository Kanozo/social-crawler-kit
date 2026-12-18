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

## DOM de navegación (SPEC-034 §4.2 — recon en curso)

> Regla: los selectores usan `role`/`aria-*`, no clases ofuscadas. Los que no
> tengan fixture quedan como hipótesis (❓) y **no se implementan** (Art. VIII).

### Sin sesión — muro de login (✅ verificado, fixture `login-wall.html`)

Capturado 2026-12-18 en Chromium sin sesión (sandbox), saneado con
`sanitize-fixture.mjs` (modo HTML). Hallazgos:

- `<form id="login_form" method="POST" novalidate>` — id estable, único en la página.
- Campo correo: `input[name="email"]` (`autocomplete="username webauthn"`).
- Botones identificables por `aria-label`: «Log in», «Create new account».
- **No existe** `div[role="feed"]` ni `div[role="article"]` fuera de sesión.
- Implicación para el motor: sin sesión, `getScrollContainer`/ítems no resuelven
  → `no_container`/`end_of_feed` y la tarea termina (SPEC-034 §4.6). El login
  **no se automatiza** (Art. X). `#login_form` sirve como marcador estable de
  «sin sesión» (no confundir con `blocked`: checkpoint/captcha sí es bloqueo).

### Feed del home (⏳ pendiente de sesión del propietario)

- Hipótesis (❓): contenedor `div[role="feed"]`, ítem `div[role="article"]`.
- Verificación y operaciones GraphQL (`fb_api_req_friendly_name`): runbook
  `scripts/recon-facebook.sh` (pasos `home` → `groups` → `group-feed` →
  `destination <url>`), que registra HTML y red por superficie en `tmp-recon/`.

### Menú «Grupos» y buscador (⏳ pendiente de sesión)

- Hipótesis (❓): enlace `a[href*="/groups"]` en la nav lateral; buscador con
  `input[type="search"]`; resultado `a[href="/groups/<id>"]`.
- Restricción RF-6: solo controles del sitio; nunca se fabrica `/groups/<id>`.

### Página pública (destino configurado) (⏳ pendiente de sesión)

- Hipótesis (❓): contenedor distinto del feed (`[role="main"]` propio).
- La URL la aporta el propietario (excepción ADR-010 §1b).

### Bloqueo (⏳ pendiente)

- Marcadores de checkpoint/captcha/«actividad inusual»: solo se codifican los
  que aparezcan de verdad (`blocked.html`); si no aparecen, fixture sintética
  `synthetic:true`. «Something went wrong» NO es bloqueo (stalled/error).
