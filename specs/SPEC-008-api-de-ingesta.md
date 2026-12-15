# SPEC-008 — API de ingesta y sinks de bases de datos

- **Estado:** borrador (spikes S4–S5 pendientes)
- **Depende de:** SPEC-004, SPEC-005 · **ADR:** ADR-006
- **Agentes:** architect, implementer, api-dev, qa-tester

## 1. Objetivo
Una API HTTP que reciba registros `post@2` desde la extensión y los guarde en SQLite, MySQL, PostgreSQL y/o MongoDB (configurables y combinables con Telegram y JSON local), sin credenciales de BD en la extensión.

## 2. Spikes (antes de implementar)
- **S4** Firefox MV2: `fetch` desde el background a `http://127.0.0.1:<puerto>` con permiso de host; `permissions.request` de un origen remoto HTTPS en tiempo de ejecución (¿requiere gesto del usuario? ¿persiste?). Comportamiento con certificado autofirmado (esperado: falla → documentar uso de certificado válido, reverse proxy o túnel).
- **S5** Despliegue: `api/docker-compose.yml` con la API + una BD (PostgreSQL) y modo local con SQLite sin Docker; comprobar arranque en el SO del propietario.

## 3. Diseño

### 3.1 Estructura
```
api/
  package.json              (Fastify, ajv, pg, mysql2, mongodb; sqlite vía node:sqlite o better-sqlite3)
  src/server.mjs            arranque, plugins (límite de cuerpo, tasa, logs sin secretos)
  src/auth.mjs              Bearer API key (hash SHA-256 + comparación en tiempo constante) y scopes
  src/config.mjs            carga api.config.json / variables de entorno (${VAR})
  src/routes/{health,posts,targets}.mjs
  src/targets/{sqlite,postgres,mysql,mongodb}.mjs     misma interfaz
  cli.mjs                   create-key | revoke-key | list-keys | migrate | test-target
  docker-compose.yml        despliegue de ejemplo
  test/                     unit (SQLite real) + integración (docker-compose.test.yml)
```
Interfaz de destino: `init() · upsert(records[]) → {upserted, failed[]} · count() · close()`.

### 3.2 Endpoints (v1)
Todos bajo `Authorization: Bearer <api_key>` salvo `/v1/health` (solo `ok` y `version` sin auth; detalle con auth).
| Método y ruta | Cuerpo | Respuesta |
|---|---|---|
| `GET /v1/health` | — | `{ ok, version }` (con auth: añade `targets:[{id,kind,ok}]`) |
| `POST /v1/posts` | `{ "targets": ["pg-main","sqlite-local"], "records": [post@2…] }` (≤ 200 registros, ≤ 5 MB) | `200 { results: { "<targetId>": { upserted, failed:[{key,error}] } } }` |
| `POST /v1/targets/:id/test` | — | `{ ok, error? }` (mensaje sin credenciales) |
| `GET /v1/targets/:id/count` | — | `{ count }` |
Errores: `400 E_VALIDATION` (con la ruta del campo), `401 E_AUTH`, `403 E_SCOPE`, `404 E_TARGET_UNKNOWN`, `413 E_TOO_LARGE`, `429 E_RATE`, `502 E_DB` (sin cadenas de conexión), `500 E_INTERNAL`. Cuerpo siempre `{ ok:false, code, error }`.
Idempotencia: reenviar el mismo lote no duplica (upsert por `key`).
Futuro (fuera de v1): `GET /v1/posts` de consulta con filtros.

### 3.3 Configuración de la API (fuera del repo)
`api.config.json` (o variables de entorno; `${VAR}` se interpola):
```jsonc
{ "listen": { "host": "127.0.0.1", "port": 8787 },
  "limits": { "bodyMB": 5, "ratePerMin": 120 },
  "keys":   [ { "id": "extension-1", "sha256": "…", "scopes": ["ingest"] } ],
  "targets": {
    "sqlite-local": { "kind": "sqlite",   "path": "./data/social-crawler.db" },
    "pg-main":      { "kind": "postgres", "url": "${PG_URL}" },
    "mysql-x":      { "kind": "mysql",    "url": "${MYSQL_URL}" },
    "mongo":        { "kind": "mongodb",  "url": "${MONGO_URL}", "database": "social_crawler" } } }
```

