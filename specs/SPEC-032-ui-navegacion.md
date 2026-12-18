# SPEC-032 — Popup: pestaña «Navegación» y gestión de tareas

- **Estado:** implementada (T1–T7, 2026-12-18; pendiente captura manual de Firefox, CA-9)
- **Depende de:** SPEC-017 (panel del popup), SPEC-031 (motor y gestor), ADR-010
- **ADR relacionados:** ADR-001 y ADR-005 (pruebas), ADR-010 (política de navegación)
- **Agentes:** architect · implementer · qa-tester · reviewer

> **Cambio de contrato de UI:** esta spec amplía el panel de SPEC-017 de **tres a cuatro pestañas**. El
> criterio CA-1 de SPEC-017 («tres pestañas») queda superado por §4.1 de esta spec; su test
> `popup-panel` debe actualizarse a cuatro. Nada más del panel cambia.

## 1. Contexto y problema

El panel de SPEC-017 responde a «¿está capturando?», «¿qué entra y qué se entrega?» y «¿qué falla?». Pero
las tareas de navegación de SPEC-031 no tienen dónde vivir: el usuario no puede crearlas, iniciarlas,
pausarlas ni ver su progreso. Sin una superficie de control, el motor quedaría inaccesible.

El propietario fijó la experiencia: **inicio manual** con un botón, Pausar y Detener siempre disponibles,
una sola tarea a la vez, límites prudentes y aviso claro cuando una tarea queda bloqueada. El popup es el
único lienzo (SPEC-017 §3); no se abre una pestaña completa ni se añade una ventana nueva.

## 2. Objetivos

- Una cuarta pestaña **Navegación** dentro del panel de 420×600, sin romper las tres existentes.
- Crear una tarea con plataforma, tipo y una lista manual de términos; límites ajustables dentro de los
  topes del ADR-010.
- Ver el estado en vivo de la tarea activa: término actual, elementos vistos, tiempo y aviso.
- Iniciar, pausar, reanudar, detener y borrar con confirmación en línea para lo destructivo.
- Explicar en una línea por qué cerrar el popup pausa la tarea (decisión del propietario).
- Errores de navegación integrados en «Errores recientes» con la etiqueta «navegación».
- Accesible y sin recursos externos (Art. IV).

## 3. Fuera de alcance

- Programar tareas, autoarrancarlas o encolarlas para que se ejecuten solas.
- Navegación de redes distintas de Mastodon en esta entrega (el selector muestra solo las que tengan
  adaptador de navegación; en fase 1, una).
- Feeds de vídeo vertical (Reels, Shorts, TikTok).
- Editar selectores, hosts o permisos desde la UI.
- Historial o gráficas de tareas pasadas; solo el estado actual y los errores recientes.
- Cambios en captura, sinks, `post@2` o el payload legacy.

## 4. Diseño

### 4.1 Pestañas

Orden definitivo: **Actividad · Navegación · Destinos · Ajustes**. La nueva pestaña va segunda porque
comparte naturaleza con «Actividad» (lo que está pasando ahora). Se mantienen:

- `role="tablist"`, `role="tab"`, `role="tabpanel"`, `aria-selected`, `aria-controls`, `aria-labelledby`.
- Flechas izquierda/derecha, `Home`/`End` y foco visible (SPEC-017 CA-7).
- El refresco de 2 s de Actividad no recrea controles ni pierde el foco (SPEC-017 §10).
- El panel sigue midiendo 420×600 como máximo, con scroll interno y sin scroll horizontal.

El test `tests/unit/popup-panel.test.mjs` que exige exactamente `tab-actividad`, `tab-destinos`,
`tab-ajustes` se actualiza a la lista de cuatro. Es un cambio de expectativa, no una regresión: la
funcionalidad de las tres pestañas existentes se conserva.

### 4.2 Estructura de la pestaña

