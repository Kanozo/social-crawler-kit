# SPEC-000 — Línea base v2.16 (as-is)

- **Estado:** documentada (describe lo existente; no se implementa)
- **Propósito:** fijar qué hace hoy Meta Crawler para poder escribir **tests de caracterización** y no romperlo al migrar.

## 1. Comportamiento observable que debe preservarse
| # | Comportamiento | Origen |
|---|---|---|
| B-1 | Captura GraphQL de FB (POST) leyendo y reenviando el body; operaciones de mensajería ignoradas | `background.js` |
| B-2 | Captura de IG por red y por DOM (firma de campos) | `background.js`, `content-script.js` |
| B-3 | Visor de Reels de FB (stream incremental) fusionado por `post_id` | `reels-parser.js` |
| B-4 | Dedup por clave canónica (reels por id de vídeo); sustitución por el post más rico mientras está en cola | `post-dispatcher.js` |
| B-5 | Espera de *settle* para fusionar comentarios paginados | `post-dispatcher.js` |
| B-6 | Validación distinta FB/IG; rechazo cuenta `rejected` y `failed` y guarda la URL | `post-dispatcher.js` |
| B-7 | Envío a Telegram como `sendDocument` `<fb|ig>-<id>.json` con `{permalink, ...post}`; reintentos; 429 con `retry_after`; 1100 ms entre envíos | `telegram-client.js` |
| B-8 | Si el JSON es inservible (reel sin autor/adjunto vacío, tarjeta vacía, captura IG fallida) se envía **solo la URL** por `sendMessage` | `telegram-client.js` |
| B-9 | Si fallan todos los reintentos: contadores, `lastErrors` (10), `failedUrls` (100) y aviso con la URL al grupo | `post-dispatcher.js` |
| B-10 | Stats persistidas; popup en vivo; botón "Probar Telegram"; reset de contadores; limpiar URLs vistas | `stats.js`, `popup.js` |

## 2. Contratos de datos congelados
Los de `docs/platforms/facebook.md` e `instagram.md` (sección "Salida legacy").

## 3. Tareas de caracterización (las ejecuta SPEC-002)
1. [ ] `GraphQLParser.parse`: JSON, array, NDJSON, líneas inválidas.
2. [ ] `HtmlUrlClassifier.classify`: tabla de URLs → parser (incluye `m.facebook`, `fb.com`, tracking en query, `/share/r|p|v/`).
3. [ ] `PostDispatcher._dedupKey` y `_richness`.
4. [ ] `PostDispatcher.validatePost` (FB/IG) con tabla de casos.
5. [ ] `TelegramClient._isEmptyShell`, `_isUselessReel`, `_reelUrlFor`, `_fileNameForPost` con tabla de casos.
6. [ ] Para FB/IG: con ≥1 fixture real por superficie, el extractor produce un snapshot del payload legacy (golden file).

## 4. Criterios de aceptación de esta spec
- [ ] Existe una suite que falla si cambia cualquiera de B-1…B-10 o los contratos de §2.
