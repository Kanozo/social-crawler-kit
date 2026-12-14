# Social Crawler — AGENTS.md

Extensión de **Firefox (MV2, .xpi)** que captura de forma **pasiva** los posts que el usuario ya está
viendo en redes sociales y los entrega a (a) un canal de **Telegram** y/o (b) **JSON local**.
Nació como *Meta Crawler* (solo Facebook e Instagram, v2.16); ahora es multi-red:
Facebook, Instagram, X, Bluesky, Threads, Pinterest y las que vengan (Mastodon, Reddit, YouTube, TikTok, canales públicos de Telegram… ver `specs/ROADMAP.md`).
Destinos: **Telegram**, **JSON local** y **bases de datos** (SQLite, MySQL, PostgreSQL, MongoDB) mediante una **API de ingesta** (`api/`).

## Lee esto primero (en este orden)
1. `constitution.md` — reglas inviolables. Si algo choca con ella, gana ella.
2. `memory.md` — estado vivo del proyecto, decisiones y trampas aprendidas.
3. `specs/README.md` — índice SDD; la spec activa dice qué hacer ahora.
4. `docs/architecture.md` — arquitectura actual (as-is) y objetivo (to-be).

## Layout
```
src/                  Código de la extensión (raíz del .xpi). Todo lo demás NO se empaqueta.
  manifest.json  background.js  content-script.js  popup.*  icons/
  lib/core/           config, stats, dispatcher, registry, schema canónico
  lib/sinks/          telegram, local-json
  lib/platforms/<id>/ un adaptador por red (aislados entre sí)
api/                   API de ingesta (Node/Fastify) que guarda en SQLite/MySQL/PostgreSQL/MongoDB (SPEC-008). Servicio aparte.
specs/                Specs SDD (SPEC-NNN-*.md) + plantillas
docs/                 architecture, audit-baseline, adr/, platforms/
schemas/              JSON Schema de los contratos (post.v2, export.v1)
tests/                unit/ (node:test), fixtures/<plataforma>/ (saneados), helpers/
scripts/              bootstrap.sh, sanitize-fixture.mjs
.scratch/             Capturas CRUDAS y perfiles de navegador. Ignorado por git. NUNCA se commitea.
.opencode/            agents/, commands/, skills/
```
> Mientras SPEC-001 no esté hecha, el código puede seguir en la raíz del repo (layout original).
> `scripts/bootstrap.sh` lo mueve a `src/`.

## Comandos
| Acción | Comando |
|---|---|
| Tests | `npm test` (usa `node --test`, sin dependencias) |
| Lint de la extensión | `npm run lint:ext` (`web-ext lint -s src`) |
| Ejecutar en Firefox | `npm run start:firefox` (`web-ext run -s src`) |
| Empaquetar | `npm run build` |
| Sanear una captura | `node scripts/sanitize-fixture.mjs <entrada> <salida>` |

## Flujo de trabajo (Spec-Driven Development)
`spec → tests en rojo → implementación → /review → /wrap-up`. Detalle en la skill `sdd-workflow`.
- Sin spec aprobada no hay código (salvo arreglo trivial de una línea).
- Una plataforma nueva sigue SIEMPRE: `/recon` → fixtures saneados → `/adapter-new` → tests → review.
- Cambiar un contrato (schema, payload de Telegram, config) exige un ADR en `docs/adr/`.

| Quién | Para qué |
|---|---|
| `architect` (primary) | Escribe specs y ADRs. No toca `src/`. |
| `implementer` (primary) | Implementa una spec con TDD. |
| `platform-recon` | Investiga una red con Chrome DevTools/Playwright MCP y genera fixtures. |
| `parser-dev` | Escribe/ajusta parsers contra fixtures. Sin red. |
| `api-dev` | API de ingesta y destinos de BD (`api/`). |
| `qa-tester` | Ejecuta suites y arneses; reporta. |
| `reviewer` | Revisión de solo lectura contra la constitución. |
| `memory-keeper` | Actualiza `memory.md` y el estado de specs. |

Comandos: `/status` `/spec-new` `/spec-implement` `/recon` `/fixture-capture` `/adapter-new`
`/test-all` `/api-test` `/review` `/adr-new` `/wrap-up`.

## Reglas duras (resumen de la constitución)
1. **Solo captura pasiva**: la extensión jamás hace peticiones propias a las redes.
2. **Cero secretos en el repo** (tokens, cookies, chat ids reales). Hay un token filtrado: ver `docs/audit-baseline.md` S-01.
3. **Nunca bloquear la página**: en el interceptor, `filter.write()` siempre y cualquier error de parseo se traga.
4. Los adaptadores **no se importan entre sí**; el core no conoce plataformas.
5. El payload legacy FB/IG hacia Telegram está **congelado** (contrato con el consumidor "reaper").
6. Fixtures **saneados** (`sanitize-fixture.mjs`) o no entran al repo.
7. **Mensajería privada excluida** (WhatsApp/Telegram privados) salvo ADR-007 aceptado. Credenciales de BD solo en la API.
8. Automatización con MCP: **cuentas de prueba, ritmo humano, el login lo hace una persona**, parar ante captcha/checkpoint.

## Convenciones
- Scripts clásicos (sin bundler, sin módulos ES en la extensión). Todo cuelga del espacio de nombres global `SC` (ADR-001).
- Comentarios/JSDoc y textos de UI en **español**; identificadores en **inglés**.
- Tests con `node:test` + `vm` (ver `tests/helpers/load-extension.mjs`).
- Commits convencionales en español: `feat(bluesky): ...`, `fix(core): ...`, `docs(specs): ...`.
- Hora: canónico = **UTC ISO-8601**. (El payload legacy usa hora de La Habana sin offset; no tocar.)

## Cuando dudes
Pregunta al usuario antes de: cambiar permisos del manifest, añadir dependencias de runtime,
tocar el payload legacy, o enviar a producción cualquier cosa que contacte a Telegram.
