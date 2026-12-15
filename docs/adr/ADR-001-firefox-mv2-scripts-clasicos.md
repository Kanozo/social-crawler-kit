# ADR-001 — Firefox MV2, scripts clásicos y espacio de nombres `SC`

- Estado: **Aceptada** · Fecha: 2026-11-08

## Contexto
La captura depende de `webRequest.filterResponseData`, que **solo existe en Firefox**. En Chrome/MV3 no
hay equivalente para leer cuerpos de respuesta. El código actual son scripts globales ordenados en
`manifest.json` (`const PostExtractor = {...}`), sin bundler ni tests.

## Decisión
1. Mantener **Firefox + Manifest V2** (con `webRequestBlocking`, necesario para `filterResponseData`).
2. Mantener **scripts clásicos sin bundler**. Cada archivo nuevo es un IIFE que cuelga de un único global `SC`
   (`SC.registry`, `SC.sinks`, `SC.platforms.<id>`…). Los objetos actuales (`PostExtractor`, …) se
   conservan y se **referencian** desde `SC.platforms.facebook` en la migración.
3. Los tests cargan los archivos en un contexto `vm` en el orden del manifest (`tests/helpers/load-extension.mjs`).

## Alternativas
- **Módulos ES + esbuild**: mejor ergonomía, pero añade toolchain y reescritura de ~6k líneas sin tests. Reevaluar tras SPEC-003.
- **MV3 / Chrome**: imposible la captura de cuerpos; descartado.

## Consecuencias
(+) Cambio mínimo y reversible; (+) cero dependencias de runtime. (−) El orden de carga importa y se verifica en tests; (−) sin tree-shaking.
Revisar si MV2 deja de ser soportado por Firefox (seguimiento en `memory.md`).
