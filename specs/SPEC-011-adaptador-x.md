# SPEC-011 — Adaptador X (Twitter)

- **Estado:** hecha (T1–T6). Captura por red cableada; escáner DOM listo y probado con jsdom. Pendiente follow-up: handler genérico `SC_DOM` en background (hoy los posts DOM no llegan al pipeline) y corregir la firma de emisión del escáner de Bluesky.
- **Depende de:** SPEC-003 (contrato de adaptador), SPEC-004 (sinks), SPEC-010 (patrón Bluesky)
- **ADR relacionados:** ADR-001, ADR-002, ADR-004
- **Agentes:** architect · implementer · qa-tester
- **Evidencia:** `docs/platforms/x.md`, `tests/fixtures/x/`

## 1. Contexto y problema

X es una de las fuentes principales de Social Crawler y la primera red con API GraphQL **POST** y
respuestas profundamente anidadas. La forma real cambió respecto a las hipótesis iniciales: los autores
ya no traen `legacy` (usan `core`), la operación de perfil es `UserOriginalsTimeline` y los módulos de
conversación anidan los tweets sin envoltorio `content`. Esta spec fija el contrato verificado.

## 2. Objetivos

- Adaptador `x` que capture tweets públicos por **red** (GraphQL) con un único lector genérico.
- Fallback por **DOM** para cuando la red no exponga el cuerpo (p. ej. respuesta cacheada).
- Normalizar a `post@2` válido: texto, autor, métricas, media, hashtags, menciones, reply/quote/repost.
- Tolerar cambios de `queryId`, envoltorios y campos ausentes sin lanzar nunca.

## 3. Fuera de alcance

- DMs, notificaciones, listas, bloqueos, espacios, streams en tiempo real.
- Descarga de medios: solo se guardan URLs (Art. I).
- Perfiles completos: solo lo que viene con el tweet.
- `TweetResultByRestId` y `UsersByRestIds` (vistos, no analizados): no se parsean en esta spec.

## 4. Diseño

### 4.1 Identidad de la plataforma

| Campo | Valor |
|---|---|
| `id` | `x` |
| `label` | `X (Twitter)` |
| `hosts` | `["x.com", "twitter.com"]` |
| `filePrefix` | `x` |
| `linkOnly` | `false` |

### 4.2 Captura por red

```js
network: {
  urls: [
    "https://x.com/i/api/graphql/*",
    "https://twitter.com/i/api/graphql/*"
  ],
  methods: ["POST"],
  ignored: [
    "https://x.com/i/api/1.1/graphql/viewer_context.json"
  ],
  operation: function (details) { /* 2.º segmento tras /graphql/ */ }
}
```

- El comodín `*` de `urls` cubre el `queryId` (volátil). **No** se puede filtrar por nombre de operación
  en la URL del manifest, así que el filtro fino (lista de operaciones conocidas) se aplica en `parse`/`extract`.
- El filtro por subcadena del nombre de operación capturaría bundles `.js` de `abs.twimg.com`; el patrón
  `/i/api/graphql/` lo evita.
- `operation(details)`: `https://x.com/i/api/graphql/<qid>/HomeTimeline` → `"HomeTimeline"`; si no encaja → `"unknown"`.

### 4.3 Envoltorios y recorrido (`parse` + `extract`)

`parse(raw, ctx)` → `{ kind: "json", fragments, raw }`. X devuelve JSON (no NDJSON), pero se acepta NDJSON
por robustez (mismo patrón que SPEC-010).

`extract(fragments, ctx)` recorre el JSON con **DFS iterativo** y recoge:

1. `…tweet_results.result` (tweets en items y en módulos).
2. `…legacy.retweeted_status_result.result` (original del retuit).
3. `…quoted_status_result.result` (cita), solo para hidratar `original`.
4. `…note_tweet.note_tweet_results.result` y `…core.user_results.result` se leen **desde** el tweet, no se
   emiten como nativos.

Reglas:
- `result.__typename === "TweetWithVisibilityResults"` → desenvolver `.tweet`.
- `result.__typename === "TweetTombstone"` → descartar (marcar en `diagnostics`).
- Un nativo por tweet contenedor, con la forma `{ tweet, promoted, operation, surface }`, donde `tweet`
  es el objeto `Tweet` real (el `post@2.native` de §4.4 será `sobre.tweet`), `promoted` indica
  `itemContent.promotedMetadata` y `surface` sale de la operación (`feed`/`search`/`profile`/`detail`/`unknown`).
