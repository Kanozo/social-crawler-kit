# ADR-006 — API de ingesta para bases de datos (SQLite, MySQL, PostgreSQL, MongoDB)

- Estado: **Aceptada** (decisión del propietario, 2026-11-08: "configurar una API para mandar los posts") · Spikes de SPEC-008 pendientes
- Specs afectadas: SPEC-004, SPEC-008

## Contexto
El propietario quiere guardar los posts en bases de datos configurables. Una extensión de Firefox **no puede abrir conexiones a SQLite/MySQL/PostgreSQL/MongoDB**. Hace falta un intermediario; el propietario elige una **API HTTP**.

## Opciones consideradas
| Opción | Pros | Contras |
|---|---|---|
| **API HTTP propia (elegida)** | Cubre los 4 motores; sin instalar nada en Firefox; funciona en local (`127.0.0.1`) o en un servidor; admite varios dispositivos; sin permiso `nativeMessaging` | Hay que ejecutarla; hay que protegerla (clave, TLS si es remota) |
| Native messaging | Sin puerto abierto | Instalación por SO (registro en Windows); solo local — descartada por el propietario |
| APIs HTTP de terceros (PostgREST, Supabase…) | Sin servidor propio | No cubren SQLite/MySQL/Mongo; credenciales/URLs de terceros en la extensión |
| SQLite-wasm en el navegador | Sin servidor | Datos encerrados en el perfil; no cubre otros motores |

## Decisión
1. **`api/`** (Node ≥ 22, Fastify) expone una API de **ingesta idempotente** (`POST /v1/posts`, `GET /v1/health`, `POST /v1/targets/:id/test`) y escribe en los destinos configurados: SQLite, PostgreSQL, MySQL, MongoDB. Contrato en SPEC-008.
2. **La API valida** cada registro con `schemas/post.v2.schema.json` y hace *upsert* por `key = platform:id`.
3. **Credenciales de BD solo en la API** (variables de entorno o `api.config.json` fuera del repo). La extensión guarda únicamente `baseUrl` y la **API key** (se introduce en el popup, `storage.local`, como el token de Telegram, Art. II). La API guarda solo el **hash** de las claves.
4. **Seguridad por defecto**: escucha en `127.0.0.1`; TLS obligatorio si no es local (la extensión **rechaza** `http://` remoto); límites de tamaño y de tasa; CORS no necesario (la extensión usa permisos de host).
5. **Permisos de la extensión**: `http://127.0.0.1/*` y `http://localhost/*` para uso local; para un servidor remoto, **permiso de host opcional** pedido en tiempo de ejecución solo para ese origen (verificar en Firefox MV2: spike S4). Nunca `<all_urls>`.
6. IndexedDB sigue siendo cola y fuente de verdad: si la API no responde, los registros esperan y se reintentan con *backoff*.
7. La API es un componente **aparte** que no conoce plataformas: solo `post@2`.

## Consecuencias
(+) Una sola vía para los 4 motores y para uso local o remoto; (+) la API sirve también para que otras herramientas lean/escriban datos más adelante.
(−) Un servicio que mantener y asegurar; (−) una clave API vive en la extensión (riesgo acotado: solo permite *ingesta*, scope `ingest`, revocable).
Constitución: Art. I (la API es un sink), II (credenciales de BD solo en la API), IV (permisos de host explícitos), VI (aislamiento).
