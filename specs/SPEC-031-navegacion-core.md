# SPEC-031 — Navegación: motor de página y gestor de tareas

- **Estado:** aprobada (ADR-010 aceptado 2026-12-18; piloto Facebook: SPEC-034)
- **Depende de:** SPEC-003 (namespace y registro), SPEC-017 (stats y errores), ADR-010
- **ADR relacionados:** ADR-001 (scripts clásicos, MV2), ADR-004 (captura pasiva), ADR-005 (pruebas), ADR-010 (política de navegación)
- **Agentes:** architect · implementer · qa-tester · reviewer
- **Specs hermanas:** SPEC-032 (popup), SPEC-034 (piloto Facebook), SPEC-033 (Mastodon, tras el piloto)

> **Art. VIII:** esta spec define el motor y el contrato; **no** define selectores de ninguna red. Los
> selectores de Mastodon son hipótesis hasta el `/recon` de SPEC-033. Sin ADR-010 aprobada no se implementa.

> **Art. VIII/IV:** la navegación **no** cambia la captura. Los datos siguen saliendo del interceptor de red y
> del DOM ya renderizado (ADR-004); el motor solo provoca que el sitio cargue más.

## 1. Contexto y problema

La extensión tiene un content script que **escanea** el DOM (`content-script.js`) y un background que
intercepta respuestas, pero **nada que desplace la página ni use sus controles**. Para que la captura cubra
una búsqueda, un perfil o la home sin depender de que el usuario haga scroll a mano, hacen falta dos piezas:

1. Un **motor** que viva en la página (contexto de content script) y ejecute acciones acotadas sobre el DOM:
   escribir en el buscador, enviar, elegir un resultado y desplazar el contenedor de scroll.
2. Un **gestor** en el background que guarde las tareas, aplique la política de una sola tarea, resuelva la
   pestaña correcta, controle los límites, pause/reanude y registre errores.

El propietario ya decidió (2026-12-11) que la extensión **sí puede navegar** con los medios del sitio
(opción c). Lo que falta es el contrato y la maquinaria. ADR-010 fija la política; esta spec la implementa.

## 2. Objetivos

- Un motor de navegación **genérico** que no conozca ninguna red: recibe un adaptador y un plan.
- Un gestor de tareas con contrato versionado `social-crawler/navigation-tasks@1`, persistido en
  `storage.local`, sin secretos.
- Política verificable: inicio manual, una sola tarea activa, 1,5–3 s entre acciones, 10 min / 80 scrolls.
- Pausa y parada siempre disponibles; pausa automática por visibilidad, popup y pestaña; reanudación segura.
- Eventos claros (`item_visible`, `progress`, `stalled`, `blocked`, `done`) y errores con etapa
  `navigation` en `SC.stats`.
- Continuidad cuando el propio sitio navega (búsqueda o clic en un resultado) sin recargar ni fabricar URLs.
- Cero dependencias de runtime nuevas; scripts clásicos colgados de `SC` (ADR-001).

## 3. Fuera de alcance

- Selectores, planes y `isBlocked` de Facebook: SPEC-034 (piloto). Los de Mastodon: SPEC-033 (tras el piloto).
- Pestaña «Navegación» del popup: SPEC-032.
- Otras redes y **feeds de vídeo vertical** (Reels, Shorts, TikTok): spec y ADR propios.
- Fabricar URLs, manipular el historial, `location.reload()`, evasión de anti-bot, resolución de captchas,
  simulación de teclas o gestos (salvo `Enter` en el buscador) y `scrollBy` de «despertar» el lazy-load.
- Tocar `<video>`, automatizar login o publicar/responder/seguir.
- Cambios en `post@2`, en los sinks, en el payload legacy o en la captura pasiva.
- Programación automática de tareas (cron, cola que arranca sola): el inicio es **siempre manual**.

## 4. Diseño

### 4.1 Principios

1. **Inicio manual.** Una tarea solo pasa a `running` cuando el usuario pulsa «Iniciar» (SPEC-032). No hay
   autoarranque ni reanudación tras reiniciar el navegador.
2. **Una tarea activa.** Como máximo una tarea en estado `running` o `paused` con pestaña asociada. Las
   demás quedan `pending`; iniciar otra se rechaza con un error de UI.
3. **Límites duros.** `maxDurationMs` y `maxScrolls` se comprueban en el motor y en el gestor (vigilante);
   los valores por defecto son 10 min y 80 scrolls y se recortan a los topes del ADR-010.
4. **Parada segura.** Ante `blocked`, límite, error o `stop`, el motor llama a `disconnect()`: desconecta
   observadores, cancela temporizadores y deja de emitir.
5. **La navegación no captura.** El motor no extrae posts; solo mueve la página y emite progreso. La captura
   la hace el pipeline existente con lo que el sitio cargó.

### 4.2 Archivos

