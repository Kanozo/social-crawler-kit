# SPEC-021 — Adaptador Mastodon

- **Estado:** en curso (T1–T6 hechas y CA-7 revisado 2026-12-07; pendiente E2E en Firefox y evidencia real de CW/búsqueda)
- **Depende de:** SPEC-020 (proceso), SPEC-003 (contrato de adaptador), SPEC-004 (sinks), SPEC-010 (patrón probado)
- **ADR relacionados:** ADR-002 (`post@2`), ADR-004 (captura pasiva). ADR-009 (hosts opcionales) **no aplica en fase 1**: ver §4.1.
- **Agentes:** architect · platform-recon · implementer · parser-dev · qa-tester · reviewer
- **Ficha:** `docs/platforms/mastodon.md` (verificada parcialmente 2026-12-02)

> **Art. VIII:** tras el recon parcial del 2026-12-02, los endpoints y formas de §4.2–§4.5 están
> respaldados por **cuerpos reales** saneados en `tests/fixtures/mastodon/` (6 fixtures). Lo que no se
> observó (búsqueda con cuerpo, CW/`spoiler_text`, `timelines/public`, `private`/`direct`, `video`/`audio`)
> sigue marcado como **❓ hipótesis** y no debe implementarse a ciegas.

## 1. Contexto y problema

Mastodon es la primera red del nivel 2. Es federado: cada instancia tiene su propio host y su propia API, y el mismo post puede verse desde varias instancias. La UI web oficial consume la API REST documentada; si la extensión lee esas respuestas, puede capturar los posts que el usuario ya está viendo sin hacer peticiones propias (Art. I).

Los riesgos propios son: hosts arbitrarios (permisos), estados con visibilidad `private`/`direct` (Art. III), HTML en `content`, `reblog`/`quote` anidados y deduplicación entre instancias.

## 2. Objetivos

- Capturar pasivamente estados **públicos y no listados** visibles en la UI web de las instancias configuradas.
- Normalizarlos a `social-crawler/post@2` con autor, texto, media, hashtags, menciones, métricas y relación (`reply`/`repost`/`quote`).
- Deduplicar por la **URI global** del estado (`mastodon:<uri>`), no por el `id` local de la instancia.
- Excluir mensajes directos y estados solo para seguidores.
- Mantener el core y los contratos sin cambios; si hace falta un permiso nuevo, ADR previo.

## 3. Fuera de alcance

- Publicar, responder, impulsar o seguir cuentas.
- `streaming`/WebSocket, notificaciones, conversaciones y mensajería directa.
- Estados `private` (solo seguidores) y `direct` (mencionados).
- Apps nativas o clientes de terceros: solo se captura lo que pase por la UI web de la instancia configurada.
- Captura DOM (fase 2; esta spec es solo red).
- Instancias no configuradas por el usuario.
- Cambios en `post@2`, sinks o payload legacy.

## 4. Diseño

### 4.1 Hosts y permisos (decidido: opción A)

`config.platforms.mastodon.instances: string[]` guarda los orígenes normalizados (`https://host`, sin barra final).

**Decisión del propietario (2026-12-02):** usa `https://mastodon.social/`; se adopta la **opción A** con host estático `https://mastodon.social/*` en `permissions`. No se añaden hosts opcionales ni se requiere ADR-009 en esta fase. La opción B (instancias arbitrarias) queda como trabajo futuro si el propietario quiere añadir más instancias; entonces se reevalúa con ADR-009 y un *spike* en Firefox MV2.

Regla: nunca `<all_urls>`; el host estático es el de la instancia decidida.

### 4.2 Vías de captura (red; verificado parcialmente 2026-12-02)

La UI web usa la API REST de la instancia. Todas las respuestas observadas son **GET** con
`application/json; charset=utf-8`; no se observó NDJSON ni envoltorios. Endpoints reales:

| Endpoint | Método | Query observada | Devuelve | Uso |
|---|---|---|---|---|
| `/api/v1/timelines/home` | GET | `exclude_direct=true` | `Status[]` | Timeline del usuario (requiere sesión; la UI web la envía) |
| `/api/v1/timelines/tag/:tag` | GET | `local=false` | `Status[]` | Timeline de una etiqueta |
| `/api/v1/statuses/:id` | GET | — | `Status` | Detalle de un estado |
| `/api/v1/statuses/:id/context` | GET | — | `{ancestors, descendants}` | Hilo/respuestas |
| `/api/v1/accounts/:id/statuses` | GET | `exclude_replies=true&exclude_direct=true` | `Status[]` | Perfil |
| `/api/v1/trends/statuses` | GET | — | `Status[]` | Explorar / tendencias |
| `/api/v2/search` | GET | `q`, `resolve=true`, `limit=11` | `{accounts, statuses, hashtags, collections}` | Búsqueda ❓ (endpoint observado; sin fixture de cuerpo) |

Notas:
- **`/api/v1/timelines/public` no se observó.** La UI de “Explorar” usa `trends/statuses`; la timeline
  pública queda **sin verificar** (puede exigir auth o estar deshabilitada en la instancia).
- `trends/statuses` es una vía real y frecuente; se trata como endpoint de primera clase.
- El cuerpo es JSON; no se ha observado NDJSON. Si una instancia devuelve otro formato, `parse` debe
  devolver `[]` sin lanzar.
- Si la instancia responde `401` por exigir autenticación en una timeline pública, no se hace nada: la
  extensión es pasiva y no añade credenciales.
- `methods: ["GET"]`; el nombre de la operación se deduce del path (`timelines/home`, `timelines/tag`,
  `statuses/:id`, `statuses/:id/context`, `accounts/:id/statuses`, `trends/statuses`) para `source.operation`.
- Paginación: cabecera `Link` con `max_id` (next) y `min_id` (prev). La extensión no pagina (Art. I).

### 4.3 Parse

`parse(raw, ctx)`:
- `JSON.parse` del cuerpo. Si falla → `{kind:"unknown", fragments:[], raw}`.
- Array → un fragmento por elemento.
- Objeto con `statuses` (búsqueda) → fragmentos de `statuses`. ❓ El cuerpo de `/api/v2/search` no se
  capturó; la forma `{accounts, statuses, hashtags, collections}` es **hipótesis** y se prueba con un
  fixture sintético mínimo derivado de la documentación, no con datos inventados de más.
- Objeto con `ancestors`/`descendants` (contexto) → fragmentos de ambos.
- Objeto con `id` + `uri` (detalle) → un fragmento.
- Nunca lanza.

### 4.4 Extract

`extract(fragments, ctx)`:
- DFS sobre cada fragmento buscando objetos con forma de `Status`: `id` (string), `uri` (string), `account` (objeto), `created_at` (string) y (`content` o `text`).
- **Visibilidad**: descartar `visibility === "direct"` y `visibility === "private"` (defensa en profundidad; el filtro principal está en `normalize`/`validate`).
- Si el objeto tiene `reblog` o `quote`, se emite el objeto exterior como candidato y **no** se recorre el anidado para candidatos; el anidado se usa en `normalize` como `original`.
- **Regla del wrapper de reblog** (verificada en `home-reblog.json`): el objeto exterior de un reblog
  llega con `url:null`, `content:""` y `uri` terminada en `/activity`. Detectarlo por `reblog` no nulo
  (no por `content` vacío, que también puede ser legítimo). El wrapper **solo aporta el booster**
  (`account`) y su `created_at`; `url`, `text`, `author` e identidad (`uri`) se leen de `reblog`.
  Si `reblog` no tiene `uri` o `account`, el candidato se descarta (no se inventa un post con el wrapper).
