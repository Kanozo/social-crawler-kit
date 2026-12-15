# Adaptador: Bluesky

**Plataforma:** bluesky
**Estado:** Esqueleto (sin fixtures)
**Espec:** SPEC-NNN

## Resumen

Adaptador de la red Bluesky para Social Crawler.

## Tareas pendientes

1. Ejecutar `/recon` en Bluesky → generar fixtures saneados.
2. Rellenar `parser.js` con la lógica de parseo de respuestas de la red.
3. Rellenar `extract.js` con la extracción de posts nativos.
4. Rellenar `normalize.js` para mapear al esquema post@2.
5. Rellenar `validate.js` con las reglas de validación.
6. Rellenar `dedup-key.js` con la clave de deduplicación.
7. Si aplica, rellenar `legacy.js` para payload legacy.
8. Actualizar `index.js`: `hosts`, `network`, `dom`, `filePrefix`.
9. Escribir tests unitarios contra los fixtures.

## Notas

- Los adaptadores son puros: no usan `browser.`, `fetch`, ni dependencias externas.
- `extract()` y `normalize()` **nunca lanzan**: devuelven `[]`/ `null` en error.