| Archivo | Contexto | Responsabilidad |
|---|---|---|
| `src/lib/navigation/engine.js` | content script | `SC.navigation.engine`: ejecuta planes y scroll, observa cambios, emite eventos, `disconnect()`. Registro `SC.navigation.adapters`. |
| `src/lib/navigation/navigation-content.js` | content script | Puente fino: escucha `NAV_RUN/PAUSE/RESUME/STOP`, resuelve el adaptador, arranca el motor y reenvía eventos al background. |
| `src/lib/navigation/task-model.js` | background y tests | Funciones **puras**: normalizar/migrar el store `tasks@1`, recortar límites, validar transiciones. Sin `browser.*`. |
| `src/lib/navigation/navigation-manager.js` | background | `SC.navigation.manager`: store, máquina de estados, pestaña, límites, pausas, mensajes del popup, errores en `SC.stats`. |
| `src/lib/core/namespace.js` | background + content | Añadir `SC.navigation = SC.navigation || {}`. |
| `src/lib/stats.js` | background | Aceptar y documentar la etapa `navigation` en `addError`. |
| `src/manifest.json` | — | Añadir `lib/navigation/task-model.js` y `lib/navigation/navigation-manager.js` a `background.scripts`, en ese orden. La entrada de `content_scripts` de Mastodon es de SPEC-033. |
| `src/lib/config.js` | background | Sección aditiva `navigation` con los límites por defecto y su recorte en `validateConfig`. |

No se crea ningún archivo en `src/content/` ni `src/background/`: la estructura real es `src/lib/…`
(ADR-001). Los nombres del borrador anterior se ajustan a esa estructura.

### 4.3 Modelo de tareas `social-crawler/navigation-tasks@1`

Clave de storage: **`sc_navigation_tasks`**. Sin tokens, cookies ni credenciales. Los términos de búsqueda
son datos del usuario, se borran con la tarea y no salen de la extensión (Art. III).

```json
{
  "schema": "social-crawler/navigation-tasks@1",
  "version": 1,
  "activeTaskId": "nav-1750000000000-1",
  "tasks": [
    {
      "id": "nav-1750000000000-1",
      "platform": "facebook",
      "kind": "group",
      "terms": ["Mi grupo de cocina"],
      "state": "pending",
      "destinationId": null,
      "pauseReasons": [],
      "progress": {
        "termIndex": 0,
        "phase": "plan",
        "planStep": 0,
        "actions": 0,
        "scrolls": 0,
        "itemsSeen": 0,
        "elapsedMs": 0,
        "pageLoads": 0,
        "message": "En espera"
      },
      "limits": {
        "minDelayMs": 1500,
        "maxDelayMs": 3000,
        "maxDurationMs": 600000,
        "maxScrolls": 80
      },
      "lastError": null,
      "createdAt": "2026-12-11T09:00:00.000Z",
      "updatedAt": "2026-12-11T09:00:00.000Z"
    }
  ]
}
```

Reglas de normalización (`normalizeStore`, pura y sin lanzar):

- `schema`/`version` ausentes o desconocidos → store vacío `{schema, version, activeTaskId:null, tasks:[]}`.
  En el futuro, una versión nueva exige migración explícita (Art. VII).
- `platform`: solo ids de la lista estática `NAVIGATION_PLATFORMS` de `task-model.js` (fase 1:
  `["facebook"]`; Mastodon entra con SPEC-033). Cada entrada guarda la etiqueta visible y la
  `entryUrl` (raíz del sitio) que el gestor usa para abrir pestaña; el adaptador de content script no
  puede aportarla porque aún no existe cuando hay que crear la pestaña. Añadir una red exige actualizar
  esa lista en su spec y registrar un adaptador de navegación; el background no puede consultar el
  registro de content scripts, así que la lista vive en el modelo. Otro valor → tarea inválida (se
  descarta y se anota el descarte).
- `kind` (orígenes de ADR-010 §1b): `"search"` (palabras clave/etiquetas en el buscador del sitio),
  `"home"` (home de la cuenta / feed del usuario), `"profile"` (perfil público vía buscador),
  `"group"` (grupos de la cuenta, vía menú «Grupos» del sitio) y `"destination"` (destino público
  configurado en la extensión; la URL la abre el gestor, no el motor). Qué kinds ofrece cada red lo
  decide su spec de navegación; el gestor rechaza con error `unsupported_kind` el arranque de un kind
  cuyo adaptador no declare plan.
- `terms`: array de strings recortados, no vacíos, máximo 20 elementos y 200 caracteres cada uno.
  `search`, `profile` y `group` exigen ≥ 1; `home` y `destination` exigen 0 (se normaliza a `[]`).
  En `search` de plataformas con filtro de recencia, el plan del adaptador selecciona
  «Latest»/«Recientes» cuando el sitio lo ofrece (ADR-010 §1b: siempre lo más reciente).
- `destinationId`: solo para `kind:"destination"`; referencia un destino de
  `config.navigation.destinations` (§4.8). Ausente o desconocido al arrancar → error
  `destination_missing` (la tarea no arranca; no se borra).