```
┌──────────────────────────────────────────────────────┐
│  Actividad   Navegación   Destinos   Ajustes         │
├──────────────────────────────────────────────────────┤
│  ▸ Nueva tarea                                       │
│    Plataforma  [Mastodon ▾]                          │
│    Tipo        [Búsqueda ▾]                          │
│    Términos    ┌──────────────────────────────┐      │
│                │ open source                  │      │
│                │ fediverso                    │      │
│                └──────────────────────────────┘      │
│    Límites     ▸ 1,5–3 s · 10 min · 80 scrolls       │
│                                   [Crear tarea]      │
├──────────────────────────────────────────────────────┤
│  Tareas                                              │
│  ▍Mastodon · Búsqueda                    ● en curso  │
│    «open source» · término 1 de 2                    │
│    34 vistos · 02:15 · 12 scrolls                    │
│    [Pausar] [Detener] [Borrar]                       │
│  ▍Mastodon · Perfil                     ○ pendiente  │
│    «@cuenta»                                         │
│    [Iniciar] [Borrar]                                │
├──────────────────────────────────────────────────────┤
│  Cerrar el popup pausa la tarea activa.              │
└──────────────────────────────────────────────────────┘
```

- **Nueva tarea**: formulario compacto, siempre visible arriba. Plataforma y tipo son `select`; la lista de
  plataformas viene de `NAV_LIST_TASKS.platforms` (no se codifica en el popup). Los términos son un
  `textarea` de una línea por término (se recortan y se descartan vacíos). Para `home` el campo de términos
  se oculta y se muestra «Se recorrerá la timeline de inicio».
- **Límites**: bloque plegable (`<details>`) con cuatro campos numéricos y sus unidades. Muestra el rango
  permitido y recorta en el cliente; el background vuelve a recortar (fuente de verdad). Botón
  «Guardar como predeterminado» dentro del bloque, separado de «Crear tarea».
- **Lista de tareas**: ordenadas por `updatedAt` descendente; la activa primero. Cada fila lleva el logo de
  la plataforma (reutiliza `src/icons/platforms/<id>.svg` de SPEC-017), tipo, resumen de términos, píldora
  de estado, línea de progreso y botones.
- **Píldoras de estado**: `pendiente`, `en curso`, `en pausa`, `bloqueada`, `terminada`, `detenida`,
  `error`. La píldora incluye texto, no solo color; `aria-label` con el estado completo.
- **Progreso**: `término X de N · M vistos · mm:ss · S scrolls`. Se actualiza en sitio, sin recrear la fila
  ni perder el foco de un botón.
- **Botones por estado**:
  | Estado | Botones |
  |---|---|
  | `pending` | Iniciar · Borrar |
  | `running` | Pausar · Detener |
  | `paused` | Reanudar · Detener · Borrar |
  | `blocked` | Borrar (sin Reanudar; aviso de por qué) |
  | `done`/`stopped`/`error` | Iniciar de nuevo · Borrar |
- **Bloqueada**: la fila muestra el motivo en una línea («captcha», «checkpoint», «actividad inusual»,
  «rate limit») y un enlace a «Errores recientes». No ofrece reintento.
- **Vacío**: si no hay tareas, una invitación breve a crear la primera; sin cifras a cero.
- **Nota de pausa**: al pie de la pestaña, una línea fija: «Cerrar el popup u ocultar la pestaña pausa la
  tarea activa; al volver se reanuda.»

### 4.3 Mensajes

La UI no habla con el content script: solo con el gestor (SPEC-031 §4.7).

