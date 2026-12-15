# releases/ — artefactos publicados

Aquí se versionan los **.xpi** generados de la extensión (decisión del propietario, 2026-12-15).

- Nombre: `social-crawler-<versión>.xpi` (la versión la fija `src/manifest.json`).
- Regeneración: `npm run build` produce `dist/social_crawler-<versión>.zip` (ignorado);
  se copia aquí renombrado a `.xpi`. Es el mismo contenido: un `.xpi` es un zip con
  `manifest.json` en la raíz.
- No se versiona nada de `dist/`; solo los `.xpi` de esta carpeta.

| Artefacto | Versión | Fecha | Notas |
|---|---|---|---|
| `social-crawler-3.0.0.xpi` | 3.0.0 | 2026-12-15 | Primer artefacto al día: incluye panel del popup (SPEC-017). `web-ext lint`: 0 errores / 7 avisos preexistentes; 882 tests en verde. |