- `limits`: se recortan a `minDelayMs ∈ [1500, 3000]`, `maxDelayMs ∈ [1500, 3000]` con
  `maxDelayMs ≥ minDelayMs`, `maxDurationMs ∈ [60000, 600000]`, `maxScrolls ∈ [1, 80]`. Valores inválidos →
  defaults.
- `state` desconocido → `stopped` con `lastError.code = "migrated_unknown_state"` (nunca se autoarranca).
- `activeTaskId` debe apuntar a una tarea `running` o `paused`; si apunta a una terminal o a una
  `pending`, se pone a `null`.
- Si hay más de una tarea no terminal (`running`/`paused`), se conserva la que apunte `activeTaskId` (o la
  más reciente) y las demás pasan a `stopped` con `lastError.code = "orphaned_task"`.
- Toda tarea cargada en `running` pasa a `paused` con `pauseReasons:["background_restart"]`; no se reanuda
  sola.
- `createdAt`/`updatedAt` en UTC ISO-8601. El resto de estados se documenta en §4.4.

### 4.4 Máquina de estados

```
pending ──start──► running ──pause──► paused ──resume──► running
                      │                  │
                      ├──blocked──► blocked (terminal, sin reintento)
                      ├──done─────► done (terminal)
                      ├──stop─────► stopped (terminal)
                      └──error────► error (terminal; el usuario puede crear otra tarea)
```

- `blocked` es **terminal**: no se reanuda ni se reintenta automáticamente (ADR-010 §2). La UI no ofrece
  «Reanudar» para una tarea bloqueada.
- `error` es terminal, pero el usuario puede **volver a iniciar la misma tarea** desde el principio (no es
  un reintento automático tras un muro; si el motivo fue un muro, el estado habría sido `blocked`).
- `pauseReasons` es un **conjunto**: `"user"`, `"visibility"`, `"popup"`, `"tab_closed"`, `"left_site"`,
  `"page_load"`, `"background_restart"`. La tarea está `paused` mientras haya al menos una razón y no esté
  en un estado terminal. Reanudar quita `"user"` solo si el usuario lo pide; las razones automáticas se
  quitan cuando desaparece su causa. Así, cerrar el popup y ocultar la pestaña a la vez no se pisa.
- `progress.phase`: `"plan"` (ejecutando el plan del término) o `"scroll"` (recorriendo el contenedor).
  El motor marca `"scroll"` **antes** de ejecutar el último paso del plan, que es el que provoca la
  navegación del sitio (§4.5). Así, si la página se recarga, se reanuda en scroll y no se repite la búsqueda.

### 4.5 Contrato del adaptador de navegación

Cada red registra un adaptador en `SC.navigation.adapters` (solo en el content script). Es **puro respecto a
la red**: no hace `fetch`, no conoce credenciales, no fabrica URLs.

```js
SC.navigation.adapters.register({
  id: "facebook",
  match(url),                                // (string|URL) -> boolean
  getScrollContainer(doc),                   // Document -> Element|Window|null
  getItemSelector(),                         // () -> string CSS de un ítem (post/tarjeta)
  search(query),                             // (string) -> NavigationPlan   (si la red ofrece buscador)
  openProfile(query),                        // (string) -> NavigationPlan   (si llega a perfiles por buscador)
  openGroup(query),                          // (string) -> NavigationPlan   (grupos de la cuenta, menú del sitio)
  isBlocked(doc)                             // Document -> {blocked:boolean, code?:string}
});
```

Cada adaptador declara solo los planes que su red ofrece (Facebook fase 1: `openGroup`;
`home` y `destination` no usan plan). El puente resuelve el plan según el `kind` de la tarea y
falla con `unsupported_kind` si el adaptador no lo declara.

La **URL de entrada** no vive en el adaptador: el gestor la necesita antes de que exista el content script.
Se declara en `NAVIGATION_PLATFORMS` (`task-model.js`) y es la raíz del sitio (fase 1:
`https://www.facebook.com/`), nunca una búsqueda o un perfil. La única URL distinta que el gestor
puede abrir es un **destino configurado** por el usuario (§4.8; excepción del ADR-010 §2).

`NavigationPlan` es **declarativo** (testeable sin navegador):

```js
{ steps: Step[] }
Step =
  | { action: "focus",   selector }
  | { action: "type",    selector, text }
  | { action: "press",   selector, key: "Enter" }   // única tecla permitida
  | { action: "click",   selector }
  | { action: "waitFor", selector, timeoutMs }
  | { action: "wait",    ms }
```

Reglas del plan:

- **No existe** la acción `navigate`, ni `url`, ni `history`. El adaptador nunca devuelve una URL.
- **El último paso es el que provoca la navegación** del sitio (`press Enter` o `click` del resultado). El
  motor cambia `phase` a `"scroll"` y emite `expectNavigation:true` en el progreso **antes** de ejecutarlo.
