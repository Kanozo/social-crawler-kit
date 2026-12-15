# SPEC-014 — Correcciones del popup (UI/UX)

> - **Estado:** hecha (código/runtime completo; E2E manual en Firefox pendiente)
> - **Depende de:** SPEC-006, SPEC-004, SPEC-005, SPEC-008
> - **ADR relacionados:** ADR-003 (exportación JSON local), ADR-008 (permiso `downloads`, aceptado el 2026-11-30)
> - **Agentes:** architect · implementer
>
> **Verificación 2026-11-30:** CA-1…CA-4 cubiertos en código por `a0dda13`; CA-5 cerrado en esta sesión:
> `src/manifest.json` declara `downloads`, `EXPORT_LOCAL` espera `flush('single')` y propaga el
> resultado, y la popup muestra éxito real o el error devuelto (ADR-008, §8.4). S-02 resuelta en §8.3
> (draft local con TTL de 24 h). Queda únicamente la E2E manual en Firefox de CA-2, CA-4 y CA-5.

## 1. Contexto y problema

El popup (`popup.js` / `popup.html`) tiene 5 errores reportados por el usuario al cargar la extensión con el adaptador Bluesky:

1. El nombre muestra "Meta Crawler" en lugar de "Social Crawler"
2. El checkbox de estado (activada/desactivada) no funciona correctamente
3. En la config de Telegram, al cambiar de campo el dato introducido desaparece
4. El botón de test de Telegram no funciona
5. El botón de JSON local da error "desconocido"

Estos errores bloquean el uso funcional de la extensión.

## 2. Objetivos

- Corregir el nombre en el popup a "Social Crawler"
- Reparar la lógica del checkbox de estado
- Arreglar el manejo de formularios de Telegram (persistencia de campos)
- Hacer funcional el test de Telegram
- Arreglar el error de JSON local

## 3. Fuera de alcance

- Rediseño visual del popup
- Nuevas funcionalidades
- Cambios en la extensión principal (`background.js`)

## 4. Diseño

### 4.1. Nombre "Meta Crawler" → "Social Crawler"

Buscar en `popup.js` y `popup.html` todas las ocurrencias de "Meta Crawler" y reemplazar por "Social Crawler".

Posibles ubicaciones:
- `<title>` del HTML
- `<h1>` o `<h2>` del popup
- Mensajes de estado
- `document.title`

### 4.2. Checkbox de estado no funciona

Investigar la lógica de `SC.stats.enabled` o `SC.config.enabled` en `popup.js` y verificar que el checkbox se sincroniza correctamente.

Posibles causas:
- El checkbox no se actualiza al cargar la config (`GET_CONFIG`)
- El evento `change` no dispara `SET_CONFIG`
- El nombre del campo de config es incorrecto

### 4.3. Telegram config pierde campos

Los campos de config (token, chatId, enabled) pierden su valor al hacer focus en otro campo.

Causa probable:
- El form se reconstruye completamente en cada `GET_CONFIG` response sin mantener el valor de los campos en focus
- O bien, se usa `innerHTML` para reconstruir el form y se pierden los valores en inputs no reconstruidos
- O bien, hay un listener `input` o `keyup` que sobrescribe el valor con el dato de config

Solución:
- Antes de reconstruir el form, guardar el valor de cada input en un objeto intermedio
- Después de reconstruir, restaurar los valores (o mantener el foco en el campo correcto)
- O mejor: usar `value` directo en lugar de `innerHTML`

### 4.4. Test de Telegram no funciona

El botón de test llama a `TelegramClient.test()` o equivalente pero falla silenciosamente.

Causas posibles:
- La función de test no está implementada en la nueva arquitectura de sinks
- El sink de Telegram no se inicializó correctamente
- El endpoint de test de Telegram cambió

### 4.5. JSON local da error "desconocido"

El botón de exportar JSON local lanza un error.

Causas posibles:
- La función de export no está actualizada para el nuevo sink local-json
- Hay un `catch` genérico que captura el error y lo muestra como "desconocido"
- El IndexedDB no se inicializó correctamente

## 5. Criterios de aceptación (verificables)