- **Quote**: `quote.quoted_status` se usa como `original`; si `quote` no existe o `state !== "accepted"`
  sin `quoted_status`, el estado se trata como post normal.
- Deduplicar candidatos por `uri` dentro de la misma respuesta; en un reblog, la `uri` de dedup es la de
  `reblog.uri`, **no** la del wrapper (`…/activity`).
- Ignorar arrays de `accounts`, `hashtags`, `emojis`, `media_attachments` y `mentions` como candidatos.
- Nunca lanza; devuelve `{natives, comments, diagnostics}`.

### 4.5 Normalize (`Status` → `post@2`)

| Campo `post@2` | Origen Mastodon | Notas |
|---|---|---|
| `schema` | — | `"social-crawler/post@2"` |
| `platform` | — | `"mastodon"` |
| `id` | `status.id` | Id local de la instancia; la identidad global va en `key` |
| `key` | `mastodon:<status.uri>`; en reblog, `mastodon:<reblog.uri>` | Dedup entre instancias; **nunca** la `uri` del wrapper (`…/activity`) |
| `url` | `status.url`; en reblog, `reblog.url` | El wrapper de reblog trae `url:null`; no usar `status.uri` como fallback (daría `/activity`) |
| `kind` | `reblog` → `repost`; `quote` → `quote`; `in_reply_to_id` → `reply`; si no, `post` | |
| `author` | `account`; en reblog, `reblog.account` | `id`, `handle` = `acct`, `name` = `display_name`, `url`, `avatar`, `verified` si existe. El wrapper es el booster, no el autor |
| `text` | `content` sin HTML (o `text` si `content` está vacío); en reblog, `reblog.content`; en quote, `content` **sin** el bloque `<p class="quote-inline">…</p>` | Decodificar entidades; `spoiler_text`/`sensitive` se conservan en `native` |
| `lang` | `language` | Puede ser `null` |
| `posted_at` | `created_at` | Convertir a UTC ISO-8601 (`new Date(...).toISOString()`) |
| `captured_at` | — | `new Date().toISOString()` |
| `metrics` | `favourites_count`, `replies_count`, `reblogs_count`, `quotes_count` | `likes`, `replies`, `reposts`, `quotes`; el resto `null` |
| `media` | `media_attachments[]` | `image`, `video`, `gifv`→`gif`, `audio`; `description`→`alt`; `meta.original`→dimensiones/duración |
| `hashtags` | `tags[].name` | |
| `mentions` | `mentions[]` | `{id, handle: acct, name: username, url}` |
| `reply_to` | — | `null` en fase 1 (el `in_reply_to_id` es local; se conserva en `native`) |
| `original` | `reblog` o `quote.quoted_status` | `{platform:"mastodon", id, url, author, text, posted_at}`; en reblog se usa el `Status` anidado completo |
| `source` | — | `{via:"network", operation:<path>, page_url: ctx.page_url}` |
| `native` | `status` recortado | Sin tokens/cabeceras; conserva `visibility`, `sensitive`, `spoiler_text`, `in_reply_to_id`, `edited_at`, `quotes_count`, `quote_approval`, `tagged_collections`, `application{name,website}`. `indexable`/`feature_approval` viven en `account`, no en `Status` |

Reglas:
- `normalize` nunca lanza; si falta `uri` o `account` en el objeto efectivo (el `reblog` cuando es un
  reblog), devuelve `null`.
- **Reblog**: `url`, `text`, `author`, `uri`/`key` e `id` se toman del objeto `reblog`. El wrapper
  solo aporta el booster y su `created_at` (si se quiere conservar, va en `native.booster`).
- **Quote**: `quote.state` observado `accepted`; se mapea `quote.quoted_status` a `original`. El
  `content` exterior empieza por `<p class="quote-inline">RE: …</p>`, que se elimina antes de
  convertir a texto. Estados sin `quoted_status` se tratan como post normal.