- `press` solo admite `Enter`. Cualquier otra tecla se rechaza como plan inválido (test).
- Un plan vacío es válido para `home` y `destination` (no hay búsqueda; se empieza a scrollar).
- En redes con filtro de recencia, el plan de `search` lo selecciona con `click` («Latest»,
  «Recientes», «Más nuevos») como paso previo al envío: los posts más recientes primero
  (ADR-010 §1b).
- `isBlocked` solo devuelve `blocked:true` ante marcadores explícitos verificados en fixtures; un texto
  genérico de error **no** es un muro (se trata como `stalled`).

### 4.6 Motor (`engine.js`)

API:

```js
SC.navigation.engine.run(task, adapter, options)  // arranca o reanuda
SC.navigation.engine.pause(reason)                // suspende sin perder progreso
SC.navigation.engine.resume()                     // reanuda desde progress
SC.navigation.engine.stop()                       // terminal + disconnect()
SC.navigation.engine.disconnect()                 // obligatorio; idempotente
```

Comportamiento:

1. **Comprobación inicial:** `adapter.match(location.href)`; si no, evento `navigation:stalled` con
   `reason:"wrong_page"` y parada. Después, `adapter.isBlocked(document)`; si bloqueado, evento
   `navigation:blocked` y parada **sin ejecutar ni un paso**.
2. **Plan del término:** para `search`/`profile`/`group`, obtiene `adapter.search(term)` /
   `openProfile(term)` / `openGroup(term)` y ejecuta los pasos en orden; `home` y `destination`
   no tienen plan (van directos a scroll). Antes de cada paso espera un retardo aleatorio entre
   `minDelayMs` y `maxDelayMs` (inyectable para tests). `type` asigna `value` y despacha
   `input`/`change`; `press Enter` despacha `keydown/keypress/keyup` solo en el buscador; `click`
   usa `element.click()`.
3. **Scroll:** `adapter.getScrollContainer(document)`; si es `null`, evento `stalled` con
   `reason:"no_container"` y error de navegación. En cada iteración avanza un 90 % de la altura visible
   (mínimo 300 px) con `scrollTop`/`scrollTo`, **nunca** `scrollBy` de rescate.
4. **Detección de contenido:** un `MutationObserver` sobre el contenedor cuenta nodos nuevos que casan con
   `getItemSelector()`. Si aparecen, emite `navigation:item_visible` (solo cuenta y término; **no** lee el
   contenido) y reinicia el contador de estancamiento. Si no aparecen en `stallMs` (8 s), incrementa
   estancamientos; a los 3 seguidos emite `stalled` con `reason:"end_of_feed"` y cierra el término.
   **No se usa `IntersectionObserver`**: jsdom no lo implementa y la combinación scroll + mutaciones es
   suficiente y testeable.
5. **Comprobación de muro:** después de cada scroll y de cada paso del plan, vuelve a llamar a
   `isBlocked`. Si bloquea, emite `navigation:blocked` y para.
6. **Límites:** antes de cada acción comprueba tiempo transcurrido y scrolls. Al alcanzar
   `maxDurationMs`/`maxScrolls`, emite `navigation:done` con `reason:"limit_duration"`/`"limit_scrolls"`.
7. **Pausa:** si `document.hidden` o llega `pause`, suspende el bucle, desconecta el observer, cancela
   temporizadores y conserva `progress` (defensa en profundidad; el gestor también pausa).
8. **Errores:** cualquier excepción se traga y se convierte en `navigation:stalled` con
   `reason:"exception"`; jamás se propaga a la página (Art. V). `disconnect()` es idempotente y se llama en
   `done`, `blocked`, `error`, `stop` y antes de recargar la página.

Eventos (content → background), siempre con `taskId` y `platform`:

| Evento | Carga útil | Cuándo |
|---|---|---|
| `navigation:item_visible` | `{termIndex, count}` | Tras un scroll con nodos nuevos (solo recuento) |
| `navigation:progress` | `{termIndex, phase, planStep, actions, scrolls, itemsSeen, elapsedMs, pageLoads, expectNavigation?}` | Tras cada paso/scroll (el gestor lo persiste con *throttle*) |
| `navigation:stalled` | `{termIndex, reason, scrolls}` | `end_of_feed`, `wait_timeout`, `no_container`, `wrong_page`, `exception` |
| `navigation:blocked` | `{code}` | Captcha/checkpoint/actividad inusual detectados |
| `navigation:done` | `{reason}` | `completed`, `limit_duration`, `limit_scrolls` |
| `navigation:unloaded` | `{}` | `pagehide`; el gestor espera la nueva página |
| `navigation:visibility` | `{hidden}` | `visibilitychange`; el gestor decide pausar/reanudar |

### 4.7 Gestor (`navigation-manager.js`)

**Mensajes del popup** (`runtime.onMessage`):

