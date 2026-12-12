# Social Crawler — kit de desarrollo para opencode

Sistema de desarrollo (constitución, memoria, specs SDD, agentes, comandos, skills, esquemas, scripts y tests semilla)
para convertir **Meta Crawler v2.16** en **Social Crawler**: Facebook, Instagram, X, Bluesky, Threads, Pinterest y más,
con entrega a **Telegram** y/o **JSON local**.

## Puesta en marcha (5 pasos)
1. **Revoca el token de Telegram** que está hardcodeado en `lib/config.js` (@BotFather → `/revoke`). Ver `docs/audit-baseline.md` S-01.
2. Copia el contenido de este kit **en la carpeta donde está tu extensión** (junto a `manifest.json`).
3. `bash scripts/bootstrap.sh` → mueve el código a `src/`.
4. `git init`, vacía los defaults de Telegram en `src/lib/config.js` **antes del primer commit**, y `npm install`.
5. Abre opencode en la carpeta y ejecuta `/status`. Luego `/spec-implement SPEC-001`.

`npm test` funciona desde el paso 3 (45 pruebas de caracterización sobre el código actual).
Requisitos: Node ≥ 22, Firefox. Formato opencode: ver `docs/opencode-compat.md` (V2 por defecto).

## Mapa
| Qué | Dónde |
|---|---|
| Reglas inviolables | `constitution.md` |
| Estado vivo y conocimiento del dominio | `memory.md` |
| Entrada para agentes | `AGENTS.md` |
| Specs (000–013) y hoja de ruta | `specs/` |
| Arquitectura as-is / to-be, auditoría | `docs/architecture.md`, `docs/audit-baseline.md` |
| Decisiones (ADR-001…005) | `docs/adr/` |
| Fichas por red (hipótesis a verificar) | `docs/platforms/` |
| Agentes / comandos / skills | `.opencode/` |
| Contratos de datos | `schemas/` |

## Orden de trabajo recomendado
SPEC-001 → 002 → 007 → 003 → 004 → 005 → 006 → 010 (Bluesky) → 011/012/013.
Para cada red nueva: `/recon <red>` → `/fixture-capture` → `/adapter-new <red>` → `/review` → `/wrap-up`.

## Decisión sobre el JSON local (ADR-003, aceptada)
IndexedDB como almacén único; los JSON son vistas exportadas. Por defecto **un fichero por plataforma y día**
(`social-crawler/<plataforma>/<AAAA-MM-DD>.json`); `per-post` opcional; `single` solo como exportación manual.

## Bases de datos
SQLite, MySQL, PostgreSQL y MongoDB se alcanzan mediante una **API de ingesta** (`api/`, SPEC-008, ADR-006): una extensión no puede abrir conexiones a BD. La extensión guarda la URL de la API y una clave; las credenciales de BD viven solo en la API.

## Límites honestos
- Los MCP (Chrome DevTools/Playwright) controlan Chromium: sirven para **obtener datos reales y probar escáneres DOM**, no para cargar la extensión Firefox.
- Endpoints/estructuras de X, Bluesky, Threads y Pinterest en `docs/platforms/` son **hipótesis** hasta ejecutar `/recon`.
- WhatsApp/Telegram privados están **bloqueados** por la constitución hasta que decidas sobre ADR-007; los canales públicos sí son viables.
- `npm install`, `web-ext` y el formato de permisos de tu versión de opencode no se han podido probar aquí.
