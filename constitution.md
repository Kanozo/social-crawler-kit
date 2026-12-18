# Constitución de Social Crawler

> Versión 1.2 · 2026-12-18 (enmienda ADR-010: navegación acotada con controles del propio sitio; la captura de datos sigue siendo pasiva). Versión 1.1 · 2026-11-08 (API de ingesta/bases de datos y regla de mensajería). Estas reglas prevalecen sobre cualquier spec, comando o instrucción de agente.
> Enmendarla requiere un ADR aprobado por el propietario del proyecto.

## Artículo I — Captura pasiva y navegación acotada
La extensión **solo lee** lo que el navegador del usuario ya recibe (respuestas de red que él o la propia
página provocaron al navegar, y el DOM/JSON embebido ya renderizado). **Prohibido** emitir peticiones
propias a las APIs de las redes (`fetch`/`XHR` a sus APIs, paginar por cuenta propia, resolver URLs,
descargar medios).

La extensión **puede navegar de forma acotada** cuando una persona inicia una tarea: escribir en el
buscador y enviarlo con `Enter` o el botón del sitio, elegir resultados, desplazar el contenedor de
scroll y usar los controles de paginación **del propio sitio** (ADR-010). Esta navegación no puede
fabricar URLs, manipular el historial, recargar la página, simular teclas o gestos (salvo `Enter` en el
buscador), tocar `<video>`, evadir anti-bot ni reintentar tras un muro. **Única excepción de URL**:
abrir un destino público guardado **literalmente** en la configuración por el usuario. Ante captcha o
checkpoint se detiene y se avisa. Los orígenes por plataforma (home de la cuenta, grupos propios,
destinos públicos configurados, palabras clave/etiquetas y feed del usuario, priorizando lo más
reciente) se definen en ADR-010 §1b.

Las únicas peticiones salientes permitidas siguen siendo las de los *sinks* (Telegram y la API de ingesta configurada por el usuario, ADR-006) y las del propio navegador.
- Un scroll automático por parte de otra herramienta no cambia esto: la captura de datos sigue siendo pasiva (ADR-004).

## Artículo II — Cero secretos en el repositorio
Tokens, `chatId`, cookies, cabeceras de sesión y credenciales **nunca** se commitean, ni en código, ni en
fixtures, ni en specs, ni en memoria. Los valores por defecto de la config son **vacíos**.
Las credenciales de Telegram las introduce el usuario en el popup y viven solo en `storage.local`.
Las credenciales de **bases de datos** viven únicamente en la configuración de la API (variables de entorno o `api.config.json`, fuera del repo y de la extensión). La extensión solo guarda la `baseUrl` y una **API key de ingesta** (revocable), introducida por el usuario.
Si un secreto se filtra: se revoca primero, se limpia el historial después.

## Artículo III — Minimización y privacidad
- Solo se capturan posts públicos visibles en la navegación del usuario. **Nada** de mensajería privada
  (Messenger, DMs, chats); las operaciones de mensajería se ignoran por lista explícita.
- **Mensajería privada** (WhatsApp, chats de Telegram, DMs de cualquier red) queda **excluida** salvo ADR de enmienda aprobado (ADR-007) con lista blanca de conversaciones y opt-in explícito por cada una.
- Los payloads no incluyen tokens de sesión, cookies ni identificadores del propio espectador.
- Todo dato local (JSON, IndexedDB) es del usuario y se borra con una acción explícita en el popup.

## Artículo IV — Firefox MV2 y permisos mínimos
- Línea base: Firefox, Manifest V2, `webRequest` + `filterResponseData` (ADR-001). No se promete compatibilidad con Chrome.
- Cada plataforma declara **sus propios hosts**; nunca `<all_urls>`.
- Un permiso nuevo (`downloads`, `unlimitedStorage`, …) requiere ADR y justificación en la spec.
- La extensión no ejecuta código remoto ni carga scripts externos.
- La API de ingesta se alcanza con permisos de host explícitos: `127.0.0.1`/`localhost`, o el origen remoto concreto como **permiso opcional** pedido al usuario. `http://` solo para localhost; remoto exige HTTPS (ADR-006).

