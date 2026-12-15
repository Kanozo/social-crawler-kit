# Hoja de ruta de redes

Objetivo: **todas** las redes relevantes, con un proceso fijo para añadir más (SPEC-020 §2). Orden = prioridad sugerida; el propietario puede reordenar.

| Nivel | Red | Motivo / dificultad esperada | Spec |
|---|---|---|---|
| **0** | Facebook, Instagram | Existentes (migrar sin romper el legacy) | SPEC-003 |
| **1** | Bluesky | API abierta y documentada → valida la arquitectura | SPEC-010 |
| **1** | X | GET + GraphQL propio; muy cambiante | SPEC-011 |
| **1** | Threads | Stack Meta similar a IG; reutilizar ideas | SPEC-012 |
| **1** | Pinterest | Recursos GET + ccTLD múltiples | SPEC-013 |
| **2** | Mastodon | API REST pública; hosts de instancias arbitrarias (permisos opcionales) | SPEC-021 · navegación SPEC-033 |
| **2** | Reddit | Dos UIs (HTML/`shreddit-*` y JSON clásico) | por escribir (SPEC-020 §2) |
| **2** | YouTube | `youtubei/v1/*` (POST) + `ytInitialData` | por escribir (SPEC-020 §2) |
| **2** | TikTok | Parámetros firmados, anti-bot fuerte; fragilidad alta | por escribir (SPEC-020 §2) |
| 2+ | LinkedIn, Tumblr, otras | API interna con CSRF / por evaluar; se añaden con SPEC-020 §2 | por escribir |
| **3** | Telegram (canales públicos), WhatsApp Channels | Solo DOM; fase A de SPEC-030 | SPEC-030 |
| 3 ⛔ | WhatsApp/Telegram **chats privados** | Bloqueado por Art. III hasta ADR-007 | SPEC-030 fase B |

## Navegación asistida (piloto Mastodon)

La extensión puede **navegar de forma acotada** usando el buscador y los controles del propio sitio
(ADR-010, propuesta). No fabrica URLs, no recarga, no simula gestos y se detiene ante captcha/checkpoint.
Inicio manual, una tarea a la vez, 1,5–3 s entre acciones, 10 min / 80 scrolls.

| Pieza | Qué cubre | Spec |
|---|---|---|
| Motor y gestor de tareas (`tasks@1`) | Engine en content script, gestor en background, pausa/stop, pestaña | SPEC-031 |
| Popup | Cuarta pestaña «Navegación», crear/iniciar/pausar/detener/ver progreso | SPEC-032 |
| Adaptador Mastodon | Búsqueda, perfil público y home con evidencia DOM real | SPEC-033 |

**Fuera de alcance de esta entrega:** feeds de vídeo vertical (Reels, Shorts, TikTok), otras redes y feeds
por vídeo. Necesitan spec y ADR propios. Los selectores de otras redes que aparecían en los borradores
antiguos quedan como **hipótesis** en SPEC-033 §9.2, no como hechos.

## Destinos de datos
Telegram (SPEC-004) · JSON local (SPEC-005) · Bases de datos SQLite/MySQL/PostgreSQL/MongoDB vía API de ingesta (SPEC-008). Todos combinables.

Un adaptador entra solo con: ficha ✅ por `/recon`, fixtures, ADR si pide permisos o transportes nuevos, y confirmación del propietario.