- El texto visible no incluye el `spoiler_text`; el consumidor puede usar `native` si necesita el CW.
- Para `media_attachments` de tipo `unknown`, se omite el adjunto (no se inventa un tipo).

### 4.6 Validate y dedup

- `validate(post)`: exige `id`, `key`, `url`, `author`, `metrics`, `media`, `source`; `url` debe ser URI; rechaza `native.visibility` `private`/`direct`; rechaza estados sin `uri`.
- `dedupKey(post)`: `post.key` (`mastodon:<uri>`).
- El mismo estado visto en dos instancias produce la misma `key`; el `id` local puede diferir y no se usa para deduplicar.

### 4.7 Config, manifest y popup

- `config.platforms.mastodon = { enabled }` en fase 1 (host fijo; `instances` solo si se adopta la opción B).
- Manifest: `https://mastodon.social/*` en `permissions`; sin `<all_urls>` ni permisos dinámicos.
- `filePrefix: "mastodon"`.
- Popup: toggle de plataforma (sin lista de instancias editable en fase 1: el host es fijo).
- `dom: null` en esta fase.

## 5. Requisitos

- **RF-1** Captura pasiva: solo se leen respuestas que la UI web ya solicitó; no se pagina ni se resuelven URLs.
- **RF-2** `parse`/`extract`/`normalize` son funciones puras y no lanzan.
- **RF-3** Dedup global por `uri`; el `id` local no es identidad.
- **RF-4** Excluir `private` y `direct` en extract, normalize y validate.
- **RF-5** El adaptador no importa código de otra plataforma; el HTML→texto sube a `lib/core` si es común.
- **RF-6** Permisos mínimos: hosts concretos; nunca `<all_urls>`.
- **RF-7** `post@2` válido contra `schemas/post.v2.schema.json` para todos los fixtures.
- **RNF-1** Sin dependencias de runtime nuevas.
- **RNF-2** El procesamiento es asíncrono y posterior a la entrega del cuerpo (Art. V).

## 6. Criterios de aceptación (verificables)

- [x] CA-1 Ficha `docs/platforms/mastodon.md` actualizada con tráfico real: hosts, endpoints observados, forma, identidad/permalink y casos límite. → *recon parcial 2026-12-02; quedan ❓ búsqueda (sin cuerpo) y CW*
- [x] CA-2 6 fixtures reales saneados con `.meta.json`: home/reblog, tag, detalle, contexto, cuenta y trends (media + quote + reply). → *`sanitize-fixture.mjs --check` limpio; CW queda pendiente (ver CA-3)*
- [x] CA-3 `parse`/`extract` cubren array, objeto de detalle, búsqueda, contexto, `reblog`, `quote`, reply, media y CW sin lanzar. → *`tests/unit/mastodon-parse-extract.test.mjs` (18); búsqueda y CW con sintéticos (❓)*
- [x] CA-4 `normalize` produce `post@2` válido para todos los fixtures. → *`tests/unit/mastodon-contract.test.mjs` contra `schemas/post.v2.schema.json`*
- [x] CA-5 Dedup: el mismo `uri` desde dos instancias produce una sola `key`. → *`tests/unit/mastodon-dedup.test.mjs` (4)*
- [x] CA-6 `private` y `direct` se descartan; `public`/`unlisted` se conservan. → *`tests/unit/mastodon-visibility.test.mjs` (sintéticos)*
- [x] CA-7 Permisos revisados por `reviewer`: solo `https://mastodon.social/*`; sin `<all_urls>` ni permisos dinámicos. → *review 2026-12-07: `manifest.json` solo declara el host y el script va en `background.scripts`, no en `content_scripts`; adaptador sin `fetch`/`browser.*` y funciones puras*
- [ ] CA-8 E2E en Firefox: navegar una instancia configurada y ver el post en el sink elegido. → *prueba manual anotada en `memory.md`*

## 7. Plan de tareas

