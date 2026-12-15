# SPEC-005 — Sink JSON local

- **Estado:** borrador
- **Depende de:** SPEC-003, SPEC-004
- **ADR relacionados:** ADR-002 (post@2), ADR-003 (almacenamiento JSON local), ADR-006 (API de ingesta)
- **Agentes:** architect · implementer · qa-tester

## 1. Contexto y problema

Hoy la extensión solo entrega a Telegram. El usuario no tiene acceso local a los posts capturados
(los `.json` de Telegram están empaquetados como documentos y no son editables). Consecuencias:

- **Sin backup local:** si el usuario cierra la sesión o reinicia el equipo, los posts que no se
  entregaron a Telegram se pierden (solo quedan en la cola efímera del background).
- **Sin análisis:** no se puede alimentar un pipeline externo, una base de datos propia ni un script
  de investigación contra los datos capturados.
- **Sin portabilidad:** los posts quedan atados al canal de Telegram; no se pueden migrar.

ADR-003 establece que la fuente de verdad local es **IndexedDB** y que los ficheros JSON son **vistas
exportadas** con layout seleccionable.

## 2. Objetivos

- **IndexedDB** como almacén persistente (`social-crawler`, store `posts`, `keyPath: "key"`).
- **Tres layouts** exportables (`per-platform` por defecto, `per-post`, `single` manual).
- Flush automático con debounce (cada N posts o cada T segundos).
- Integración con `SC.sinks.dispatch` y `delivery.local.enabled`.
- Botón de exportación manual en el popup.

## 3. Fuera de alcance

- El sink **API de ingesta**: SPEC-008.
- El sink **Telegram**: SPEC-004.
- Sincronización entre instancias o dispositivos.
- Compresión (zip) de ficheros (fuera de alcance por ahora).
- Limpiar IndexedDB automáticamente tras exportar (el usuario borra manualmente con "Limpiar datos").

## 4. Diseño

### 4.1 IndexedDB — almacén local

```
DB: "social-crawler" (DOM IDBDatabase)
  ├─ store: "posts"  (keyPath: "key", autoIncrement: false)
  │    key = "<platform>:<id>" (puede ser post_id para FB reels)
  │    value = { key, post@2, native?, delivery: { telegram, local, api } }
  └─ store: "meta"   (keyPath: "key")
       "version" → 1 (para migraciones futuras)
```

- Se abre con `indexedDB.open("social-crawler", 1)`.
- `onupgradeneeded` crea los stores si no existen.
- `put()` para insertar o actualizar (upsert semántico por `key`).
- `get(key)` para recuperar un registro.
- `getAll()` o `openCursor()` para leer todos los registros (flush).
- Permiso `unlimitedStorage` en el manifest (ADR-003): si la versión de Firefox no lo requiere
  para `indexedDB` (hoy no lo requiere), se añade como permiso opcional pedido al usuario.

### 4.2 Layouts de exportación

```
delivery.local.layout = "per-platform" | "per-post" | "single"
```

| Layout | Patrón de fichero | Contenido |
|---|---|---|
| `per-platform` (POR DEFECTO) | `social-crawler/<platform>/<YYYY-MM-DD>.json` | Wrapper `export@1`: `{ schema: "social-crawler/export@1", generated_at: "<UTC>", layout: "per-platform", platform: "<id>", count: <n>, records: [post@2…] }` |
| `per-post` | `social-crawler/posts/<platform>/<key>.json` | El propio `post@2` (un fichero por registro). |
| `single` | `social-crawler/export-<timestamp>.json` | Wrapper `export@1` con **todos** los registros (sin filtrar por plataforma ni fecha). Solo exportación manual. |

- El prefijo de carpeta `social-crawler` viene de `delivery.local.folder`.
- `includeNative` (`true` por defecto) decide si el registro incluye el campo `native` (puede
  duplicar el tamaño; para datasets pequeños dejar `true`, para grandes `false`).

### 4.3 Flujo de escritura

```
SC.sinks.dispatch(item, cfg)
  └─ sink local (si delivery.local.enabled)
       ├─ 1. put en IndexedDB (upsert por key)
       ├─ 2. incrementar contadores de flush (everyN / everyMs)
       └─ 3. si se cumple flush → regenerar fichero(s) desde IndexedDB
              → downloads.download({ url, filename, conflictAction: "overwrite", saveAs: false })
              → si downloads no disponible → fallback a IndexedDB-only (sin fichero)
```

- `flush`: regenera **solo** los ficheros afectados por los posts nuevos desde el último flush.
  Para `per-platform`, se regenera el fichero `<platform>/<YYYY-MM-DD>.json` correspondiente.
  Para `per-post`, cada `put` escribe su propio fichero inmediatamente.
- `downloads.download` con `conflictAction: "overwrite"` reemplaza el fichero sin crear entradas
  duplicadas en el historial (ADR-003 S1: verificar en Firefox real).
- Si `downloads` no está disponible (Firefox MV2 antiguo, etc.), los posts siguen en IndexedDB
  pero no se genera fichero. No se considera fallo.

### 4.4 Contratos

