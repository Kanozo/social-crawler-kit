# ADR-010 — Política de navegación acotada por la propia web

- Estado: **Propuesta** (decide el propietario; hasta su aprobación, SPEC-031/032/033 quedan en `borrador`)
- Fecha: 2026-12-11
- Specs afectadas: SPEC-031 (motor y gestor), SPEC-032 (UI), SPEC-033 (adaptador Mastodon)
- Relacionados: ADR-001 (Firefox MV2 y scripts clásicos), ADR-004 (captura pasiva), ADR-005 (estrategia de pruebas)

## Contexto

Hasta hoy la extensión es **solo pasiva** (Art. I): captura lo que el navegador del usuario ya recibe y el DOM
ya renderizado, pero no desplaza la página ni usa los controles del sitio. La cobertura depende de que una
persona navegue, y el propietario quiere que la extensión pueda recorrer por sí misma los resultados de una
búsqueda, un perfil público o la timeline de inicio.

El propietario eligió la **opción (c)** el 2026-12-11: la extensión **sí puede navegar**, pero solo con los
medios que ofrece la propia web. Esta decisión choca de frente con la redacción actual del Art. I y con la
lectura estricta del Art. X (que habla de agentes, no de la extensión en ejecución). Por eso hace falta una
enmienda constitucional explícita, no un cambio de código encubierto.

La navegación **no sustituye a la captura pasiva**: sigue prohibido pedir datos a las APIs de las redes. Lo
que cambia es quién provoca la navegación que hace que el sitio pida y renderice contenido. La captura sigue
leyendo únicamente lo que el sitio ya solicitó (ADR-004 sigue vigente).

## Decisión

### 1. Navegación acotada (permitida)

La extensión puede, **dentro de una tarea iniciada manualmente por el usuario**:

1. Escribir un término en el **buscador del propio sitio** y enviarlo con `Enter` o con el botón de buscar.
2. Elegir un resultado de la lista que el sitio renderiza.
3. Desplazar el contenedor de scroll del sitio para que cargue más contenido (scroll infinito o paginación).
4. Usar los controles de paginación del sitio (`Siguiente`, `Cargar más`, pestañas internas de resultados).
5. Abrir el perfil público de una cuenta **a través de los resultados del buscador**, no por URL directa.

Cada paso espera entre **1,5 y 3 s aleatorios**; una tarea dura como máximo **10 minutos** y **~80 scrolls**;
solo puede haber **una tarea activa** a la vez. Los valores por defecto son configurables dentro de esos
límites.

### 2. Prohibiciones (no negociables)

Queda prohibido, también dentro de una tarea:

- Fabricar URLs de búsqueda, perfil o paginación; manipular el historial (`pushState`, `replaceState`,
  `history.back/forward`); navegar a URLs profundas construidas por la extensión.
- `window.location.reload()` o cualquier recarga.
- Simular teclas o gestos **salvo `Enter` como envío del formulario de búsqueda** (explícitamente permitido
  por la decisión del propietario); en particular, nada de `ArrowDown`, `PageDown`, ruedas sintéticas ni
  swipes.
- Tocar elementos `<video>` (reproducir, pausar, escuchar `ended`, saltar).
- `scrollBy`/`scrollTo` de «despertar» el lazy-load tras un estancamiento; el scroll es el avance normal de
  la tarea, no un truco para forzar carga.
- Evadir anti-bot, resolver captchas, reintentar tras un muro o tras «actividad inusual».
- Añadir hosts nuevos sin ADR. La navegación solo ocurre en hosts ya declarados por el adaptador de captura.

Ante captcha, checkpoint, «actividad inusual» o bloqueo equivalente: **parar de inmediato**, dejar la tarea
en `bloqueada`, avisar en el popup y **no reintentar**.

### 3. Pestaña y visibilidad

- Si la pestaña **activa** ya está en la red, se reutiliza. Si no, se abre una pestaña nueva en primer plano
  en la **raíz del sitio** (única URL de entrada permitida; nunca una URL de búsqueda o perfil).
- Nunca se navega una pestaña de otra web. Si el usuario cambia esa pestaña de sitio, la tarea se pausa; no
  se le devuelve a la red por la fuerza.
- Al ocultar la pestaña, minimizar la ventana, cerrar el popup o cerrar la pestaña: **pausa**. Al volver la
  visibilidad o reabrir el popup: **reanuda** solo si la pausa fue por esa causa. Una pausa manual del
  usuario no se reanuda sola. Si se cierra la pestaña, la tarea queda en pausa y no se reabre sola.

### 4. Alcance de la primera entrega

Solo **piloto Mastodon**: búsqueda, perfil público y timeline de inicio, sobre `https://mastodon.social/`.
Los **feeds de vídeo vertical** (Reels, Shorts, TikTok) quedan **fuera de alcance**: necesitan spec propia y
ADR propio porque su navegación no es scroll sino reproducción y avance por vídeo.

### 5. Enmienda propuesta a la constitución

El propietario debe aprobar esta redacción (o modificarla), subir la versión de `constitution.md` (1.1 → 1.2)
y anotarlo en `memory.md`. **Este ADR no edita `constitution.md`.**

**Artículo I — Captura pasiva y navegación acotada (redacción propuesta)**