| Acción UI | Mensaje | Respuesta usada |
|---|---|---|
| Cargar pestaña / refresco | `NAV_LIST_TASKS` | `{tasks, activeTaskId, defaults, bounds, platforms, uiPresent}` |
| Crear | `NAV_CREATE_TASK` | `{ok, task}` o `{ok:false, error}` |
| Iniciar | `NAV_START` | `{ok, state}` o error en línea |
| Pausar | `NAV_PAUSE` | `{ok}` |
| Reanudar | `NAV_RESUME` | `{ok}` |
| Detener | `NAV_STOP` | `{ok}` |
| Borrar | `NAV_DELETE_TASK` | `{ok}` |
| Guardar límites por defecto | `NAV_SET_DEFAULTS` | `{ok, defaults}` |

- Si `NAV_START` falla porque hay otra tarea activa, se muestra el error junto al botón y se ofrece
  «Ver la tarea activa» (desplaza la lista), no un diálogo.
- Un `NAV_CREATE_TASK` inválido (términos vacíos, tipo no permitido) muestra el motivo en el formulario y no
  crea nada.
- **Presencia del popup**: al cargar, el popup abre `browser.runtime.connect({name:"navigation-ui"})` y lo
  cierra en `unload`. El gestor usa ese puerto para pausar al cerrar y reanudar al abrir (SPEC-031 §4.7).
  Si el puerto no está disponible (tests o contexto degradado), se cae a `NAV_LIST_TASKS` cada 2 s.
- **Eventos en vivo**: el gestor empuja `navigation:progress`, `navigation:blocked` y `navigation:done` por el
  puerto. La UI actualiza solo la fila afectada; si el puerto se corta, el refresco de 2 s reconcilia.

### 4.4 Errores de navegación

- `STAGE_LABELS` gana `navigation: "navegación"`. Las filas de «Errores recientes» ya muestran plataforma,
  hora y etapa (SPEC-017 §4.2); no se crea una lista nueva.
- Un error de navegación sin URL de post usa el enlace a la pestaña de la tarea si existe (`↗`); si no,
  queda sin enlace, como el resto.
- Los eventos `end_of_feed` no se pintan como error (son el final normal de un término). Un `blocked` sí,
  con la píldora «bloqueada» en su tarea.

### 4.5 Accesibilidad y límites visuales

- 420×600 máximo; la lista de tareas hace scroll dentro de su área, el formulario queda arriba y la nota de
  pausa al pie. Nunca scroll horizontal.
- Contraste ≥ 4.5:1 para texto y ≥ 3:1 para controles; foco visible; `prefers-reduced-motion` desactiva la
  animación de la píldora «en curso».
- Cambios de estado se anuncian con `aria-live="polite"` **solo** en la píldora de la tarea activa; el
  progreso no se anuncia en cada scroll (sería ruido).
- Sin recursos externos: ni fuentes, ni iconos, ni scripts remotos (Art. IV). Los logos ya están empaquetados.
- Textos en español (Art. XII); fechas y tiempos con formato local, datos en UTC en storage.

## 5. Requisitos

- **RF-1** Cuarta pestaña `Navegación` con roles ARIA y navegación por teclado; las tres anteriores intactas.
- **RF-2** Crear tareas con plataforma, tipo (`search`/`profile`/`home`) y términos; validación en cliente y
  servidor (background).
- **RF-3** Límites ajustables dentro de los topes: 1,5–3 s, 10 min, 80 scrolls.
- **RF-4** Iniciar/Pausar/Reanudar/Detener/Borrar según la tabla de estados; una sola tarea activa.
- **RF-5** Estado y progreso en vivo sin recrear controles ni perder el foco; el guardado de «Ajustes»
  conserva `config.navigation` y el borrador local (no borra los defaults de navegación).
- **RF-6** `blocked` sin reintento y con motivo visible.
- **RF-7** Errores de navegación con etiqueta «navegación» y plataforma.
- **RF-8** Puerto de presencia para la pausa por popup; refresco de respaldo cada 2 s.
- **RF-9** Borrado con confirmación en línea (dos pasos) y cancelación al cambiar de foco.
- **RNF-1** Sin desborde a 420×600; contraste, foco y `prefers-reduced-motion` (SPEC-017 CA-8).
- **RNF-2** Sin recursos externos ni permisos nuevos.
- **RNF-3** El refresco y los eventos no pueden perder el foco ni duplicar filas.