**Sink local:**
```js
sink = {
  id: "local",
  async init(config) { /* abre IndexedDB; guarda folder, layout, includeNative */ },
  async accept(item) { /* put en IndexedDB; devuelve { ok: true } */ },
  async flush() { /* regenera fichero(s); si no hay nada nuevo, resuelve sin hacer nada */ }
}
```

`item` es el mismo objeto que usa `SC.sinks.dispatch` (`{ platform, post, native, legacy, url }`).
El adaptador construye `key = post.key || (platform + ":" + String(post.id))` y guarda:
```js
{ key, post: item.post, native: item.includeNative ? item.native : undefined, delivery: item.delivery }
```

**Popup:**
- Nuevo botón `#btn-export-local`: "Exportar JSON" → genera un fichero `single` al instante y lo descarga.
- Al pulsar, `download({ url: ..., filename: `export-${timestamp}.json`, conflictAction: "overwrite" })`.

### 4.5 Config v3 (ya definida en SPEC-004 §4.3)

```jsonc
"delivery": {
  "local": {
    "enabled": false,
    "layout": "per-platform",        // "per-post" | "single"
    "includeNative": true,           // incluir payload nativo en el registro
    "flush": { "everyN": 25, "everyMs": 30000 },
    "folder": "social-crawler"       // nombre de carpeta base (downloads)
  }
}
```

## 5. Requisitos

- **RF-1** Los posts llegan a IndexedDB al encolar (antes del flush) y se pueden recuperar con `get(key)`.
- **RF-2** Con layout `per-platform` y flush cada N=5 posts, al llegar 5 posts se genera un fichero
  JSON en la carpeta de descargas con el wrapper correcto.
- **RF-3** Con layout `per-post`, cada post genera su propio fichero inmediatamente.
- **RF-4** El botón "Exportar JSON" del popup genera un fichero `single` con todos los registros.
- **RF-5** Sin permiso `downloads` (simulado en test), los posts siguen en IndexedDB y no falla el sink.
- **RNF-1** Un error en `downloads.download` no afecta a IndexedDB (los posts persisten).
- **RNF-2** `flush` es debounce: si se activan N flush triggers en una ventana corta, solo se escribe una vez.

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 `put()` en IndexedDB crea/actualiza el registro por `key`. → *test con doble de IndexedDB*
- [ ] CA-2 Flush automático genera fichero con formato `export@1` válido. → *test espía de downloads*
- [ ] CA-3 `per-post` escribe un fichero por post. → *test*
- [ ] CA-4 Export manual (`single`) incluye todos los registros. → *test*
- [ ] CA-5 Sin `downloads` disponible → IndexedDB sí guarda, sin lanzar. → *test*
- [ ] CA-6 `includeNative: false` → el registro en IndexedDB no contiene `native`. → *test*
- [ ] CA-7 `flush` debounce: 10 triggers en 1 segundo generan solo 1 fichero. → *test con timer*
- [ ] CA-8 Migración: si IndexedDB no existe, se crea al abrir. → *test*

## 7. Plan de tareas (pequeñas, ordenadas)

1. [x] IndexedDB: `lib/sinks/sink-local-idb.js` — abre DB, `put()`, `get()`, `getAll()`, `flush()`.
2. [x] Sink `local`: registra en `SC.sinks` con `init`, `accept`, `flush` (solo IndexedDB, sin ficheros).
3. [x] `downloads.download`: generación de ficheros `per-platform` con wrapper `export@1`.
4. [x] Layout `per-post`: escritura inmediata de fichero por post.
5. [x] Export manual `single` desde el popup (botón + generación de fichero).
6. [x] `includeNative` y debounce de flush (everyN + everyMs).

## 8. Estrategia de pruebas

- Unit en Node con **doble de IndexedDB** (`idb` in-memory o `vm` con stub).
- **Espía** de `downloads.download` (no descarga real).
- E2E manual en Firefox: habilitar local, capturar posts, verificar que el fichero aparece en
  descargas con el formato correcto.

## 9. Riesgos y preguntas abiertas

- **`downloads.download` en Firefox MV2:** `conflictAction: "overwrite"` funciona como se espera
  (no deja entradas duplicadas)? ADR-003 S1 lo deja como spike para verificar en Firefox real.
- **Permisos de host:** `downloads.download` no necesita permisos de host; solo el nombre de carpeta
  es relativo. Sin riesgo de seguridad.
- **Cuota IndexedDB:** 60% del almacenamiento disponible del disco. Para volúmenes grandes, el usuario
  puede necesitar limpiar periódicamente. No se gestiona automáticamente (Art. III).
- **Ficheros corruptos:** un fallo durante la escritura de un fichero `per-platform` podría dejarlo
  incompleto. Mitigación: escribir a un fichero temporal y renombrar (si `downloads` lo permite).

## 10. Registro

- 2026-11-17 — borrador por `architect`. ADR-003 ya aprobado (layout `per-platform` por defecto,
  IndexedDB como fuente de verdad, `unlimitedStorage`). Depende de SPEC-004 (contrato de sink).
- 2026-11-17 — `implementer`: T1+T2 IndexedDB + registro sink (`f84cc5c`), T3 flush per-platform (`5cbed84`), T4+T5 per-post + export single, T6 debounce. `npm test`: 319 pasan / 0 fallan. SPEC-005 completada.
