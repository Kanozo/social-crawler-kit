# Auditoría de la línea base (Meta Crawler v2.16)

Revisión de lectura del código recibido. Severidad: **C**rítica · **A**lta · **M**edia · **B**aja.
Las referencias son `archivo:línea` del zip original (antes de mover a `src/`).

## Seguridad
| ID | Sev | Hallazgo | Acción (spec) |
|---|---|---|---|
| S-01 | **C** | `lib/config.js:10-13` contiene un **token de bot de Telegram y un chatId reales** como valores por defecto. Cuando no hay config guardada (`background.js` init usa `DEFAULT_CONFIG`), **toda instalación enviaría los posts capturados a ese chat**. Si el zip/repositorio se compartió, el token está comprometido. | Revocar con @BotFather (`/revoke`) **ya**; vaciar defaults; limpiar historial git si lo hubo; no reutilizar el token (SPEC-001). |
| S-02 | M | `popup.js:305-309` duplica el token en claro en `fb_config_draft` (storage.local). Aceptable por ser local, pero innecesario. | Borrar el borrador al guardar y no persistir el token en él (SPEC-004). |
| S-03 | B | `manifest.json` declara `data_collection_permissions` requeridos (`websiteContent`, `browsingActivity`). Al añadir plataformas y el sink local hay que revisarlos. | SPEC-003/005. |

## Bugs / riesgos de corrección
| ID | Sev | Hallazgo | Acción |
|---|---|---|---|
| B-01 | A | `background.js:208` decodifica cada chunk con `new TextDecoder().decode()` **sin `stream:true`**: un carácter multibyte (á, ñ, emoji) partido entre chunks produce `�` y puede romper el JSON. Muy probable en español. | Un decoder por petición, `decode(data,{stream:true})` + `decode()` final (SPEC-007). |
| B-02 | M | `config.js:21` define `commentSettleMs: 6000` pero `post-dispatcher.js:379` lee `session.settleMs` (por defecto 2500). El valor configurado **nunca se usa**. | Unificar la clave (SPEC-007). |
| B-03 | A | `background.js:188` `if (details.method !== "POST") return {}`. X, Bluesky y Pinterest consultan por **GET**. | Método configurable por adaptador (SPEC-003). |
| B-04 | M | `post-dispatcher.js:213` llama `_loadSeen()` sin `await`: carrera con `enqueue`; tras reiniciar el background puede sobrescribirse el historial y reenviar duplicados. Además `_persistSeen` reescribe hasta 5000 URLs **en cada post** (`:248`). | Cargar antes de aceptar posts; persistir con debounce (SPEC-007). |
| B-05 | B | `background.js:33,215` `processedRequests` (Set) crece sin límite. | Acotar o eliminar (los `requestId` no se reutilizan) (SPEC-007). |
| B-06 | B | `popup.js:47` vigila `fb_errors`, clave que nadie escribe. | Limpiar (SPEC-006). |
| B-07 | M | `SET_CONFIG` (`background.js:~460`) **reemplaza** la config por la del popup, que no incluye claves como `commentSettleMs`: se pierden ajustes al guardar. | Fusión profunda con defaults + `configVersion` (SPEC-004). |
| B-09 | A | `SET_CONFIG` → `PostDispatcher.init()` (`background.js:463`) ejecuta `this._queue = []` (`post-dispatcher.js:209`): **se pierden los posts pendientes** al guardar la configuración. | `init` no debe vaciar la cola (SPEC-007). |

## Deuda técnica / escalabilidad
| ID | Hallazgo | Acción |
|---|---|---|
| T-01 | Lógica de Meta incrustada en el core: `ALLOWED_HOSTS`, `validatePost`, `_validateInstagram`, `_dedupKey` (reels). | Mover a adaptadores (SPEC-003). |
| T-02 | `telegram-client.js` decide políticas de negocio de FB/IG (`_isUselessReel`, `_reelUrlFor`, `_isEmptyShell`, prefijo `fb-`/`ig-`). | El adaptador decide *qué* se envía; el sink solo *cómo* (SPEC-004). |
| T-03 | Esquemas FB e IG incompatibles (`author`/`user`, `reaction_count`/`like_count`, `text`/`caption`). | Esquema canónico `post@2` (ADR-002). |
| T-04 | Fechas legacy en hora de La Habana **sin offset** (`2026-11-08T07:43:00`): ambiguas. | Canónico UTC; legacy congelado (ADR-002). |
| T-05 | Un único listener y un único `filter.urls` mezclan Facebook e Instagram. | Un listener por plataforma habilitada (SPEC-003). |
| T-06 | `post-extractor.js` = 3.2k líneas, sin tests. | No refactorizar sin tests de caracterización (SPEC-002 → luego). |
| T-07 | Sin `package.json`, tests, lint ni CI. Claves `fb_*` y marcas `fbCrawler*` con nombre de Meta. | SPEC-001/002. |
| T-08 | El content script corre en todo `facebook.com`/`instagram.com` y vuelve a recorrer todos los `<script type=application/json>` en cada mutación (debounce 500 ms). | Medir coste; limitar por tipo de página (SPEC-007, baja prioridad). |

## Lo que está bien (conservar)
- Pipeline resistente: filtro que siempre reenvía el body, errores tragados, reintentos con *backoff*, manejo correcto de 429 con `retry_after`.
- Dedup con clave canónica y sustitución por el post "más rico" antes del envío.
- Doble vía de captura (red + DOM) con correlación por id.
- Comentarios en buffer con reasociación por URL; límite de memoria para ids.
- Documentación en línea abundante con las razones de cada decisión (rescatada en `memory.md` §5).
