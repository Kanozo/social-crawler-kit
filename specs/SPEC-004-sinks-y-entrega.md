# SPEC-004 — Sinks y entrega

- **Estado:** aprobada
- **Depende de:** SPEC-003 (T1–T6 hechas), SPEC-007 (hecha)
- **ADR relacionados:** ADR-002 (post@2 + legacy congelado), ADR-006 (API de ingesta)
- **Agentes:** architect · implementer · reviewer

## 1. Contexto y problema

Hoy la entrega está **soldada** al dispatcher: `PostDispatcher._processItem` valida, fusiona
comentarios, enriquece, reintenta y llama directamente a `TelegramClient.sendPost`. Consecuencias:

- **Un solo destino.** Añadir JSON local (SPEC-005) o la API (SPEC-008) obliga a tocar el dispatcher.
- **Sin estado por sink.** Si Telegram falla, no queda constancia de qué se entregó y qué no; no se
  puede reintentar solo lo fallido.
- **Lógica de Meta dentro del cliente de Telegram.** `telegram-client.js` contiene `_esMeta`,
  `_reelUrlFor`, `_isEmptyShell`, `_isUselessReel`, `_fileNameForPost` y `_platformPrefix`: decide
  *qué* se envía con reglas de Facebook/Instagram. Eso impide que el sink sirva a otras redes
  (es la tarea T8 que quedó pendiente en SPEC-003).
- **Config sin versión.** `configVersion` no existe; migrar en el futuro sería a ciegas.

## 2. Objetivos

- Entrega desacoplada: **Telegram** y **JSON local** como sinks intercambiables y combinables.
- Estado y reintentos **por sink**: un fallo de uno no arrastra al otro.
- Sacar de `telegram-client.js` toda la lógica de plataforma y devolverla a los adaptadores.
- Config **v3** versionada, fusionable y sin secretos por defecto.
- Estadísticas por plataforma y por sink, conservando los contadores globales que ya dibuja el popup.

## 3. Fuera de alcance

- El sink **JSON local** en sí (almacén y layouts): SPEC-005. Aquí solo la interfaz y el *dispatch*.
- El sink **api**: SPEC-008. Aquí solo el hueco en la config (deshabilitado) y el contrato.
- El popup multi-plataforma (SPEC-006). Aquí solo lo mínimo: avisar de que no hay ningún sink
  habilitado y respetar la config nueva. Sin rediseño de la UI.
- Tocar el payload legacy: **está congelado** (ADR-002). Este trabajo debe dejar los bytes idénticos.

## 4. Diseño

### 4.1 Interfaz de sink

```js
sink = {
  id: "telegram" | "local" | "api",               // debe ser la clave en config.delivery
  init?(cfg): Promise<void>,                       // se llama al arrancar y al cambiar la config
  accept(item): Promise<{ ok, retriable?, retryAfter?, error? }>,
  flush?(): Promise<void>
}

item = {
  platform,                 // "facebook" | "instagram" | …
  post,                     // post@2 (puede ser null si el adaptador no normalizó)
  native,                   // payload nativo
  legacy,                   // payload legacy congelado (solo FB/IG); null en el resto
  url                       // permalink canónico
}
```

`SC.sinks.dispatch(item, cfg)`:
- Ejecuta los sinks **habilitados** en paralelo (no en serie: un sink lento no bloquea al otro).
- Reintenta **solo** el sink que falló con `retriable !== false`, hasta `session.maxRetries`, con
  espera `session.retryBackoffSeconds` (respetando `retry_after` si el sink lo devuelve).
- Devuelve `{ telegram: "ok"|"fail"|"off", local: …, api: … }` y lo deja en el registro del post.
- Si **ningún** sink está habilitado, `dispatch` no se llama siquiera (ver 4.4).

### 4.2 Sink Telegram

- `telegram-client.js` se mueve a `lib/sinks/sink-telegram.js` **conservando**: cola serializada,
  1100 ms entre envíos, manejo de 429/`retry_after`, `sendDocument`, `sendMessage`, `test()`.
- `payload`: `"legacy"` (por defecto en FB/IG: `item.legacy`, byte a byte igual que hoy) o
  `"canonical"` (`item.post`, para redes nuevas).
- **Nombre de fichero**: `<filePrefix>-<id>.json`, con `filePrefix` declarado por el adaptador
  (`fb`, `ig`, y en el futuro `x`, `bs`, `th`, `pin`). El sink no adivina la plataforma.
- **Política "solo enlace"**: sale del cliente y pasa al adaptador mediante un miembro opcional nuevo
  del contrato (ver 4.5). El sink solo ejecuta la decisión.

### 4.3 Config v3