| Mensaje | Entrada | Respuesta |
|---|---|---|
| `NAV_LIST_TASKS` | — | `{tasks, activeTaskId, defaults, bounds, platforms, uiPresent}` |
| `NAV_CREATE_TASK` | `{platform, kind, terms, destinationId?, limits?}` | `{ok, task}` o `{ok:false, error}` |
| `NAV_START` | `{taskId}` | `{ok, state}` o `{ok:false, error}` |
| `NAV_PAUSE` | `{taskId}` | `{ok}` |
| `NAV_RESUME` | `{taskId}` | `{ok}` |
| `NAV_STOP` | `{taskId}` | `{ok}` |
| `NAV_DELETE_TASK` | `{taskId}` | `{ok}` (detiene antes si está activa) |
| `NAV_SET_DEFAULTS` | `{limits}` | `{ok, defaults}` (recortados a los topes) |

**Mensajes del fondo al content script** (solo al `taskTabId`):

| Mensaje | Entrada | Respuesta |
|---|---|---|
| `NAV_PING` | — | `{ok:true, platform}`; comprueba que el content script está listo |
| `NAV_RUN` | `{task, limits, adapterId, resume}` | `{ok}`; arranca o reanuda el motor |
| `NAV_PAUSE` | `{taskId}` | `{ok}` |
| `NAV_RESUME` | `{taskId}` | `{ok}` |
| `NAV_STOP` | `{taskId}` | `{ok}`; el motor llama a `disconnect()` |

Los envíos usan `tabs.sendMessage` con reintentos acotados (≤ 5 s) mientras el content script termina de
cargar. Si no responde, la tarea pasa a `error` con `lastError.code = "content_unavailable"`.

El gestor **solo acepta** eventos de navegación cuyo `sender.tab.id` sea el `taskTabId` y cuyo `taskId`
coincida con la tarea activa; cualquier otro se ignora (evita que una pestaña vieja mueva una tarea nueva).

**Pestaña (ADR-010 §3):**

1. `tabs.query({active:true, currentWindow:true})`. Si la URL casa con `adapter.match` → **se reutiliza**.
2. Si no, `tabs.create({url: entryUrl, active:true})` y se guarda `taskTabId`. `entryUrl` es la raíz
   del sitio… salvo para `kind:"destination"`, que abre la **URL del destino configurado** por el
   usuario (excepción ADR-010 §2/§1b). Son las únicas URLs que escribe la extensión.
3. Solo se envía `tabs.sendMessage` al `taskTabId`. Nunca se hace `tabs.update` sobre una pestaña ajena.
4. `tabs.onRemoved` del `taskTabId` → pausa con `"tab_closed"` y descarta `"page_load"`/`expectNavigation`.
   Si el usuario cambia esa pestaña a otro host (`tabs.onUpdated`), pausa con `"left_site"`; no se le
   devuelve a la red.
5. Si al reanudar tras `tab_closed` la pestaña ya no existe, se abre una nueva en la `entryUrl` del
   modelo y se reinicia **el término actual** (los posts ya capturados se deduplican por `key`).
6. No se añade el permiso `tabs`: el host `https://mastodon.social/*` ya permite leer la URL de la pestaña
   activa de esa red; `tabs.create` no requiere permiso. Si la URL no es legible, se trata como «no casa»
   y se abre pestaña nueva.

**Visibilidad y popup:**

- `navigation:visibility {hidden:true}` → añade `"visibility"`; `hidden:false` → la quita y reanuda si no
  quedan razones.
- El popup se conecta con `runtime.connect({name:"navigation-ui"})`. Mientras haya puertos, `uiPresent:true`.
  Al cerrarse el último puerto, se añade `"popup"`; al abrirse de nuevo, se quita y se reanuda si procede.
- Una pausa manual (`"user"`) nunca se quita sola.

**Navegación del propio sitio (búsqueda/perfil):**

- `navigation:unloaded` o `tabs.onUpdated` con `status:"loading"` en el `taskTabId` → añade `"page_load"` y
  guarda `progress`.
- Cuando el content script vuelve a estar disponible (ping con reintentos acotados, ≤ 5 s), si la nueva URL
  casa, no hay muro y el motor había marcado `expectNavigation` antes del último paso del plan, quita
  `"page_load"` y envía `NAV_RUN` con `resume:true`. El motor arranca en `progress.phase` (normalmente
  `"scroll"`).
- Una carga **no** provocada por el plan (el usuario navega a mano) no se auto-reanuda: deja la tarea en
  pausa `"page_load"` y requiere que el usuario pulse «Reanudar». Así la extensión no compite con la persona
  por el control de la pestaña. `expectNavigation` es transitorio: se limpia al consumirse, al pausar o al
  terminar.
- `progress.pageLoads++` en cada carga. Más de 5 por tarea → `navigation:stalled` `reason:"page_load_loop"`,
  estado `error`.
- Si la nueva URL no casa → pausa `"left_site"`; no se abre otra pestaña por detrás. Si el usuario vuelve
  a una URL que casa, se quita `"left_site"` y se reanuda si no quedan otras razones.

