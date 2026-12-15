# ADR-008 — Permiso `downloads` para exportación JSON local

- Estado: Aceptada (aprobada por el propietario el 2026-11-30) · Fecha: 2026-11-30
- Specs afectadas: SPEC-005, SPEC-014

## Contexto

El sink JSON local (SPEC-005, ADR-003) exporta registros `post@2` a ficheros mediante `browser.downloads.download()`. El manifest MV2 de la extensión no declaraba el permiso `downloads`; MDN lo exige para usar la API de descargas. Esto hacía que la exportación manual (`EXPORT_LOCAL` / CA-5 de SPEC-014) no generara fichero y que el popup informara éxito sin resultado real.

## Decisión

1. Añadir `"downloads"` a `permissions` en `src/manifest.json`.
2. Mantener el uso acotado a exportaciones del sink local: `conflictAction: "overwrite"`, `saveAs: false`, rutas relativas bajo la carpeta configurada (por defecto `social-crawler/`).
3. `EXPORT_LOCAL` espera el resultado real de `flush('single')` y responde al popup con:
   - `true` → `{ ok: true, result: 'exported', message: 'Exportación JSON generada' }`.
   - `null`/`undefined` → `{ ok: false, error: 'Sin registros para exportar o la API de descargas no está disponible' }`.
   - cualquier otro valor o excepción → `{ ok: false, error: ... }`.
   La semántica de `flush()` no cambia (`true|null`); solo cambia quién interpreta el resultado (el background, no el popup).
4. No se solicita `downloads.open`, ni se leen descargas ajenas; solo se crea la descarga de exportación.

## Alternativas consideradas

- **Sin permiso `downloads`, solo IndexedDB**: mantiene los datos pero no cumple CA-5 ni el objetivo de exportar JSON local.
- **File System Access API / escritura directa**: no disponible/utilizable de forma fiable en extensión Firefox MV2.
- **Native messaging**: descartado para este caso por ADR-006/ADR-003; añade instalación por SO para una necesidad ya cubierta por `downloads`.

## Consecuencias

(+) La exportación JSON local funciona en Firefox con el permiso declarado. (+) El popup recibe el resultado real del flush.  
(−) Permiso adicional visible al instalar/actualizar la extensión; requiere justificación en la spec y aprobación del propietario (Art. IV), otorgada el 2026-11-30.  
(−) Queda pendiente la comprobación E2E en Firefox de que `browser.downloads.download()` crea el fichero con el permiso instalado; los tests automatizados cubren el cableado (manifest → background → popup) con dobles.