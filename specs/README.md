# Specs (Spec-Driven Development)

Una spec = un cambio acotado, con criterios de aceptación verificables. Plantilla: `_templates/spec.md`.
Ciclo de vida: `borrador → aprobada → en curso → hecha` (campo `Estado`). Solo `architect` crea/edita specs;
`implementer` marca casillas y cambia el estado a `hecha`.

## Índice
| ID | Título | Depende de | Estado |
|---|---|---|---|
| [SPEC-000](SPEC-000-baseline-v2.16.md) | Línea base v2.16 (as-is, caracterización) | — | documentada |
| [SPEC-001](SPEC-001-cimientos-del-repo.md) | Cimientos: `src/`, package.json, secreto, renombrado | — | **hecha** |
| [SPEC-002](SPEC-002-arnes-de-pruebas-y-fixtures.md) | Arnés de pruebas y pipeline de fixtures | 001 | en curso (CA-1/CA-5 hechas; CA-2/CA-3/CA-4/CA-6 pendientes de captura real) |
| [SPEC-007](SPEC-007-correcciones-auditoria.md) | Correcciones de la auditoría (B-01…B-09) | 002 | **hecha** |
| [SPEC-003](SPEC-003-nucleo-multiplataforma.md) | Núcleo multi-plataforma + esquema canónico | 002, 007 | en curso (T1–T7 hechas; T8 movida a SPEC-004; CA-1/CA-3/CA-5 pendientes de fixtures) |
| [SPEC-004](SPEC-004-sinks-y-entrega.md) | Sinks y entrega (Telegram refactor, config v3) | 003 | **hecha** |
| [SPEC-005](SPEC-005-sink-json-local.md) | Sink JSON local | 004, ADR-003 | **hecha** |
| [SPEC-006](SPEC-006-popup-multiplataforma.md) | Popup multi-plataforma | 004, 005 | **hecha** |
| [SPEC-008](SPEC-008-api-de-ingesta.md) | API de ingesta y sinks de BD (SQLite, MySQL, PostgreSQL, MongoDB) | 004, 005, ADR-006 | **hecha** |
| [SPEC-010](SPEC-010-adaptador-bluesky.md) | Adaptador Bluesky | 003, 004, 005 | **hecha** (T1-T7, 452 tests) |
| [SPEC-011](SPEC-011-adaptador-x.md) | Adaptador X | 010 | **hecha** (T1-T6: parse/extract/normalize/validate/dedup/DOM+manifest; 542 tests) |
| [SPEC-012](SPEC-012-adaptador-threads.md) | Adaptador Threads | 010, 004, 011 | **hecha** (T1-T6; revalidado con evidencia real 2026-11-30; 8 fixtures reales saneadas; 785 tests; DOM hipótesis) |
| [SPEC-013](SPEC-013-adaptador-pinterest.md) | Adaptador Pinterest | 010, 004 | **hecha** (T1-T6: parse/extract/normalize/validate/dedup/DOM+manifest; 751 tests totales) |
| [SPEC-014](SPEC-014-popup-fixes.md) | Correcciones del popup (UI/UX) | 006, 004, 005, 008 | **hecha** (CA-1…CA-5 en código; CA-5: permiso `downloads` + resultado real del flush, ADR-008; queda solo E2E manual en Firefox) |
| [SPEC-015](SPEC-015-gate-entrega-no-meta.md) | Gate de entrega por adaptador (plataformas no-Meta) | 003, 004, 011 | **hecha** (validateForItem + 3 tests; 545 tests) |
| [SPEC-016](SPEC-016-captura-dom-generica.md) | Captura DOM genérica (`SC_DOM`) | 015, 010, 011 | **hecha** (normalizeDom X/Bluesky; corregir emit Bluesky; handler SC_DOM + processDom; manifest content_scripts; 547 tests) |
| [SPEC-017](SPEC-017-panel-popup.md) | Panel del popup: actividad, plataformas y destinos | 006, 014, 004, 015 | **en curso** 2026-12-10 (T1–T7 + review cerrado; pendiente solo CA-9, captura real en Firefox; 882 tests) |
| [SPEC-020](SPEC-020-adaptadores-nivel-2.md) | Proceso para añadir una red y orden del nivel 2 | 010 | borrador (pendiente de aprobación) |
| [SPEC-021](SPEC-021-adaptador-mastodon.md) | Adaptador Mastodon | 020, 003, 004, 010 | en curso (T1–T6 y CA-7 hechas; 845 tests; pendiente E2E y CW/búsqueda reales) |
| [SPEC-030](SPEC-030-mensajeria.md) | Mensajería: Telegram público y WhatsApp (bloqueada por ADR-007) | ADR-007 | **bloqueada** |
| [SPEC-031](SPEC-031-navegacion-core.md) | Navegación: motor de página y gestor de tareas | 003, 017, ADR-010 | **en curso** (T1–T8 implementadas, 9 tests files; pendiente revisión y E2E del piloto) |
| [SPEC-032](SPEC-032-ui-navegacion.md) | Popup: pestaña «Navegación» y gestión de tareas | 017, 031, ADR-010 | **implementada** (4 pestañas, puerto navigation-ui; CA-9 captura Firefox pendiente) |
| [SPEC-033](SPEC-033-navegacion-mastodon.md) | Navegación Mastodon (búsqueda, perfil, home) | 021, 031, 032, ADR-010 | **aprobada** (se implanta tras SPEC-034; selectores por `/recon`) |
| [SPEC-034](SPEC-034-navegacion-facebook.md) | Navegación Facebook (piloto: home, grupos propios, destinos configurados) | 003, 031, 032, ADR-010 §1b | **aprobada** (piloto del propietario 2026-12-18; recon pendiente) |

Hoja de ruta de redes futuras: [ROADMAP.md](ROADMAP.md).
Política de navegación: [ADR-010](../docs/adr/ADR-010-politica-de-navegacion.md) (**aceptada** por el propietario 2026-12-18 con enmienda de ámbito por plataforma, §1b).

## Definición de "hecha"
- Criterios de aceptación cumplidos y marcados.
- `npm test` en verde; `npm run lint:ext` sin errores.
- `reviewer` sin hallazgos críticos/altos abiertos.
- Docs afectados actualizados (`docs/`, `memory.md`).
- Para adaptadores: ficha de plataforma ✅, fixtures saneados, tests de contrato.