> La extensión **solo lee** lo que el navegador del usuario ya recibe (respuestas de red que él o la propia
> página provocaron al navegar, y el DOM/JSON embebido ya renderizado). **Prohibido** emitir peticiones
> propias a las APIs de las redes (`fetch`/`XHR` a sus APIs, paginar por cuenta propia, resolver URLs,
> descargar medios).
>
> La extensión **puede navegar de forma acotada** cuando una persona inicia una tarea: escribir en el
> buscador y enviarlo con `Enter` o el botón del sitio, elegir resultados, desplazar el contenedor de scroll
> y usar los controles de paginación **del propio sitio**. Esta navegación no puede fabricar URLs, manipular
> el historial, recargar la página, simular teclas o gestos (salvo `Enter` en el buscador), tocar `<video>`,
> evadir anti-bot ni reintentar tras un muro. Ante captcha o checkpoint se detiene y se avisa.
>
> Las únicas peticiones salientes permitidas siguen siendo las de los *sinks* (Telegram y la API de ingesta
> configurada por el usuario) y las del propio navegador.

**Artículo X — Automatización responsable (redacción propuesta)**

> Las reglas de este artículo aplican a los **agentes** y a la **extensión cuando navega por sí misma**:
> cuentas de prueba o la sesión del propio usuario, nunca cuentas de terceros; el inicio de sesión lo hace
> una persona; ritmo humano, sin ráfagas ni bucles masivos; tope de tiempo y de acciones por tarea; una sola
> tarea a la vez; parada ante captcha, checkpoint o «actividad inusual», sin evasión ni reintentos. Las
> capturas crudas viven en `.scratch/` y se sanean antes de entrar al repo. El usuario es responsable de
> cumplir los términos de cada plataforma.

### 6. Contrato nuevo `tasks` v1

Las tareas de navegación son un **contrato nuevo y versionado** (`social-crawler/navigation-tasks@1`),
guardado en `storage.local` bajo `sc_navigation_tasks`, sin secretos. Su migración, estados y límites se
definen en SPEC-031 §4.3. Cambiar ese contrato exige ADR e incremento de versión (Art. VII).

## Alternativas consideradas

| Alternativa | Por qué no |
|---|---|
| **Mantener solo captura pasiva (statu quo)** | El propietario quiere cobertura autónoma; la opción (a) no la da. Sin una tarea iniciada a mano, la extensión sigue exactamente como hoy. |
| **Navegar fabricando URLs** (`/search?q=…`, `/@cuenta`) | El propietario lo prohíbe expresamente: el sitio debe construir sus propias URLs a partir de sus controles. Además es más frágil y más detectable. |
| **Peticiones directas a la API de Mastodon** | Viola el Art. I y ADR-004; exige tokens/cabeceras de sesión y es exactamente el patrón que la extensión evita. |
| **Automatización externa** (script del usuario, WebDriver, MCP) | Mantiene la extensión pasiva, pero no se integra con tareas, cola, stats ni popup; WebDriver no está disponible dentro de una extensión MV2. |
| **Navegación por vídeo (Reels/Shorts/TikTok)** | Excluida de esta entrega; requiere contrato y ADR propios (reproducción, `ended`, avance por vídeo). |
| **Navegación acotada por controles del sitio (elegida)** | Cumple la decisión (c), mantiene la captura pasiva y permite parar/auditar cada paso. |

## Consecuencias

(+) La captura deja de depender solo de que el usuario navegue; una tarea puede recorrer búsqueda, perfil y
home con el buscador del sitio.
(+) Todo el comportamiento queda acotado y auditable: una tarea, límites duros, pausa/stop siempre
disponibles, parada ante muro.
(+) No se añaden permisos: `https://mastodon.social/*` ya está en `permissions`; el cambio de manifest es una
entrada de `content_scripts` (Art. IV), no un permiso nuevo.

(−) La extensión pasa a **actuar** sobre páginas: aumenta el riesgo de detección y la exposición a los
términos de cada red. El usuario asume esa responsabilidad (Art. X enmendado).
(−) Más estado que mantener: máquina de estados, límites, persistencia, pausas por visibilidad/popup/pestaña
y continuidad tras una navegación del sitio.
(−) Los selectores de Mastodon **no están verificados**; SPEC-033 empieza con `/recon` y fixtures HTML
saneadas. Sin esa evidencia no se implementa (Art. VIII).
(−) Los feeds de vídeo quedan fuera; TikTok/Reels/Shorts no se cubren con este ADR.
(−) El popup gana una pestaña y una responsabilidad más; SPEC-032 debe mantener el panel en 420×600 y no
romper las tres pestañas actuales.

## Aprobación

1. El propietario aprueba o corrige la redacción de los Art. I y X propuestos.
2. Se actualiza `constitution.md` a la versión 1.2 y se anota en `memory.md`.
3. Este ADR pasa a **Aceptada**; SPEC-031/032/033 pasan de `borrador` a `aprobada` y pueden implementarse.
4. Hasta entonces, **no se escribe código de navegación** ni se toca el manifest.

## Registro

- 2026-12-11 — creado por `architect` a partir de la decisión del propietario (opción c). Sustituye los
  borradores informales SPEC-031/032/033 sin extensión. Sin cambios en `src/`, `tests/` ni
  `constitution.md`.