```jsonc
{
  "configVersion": 3,
  "enabled": true,
  "platforms": {
    "facebook":  { "enabled": true },
    "instagram": { "enabled": true },
    "bluesky":   { "enabled": false },
    "x":         { "enabled": false },
    "threads":   { "enabled": false },
    "pinterest": { "enabled": false }
  },
  "delivery": {
    "telegram": { "enabled": false, "token": "", "chatId": "", "payload": "legacy" },
    "local":    { "enabled": false, "layout": "per-platform", "includeNative": true,
                  "flush": { "everyN": 25, "everyMs": 30000 }, "folder": "social-crawler" },
    "api":      { "enabled": false, "baseUrl": "http://127.0.0.1:8787", "apiKey": "",
                  "targets": [], "batchSize": 100, "timeoutMs": 15000 }
  },
  "session": { "maxRetries": 3, "retryBackoffSeconds": 5, "settleMs": 2500,
               "fetchCaptions": false, "ignoredOperations": [] }
}
```

- **Migración v2 → v3** (one-shot, `sc_config_v3 = 1`): si la config guardada tiene
  `delivery.telegram.token` y `chatId` no vacíos → `delivery.telegram.enabled = true`. La forma plana
  actual (`telegram: {token, chatId}` en la raíz, si existe) se mapea igual. Nunca se borra la config
  anterior.
- **Fusión profunda** con los defaults (SPEC-007 T5) y validación en un único sitio (`lib/core/config.js`).
- `delivery.telegram.payload` inválido o desconocido → `"legacy"`.
- `delivery.api` existe pero **SPEC-008** es quien lo usa; por defecto deshabilitado y sin efectos.

### 4.4 Nada que entregar = nada que hacer

Si `enabled === false` **o** ningún sink está habilitado, `SC.pipeline.process` no trabaja: no parsea,
no extrae y no encola (Art. XI, evitar trabajo inútil). El popup muestra un aviso explícito
("Ningún destino habilitado") usando el estado que ya consulta con `GET_CONFIG`.

### 4.5 Adiciones al contrato de adaptador (enmienda de SPEC-003 §4.1)

```js
adapter = {
  …,
  filePrefix?: string,                              // "fb", "ig", …; por defecto adapter.id
  linkOnly?(native, post, url): string | null       // URL a enviar si va como enlace; null → JSON
}
```
`linkOnly` reúne, por adaptador, lo que hoy vive en `TelegramClient`
(`_reelUrlFor` + `_isEmptyShell` + `_isUselessReel` + `_esMeta`). Debe ser **pura** y no lanzar.
Sin `linkOnly`, el sink asume "siempre JSON".

`SC.pipeline.hintsFor(native, url)` devuelve `{ platform, filePrefix, linkOnly }`:
`platform` es `adapter.id` del adaptador que casó por host (o `null`). Se usa para que el item
de `dispatch` lleve el nombre de la plataforma sin buscar de nuevo.

### 4.6 Estadísticas

- `stats.byPlatform[<id>] = { captured, duplicate, rejected }`
- `stats.bySink[<id>] = { sent_ok, failed }`
- Se conservan los contadores globales actuales (`captured`, `duplicate`, `rejected`, `failed`,
  `sent`) para que el popup siga funcionando igual.

## 5. Requisitos

- **RF-1** Con Telegram habilitado y local deshabilitado, el comportamiento observable es el de v2.16.
- **RF-2** Un sink que falla no impide la entrega por el otro; el estado queda por sink.
- **RF-3** El sink Telegram no contiene ninguna cadena de plataforma (`facebook`, `instagram`, `fb-`,
  `ig-`, `reel`), igual que el core (mismo criterio que CA-4 de SPEC-003).
- **RF-4** Sin secretos en los defaults: `token`, `chatId` y `apiKey` vacíos (Art. II).
- **RNF-1** Los sinks se ejecutan en paralelo; el reintento de uno no retrasa al otro.

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 Con Telegram habilitado y local deshabilitado, los ficheros enviados son **idénticos** a
  v2.16. → *golden files* — **parcialmente bloqueado**: requiere fixtures de SPEC-002. Mientras tanto
  se verifica con caracterización (`sendPost` recibe el mismo payload y el mismo nombre de fichero
  para una batería de posts sintéticos).
- [ ] CA-2 Con ambos habilitados, si Telegram falla y local funciona → `telegram: "fail"`,
  `local: "ok"` y **solo** Telegram se reintenta. → *test con sinks dobles*
- [ ] CA-3 Sin ningún sink habilitado no se hace trabajo de captura (ni `parse` ni `extract` ni
  `enqueue`). → *test espía sobre el adaptador*
- [ ] CA-4 No hay secretos en defaults; el token no aparece en `stats.lastErrors` ni en logs.
  → *test de inspección de storage y errores*