1. [x] **Recon (parcial)**: `/recon` en `mastodon.social` (sesión del propietario); ficha actualizada con tráfico real. Hosts decididos: opción A (`https://mastodon.social/*`). Quedan búsqueda (cuerpo), CW y `timelines/public`.
2. [x] **Fixtures**: 6 respuestas reales saneadas con `.meta.json` en `tests/fixtures/mastodon/` (home/reblog, tag, detalle, contexto, cuenta, trends).
3. [x] **Esqueleto**: `src/lib/platforms/mastodon/index.js` con `id`, `label`, `hosts`, `network`, `filePrefix`; manifest/config mínimos (`https://mastodon.social/*`, script en `background.scripts`, `platforms.mastodon`).
4. [x] **Parse + extract** contra fixtures (TDD).
5. [x] **Normalize + validate + dedupKey** contra fixtures y casos límite.
6. [x] **Tests de contrato y borde**: visibilidad, reblog/quote/reply, media, HTML, dos instancias.
7. [ ] **E2E y cierre**: Firefox, `/review`, `memory.md`, índice.

## 8. Estrategia de pruebas

- **Unitarias/fixtures (Node)**: una suite por fixture; casos sintéticos para `private`/`direct`, `reblog`, `quote`, reply, media `gifv`/`audio`, `content` con entidades HTML y `url: null`.
- **Contrato**: todos los `post@2` validan contra el schema.
- **Dedup**: dos respuestas de instancias distintas con el mismo `uri` → una clave.
- **Sin red**: los tests no hacen peticiones; usan fixtures.
- **E2E (Firefox)**: una instancia de prueba, navegación humana, verificar captura y entrega. El login lo hace una persona (Art. X).
- **No** se prueba DOM en esta fase.

## 9. Riesgos y preguntas abiertas

- **Instancias**: decidido `mastodon.social` (opción A). Si se añaden más instancias, reevaluar con ADR-009.
- **Permisos dinámicos en Firefox MV2**: fuera de esta fase; solo aplica si se adopta la opción B en el futuro.
- **`timelines/public` no observada**: la UI usa `trends/statuses` en Explorar. No implementar la pública sin capturarla; puede exigir auth o estar deshabilitada.
- **Búsqueda pendiente**: `/api/v2/search` se observó en la UI, pero no hay fixture de cuerpo; `collections` y el filtrado de `statuses` están sin verificar.
- **CW pendiente**: ningún estado capturado trae `spoiler_text` no vacío ni `sensitive:true`. El tratamiento del CW (texto oculto, `sensitive`) sigue siendo hipótesis; hace falta un fixture sintético.
- **Wrapper de reblog**: `url:null`, `content:""` y `uri` con `/activity`. Usar `reblog` para `url`/`text`/`author`/identidad; el wrapper solo aporta el booster. Es la trampa principal del adaptador.
- **`quote-inline`**: el `content` de un quote incluye `<p class="quote-inline">RE: …</p>`; hay que recortarlo o el texto saldrá contaminado.
- **Auth en timelines**: la UI ya aplica `exclude_direct=true`; la extensión no añade credenciales.
- **HTML→texto**: la conversión puede perder enlaces/emojis; se prueba con fixtures y se conserva `native`.
- **`verified` de la cuenta**: no se observó un campo `verified` en `Account`; probablemente `null` (los campos de verificación de Mastodon son `fields`/roles, no un booleano).
- **`quote`**: verificado `state:"accepted"` con `quoted_status` (Mastodon 4.4). Instancias antiguas no lo envían; no es un error.
- **Rate limits**: no aplica a la captura pasiva; no se hacen peticiones propias.
- **Privacidad**: `private`/`direct` excluidos por Art. III; `private`/`direct` no se observaron, así que el filtro se prueba con fixtures sintéticos.
- **`original` de un quote (menor, review 2026-12-07)**: no se comprueba `quoted_status.visibility`. Mastodon no permite citar estados privados desde uno público, pero conviene filtrar el `original` si algún día llega `private`/`direct`. Mientras no haya evidencia, se deja como está y se anota.
- **`url:null` (menor, review 2026-12-07)**: `validate` exige `url` http(s). Un estado legítimo sin `url` (algunos remotos) se descarta en vez de usar `uri` como permalink. Es coherente con §4.6; si aparece en tráfico real, se revisa con un fixture.