**Vigilante de límites:** un `setTimeout` de `maxDurationMs + 5000` por tarea activa. Al vencer, envía
`NAV_STOP`, marca `done`/`limit_duration` y registra el evento. Se cancela al pausar/terminar.

**Persistencia:** el store se actualiza en memoria y se escribe con *throttle* (≤ 1 vez/s) y en cada cambio de
estado; `storage.local.set` nunca bloquea el bucle. Los eventos de progreso no se guardan uno a uno.

**Errores:** `StatsManager.addError("navigation", pageUrl, detail, platform)` para `no_container`,
`wrong_page`, `exception`, `page_load_loop` y `blocked`. `end_of_feed` y `wait_timeout` **no** cuentan como
error de entrega; `wait_timeout` se anota como aviso en `lastError` de la tarea. El error no tumba la
captura (Art. V).

### 4.8 Configuración

`config.navigation` es una sección **aditiva y opcional** (no cambia `configVersion` 3; ausente = defaults):

```js
navigation: {
  minDelayMs: 1500,
  maxDelayMs: 3000,
  maxDurationMs: 600000,
  maxScrolls: 80,
  stallMs: 8000,
  destinations: [
    { id: "dst-1", platform: "facebook", label: "Página pública X", url: "https://www.facebook.com/X" }
  ]
}
```

`validateConfig` recorta los cuatro límites a los topes de §4.3 y `stallMs ∈ [3000, 15000]`. `maxScrolls` y
`maxDurationMs` son **techos**, no objetivos: el usuario puede bajarlos, nunca subirlos por encima de
10 min/80 scrolls. La regla «una tarea activa» no es configurable.

`destinations` es la lista de **destinos públicos** del usuario (ADR-010 §1b): máximo 50, `label` no
vacío (≤ 80 caracteres), `platform` ∈ `NAVIGATION_PLATFORMS`, `url` **literal** guardada por el
usuario (≥ 1 y ≤ 500 caracteres), validada al guardar: esquema `https`, sin userinfo (`user:pass@`),
sin fragmento, y host igual o subdominio del host de la `entryUrl` de esa plataforma (p. ej.
`www.facebook.com`). Una URL inválida se descarta y se anota; jamás se «corrige» ni se completa.
Estos destinos son la única excepción a la prohibición de URLs (§4.5/ADR-010 §2).

`NAV_SET_DEFAULTS` escribe `sc_config.navigation` usando `validateConfig`; el gestor lee esa sección del
storage al responder `NAV_LIST_TASKS`. El guardado de «Ajustes» del popup debe conservarla (SPEC-032 RF-5);
el background no mantiene una segunda copia de los defaults de navegación.

### 4.9 Captura y estadísticas

- La navegación no crea registros `post@2` ni llama a los sinks. El interceptor de red y el pipeline
  existentes siguen haciendo su trabajo con lo que el sitio carga.
- `StatsManager.addError` acepta la etapa `"navigation"` (documentada en JSDoc). SPEC-032 la pinta como
  «navegación».
- `byPlatform` no gana contadores nuevos: el progreso de la tarea vive en `sc_navigation_tasks`; los errores
  de navegación ya quedan asociados a la plataforma en `lastErrors[].platform`.

### 4.10 Manifest

`background.scripts`, después de `lib/stats.js` y antes de `background.js`:

```
"lib/navigation/task-model.js",
"lib/navigation/navigation-manager.js",
```

Sin permisos nuevos. La entrada de `content_scripts` para `https://*.facebook.com/*` (namespace, engine,
adaptador, puente) la añade SPEC-034 (piloto), y la de `https://mastodon.social/*`, SPEC-033, porque el
host y el adaptador son de cada red (Art. IV/VI).

## 5. Requisitos

- **RF-1** Inicio manual: ninguna tarea pasa a `running` sin `NAV_START`.
- **RF-2** Una sola tarea activa; un segundo `NAV_START` se rechaza sin tocar la primera.
- **RF-3** Retardo aleatorio en `[minDelayMs, maxDelayMs]` antes de cada paso/scroll; inyectable en tests.
- **RF-4** Topes duros de tiempo y scrolls, comprobados por motor y gestor.
- **RF-5** Pausa/stop idempotentes y `disconnect()` obligatorio al terminar.
- **RF-6** `blocked` detiene sin reintento y sin ejecutar más pasos.
- **RF-7** El adaptador nunca fabrica URLs; el motor nunca usa `history`, `reload` ni `fetch`.
- **RF-8** Pausa por visibilidad, popup, pestaña cerrada o salida del sitio; reanudación solo por la causa
  correspondiente.
- **RF-9** Continuidad tras una navegación del sitio, con tope de 5 cargas por tarea.
- **RF-10** Errores de navegación en `SC.stats` con etapa `navigation` y plataforma.
- **RNF-1** Sin dependencias de runtime; scripts clásicos con `SC` (ADR-001).
- **RNF-2** Sin secretos en tareas, logs ni storage (Art. II/III).
- **RNF-3** El motor nunca lanza hacia la página; todo error se convierte en evento (Art. V).
- **RNF-4** Los observadores y temporizadores se desconectan en pausa/stop (sin fugas).