- [ ] CA-5 Migración v2 → v3 testeada, incluido el caso "había token y chatId" (queda habilitado) y el
  caso "no había nada" (todo deshabilitado). → *test de migración*
- [ ] CA-6 El sink Telegram no contiene lógica de plataforma. → *grep en test*

## 7. Plan de tareas (pequeñas, ordenadas, cada una deja los tests en verde)

1. [x] `lib/config.js`: config v3 + migración one-shot + validación + tests.
2. [x] `SC.sinks` (registro) y `SC.sinks.dispatch` con estado por sink y reintentos, probado con sinks dobles.
3. [x] Mover `telegram-client.js` → `lib/sinks/sink-telegram.js` adaptándolo a la interfaz, **sin cambiar comportamiento**.
4. [x] Contrato de entrega en adaptadores: `filePrefix` y `linkOnly` (mueve `_reelUrlFor`, `_isEmptyShell`, `_isUselessReel`, `_esMeta` a FB/IG) con caracterización contra el cliente actual.
5. [x] Adelgazar `PostDispatcher`: usa `SC.sinks.dispatch`, guarda el estado por sink y reintenta por sink.
6. [x] Estadísticas por plataforma y por sink, conservando las globales del popup.
7. [ ] "Sin sinks → no capturar" + aviso en el popup.

## 8. Estrategia de pruebas

- Unit en Node (`node --test`) con sinks dobles; nada de red.
- **Caracterización** del sink Telegram contra `TelegramClient` actual (payload + nombre de fichero +
  decisión enlace/JSON) mientras no existan golden files.
- E2E manual en Firefox (`npm run start:firefox`) con un grupo de pruebas: una captura de FB y otra de
  IG deben llegar idénticas; luego se habilita solo el sink local y Telegram no debe recibir nada.

## 9. Riesgos y preguntas abiertas

- **Riesgo alto: romper el payload legacy.** Mitigación: la tarea 3 es un *move* sin cambios y la 4 va
  con caracterización exhaustiva; los golden files de SPEC-002 cierran CA-1 definitivamente.
- **`linkOnly` es lógica delicada** (`_isUselessReel` nació de casos reales de Reels sin `actors`).
  Se mueve tal cual, sin "mejorarla", y se compara contra la implementación actual caso por caso.
- **Decisión del propietario pendiente (no bloqueante):** en redes nuevas, ¿Telegram recibe el
  `.json` canónico o además un resumen en texto? Por defecto: `.json` canónico.
- La migración v2→v3 marca `telegram.enabled = true` si había credenciales. Es la opción que conserva
  el comportamiento actual; si el propietario prefiere arrancar todo deshabilitado, cambiarlo aquí
  antes de implementar.

## 10. Registro

- 2026-11-09 — creada como borrador por `architect`.
- 2026-11-16 — revisada y aprobada por `architect`: alineada a `specs/_templates/spec.md`; añadidos
  contexto, fuera de alcance, RF/RNF, CA verificables, estrategia de pruebas y riesgos. Se documenta el
  **contrato de entrega del adaptador** (`filePrefix`, `linkOnly`) como enmienda a SPEC-003 §4.1 y se
  absorbe la tarea T8 de SPEC-003 (sacar la lógica de Meta del cliente de Telegram).
- 2026-11-16 — `architect`: aclarado que el `id` de un sink **es** su clave en `config.delivery`
  (`telegram`, `local`, `api`), para que `SC.sinks.enabled()` no necesite tabla de equivalencias.
- 2026-11-16 — `implementer`: T1 config v3 (`8b1ba44`) y T2 registro/dispatch de sinks (`92f3f1b`).
  `npm test`: 212 pasan / 0 fallan. Lint: 0 errores.
- 2026-11-16 — `implementer`: T3 `telegram-client.js` → `lib/sinks/sink-telegram.js` (`bfac342`).
  `npm test`: 221 pasan / 0 fallan. Lint: 0 errores.
- 2026-11-16 — `implementer`: T4 `filePrefix`/`linkOnly` en adaptadores + caracterización congelada
  (`c9f9238`). 26 casos (12 link / 14 json). `npm test`: 243 pasan / 0 fallan.
- 2026-11-17 — `implementer`: T5 `_processItem` → `SC.sinks.dispatch` (`56dad53`).
  `hintsFor` ampliado a `{ platform, filePrefix, linkOnly }` (§4.5).
  `npm test`: 256 pasan / 0 fallan.
- 2026-11-17 — `implementer`: T6 `byPlatform` y `bySink` (contadores por plataforma y por sink).
  `npm test`: 271 pasan / 0 fallan.
- 2026-11-17 — **SPEC-004 completa**: T7 "sin sinks → no capturar" + aviso popup (`fc46dd2`).
  `npm test`: 280 pasan / 0 fallan. Lint: 0 errores.