## Artículo V — La página no se rompe
En el interceptor de red: se reenvía **siempre** el cuerpo original (`filter.write`) y se cierra el filtro
pase lo que pase. Un fallo de parseo, de adaptador o de sink **jamás** puede propagarse a la página ni
bloquear la carga. Procesar es siempre asíncrono y posterior a la entrega del cuerpo.

## Artículo VI — Arquitectura aislada
- El **core** no conoce plataformas; las plataformas se registran mediante el contrato de adaptador.
- Un adaptador **no importa** código de otro adaptador. Lo común sube a `lib/core`.
- Los *sinks* no conocen la forma interna de los posts nativos; consumen el registro canónico (y, solo para
  compatibilidad, el payload legacy que el adaptador entrega).
- Cero dependencias de runtime en la extensión. Las de desarrollo son libres si están justificadas.
- La **API** (`api/`) es un servicio aparte con sus propias dependencias (drivers de BD). No conoce plataformas: solo recibe registros `post@2` y los persiste.

## Artículo VII — Contratos versionados
- Registro canónico: `social-crawler/post@2` (`schemas/post.v2.schema.json`).
- El payload **legacy** de Facebook/Instagram hacia Telegram (claves, nombres `fb-<id>.json`/`ig-<id>.json`,
  hora de La Habana) es un contrato con el consumidor externo *reaper* y está **congelado**. Romperlo exige ADR.
- Todo cambio de schema incrementa versión y trae migración o compatibilidad.

## Artículo VIII — Evidencia antes que suposición
- Un adaptador solo existe con: informe de reconocimiento (`docs/platforms/<id>.md`), **fixtures reales
  saneados** y tests que pasan contra ellos.
- Los endpoints/formas de plataformas no verificadas en tráfico real son **hipótesis** y se marcan así.
- Los arreglos de bugs empiezan con un test que falla.

## Artículo IX — Spec-Driven
No hay código sin spec aprobada (excepción: arreglo trivial evidente). Las specs tienen criterios de
aceptación verificables. La spec se actualiza en el mismo cambio que el código. Las decisiones de
arquitectura se registran en `docs/adr/`.

## Artículo X — Automatización responsable (agentes, MCP y navegación)
- Estas reglas aplican a los **agentes** y a la **extensión cuando navega por sí misma** (ADR-010).
- Usan **cuentas de prueba** o la sesión del propio usuario, nunca cuentas de terceros.
- **El inicio de sesión lo hace una persona.** Un agente nunca escribe usuarios/contraseñas ni 2FA.
- Ritmo humano: sin ráfagas, sin bucles de scroll masivo; una tarea de navegación dura como máximo 10 minutos y ~80 scrolls (ADR-010); un par de páginas por sesión de reconocimiento.
- Ante captcha, checkpoint, "actividad inusual" o bloqueo: **parar y avisar**. Prohibido evadirlos.
- Las capturas crudas viven en `.scratch/` (ignorado por git) y se sanean antes de pasar a `tests/fixtures/`.
- El usuario es responsable de cumplir los términos de cada plataforma; los agentes no escalan a scraping masivo.

## Artículo XI — Simplicidad
La solución más simple que cumpla la spec. Nada de abstracciones especulativas, bundlers ni frameworks
sin ADR. El monolito `post-extractor.js` (FB) no se reescribe sin tests de caracterización previos.

## Artículo XII — Idioma y estilo
Documentación, comentarios, mensajes de commit y UI en español. Identificadores en inglés.
Fechas canónicas en UTC ISO-8601.

## Gobernanza
1. Propón la enmienda en un ADR (`/adr-new`).
2. El propietario la aprueba explícitamente.
3. Se incrementa la versión de este documento y se anota en `memory.md`.