- No se desciende dentro de `legacy.retweeted_status_result`, `quoted_status_result`, `note_tweet` ni `core`:
  el original de un retuit y el tweet citado no se emiten como nativos independientes.
- Se deduplican los `rest_id` repetidos **dentro de la misma respuesta** (se conserva el primero); el dedup
  entre respuestas es del pipeline (`SC.pipeline`).

### 4.4 Mapeo a `post@2`

| Campo | Fuente | Notas |
|---|---|---|
| `platform` | — | `"x"` |
| `id` | `rest_id` | string numérica |
| `key` | — | `"x:<rest_id>"` |
| `url` | — | `https://x.com/<autor>/status/<rest_id>` |
| `kind` | ver 4.5 | |
| `text` | `note_tweet…text` ‖ `full_text` | retuit: texto del original |
| `lang` | `legacy.lang` | `null` si falta |
| `posted_at` | `legacy.created_at` | parseo manual con offset (4.6) |
| `sponsored` | — | `true` si `itemContent.promotedMetadata` |
| `author` | `core.user_results.result` | ver 4.7 |
| `metrics.*` | `legacy.*_count`, `views.count` | `views` es **string** → `Number()` si es dígito; si no, `null` |
| `media[]` | `extended_entities.media` ‖ `entities.media` | ver 4.8 |
| `hashtags[]` | `entities.hashtags[].text` | |
| `mentions[]` | `entities.user_mentions[]` | `{ id: id_str, handle: screen_name, name, url }` |
| `reply_to` | `legacy.in_reply_to_*` | `{ key: "x:<id>", url: "https://x.com/<screen>/status/<id>" }` |
| `original` | `quoted_status_result.result` ‖ `legacy.quoted_status_id_str` | `{ platform:"x", id, url, text, posted_at }` |
| `source` | `ctx` | `{ surface, via, operation, page_url }` |
| `native` | tweet contenedor | sin cabeceras ni cookies |

### 4.5 `kind` (precedencia)

1. `legacy.retweeted_status_result` → `"repost"`
2. `legacy.in_reply_to_status_id_str` → `"reply"`
3. `legacy.is_quote_status` (con o sin `quoted_status_result`) → `"quote"`
4. resto → `"post"` (un tweet con vídeo sigue siendo `"post"`; el vídeo va en `media[]`)

### 4.6 Fecha (`posted_at`)

Formato real: `"Thu Nov 19 13:13:25 +0000 2026"`. **No** usar `Date.parse` (ambiguo entre motores).

- Parsear día, mes (mapa de 3 letras), hora, minuto, segundo, año y **offset** (`±HHMM`).
- Construir con `Date.UTC(...)` y restar el offset para obtener UTC real.
- Salida: ISO-8601 UTC (`toISOString()`); si no encaja el formato → `null`.
- No se asume zona `America/Havana`: X entrega el offset explícito.

### 4.7 Autor

`result.core.user_results.result`:

| Campo post@2 | Fuente |
|---|---|
| `id` | `rest_id` |
| `handle` | `core.screen_name` |
| `name` | `core.name` |
| `url` | `https://x.com/<core.screen_name>` |
| `avatar` | `avatar.image_url` |
| `verified` | `is_blue_verified === true` ‖ `verification.verified === true` |

Retuit: el autor es el del **original** (`retweeted_status_result.result.core.user_results.result`).
Si falta `core`/`user_results` → `author: null` y el post se descarta en `validate`.

### 4.8 Media

| `legacy` type | post@2 `type` | `url` | extras |
|---|---|---|---|
| `photo` | `image` | `media_url_https` | `width/height` de `original_info`; `thumbnail_url` = mismo URL con `&name=small` si aplica |
| `video` | `video` | mp4 de mayor `bitrate` | `duration_ms` = `video_info.duration_millis`; `thumbnail_url` = `media_url_https` |
| `animated_gif` | `gif` | único mp4 | `thumbnail_url` = `media_url_https` |

- Descartar variantes `application/x-mpegURL` (HLS).
- Sin `video_info` utilizable → `url: null` (no inventar).
- `alt`/`title` = `null` (no vienen en el JSON observado).

### 4.9 `validate` y `dedupKey`

- `validate(post)`: exige `id` no vacío, `key === "x:" + id`, `url` con `/status/<id>`, `author.handle`
  no vacío y `text` o `media.length > 0`. Un tweet solo con enlace (sin texto ni media) sigue siendo válido
  si `is_quote_status` es `true`.