### 3.4 Esquema de datos
Tabla/colección `posts` (nombre configurable por destino):
| Columna | Tipo (pg / mysql / sqlite) | Notas |
|---|---|---|
| `key` PK | text / varchar(255) / text | `platform:id` |
| `platform`, `id`, `kind` | text / varchar | índice por `platform` |
| `url` | text | |
| `author_handle`, `author_name` | text | |
| `text` | text / longtext / text | |
| `posted_at`, `captured_at` | timestamptz / datetime(3) / text ISO | UTC; índices; `captured_at` **no se sobrescribe** |
| `sponsored` | boolean / tinyint / integer | |
| `metrics`, `record` | jsonb / json / text | `record` = `post@2` completo |
MongoDB: `_id = key`, documento = `post@2` + campos planos de búsqueda; índices `platform`, `posted_at`, `captured_at`.
Upsert: PG/SQLite `ON CONFLICT(key) DO UPDATE`; MySQL `ON DUPLICATE KEY UPDATE`; Mongo `replaceOne(...,{upsert:true})`. Versión de esquema en `sc_meta`; migraciones con `cli.mjs migrate`.

### 3.5 Sink de la extensión (`sinks/sink-api.js`)
- Config (SPEC-004): `delivery.api = { enabled, baseUrl, apiKey, targets:[ids], batchSize:100, timeoutMs:15000 }`.
- Lotes de `batchSize` desde IndexedDB; estado de entrega **por destino**; reintentos con *backoff* (429/5xx/red); 4xx de validación **no** se reintentan (se marca el registro y se registra el error).
- Rechaza `baseUrl` que no sea `https://` salvo `127.0.0.1`/`localhost`.
- Popup (SPEC-006): URL, clave (enmascarada), botón **Probar conexión** (lista destinos desde `/v1/health`), selección de destinos, contadores y estado "API no disponible".

### 3.6 Seguridad
- Escucha en `127.0.0.1` por defecto; exponer a red exige TLS (reverse proxy) y se documenta en `docs/api.md`.
- Claves aleatorias de ≥ 32 bytes, se muestran **una sola vez** al crearlas; se almacena solo el hash; revocables.
- Consultas **parametrizadas**; nombres de tabla/colección validados `^[A-Za-z_][A-Za-z0-9_]*$`.
- Logs sin cuerpos de petición, claves ni cadenas de conexión.
- Límites de cuerpo y de tasa; validación estricta con `post.v2.schema.json`.

## 4. Criterios de aceptación
- [ ] CA-1 SQLite real: upsert idempotente (2× el mismo lote → mismo `count`); `captured_at` conservado.
- [ ] CA-2 La misma suite de contrato pasa contra PostgreSQL, MySQL y MongoDB (docker-compose).
- [ ] CA-3 Sin clave / clave errónea → 401; scope insuficiente → 403; registro inválido → 400 con ruta del campo.
- [ ] CA-4 Un destino con credenciales erróneas devuelve `502 E_DB` **sin** exponerlas (test que busca la contraseña en la respuesta y en los logs).
- [ ] CA-5 Extensión: con la API caída, Telegram y JSON local siguen funcionando y los registros de la API quedan pendientes y se entregan al volver (prueba manual).
- [ ] CA-6 La extensión rechaza `http://` remoto y no envía la clave a ningún otro origen.
- [ ] CA-7 `grep` de credenciales/cadenas de conexión en `src/` y `api/` (salvo ejemplos con `${VAR}`) = 0.
- [ ] CA-8 Popup: probar conexión, elegir destinos, ver contadores.
- [ ] CA-9 `reviewer` aprueba permisos de host, manejo de claves y límites.

## 5. Plan
1. [ ] S4/S5 y ajuste de ADR-006.
2. [ ] Esqueleto Fastify + auth + validación con el schema + `GET /v1/health` (tests).
3. [ ] Interfaz de destino + SQLite + `POST /v1/posts`.
4. [ ] PostgreSQL, MySQL, MongoDB con suite de contrato común.
5. [ ] `cli.mjs` (claves, migrate, test-target) y `docker-compose.yml`.
6. [ ] `sink-api.js` + config + popup.
7. [ ] `docs/api.md` (instalación local y remota con TLS).

## 6. Riesgos
Exponer la API sin TLS; clave API en la extensión (mitigado: scope `ingest`, revocable); certificados autofirmados que Firefox rechaza; lotes grandes (límites); latencia con BD remotas (reintentos).
