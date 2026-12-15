# ADR-003 — Almacenamiento JSON local: ¿por post, por plataforma o un único fichero?

- Estado: **Aceptada** (layout por defecto confirmado por el propietario el 2026-11-08; spikes S1–S3 aún pendientes) · Fecha: 2026-11-08
- Ampliación: bases de datos externas → ADR-006
- Spec asociada: SPEC-005

## Restricciones reales de una extensión Firefox
- No puede escribir libremente en disco ni **anexar** a un fichero. Vías posibles:
  1. `downloads.download()` → escribe en la carpeta de descargas (subcarpetas relativas permitidas; no se puede `..` ni ruta absoluta). Reescribir un fichero = descargarlo de nuevo con `conflictAction: "overwrite"`.
  2. Native messaging con un programa local (instalación aparte) → permitiría *append*; **no se usa**: las bases de datos se alcanzan con una API HTTP (ADR-006).
  3. File System Access API: no disponible para extensiones en Firefox (verificar en SPEC-005 S2).
- Cada descarga deja entradas en el historial de descargas y puede mostrar avisos según la configuración del navegador (verificar en SPEC-005 S1).
- `storage.local` tiene cuota; para volumen real hay que usar **IndexedDB** (+ permiso `unlimitedStorage`).

## Opciones evaluadas
| Criterio | A. Un fichero por post | B. Un fichero por plataforma | C. Un único fichero |
|---|---|---|---|
| Coste de escritura | O(1) por post | O(n) del fichero en cada reescritura | O(N total) en cada reescritura |
| Nº de ficheros/descargas | Muy alto (miles) | Bajo | 1 |
| Ruido en historial de descargas | Alto | Bajo | Bajo |
| Análisis posterior | Necesita fusionar | Cómodo; esquema nativo homogéneo | Cómodo, mezcla redes |
| Riesgo si se corrompe | 1 post | 1 plataforma entera | **Todo** |
| Crece sin límite | No | Sí (si no se trocea) | Sí |
| Paridad con Telegram (1 post = 1 json) | **Sí** | No | No |

## Decisión (propuesta)
1. **Fuente de verdad local = IndexedDB** (`social-crawler`, store `posts`, `keyPath: "key"`). Es donde se deduplica y se guarda el estado de entrega por sink.
2. Los **ficheros JSON son vistas exportadas** de ese almacén, con layout elegible (`delivery.local.layout`):
   - **`per-platform` (POR DEFECTO)**, troceado **por día de captura**: `social-crawler/<plataforma>/<AAAA-MM-DD>.json`.
     Acota el tamaño de cada reescritura al volumen de un día, agrupa por esquema nativo y limita el daño ante corrupción.
     El fichero se regenera desde IndexedDB con *debounce* (cada N posts o T segundos) y se sobrescribe.
   - **`per-post`**: `social-crawler/posts/<plataforma>/<id>.json` — un `post@2` por fichero. Para quien quiera paridad con Telegram o alimentar un pipeline por eventos. Advertir del volumen.
   - **`single`**: **solo exportación manual** (botón "Exportar todo") a `social-crawler/export-<timestamp>.json`. No se mantiene en vivo: reescribirlo en cada flush es O(n²) y un fallo lo pierde todo.
3. Formato de fichero:
   - `per-post` → el propio `post@2`.
   - `per-platform` y `single` → sobre `social-crawler/export@1`: `{schema, generated_at, layout, platform?, count, records:[post@2…]}`.
4. Identidad/dedup: `key = "<platform>:<id>"`. Reescribir un fichero no duplica registros.

## Por qué no "un único fichero" como defecto
Es lo más cómodo de leer, pero es lo más frágil y el que peor escala con la única primitiva de escritura disponible (reescritura completa).
`single` sigue disponible como exportación puntual, que es el caso de uso real ("dame todo lo que hay").

## Riesgos / spikes obligatorios antes de implementar (SPEC-005)
- S1: comportamiento real de `downloads.download` con `conflictAction:"overwrite"` y `saveAs:false` en la versión de Firefox objetivo, y si se puede limpiar la entrada con `downloads.erase`.
- S2: confirmar que no hay API de directorio utilizable desde la extensión.
- S3: medir tamaño medio de un `post@2` con `native` para dimensionar el *flush*.

## Cómo cambiar de opinión
Los tres layouts comparten el mismo almacén; cambiar el defecto es un cambio de configuración, no de datos.