- `dedupKey(post)` → `"x:" + post.id`. Para retuits la clave es la del **contenedor** (cada retuit es un
  post distinto en el feed); el contenido es el del original.

### 4.10 DOM (`dom.scan`)

- `matches`: `["https://x.com/*", "https://twitter.com/*"]`.
- Recorrer `article[data-testid="tweet"]`; por cada uno:
  - `text` de `[data-testid="tweetText"]`. `innerText` (no `textContent`).
  - autor: `[data-testid="User-Name"]` → primera línea `name`, `@handle` del primer `a[href^="/"]`.
  - permalink y `posted_at`: `a[href*="/status/"]` + `time[datetime]` (ISO UTC ya).
  - contadores: primer número del `aria-label` de `[data-testid="like"|"reply"|"retweet"]`;
    sin `views` en DOM.
  - media: `[data-testid="tweetPhoto"] img` (image) y `[data-testid="videoComponent"]` (video, sin URL de fichero).
  - `socialContext` indica retuit/recomendación → `diagnostics`, no `kind`.
- Los selectores son **verificados** (2026-11-19) salvo los de vídeo en DOM, que se marcan como hipótesis
  hasta probarlos en Chromium.

- **Contrato de emisión (T5):** el escáner llama a `emit(posts)` **una sola vez** con el array de posts planos (mismo contrato que FB/IG en `content-script.js`) y **no** devuelve valor; así se evita el envío doble que provocaría el `if (Array.isArray(posts))` del content script. Forma del post plano: `{ platform:"x", via:"dom", id, url, text, author:{name,handle}, posted_at, metrics:{likes,replies,reposts,quotes,views,shares,saves}, media:[{type,url}], socialContext }`.
- **Contadores:** `aria-label` localizado → primer número + sufijo de escala (`mil`/`k`/`m`) con `\b` para no confundir "Me gusta" con el sufijo "M". `"104 Me gusta"`→104, `"1.234"`→1234, `"1,2 mil"`→1200.
- **Gap (follow-up, fuera de esta spec):** (1) no existe aún handler `SC_DOM` en `background.js`, así que los posts DOM (X y Bluesky) se emiten pero no entran al pipeline; (2) el escáner de Bluesky (`SPEC-010`) usa `emit("SC_DOM", post)`, firma incompatible con `content-script.js`.

## 5. Requisitos

- **RF-1** `parse` devuelve `{kind, fragments, raw}` y nunca lanza.
- **RF-2** `extract` recorre con DFS iterativo (sin recursión) y devuelve `{natives, comments: [], diagnostics}`.
- **RF-3** Desenvuelve `TweetWithVisibilityResults` y descarta `TweetTombstone`.
- **RF-4** `extract` emite **un** nativo por tweet contenedor (el original del retuit no se emite aparte).
- **RF-5** `normalize` nunca lanza; devuelve `null` si faltan `rest_id` o autor.
- **RF-6** `kind` sigue la precedencia de §4.5.
- **RF-7** `posted_at` se calcula con parseo manual + offset, sin `Date.parse`.
- **RF-8** `note_tweet` tiene prioridad sobre `full_text`.
- **RF-9** `views.count` (string) → entero; ausente → `null`.
- **RF-10** `dedupKey` = `"x:<rest_id>"`; `validate` aplica §4.9.
- **RF-11** `mentions[]` usa `id_str` cuando existe.
- **RF-12** Media: `photo→image`, `video→video`, `animated_gif→gif`; se elige mp4 (nunca m3u8).
- **RF-13** `sponsored:true` cuando hay `promotedMetadata`.
- **RF-14** `dom.scan` usa `innerText` y parsea el primer número del `aria-label` (independiente del idioma).
- **RNF-1** Todo el camino de error se traga (Art. V): un fixture roto no rompe el lote.
- **RNF-2** Sin dependencias de runtime; scripts clásicos bajo `SC`.

## 6. Criterios de aceptación