- [x] CA-1 El nombre del popup muestra "Social Crawler" (no "Meta Crawler") — `src/popup.html:6,12`; queda una mención antigua solo en un comentario de `src/popup.css:1` (no visible).
- [x] CA-2 El checkbox de estado se actualiza al cargar y cambia correctamente con SET_CONFIG — `loadConfig()` (draft → config) y handler `change` → `SET_ENABLED` (`popup.js:324,408,466`; `background.js:546`). Sin E2E en Firefox.
- [x] CA-3 Los campos de Telegram config mantienen su valor al navegar entre campos — autoguardado en `fb_config_draft` y restauración en `loadConfig()` (`popup.js:312-331,380-405`). Persiste `token`/`chatId` en `storage.local` por decisión del propietario, con TTL de 24 h y borrado al Guardar (S-02 resuelta en §8.3).
- [x] CA-4 El test de Telegram envía una petición real y muestra resultado — `TEST_TELEGRAM` → `TelegramClient.test()` → `sendMessage()` (`popup.js:504-530`, `background.js:577-582`, `sink-telegram.js:156-158`). La petición real solo se confirma en E2E/manual.
- [x] CA-5 El JSON local exporta correctamente sin error — `downloads` declarado en `src/manifest.json` (ADR-008); `EXPORT_LOCAL` espera `flush('single')` y responde `{ok:true, result:'exported', message:'Exportación JSON generada'}` con `true`, u `{ok:false, error:...}` con `null`/excepción; la popup muestra el mensaje real en vez de "Exportación iniciada". Cobertura unitaria en `tests/unit/background-export-local.test.mjs` y `tests/unit/popup-export-local.test.mjs`. Falta solo la comprobación E2E en Firefox de que se crea el fichero.

## 6. Plan de tareas

### T1: Nombre y checkbox de estado
- Buscar y reemplazar "Meta Crawler" → "Social Crawler"
- Reparar lógica del checkbox de estado
- Tests manuales en Firefox

### T2: Telegram config persistencia
- Arreglar manejo de form para que los campos no pierdan valor
- Probar: escribir token → cambiar a chatId → el token sigue ahí
- Test manual en Firefox

### T3: Test Telegram + JSON local
- Implementar/arreglar función de test de Telegram
- Arreglar error de JSON local
- Test manual en Firefox

## 7. Riesgos

| Riesgo | Impacto | Mitigación |
|---|---|---|
| `popup.js` tiene lógica compleja | Cambios rompen funcionalidad existente | Probar con FB/IG también después de arreglar |
| Config se guarda en storage.local | Los datos del usuario se pierden | No tocar storage.local, solo UI |

## 8. Verificación y deuda pendiente (2026-11-30)

### 8.1 Estado real del código
| CA | Cubierto en código | Evidencia / laguna |
|---|---|---|
| CA-1 | ✅ | `<title>` y `<h1>` = "Social Crawler"; sin "Meta Crawler" en UI. |
| CA-2 | ✅ | `loadConfig()` lee `draft.enabled` → `cfg.enabled`; el `change` envía `SET_ENABLED`, el background actualiza `activeConfig` y persiste `sc_config`. Sin automatización ni prueba en Firefox. |
| CA-3 | ✅ | `scheduleDraftSave()` guarda y `loadConfig()` restaura, incluidos `token`/`chatId`. S-02 enmendada y aplicada: `savedAt` + TTL 24 h, borrado al Guardar (ver §8.3). |
| CA-4 | ✅ | Handler `TEST_TELEGRAM` + `TelegramClient.test()` (usa `sendMessage` real vía Bot API; host `api.telegram.org` ya permitido). Sin test automatizado del handler; requiere prueba manual con credenciales del usuario. |
| CA-5 | ✅ | `src/manifest.json` incluye `"downloads"` (ADR-008). `EXPORT_LOCAL` espera `Promise.resolve(sinkLocal.flush('single'))` y distingue `true` (éxito con mensaje), `null`/`undefined` ("Sin registros para exportar o la API de descargas no está disponible") y excepción/valor inesperado (`ok:false`). La popup muestra `response.message` en éxito y `response.error` en fallo, y solo limpia el mensaje por timeout en éxito. Sin E2E en Firefox (§8.4). |

### 8.2 Pruebas ejecutadas (2026-11-30)
- `npm test`: **787 pasan / 0 fallan** (tras la enmienda S-02; antes 785).
- `node --test tests/unit/t8-draft-no-secret.test.mjs`: **3/3 pasan** tras la enmienda S-02 (antes 1/1, falso positivo: solo revisaba `tgToken`/`tgChatId`). Ahora comprueba las claves reales `token`/`chatId`, `savedAt` reciente, TTL 24 h con borrado del draft caducado, restauración del draft fresco y borrado al pulsar Guardar; mantiene la ausencia de `tgToken`/`tgChatId`.
- `node --test tests/unit/popup-multiplatform.test.mjs`: 7/7 (cubre `TEST_API`, no `TEST_TELEGRAM` ni `EXPORT_LOCAL`).
- `node --test tests/unit/sink-telegram.test.mjs tests/unit/sink-local.test.mjs`: 51/51.
- `node node_modules/web-ext/bin/web-ext.js lint -s src`: 0 errores, 8 avisos preexistentes.