## 10. Registro

- 2026-12-02 — creada por `architect` como borrador. Endpoints de la documentación oficial, marcados como hipótesis hasta `/recon`. Sin código.
- 2026-12-02 — decisiones del propietario: instancia `https://mastodon.social/` (opción A, host estático), capturar `public`/`unlisted` y excluir `private`/`direct`. SPEC-021 pasa a **aprobada**; siguiente paso `/recon`.
- 2026-12-02 — **recon parcial** (`platform-recon`): 6 cuerpos reales saneados en `tests/fixtures/mastodon/` (home/reblog, tag, detalle, contexto, cuenta, trends). Verificado: todos GET JSON; `exclude_direct=true` en home y perfil; `local=false` en tag; `trends/statuses` en Explorar; wrapper de reblog (`url:null`, `content:""`, `uri` `/activity`); quote 4.4 (`quote.state:"accepted"` + bloque `quote-inline`); media `image`/`gifv`; campos nuevos `edited_at`, `quotes_count`, `quote_approval`, `tagged_collections`, `application`, y `indexable`/`feature_approval` en `account`. **No observado**: `timelines/public`, cuerpo de búsqueda, CW/`spoiler_text`, `private`/`direct`, `video`/`audio`. Ficha y §4.2/§4.4/§4.5 actualizadas; CA-1/CA-2 y T1/T2 marcados. Sin adaptador todavía.
- 2026-12-04 — **T3–T6 hechas** (`parser-dev` + verificación): `src/lib/platforms/mastodon/index.js` con `parse`/`extract`/`normalize`/`validate`/`dedupKey` (`dom:null`); `https://mastodon.social/*` y el script en `background.scripts`; `config.platforms.mastodon={enabled}`. Tests: `mastodon-parse-extract` (18), `mastodon-normalize`, `mastodon-contract`, `mastodon-visibility`, `mastodon-dedup` (4) + `search-synthetic` marcado ❓. Los 7 fallos iniciales eran del test (`deepStrictEqual` entre realms de `vm`), no del adaptador; se normalizó con el helper `plain()`. `npm test` **845/0**; lint 0 errores/8 avisos; `sanitize-fixture --check` limpio. Commits `e9ab64e`, `22fc4f1`, `9e83b65`. Pendiente: `/review` (CA-7) y E2E (CA-8), además de CW/búsqueda/`timelines/public`/`video`/`audio` reales.
- 2026-12-07 — **Review CA-7** (architect, tras dos intentos del agente `reviewer` sin salida): verificación mecánica del adaptador y del manifest. Sin `fetch`/`XMLHttpRequest`/`browser.*`/imports; `network.urls` es solo lectura y `methods:["GET"]`; `extract`/`normalize`/`validate` son puras y devuelven `[]`/`null`/`{valid:false}` sin lanzar; `private`/`direct` se filtran en las tres capas (wrapper y estado efectivo); `native` recortado sin tokens/cabeceras; `key` es siempre `mastodon:<uri>` y nunca la `/activity`. Manifest: solo `https://mastodon.social/*` en `permissions`, script en `background.scripts`, ausente de `content_scripts`. Hallazgos menores (no bloquean): (a) `original` de un quote no comprueba la visibilidad del `quoted_status`; (b) `validate` exige `url` http(s), así que un estado legítimo con `url:null` se descarta. Ambos anotados en §9. Pendiente: E2E (CA-8) y evidencia real de CW/búsqueda/`timelines/public`/`video`/`audio`.
