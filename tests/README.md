# Pruebas

- `npm test` → `node --test "tests/**/*.test.mjs"` (Node ≥ 22, sin dependencias).
- `tests/helpers/load-extension.mjs` carga los scripts clásicos de la extensión en `vm` en el orden del manifest.
  Usa `src/` si existe; si no, la raíz (layout original). Se puede forzar con `SC_SRC=/ruta`.
- `tests/fixtures/<plataforma>/` — capturas reales **saneadas** + `.meta.json` (ver SPEC-002 y skill `fixture-capture`).
- `tests/unit/` — pruebas de caracterización (SPEC-000) y de utilidades. Las de adaptadores: `tests/unit/platforms/<id>.test.mjs`.
- Lo que no se puede probar aquí (interceptor `filterResponseData`, descargas, Telegram real): pruebas manuales en Firefox (ADR-005).
