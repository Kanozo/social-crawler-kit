# Guía de fixtures — captura, saneamiento y registro

> Especificación: SPEC-002. Herramienta: `scripts/sanitize-fixture.mjs`.
> Los fixtures son la **evidencia** que alimenta los tests (Art. VIII de la constitución).

## 1. Estructura

```
tests/fixtures/<plataforma>/
  <nombre>.<json|ndjson|html>.json     ← cuerpo de respuesta (raw)
  <nombre>.<json|ndjson|html>.meta.json ← metadatos
```

Ejemplo para Bluesky:

```
tests/fixtures/bluesky/
  timeline-1.json                  ← cuerpo de GET /xrpc/app.bsky.feed.getTimeline
  timeline-1.meta.json             ← metadatos
  author-feed-1.json               ← GET /xrpc/app.bsky.feed.getAuthorFeed
  author-feed-1.meta.json
  post-thread-1.json               ← GET /xrpc/app.bsky.feed.getPostThread
  post-thread-1.meta.json
```

## 2. Metadatos (`*.meta.json`)

```json
{
  "platform": "bluesky",
  "name": "timeline-1",
  "captured_at": "2026-11-18T10:30:00Z",
  "source": "network",
  "url": "https://bsky.app/xrpc/app.bsky.feed.getTimeline?feed=...",
  "method": "GET",
  "operation": "app.bsky.feed.getTimeline",
  "covers": ["timeline", "repost", "image embed"],
  "sanitized": true,
  "notes": ""
}
```

| Campo | Valores | Obligatorio |
|---|---|---|
| `platform` | ID corto en minúsculas | ✅ |
| `name` | Nombre descriptivo | ✅ |
| `captured_at` | ISO-8601 UTC | ✅ |
| `source` | `"network"` \| `"dom"` | ✅ |
| `url` | URL completa (sin query sensibles) | ✅ si source=network |
| `method` | `"GET"` \| `"POST"` | ✅ |
| `operation` | Nombre de operación | ✅ si source=network |
| `covers` | Array de formas cubiertas | ✅ |
| `sanitized` | `true` (siempre) | ✅ |
| `notes` | Notas adicionales | — |

### `covers`: formas típicas

| Valor | Descripción |
|---|---|
| `timeline` | Feed personal |
| `profile` | Lista de posts de perfil |
| `search` | Resultados de búsqueda |
| `repost` | Repost/reenvío |
| `reply` | Respuesta |
| `quote` | Cita |
| `image embed` | Post con imagen |
| `video` | Post con vídeo |
| `thread` | Hilo |
| `tombstone` | Post eliminado |
| `sponsored` | Anuncio |
| `link only` | Post sin texto/adjuntos |

## 3. Procedimiento de captura

### Paso 1: Preparar `.scratch/raw/`

```bash
mkdir -p .scratch/raw/bluesky
```

El directorio `.scratch/` está en `.gitignore`. Las capturas crudas **nunca** van al repo.

### Paso 2: Capturar con el MCP

**Opción A — Chrome DevTools MCP:**
1. Abrir la red (ej: `bsky.app`) en Chromium con el MCP.
2. Hacer login manualmente (Art. X: el agente nunca escribe credenciales).
3. Navegar a la superficie que interesa (ej: feed personal).
4. Hacer scroll corto para cargar contenido.
5. Abrir **Network** → filtrar por el host (ej: `*.bsky.app`) → buscar la operación (ej: `getTimeline`).
6. Hacer clic en la petición → pestaña **Response** → copiar el cuerpo.
7. Guardar como `.scratch/raw/bluesky/timeline-1.json`.

**Opción B — Playwright MCP:**
1. Navegar a la URL con `browser_navigate`.
2. Hacer scroll con `browser_scroll`.
3. Usar `page.evaluate` para extraer `document.documentElement.innerHTML` o interceptar fetch.

### Paso 3: Sanear

```bash
node scripts/sanitize-fixture.mjs .scratch/raw/bluesky/timeline-1.json tests/fixtures/bluesky/timeline-1.json
```

El script:
- Elimina tokens, cookies, cabeceras de sesión.
- Redacta `Authorization`, `Cookie`, `x-ms-client-principal`, etc.
- Valida que no queden patrones sensibles (tokens de Telegram, chatIds, claves API).
- Si falla, se queda sin registrarse.

### Paso 4: Crear el `.meta.json`

A mano, con los datos de la captura. Incluir al menos las formas cubiertas.

## 4. Verificación

```bash
# Comprobar que ningún fixture contiene patrones sensibles
node scripts/sanitize-fixture.mjs --check tests/fixtures/
```

Este comando devuelve código 1 si encuentra un fixture sin sanitizar (o con patrones sospechosos). Lo usa el test de higiene.

## 5. Cobertura mínima

Para una primera implementación (ej: SPEC-010 Bluesky), capturar **al menos 6 fixtures**:

| # | Superficie | Nombre | ¿Qué debe cubrir? |
|---|---|---|---|
| 1 | Feed personal | `timeline-1.json` | Post normal, post con imagen, repost |
| 2 | Perfil de usuario | `author-feed-1.json` | Múltiples posts, respuestas |
| 3 | Hilo | `post-thread-1.json` | Post + replies |
| 4 | Búsqueda | `search-1.json` | Resultados con diferentes tipos |
| 5 | Caso borde | `blocked-1.json` | Post bloqueado/no encontrado |
| 6 | Caso borde | `tombstone-1.json` | Post eliminado |

## 6. Buenas prácticas

- **Un fixture = una respuesta real.** No fusionar ni modificar manualmente.
- **Si un fixture tiene tokens:** descartarlo y volver a capturar.
- **Nombres descriptivos:** `timeline-1`, `author-feed-2`, nunca `captura1.json`.
- **Múltiples fuentes:** si una plataforma tiene red y DOM como vías, capturar ambas.
- **No incluir medios:** solo URLs de medios en el JSON, nunca los archivos binarios.
- **Un fixture por forma:** no un único fixture gigante con todo.

## 7. Integración con tests

El helper de fixtures (`tests/helpers/fixtures.mjs`) proporciona:

```js
import { loadFixture, listFixtures } from '../../helpers/fixtures.mjs';

// Cargar un fixture específico
const fixture = await loadFixture('bluesky', 'timeline-1');
// fixture.body = { kind: 'network', data: '<raw response body>' }
// fixture.meta = { platform, name, captured_at, ... }

// Listar todos los fixtures disponibles
const all = listFixtures();
// [{ platform: 'bluesky', name: 'timeline-1' }, ...]
```

## 8. Referencias

- `scripts/sanitize-fixture.mjs` — sanear y verificar
- `tests/helpers/fixtures.mjs` — helper de carga
- `tests/unit/fixtures-helper.test.mjs` — tests del helper
- `tests/unit/fixture-hygiene.test.mjs` — test de higiene (por implementar)