## 6. Criterios de aceptación (verificables)

- [x] CA-1 `normalizeStore` migra ausencias, recorta límites, descarta plataformas/estados desconocidos y
      garantiza una sola tarea no terminal. → *`tests/unit/navigation-task-model.test.mjs` con reloj fijo*
- [x] CA-2 La máquina de estados respeta las transiciones de §4.4; `start` con otra tarea activa falla;
      `pause`/`stop` son idempotentes. → *tests puros de `task-model` + gestor con `browser` doble*
- [x] CA-3 El motor ejecuta un plan simulado, hace N scrolls, emite `item_visible`/`progress`, se detiene en
      `maxScrolls`/`maxDurationMs` y `disconnect()` deja de emitir. → *jsdom + temporizadores falsos*
- [x] CA-4 `isBlocked` verdadero antes de empezar no ejecuta ni un paso; emite `blocked` y el gestor marca
      `blocked` sin reintento. → *test con adaptador falso*
- [x] CA-5 Reutiliza la pestaña activa si casa; si no, crea una nueva en `entryUrl`; nunca actualiza una
      pestaña ajena. → *gestor con `tabs` doble*
- [x] CA-6 Visibilidad, popup, pestaña cerrada y salida del sitio añaden/quitan sus razones; `"user"` no se
      quita sola; un evento con otro `tabId`/`taskId` se ignora. → *gestor con eventos falsos*
- [x] CA-7 Un `no_container`/`exception`/`blocked` llama a `StatsManager.addError("navigation", …, platform)`
      y no rompe el pipeline. → *test con `SC.stats` doble*
- [x] CA-8 `manifest.json` carga los scripts nuevos en orden y sigue sin `<all_urls>` ni permisos nuevos. →
      *`tests/unit/navigation-integration.test.mjs` + revisión*
- [x] CA-9 Los módulos de navegación no contienen `fetch`, `XMLHttpRequest`, `location.reload`,
      `history.` ni `scrollBy`. → *test de escaneo de fuentes (como CA-4 de SPEC-003)*
- [x] CA-10 `npm test` en verde y `web-ext lint -s src` sin errores nuevos. → *CI local (986/986, 0 errores)*

## 7. Plan de tareas (pequeñas, ordenadas, cada una deja los tests en verde)

1. [x] **Namespace y modelo**: `SC.navigation` en `namespace.js`; `task-model.js` con normalización,
       recorte de límites y transiciones + tests (CA-1/CA-2). *(hecho 2026-12-18; 23 tests:
       `tests/unit/navigation-task-model.test.mjs`)*
2. [x] **Store del gestor**: cargar/guardar `sc_navigation_tasks` con *throttle* y recuperación de
       `running` → `paused` + tests. *(hecho 2026-12-18; 15 tests con reloj fijo:
       `tests/unit/navigation-manager-store.test.mjs`; migración idempotente y fallback si storage falla)*
3. [x] **Pestaña y mensajes**: `NAV_LIST/CREATE/START/PAUSE/RESUME/STOP/DELETE/SET_DEFAULTS`; política de
       pestaña; rechazo de segunda tarea + tests (CA-2/CA-5). *(hecho 2026-12-18; 20 tests:
       `tests/unit/navigation-manager-messages.test.mjs`; ping ≤5 s por intentos; vigilante de límites
       armado en start/resume y cancelado en pausa/stop; `validateConfig` sanea la sección `navigation`
       (límites + destinos); la máquina de estados gana `pending→error` para fallos de arranque
       (content_unavailable/destination_missing, §4.7))*
4. [x] **Motor, parte 1**: registro de adaptadores, ejecución de planes declarativos, retardo inyectable y
       `disconnect()` + tests jsdom (CA-3/CA-9). *(hecho 2026-12-18; `src/lib/navigation/engine.js`)*
5. [x] **Motor, parte 2**: scroll, `MutationObserver`, `item_visible`, `stalled`, límites y
       `isBlocked` + tests (CA-3/CA-4). *(hecho 2026-12-18; 19 tests en
       `tests/unit/navigation-engine.test.mjs` con jsdom + reloj falso; semántica acordada:
       wait_timeout cierra el término como aviso y pasa al siguiente; no_container/exception/
       blocked marcan la run como fallida sin `done`; la pausa durante una espera suspende y
       repite el paso al reanudar; el cierre de un término NO desconecta — solo done/blocked/
       error/stop, §4.6.8)*
6. [x] **Puente de content script**: mensajes, `visibilitychange`, `pagehide`, reenvío de eventos + tests
       con `runtime` doble. *(hecho 2026-12-18; `navigation-content.js`, 9 tests; defensa: el
       adaptador nombrado debe casar la URL actual o se emite stalled wrong_page)*
