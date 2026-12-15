# ADR-005 — Estrategia de pruebas con MCP (Chrome DevTools / Playwright)

- Estado: **Aceptada** · Fecha: 2026-11-08

## Problema
Los MCP disponibles automatizan **Chromium**. La extensión es **Firefox-only** (`filterResponseData`) y un
Chromium con MCP **no puede cargarla**. Hay que separar qué se prueba dónde.

## Decisión: pirámide de tres capas

1. **Parsers y lógica (Node, la mayoría de las pruebas).**
   `parse → extract → normalize → validate → dedup → sinks` son funciones puras. Se prueban con `node --test`
   cargando los scripts en `vm` contra **fixtures reales saneados**. Es rápido, determinista y no necesita navegador.
2. **Obtención de datos y escáneres DOM (MCP, Chromium).**
   Los agentes usan Chrome DevTools/Playwright MCP para:
   - reconocer endpoints y formas de respuesta de cada red;
   - **capturar fixtures** (cuerpos de respuesta y bloques JSON del DOM) → `.scratch/` → saneado → `tests/fixtures/`;
   - ejecutar el escáner DOM (`content-script` + scanner de plataforma) dentro de la página real con un *stub* de
     `runtime.sendMessage` y comprobar qué emitiría.
   La capa de interceptación de red (`filterResponseData`) **no** se prueba aquí.
3. **E2E real en Firefox (pocas pruebas, manual/semiautomático).**
   `web-ext run` con un perfil de pruebas; verificar que el interceptor reenvía el body, que llegan posts al sink
   local y a un chat de Telegram **de pruebas**. Automatizar con Selenium/geckodriver (instalación de add-on temporal)
   es un *spike* futuro (no verificado en este kit).

## Reglas
- Todo adaptador nuevo exige fixtures en `tests/fixtures/<plataforma>/` y tests que los usen.
- El interceptor se mantiene **tan delgado** que no necesite pruebas de navegador para su lógica (solo para su cableado).
- Los fixtures no contienen secretos ni datos de sesión (`scripts/sanitize-fixture.mjs` + revisión del `reviewer`).
- Cada fixture lleva un `*.meta.json` con: fecha de captura, URL/operación, método, versión de la UI si se conoce y qué cubre.

## Consecuencias
(+) La mayor parte del valor se prueba sin navegador; (+) los MCP se usan donde aportan (datos reales).
(−) El cableado del interceptor depende de verificación manual en Firefox; (−) los fixtures caducan cuando la red cambia → el campo `captured_at` del meta permite detectar obsolescencia.
