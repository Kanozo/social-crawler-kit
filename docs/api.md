# API de Ingesta — Social Crawler

## 1. Instalación

### Local (SQLite)

```bash
cd api
npm install
cp api.config.json.example api.config.local.json
npm start
```

La API escucha en `http://127.0.0.1:8787` por defecto.

### Docker

```bash
docker compose up -d
```

Levanta la API + PostgreSQL + MySQL + MongoDB en `http://127.0.0.1:8787`.

### Variables de entorno

La API interpola `${VAR}` en `api.config.json`. Si no existe, usa `""` (o `${VAR:-default}`).

| Variable | Uso |
|---|---|
| `PG_URL` | Cadena de conexión PostgreSQL |
| `MYSQL_URL` | Cadena de conexión MySQL |
| `MONGO_URL` | Cadena de conexión MongoDB |

## 2. Configuración

`api.config.json` (o `api.config.local.json`):

```json
{
  "listen": { "host": "127.0.0.1", "port": 8787 },
  "limits": { "bodyMB": 5, "ratePerMin": 120 },
  "keys": [
    { "id": "extension-1", "sha256": "e3b0c44298fc...", "scopes": ["ingest"] }
  ],
  "targets": {
    "sqlite-local": { "kind": "sqlite", "path": "./data/social-crawler.db" },
    "pg-main": { "kind": "postgres", "url": "${PG_URL:-postgres://user:pass@localhost:5432/db}" },
    "mysql-x": { "kind": "mysql", "url": "${MYSQL_URL}" },
    "mongo": { "kind": "mongodb", "url": "${MONGO_URL}", "database": "social_crawler" }
  }
}
```

### Generar clave API

```bash
node cli.mjs create-key
```
Imprime la clave en claro **una vez** + su hash SHA-256.

### Revocar clave

```bash
node cli.mjs revoke-key <key-id>
```

## 3. Endpoints

### `GET /v1/health`

Sin autenticación.

```json
{ "ok": true, "version": "1.0.0" }
```

Con auth → añade `"targets": [...]`.

### `POST /v1/posts`

Requiere `Authorization: Bearer <api_key>` con scope `ingest`.

Cuerpo:
```json
{
  "targets": ["pg-main", "sqlite-local"],
  "records": [ <post@2>, ... ]
}
```

- Máximo 200 registros, 5 MB.
- Idempotente: reenviar el mismo lote no duplica (upsert por `key`).
- `captured_at` se conserva en upsert (no se sobrescribe).

Respuesta:
```json
{
  "results": {
    "pg-main": { "upserted": 5, "failed": [] },
    "sqlite-local": { "upserted": 5, "failed": [] }
  }
}
```

### `GET /v1/targets/:id/count`

Requiere auth. Retorna el número de registros en ese destino.

```json
{ "count": 1234 }
```

### `POST /v1/targets/:id/test`

Requiere auth. Prueba la conexión al destino.

```json
{ "ok": true }
```

O: `{ "ok": false, "error": "error_message" }` (sin cadenas de conexión).

## 4. Seguridad

- Escucha en `127.0.0.1` por defecto.
- Claves: random ≥32 bytes, hash SHA-256 almacenado, comparadas con `timingSafeEqual`.
- `http://` solo para localhost; remoto exige HTTPS.
- Logs sin secretos ni cuerpos de petición.

## 5. Extensión — configuración

En la popup → pestaña **API**:
- `baseUrl`: URL de la API (`http://127.0.0.1:8787` o `https://...`).
- `apiKey`: clave generada con `cli.mjs create-key`.
- `targets`: IDs separados por coma (ej: `pg-main,sqlite-local`).
- Botón "Probar conexión" → verifica con `GET /v1/health`.

## 6. Errores

Todos los errores siguen el formato:
```json
{ "ok": false, "code": "E_XXXX", "error": "descripción" }
```

| Código | HTTP | Significado |
|---|---|---|
| `E_VALIDATION` | 400 | Registro inválido (con ruta del campo) |
| `E_AUTH` | 401 | Sin clave o clave inválida |
| `E_SCOPE` | 403 | Scope insuficiente |
| `E_TARGET_UNKNOWN` | 404 | Target no existe |
| `E_TOO_LARGE` | 413 | Cuerpo > 5 MB o > 200 registros |
| `E_RATE` | 429 | Rate limit excedido |
| `E_DB` | 502 | Error de base de datos (sin credenciales) |
| `E_INTERNAL` | 500 | Error interno |
