# Telegram (solo contenido público) — ❓ HIPÓTESIS (sin verificar en tráfico real)

> Verificar con `/recon telegram` antes de implementar. Spec: SPEC-030 fase A (ADR-007).

## Dominios y permisos (hipótesis)
`t.me` (vista previa pública `t.me/s/<canal>`); `web.telegram.org` queda **fuera** (chats privados, ADR-007).

## Vías de captura
- **DOM únicamente**: la vista previa `t.me/s/<canal>` sirve HTML con los mensajes públicos del canal (sin login).
- MTProto sobre WebSocket binario cifrado en `web.telegram.org`: no capturable y además privado.

## Forma esperada (a confirmar)
Estructura HTML de la vista previa (contenedores por mensaje con enlace de mensaje, texto, fecha, vistas, medios) — **a verificar** con `/recon`.

## Mapeo propuesto a `post@2`
`id = <canal>/<msgId>` · `url = https://t.me/<canal>/<msgId>` · `context = {type:"page", name:canal}` · `metrics.views` · `media` desde adjuntos.

## Casos límite
Canales privados (no aplicable), mensajes reenviados, encuestas, medios no disponibles.

## Fixtures
Ninguno todavía.