- [x] CA-1 `parse`/`extract` sobre `home-timeline.json` devuelven 2 nativos (retuit + tweet con fotos) e ignoran los cursores. → *test unit*
- [x] CA-2 `extract` sobre `tweet-detail.json` devuelve 3 nativos (1 item + 2 módulos) y desenvuelve módulos (`item.itemContent`). → *test unit*
- [x] CA-3 `extract` sobre `user-originals.json` y `search-timeline.json` devuelve 1 nativo cada uno. → *test unit*
- [x] CA-4 `normalize` de los 9 casos de `tweet-cases.json` valida contra `post.v2.schema.json`. → *test con validador del repo*
- [x] CA-5 Retuit: `kind:"repost"`, autor/texto del original y `id` = rest_id del contenedor. → *test unit*
- [x] CA-6 Cita: `kind:"quote"`, `original.id` = quoted rest_id; cita sin resultado → `original.text === null`. → *test unit*
- [x] CA-7 Reply: `kind:"reply"`, `reply_to.key === "x:<in_reply_to_status_id_str>"`. → *test unit*
- [x] CA-8 `note_tweet`: `text` = texto largo (315 chars) y no el `full_text` truncado (300). → *test unit*
- [x] CA-9 Media: `image`/`video`/`gif` con `url` no nula y sin variantes m3u8; 4 fotos → 4 items. → *test unit*
- [x] CA-10 `posted_at` de `"Thu Nov 19 13:13:25 +0000 2026"` === `"2026-11-19T13:13:25.000Z"`; fechas inválidas → `null`. → *test unit*
- [x] CA-11 Autor nuevo (`core`, `avatar`, `verification`, `relationship_counts`): `handle` y `avatar` correctos; ya no se lee `legacy`. → *test unit*
- [x] CA-12 `views.count` `"1792"` → `1792`; `views.state:"Enabled"` → `null`. → *test unit*
- [x] CA-13 Tombstone sintético: `extract` no emite nativos. → *test unit*
- [x] CA-14 `dedupKey` estable y `validate` rechaza nativo sin `rest_id`/autor. → *test unit*
- [x] CA-15 `dom.scan` sobre HTML real: 1 tweet con texto, autor, permalink, `datetime` y contadores (aria-label en español). → *test jsdom*
- [x] CA-16 `manifest.json` declara hosts/script/content_scripts de X y `web-ext lint` sigue en 0 errores. → *comando*

## 7. Plan de tareas

1. [x] **T1 — Esqueleto del adaptador**: `src/lib/platforms/x/index.js` con `id/label/hosts/network/operation/filePrefix/linkOnly`, stubs puros y registro en `SC.registry`. Tests: registro + operación del path + `ignored`. (~6)
2. [x] **T2 — `parse` + `extract` (DFS)**: recorrido de items, módulos, cursores, desenvolver visibilidad, descartar tombstones, marcar promocionados. Tests sobre las 4 fixtures de envoltorio. (~10)
3. [x] **T3 — `normalize`**: id/key/url, autor nuevo, métricas (incl. views string), media (3 tipos), hashtags/menciones, `source`, `native`. Tests con `tweet-cases`. (~14)
4. [x] **T4 — Especiales**: retuit, cita (con y sin resultado), reply, `note_tweet`, `sponsored`, fecha con offset. (~10)
5. [x] **T5 — DOM**: `dom.scan` con los selectores verificados y parseo de `aria-label`. Tests con jsdom. (~6)
6. [x] **T6 — Integración y manifest**: validación contra `post.v2.schema.json`, hosts en `manifest.json`, orden de scripts, `content_scripts.matches`. (~6)

Cada tarea deja `npm test` en verde y termina con commit convencional en español. Si T3–T4 crecen, se
parten: la spec no debe superar ~8 tareas.

## 8. Estrategia de pruebas

| Capa | Qué | Dónde |
|---|---|---|
| Unit | `parse`/`extract`/`normalize`/`validate`/`dedupKey`/fecha | Node (`node --test tests/`) |
| Fixtures | `home-timeline`, `tweet-detail`, `user-originals`, `search-timeline`, `tweet-cases`, `tweet-tombstone` | `tests/fixtures/x/` |
| DOM | `dom.scan` con jsdom sobre HTML de un tweet | Node |
| Esquema | `post@2` con el validador del repo | Node |
| E2E | Firefox + `web-ext run`: captura real en `x.com/home` | Manual |

Fixtures obligatorias incluidas; los `meta.json` documentan recortes, derivaciones y la única fixture
sintética (tombstone).

## 9. Riesgos y preguntas abiertas

