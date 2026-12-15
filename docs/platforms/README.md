# Fichas de plataforma

Una ficha por red en `docs/platforms/<id>.md`. Estados de cada dato:

- ✅ **Verificado en código** (lo hace hoy la v2.16) o **en tráfico real** con fixture en `tests/fixtures/`.
- ❓ **Hipótesis** (conocimiento general previo, sin verificar). **Nadie implementa sobre una hipótesis**: primero `/recon`.

| Red | Ficha | Estado | Spec |
|---|---|---|---|
| Facebook | [facebook.md](facebook.md) | ✅ en producción (v2.16) | SPEC-003 (migración) |
| Instagram | [instagram.md](instagram.md) | ✅ en producción (v2.16) | SPEC-003 (migración) |
| Bluesky | [bluesky.md](bluesky.md) | ✅ red verificada con fixtures reales; DOM hipótesis | SPEC-010 |
| X | [x.md](x.md) | ✅ red verificada con fixtures reales; DOM hipótesis | SPEC-011 |
| Threads | [threads.md](threads.md) | ✅ red verificada con cuerpos/fixtures reales; DOM hipótesis | SPEC-012 |
| Pinterest | [pinterest.md](pinterest.md) | ⚠️ parcial: fixtures sintéticos; falta recon real | SPEC-013 |
| Mastodon | [mastodon.md](mastodon.md) | 🟡 adaptador implementado (T3–T6); falta E2E y CW/búsqueda reales | SPEC-021 |
| Reddit | [reddit.md](reddit.md) | ❓ hipótesis | por escribir (SPEC-020 §2) |
| YouTube | [youtube.md](youtube.md) | ❓ hipótesis | por escribir (SPEC-020 §2) |
| TikTok | [tiktok.md](tiktok.md) | ❓ hipótesis | por escribir (SPEC-020 §2) |
| Telegram (público) | [telegram.md](telegram.md) | ❓ hipótesis | SPEC-030 A |
| WhatsApp (público) | [whatsapp.md](whatsapp.md) | ❓ hipótesis | SPEC-030 A |

## Plantilla de ficha (la rellena `platform-recon`)
```
# <Red>
## Dominios y permisos de host           (lista exacta para manifest + ALLOWED_HOSTS)
## Vías de captura                       (red: URL/método/operación · DOM: selector y forma)
## Operaciones/endpoints relevantes      (tabla: nombre, método, qué devuelve, fixture)
## Forma de la respuesta                 (árbol de rutas JSON hasta el post)
## Mapeo a post@2                        (campo nativo → campo canónico, con fixture que lo demuestra)
## Identidad y permalink                 (id estable, construcción de la URL canónica, clave de dedup)
## Paginación y duplicados               (cómo llegan los mismos posts por varias vías)
## Casos límite                          (borrados, tombstones, sensibles, anuncios, hilos, citas, reposts)
## Cambios observados / fragilidad
## Fixtures                              (lista + meta)
```

## Qué debe responder un reconocimiento (checklist)
1. ¿Qué hosts exactos sirven la app y su API (incluidos CDN de medios que haya que permitir)?
2. ¿GET o POST? ¿Dónde viaja el nombre de la operación (URL, query, cuerpo)?
3. ¿JSON simple, NDJSON, stream? ¿Hay compresión/envoltorios?
4. ¿Qué viaja ya embebido en el HTML (SSR) y en qué `<script>`?
5. ¿Cuál es el id estable y cómo se construye el permalink?
6. ¿Qué métricas llegan y cuáles no (según sesión/sin sesión)?
7. ¿Qué pasa con replies, reposts/citas, borrados, contenido sensible, anuncios?
8. ¿Qué operaciones son ruido o privadas (mensajería) y deben ignorarse?
