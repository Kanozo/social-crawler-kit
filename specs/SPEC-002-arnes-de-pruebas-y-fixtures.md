# SPEC-002 — Arnés de pruebas y pipeline de fixtures

- **Estado:** en curso (CA-1/CA-5 hechas; CA-2/CA-3/CA-4/CA-6 pendientes de captura real)
- **Depende de:** SPEC-001
- **ADR:** ADR-005
- **Agentes:** implementer, platform-recon, qa-tester

## 1. Contexto
No hay pruebas. Sin ellas no se puede migrar el monolito de FB ni añadir redes con seguridad.

## 2. Objetivos
1. Cargar la extensión (scripts clásicos) en Node para probarla sin navegador.
2. Pipeline reproducible para **capturar → sanear → registrar** fixtures reales con los MCP.
3. Suite de caracterización de SPEC-000 en verde.

## 3. Diseño
- `tests/helpers/load-extension.mjs` (incluido en el kit): carga archivos en `vm` en el orden de `manifest.json` con dobles de `browser`, `fetch`, `TextDecoder`, `Intl`… y devuelve los objetos globales.
- `tests/helpers/fixtures.mjs`: `loadFixture(platform, name)` → `{ body, meta }`.
- Estructura de fixtures: `tests/fixtures/<plataforma>/<nombre>.<json|ndjson|html.json>` + `<nombre>.meta.json`:
  ```json
  { "platform":"bluesky", "captured_at":"2026-11-08T12:00:00Z", "source":"network|dom",
    "url":"https://…/xrpc/app.bsky.feed.getTimeline", "method":"GET", "operation":"app.bsky.feed.getTimeline",
    "covers":["timeline","repost","image embed"], "sanitized":true, "notes":"" }
  ```
- `scripts/sanitize-fixture.mjs` (incluido): redacta tokens/cookies/cabeceras de sesión y valida que no queden patrones sensibles. Modo `--check <archivo|dir>`: sale con código 1 si queda algo sin redactar (lo usa el test de higiene).
- Capturas crudas siempre en `.scratch/raw/` (git-ignorado).
- Procedimiento de captura: skill `fixture-capture`.
- Comprobación de higiene: test que recorre `tests/fixtures/**` y falla si encuentra patrones sensibles (`sanitize` en modo `--check`).

## 4. Criterios de aceptación
- [x] CA-1 `npm test` ejecuta tests con `node --test` sin dependencias.
- [ ] CA-2 Existe ≥1 fixture real saneado por **superficie de FB** (feed, grupo, perfil, búsqueda, reel, post con comentarios) y **de IG** (post, reel, feed). *(pendiente: captura real vía /fixture-capture + login del usuario)*
- [ ] CA-3 Cada fixture tiene `.meta.json` válido. *(pendiente: captura real)*
- [ ] CA-4 Tests de caracterización de SPEC-000 §3 en verde, incluidos *golden files* del payload legacy. *(puntos 1-5 hechos; punto 6 pendiente de fixtures reales)*
- [x] CA-5 El test de higiene de fixtures falla si se añade a mano un `fb_dtsg=` o un `Bearer …`.
- [ ] CA-6 `docs/` describe cómo capturar un fixture nuevo en < 10 pasos (skill `fixture-capture`). *(skill existe; falta guía escrita en docs/)*

## 5. Plan
1. [x] Copiar helpers y tests semilla del kit; hacerlos pasar con la estructura `src/`. (`tests/helpers/load-extension.mjs` + `tests/helpers/fixtures.mjs`)
2. [x] Tests de caracterización de utilidades puras (`GraphQLParser`, `HtmlUrlClassifier`, dedup, validate, telegram helpers).
3. [ ] Capturar fixtures de FB/IG con `/fixture-capture` (el usuario hace login; el agente navega con ritmo humano). *(pendiente del usuario)*
4. [ ] Golden files del legacy. *(pendiente de fixtures reales)*
5. [x] Test de higiene de fixtures.

## 6. Riesgos
- Fixtures con datos personales de terceros: usar cuentas/posts públicos de prueba; revisar con `reviewer`.
- `post-extractor.js` usa `document`/`Intl`/`fetch` en algunos caminos: el doble de `vm` debe proveerlos mínimamente.