## 6. Criterios de aceptación (verificables)

- [x] CA-1 Existen cuatro pestañas en el orden `Actividad · Navegación · Destinos · Ajustes`, con sus
      paneles y navegación por teclado; las tres antiguas conservan sus controles. → *jsdom sobre
      `popup.html` + test de teclado*
- [x] CA-2 Crear una tarea `search` con dos términos produce el objeto normalizado y el store lo guarda; un
      formulario con términos vacíos no crea nada y muestra el motivo. → *jsdom con `browser` doble*
- [x] CA-3 Con una tarea activa, el botón «Iniciar» de otra está deshabilitado o `NAV_START` devuelve error y
      la UI lo muestra sin diálogo. → *jsdom con respuesta simulada*
- [x] CA-4 Las siete píldoras de estado se pintan con texto y `aria-label`; `blocked` no muestra
      «Reanudar». → *test de render con tareas fijas*
- [x] CA-5 Los botones envían el mensaje correcto y reflejan la respuesta; el progreso se actualiza en la
      misma fila sin recrearla. → *test de eventos + identidad de nodo*
- [x] CA-6 Los límites del formulario se recortan a los topes (1,5–3 s, 10 min, 80 scrolls) y
      `NAV_SET_DEFAULTS` guarda los valores recortados. → *test con valores fuera de rango*
- [x] CA-7 Un error `stage:"navigation"` se pinta con la etiqueta «navegación» y su plataforma. → *test de
      errores*
- [x] CA-8 Abrir el popup crea el puerto `navigation-ui`; cerrarlo lo desconecta y el gestor pausa (test del
      gestor con puerto doble). → *test de presencia + SPEC-031 CA-6*
- [ ] CA-9 La pestaña no desborda a 420×600 con formulario, tres tareas y la nota al pie. → *verificación
      estática en Chromium; captura en Firefox pendiente del propietario*
- [x] CA-10 Sin `src`/`href` externos; contraste y foco según SPEC-017 CA-8; `prefers-reduced-motion`
      desactiva la animación. → *test de recursos locales + revisión*
- [ ] CA-11 `npm test` en verde y lint sin errores nuevos. → *CI local (1000/1000, 0 errores)*

## 7. Plan de tareas (pequeñas, ordenadas, cada una deja los tests en verde)

1. [x] **Armazón**: cuarta pestaña, panel vacío, ARIA y teclado; actualizar el test de tres pestañas a cuatro
       (CA-1). *(popup-panel.test.mjs actualizado a cuatro; keyboard incluido)*
2. [x] **Formulario**: plataforma/tipo/términos/límites, validación en cliente y mensajes de error (CA-2/CA-6).
       *(plataformas desde NAV_LIST_TASKS; kinds search/profile/home; home oculta términos; límites en
       segundos/minutos recortados con NAV_LIST_TASKS.bounds)*
3. [x] **Lista y píldoras**: filas, logos, estados, progreso y botones por estado (CA-4).
       *(7 píldoras con texto + aria-label; aria-live polite solo en la activa; blocked con motivo)*
4. [x] **Mensajes**: crear/iniciar/pausar/reanudar/detener/borrar y refresco en sitio (CA-3/CA-5).
       *(progreso in situ con identidad de nodo; task_active → «Ver la tarea activa»; borrado en dos pasos)*
5. [x] **En vivo**: puerto `navigation-ui`, eventos empujados y respaldo de 2 s; nota de pausa (CA-8).
       *(push de progress in situ; blocked/done/stalled → NAV_LIST_TASKS; respaldo en el intervalo de 2 s)*