| Riesgo | Impacto | Mitigación |
|---|---|---|
| `queryId` cambia | Se deja de capturar | Comodín en URL + operación del path; sin lista fija de queryIds |
| Cuerpo con `zstd` | `TextDecoder` basura si Firefox no decodifica | Verificar en E2E de Firefox; si falla, spec aparte para descompresión |
| Bundles `.js` con el nombre de la operación | Capturas inútiles | Filtro `/i/api/graphql/` (verificado) |
| Estructura anidada nueva | Extractor rompe | DFS genérico por `tweet_results` + tolerancia a campos ausentes |
| Retuits repetidos del mismo original | Varias entradas del mismo contenido | Clave por contenedor (documentado); el pipeline deduplica por `key` |
| `aria-label` localizado (DOM) | Contadores mal leídos | Parsear primer número, nunca la palabra |
| Tombstone no observado | Forma incierta | Fixture sintética marcada; tolerar ausencia |
| Autor sin `legacy` en despliegues futuros | Cambio de forma | Leer `core` con fallback a `legacy` si apareciera |

Preguntas abiertas:
- ¿Se quiere `views` en el DOM? Hoy no existe testid; quedaría `null`.
- ¿Descartar anuncios o solo marcarlos? Se decide **marcarlos** (`sponsored`) y que el sink decida.

## 10. Registro

- 2026-11-19 — Creada por el architect con hipótesis (sin tráfico real).
- 2026-11-19 — **Recon hecho**: operaciones y queryIds reales, autor con `core`, retuits con
  `retweeted_status_result`, `note_tweet`, GIF, promocionados, `views.count` string y selectores DOM.
  Spec reescrita contra la evidencia; fixtures reales en `tests/fixtures/x/`. Estado: aprobada.
- 2026-11-19 — **T1 y T2 hechas** (implementer). T1: esqueleto del adaptador (`c8a71d2`). T2: `parse` (JSON +
  tolerancia NDJSON) y `extract` con DFS iterativo sobre `itemContent.tweet_results` (items y módulos),
  sin descender a `retweeted_status_result`/`quoted_status_result`/`note_tweet`/`core`, desenvolviendo
  `TweetWithVisibilityResults`, descartando `TweetTombstone` y deduplicando por `rest_id` dentro de la
  respuesta. Nativo = `{ tweet, promoted, operation, surface }`. CA-1/CA-2/CA-3 cubiertos por
  `tests/unit/x-extract.test.mjs`.
- 2026-11-20 — **T3 y T4 hechas** (implementer). `normalize` completa: id/key/url, autor nuevo (`core`/`avatar`/`verification`),
  métricas (incl. `views.count` string→int), media (3 tipos), hashtags, menciones como objetos, `reply_to`,
  `original`, `source`, `native`. `validate` y `dedupKey` implementados. `parseXDate` corregido (parse manual
  con offset, sin `Date.parse`). Retuit: autor/texto del original, `kind:"repost"`. Cita: `original` poblado o
  `null`. Reply con `reply_to.key`. `note_tweet` prioritario sobre `full_text`. `sponsored` de `promotedMetadata`.
  CA-4 a CA-14 cubiertos por `tests/unit/x-normalize.test.mjs` (35 tests).
  ⚠️ **Nota**: este commit (0c4cf33) incluye además archivos no relacionados: `api/` completo,
  `docs/platforms/fixture-guide.md`, `src/lib/platforms/bluesky/README.md`, `specs/SPEC-014`,
  `src/background.js`, `src/manifest.json`, `src/popup.js`, `src/popup.html`, `src/lib/sinks/sink-telegram.js`,
  `src/lib/core/registry.js`. Solo `src/lib/platforms/x/index.js` y `tests/unit/x-normalize.test.mjs`
  son relevantes para T3/T4.

- 2026-11-23 — **T5 y T6 hechas** (implementer, commit `eb03e2e`). T5: `dom.scan` con selectores verificados (`article[data-testid="tweet"]`, `[data-testid="User-Name"]`, `tweetText`, `time[datetime]`, contadores por `aria-label`), emite `emit(postsArray)` una vez; 14 tests jsdom en `tests/unit/x-dom.test.mjs`. T6: `manifest.json` declara `https://x.com/*` y `https://twitter.com/*` (permissions + content_scripts) y carga `lib/platforms/x/index.js` en background.scripts; `tests/unit/background-interceptor.test.mjs` habilita `x` en `testConfig` (4 listeners). Suite 542/542; `web-ext lint` 0 errores. **Gaps documentados** en §4.10: handler `SC_DOM` inexistente y firma del escáner de Bluesky.
