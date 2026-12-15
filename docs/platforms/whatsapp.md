# WhatsApp (solo difusión pública, si procede) — ❓ HIPÓTESIS (sin verificar en tráfico real)

> Verificar con `/recon whatsapp` antes de implementar. Spec: SPEC-030 fase A (ADR-007).

## Dominios y permisos (hipótesis)
`web.whatsapp.com` — **chats y grupos privados: fuera de alcance** (Art. III, ADR-007).

## Vías de captura
- Tráfico por WebSocket binario con cifrado extremo a extremo: **no hay JSON de red capturable**.
- Solo sería viable por DOM, y únicamente para contenido de **Channels** (difusión pública), si el reconocimiento confirma que es público y accesible.

## Forma esperada (a confirmar)
Desconocida; depende del DOM de la app (muy ofuscado y cambiante).

## Mapeo propuesto a `post@2`
Si procede: `id` y `url` según el esquema de enlaces públicos del canal; `context = {type:"page"}`.

## Casos límite
Cualquier conversación privada debe descartarse por diseño (lista blanca de URL/canal).

## Fixtures
Ninguno todavía.