**Tras cerrar CA-5 (misma fecha):**
- `node --test tests/unit/background-export-local.test.mjs tests/unit/popup-export-local.test.mjs tests/unit/sink-local.test.mjs`: 50/50 pasan (7 del handler `EXPORT_LOCAL` + 4 de la popup + 39 del sink local, sin cambios de semántica en `flush()`).
- `npm test`: **798 pasan / 0 fallan**.
- `node node_modules/web-ext/bin/web-ext.js lint -s src`: 0 errores, 8 avisos preexistentes (todos `UNSAFE_VAR_ASSIGNMENT` en `popup.js`, ya presentes antes del cambio).

### 8.3 S-02 / SPEC-007 T8 vs CA-3 — RESUELTA (decisión del propietario, 2026-11-30)
`docs/audit-baseline.md` S-02 calificaba duplicar el token en `fb_config_draft` como "aceptable por ser local, pero innecesario"; SPEC-007 T8 lo convirtió en requisito ("no persistir el token en `*_config_draft`"). SPEC-014 T2 lo revierte deliberadamente para que los campos no desaparezcan al cerrar/cambiar de campo. El Art. II prohíbe secretos **en el repositorio**, no en `storage.local`.

**Decisión del propietario (2026-11-30): opción 1 — aceptar el draft local.** Se enmienda SPEC-007 T8/S-02 (sin borrar el historial): `fb_config_draft` puede contener `token` y `chatId` en `storage.local` para preservar CA-3. Mitigaciones aplicadas:
- `scheduleDraftSave()` incluye `savedAt: Date.now()`.
- `loadConfig()` ignora y borra el borrador si `savedAt` tiene más de 24 h (best-effort).
- El handler de `btn-save-config` borra el borrador al guardar (comportamiento previo, ahora cubierto por test).
- Las credenciales nunca se escriben en el repo ni en logs; las claves obsoletas `tgToken`/`tgChatId` siguen sin usarse.
- `tests/unit/t8-draft-no-secret.test.mjs` comprueba ahora las claves reales (antes daba falso positivo) y cubre TTL, restauración y borrado al Guardar.

No se requiere ADR: no cambia ningún permiso ni contrato; `storage.local` ya está en uso. Las opciones 2 (storage efímero estricto) y 3 (`storage.session`) quedan descartadas por ahora.

### 8.4 CA-5 — cerrado en código (ADR-008); queda solo E2E en Firefox
El propietario aprobó el permiso `downloads` el 2026-11-30 (Art. IV) y se registró en
`docs/adr/ADR-008-permiso-downloads.md`. Cambios aplicados:

- `src/manifest.json`: `"downloads"` añadido a `permissions` (junto a `storage`, `webRequest`, …).
- `src/background.js`: el handler `EXPORT_LOCAL` ya no descarta el resultado. Envuelve
  `sinkLocal.flush('single')` en `Promise.resolve().then(...).catch(...)`, mantiene `return true`
  para la respuesta asíncrona y responde:
  - `true` → `{ ok: true, result: 'exported', message: 'Exportación JSON generada' }`.
  - `null` / `undefined` → `{ ok: false, error: 'Sin registros para exportar o la API de descargas no está disponible' }`.
  - otro valor o excepción → `{ ok: false, error: ... }` (incluye sinks ausentes y fallos síncrónicos).
- `src/popup.js`: en éxito muestra `response.message` (o "Exportación JSON generada" por defecto)
  y limpia el mensaje a los 2,5 s; en fallo muestra `response.error` y **no** programa limpieza.
- `flush()`/`flush('single')` conservan su contrato (`true|null`); no se rompieron los tests de
  `tests/unit/sink-local.test.mjs`.

**Pendiente (solo manual):** confirmar en Firefox (`npm run start:firefox`) que, con el permiso
instalado, pulsar "Exportar JSON local" con registros en IndexedDB crea el fichero
`social-crawler/export-<timestamp>.json` y la popup muestra "Exportación JSON generada"; repetir
sin registros para verificar el mensaje de error. También siguen sin E2E CA-2 y CA-4.