7. [x] **Pausas y continuidad**: razones múltiples, popup por puerto, pestaña cerrada, `page_load` y tope de
       5 cargas + tests (CA-6). *(hecho 2026-12-18; 14 tests; la reanudación automática envía NAV_RUN
       resume:true — el motor salta el plan si el progreso quedó en fase scroll; solo se auto-reanuda
       con expectNavigation: una carga manual exige «Reanudar»)*
8. [x] **Stats y manifest**: etapa `navigation`, scripts de background y test de carga (CA-7/CA-8).
       *(hecho 2026-12-18; `background.scripts` con task-model + navigation-manager tras stats.js;
       wiring NAV_*/navigation:* en background.js con init() sin autoarranque; escaneo CA-9)*
9. [x] **Cierre**: `npm test`, lint, `/review`, `memory.md`. Sin E2E propia: la hace el piloto
       (SPEC-034 Facebook; Mastodon: SPEC-033). *(2026-12-18: suite 986/986, lint 0 errores;
       quedan pendientes la integración con la pestaña «Navegación» real de SPEC-032 y el E2E)*

## 8. Estrategia de pruebas

- **Puras (Node)**: `task-model.js` con `now` inyectado; sin `browser`.
- **Gestor (Node + `vm`)**: dobles de `browser.tabs`, `browser.runtime`, `browser.storage.local`,
  `browser.windows`, `setTimeout/clearTimeout`; reloj y azar inyectados.
- **Motor (jsdom + temporizadores falsos)**: un adaptador ficticio con selectores sobre un DOM mínimo;
  `MutationObserver` real de jsdom; sin red.
- **Contrato de eventos**: cada evento lleva `taskId`/`platform`; `item_visible` solo cuenta, no incluye
  nodos ni texto.
- **Estático**: escaneo de fuentes para APIs prohibidas (CA-9) y del manifest (CA-8).
- **E2E**: Firefox con SPEC-033; login manual y una sola tarea corta. La hace el propietario (Art. X).

## 9. Riesgos y preguntas abiertas

- **Throttling de temporizadores** en pestañas ocultas: por eso la tarea se pausa al ocultarse; el motor
  nunca depende de `setInterval` en background.
- **Navegación completa vs SPA**: Mastodon es una SPA, pero una búsqueda podría recargar. La fase `"scroll"`
  antes del último paso y el tope de 5 cargas cubren ambos casos; hay que verificarlo en `/recon`.
- **Persistencia del background MV2**: si el background se reinicia, las tareas `running` pasan a `paused`
  (`background_restart`); no se autoarrancan.
- **Pausa por popup**: es una decisión del propietario y puede sorprender (cerrar el popup detiene la
  tarea). La UI debe explicarlo en una línea (SPEC-032).
- **Doble pausa** (popup + pestaña oculta): el conjunto de razones evita que una reanudación indebida quite
  la otra. Es la parte más delicada de testear.
- **`isBlocked` conservador**: un falso negativo deja la tarea estancada; un falso positivo la bloquea sin
  motivo. Se exigen marcadores verificados en fixtures (SPEC-033).
- **Términos del usuario**: se guardan en claro en `storage.local` (son datos, no secretos). El borrado de
  la tarea los elimina; no se envían a ningún sink.
- **¿Reanudar una tarea `error` desde el principio?** Se permite manualmente, pero nunca se hace sola. Si el
  propietario prefiere prohibirlo, se cambia en una línea de la máquina de estados.
- **¿Varias tareas `pending` en cola?** Se permiten, pero no se ejecutan solas; solo una activa a la vez.
- **Tarea activa = `running` o `paused`**: se eligió la regla estricta para no tener dos pestañas de
  navegación vivas ni conflictos al reanudar. Si el propietario prefiere poder iniciar otra mientras una
  está en pausa, se relaja la regla y se libera la pestaña al pausar; no cambia el contrato de eventos.
- **¿Se quiere un límite de almacenamiento?** 20 términos × 20 tareas es pequeño; si crece, se poda con una
  política explícita (no inventada).

## 10. Registro

- 2026-12-11 — creada por `architect` a partir de los borradores informales SPEC-031/032/033 (sin extensión).
  Sustituye el motor de scroll genérico por un motor de **navegación acotada** con contrato de adaptador
  declarativo, tareas `tasks@1` y política de pestaña/pausa. Sin código, sin commits.
- 2026-12-18 — **aprobada** (ADR-010 aceptado). Ampliada con los orígenes de ADR-010 §1b: kinds
  `group` y `destination` (con `destinationId`), lista `config.navigation.destinations` con validación
  (URLs literales del usuario = única excepción a la prohibición de URLs), `openGroup` en el contrato
  del adaptador, regla de recencia para los planes de `search` y `NAVIGATION_PLATFORMS` fase 1 =
  `["facebook"]` (piloto SPEC-034; Mastodon entra con SPEC-033).