6. [x] **Errores**: `navigation` en `STAGE_LABELS` y fila con plataforma (CA-7).
7. [x] **Cierre**: recursos locales, contraste, 420×600, `npm test`, lint, `/review`, `memory.md` (CA-9/CA-10/CA-11).
       *(CA-9 captura manual de Firefox pendiente del propietario; resto verificado: sin recursos externos,
       prefers-reduced-motion ya cubre la animación de la píldora)*

## 8. Estrategia de pruebas

- **jsdom sobre `src/popup.html` + `popup.js`** (patrón de `tests/unit/popup-panel.test.mjs`), con
  `browser.runtime.sendMessage` y `browser.runtime.connect` dobles. Temporizadores falsos.
- **Render con datos fijos**: cada estado, progreso largo, tarea bloqueada, lista vacía.
- **Interacción**: crear, iniciar, pausar, detener, borrar con confirmación; comprobar mensajes enviados y
  que el foco no se pierde.
- **Gestor**: la pausa por cierre de popup se prueba en SPEC-031 (CA-6) con un puerto doble; aquí solo se
  comprueba que el popup abre/cierra el puerto.
- **Manual**: Firefox a 420×600, teclado, `prefers-reduced-motion` y captura real (pendiente del
  propietario, igual que SPEC-017 CA-9).
- **No** se prueba en Chrome: el popup es de Firefox (Art. IV).

## 9. Riesgos y preguntas abiertas

- **Cuatro pestañas en 420 px**: caben con etiquetas cortas; si el propietario prefiere otro orden, se
  cambia sin tocar el contrato de mensajes.
- **Pausa al cerrar el popup**: es contraintuitiva si el usuario espera que la tarea siga. La nota al pie y
  la píldora «en pausa» deben dejarlo claro. Se puede revisar en una spec futura, pero la decisión actual
  es del propietario.
- **Puerto vs polling**: el puerto da progreso inmediato; el polling de 2 s es la red de seguridad. Si el
  puerto se corta sin `unload` (crash del popup), el gestor pausa por desconexión; es el comportamiento
  deseado.
- **Reanudación automática**: solo para pausas por visibilidad/popup/página, nunca para `"user"`. Si el
  propietario quiere reanudación siempre manual, se quita el auto-resume en el gestor.
- **Ruido de estados**: «en curso» con progreso cada segundo puede distraer; se actualiza en sitio y sin
  `aria-live` en el progreso, solo en la píldora.
- **Borrado de una tarea activa**: primero se detiene y luego se borra; la confirmación en línea evita
  accidentes.
- **Términos largos**: el resumen se trunca con elipsis y `title`; el formulario conserva el texto completo.
- **¿Historial de tareas?** Fuera de alcance; si se pide, será otra spec con retención y borrado explícitos.
- **Logo de una red sin SVG**: la placa queda vacía con el borde, igual que en SPEC-017; no se carga de
  internet.

## 10. Registro

- 2026-12-11 — creada por `architect` a partir del borrador informal SPEC-032 (sin extensión). Sustituye el
  «constructor de tareas» genérico por una pestaña concreta, inicio manual, límites del ADR-010 y pausa por
  cierre de popup. Amplía SPEC-017 a cuatro pestañas. Sin código, sin commits.
- 2026-12-18 — implementada con TDD (T1–T7): `popup.html` cuarta pestaña `tab-navegacion`/`panel-navegacion`
  (Actividad · Navegación · Destinos · Ajustes), `popup.css` con píldoras y notas, `popup.js` con la sección
  de navegación (form desde NAV_LIST_TASKS, límites recortados en cliente con `bounds`, lista con
  reconstrucción por firma y progreso in situ, borrado en dos pasos, puerto `navigation-ui` con
  reconciliación por NAV_LIST_TASKS, STAGE_LABELS.navigation). 14 tests nuevos en
  `popup-navigation.test.mjs` + `popup-panel.test.mjs` actualizado a cuatro pestañas. CA-9 (captura real
  en Firefox a 420×600) queda para el propietario.
