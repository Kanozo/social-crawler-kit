# ADR-007 — Plataformas de mensajería (Telegram, WhatsApp): condiciones para enmendar el Art. III

- Estado: **Propuesta — requiere decisión explícita del propietario** · Fecha: 2026-11-08
- Spec bloqueada por esta decisión: SPEC-030

## Contexto
El propietario pidió incluir Telegram y WhatsApp. Hechos técnicos (hipótesis a verificar con `/recon`):
- **WhatsApp Web**: el tráfico va por WebSocket binario con cifrado extremo a extremo; no hay respuestas JSON capturables. La única vía sería **leer el DOM** renderizado.
- **Telegram Web**: usa MTProto cifrado sobre WebSocket; tampoco hay JSON capturable. Vía DOM. **Excepción**: la vista previa pública de canales (`t.me/s/<canal>`) es HTML servido públicamente → encaja con la captura pasiva.

Son conversaciones privadas de **terceros** que no han consentido ser capturados; el Art. III las excluye hoy.

## Decisión propuesta (para aprobar o rechazar)
1. **Telegram: solo canales/grupos públicos** (p. ej. `t.me/s/<canal>`) → permitido sin enmienda (son contenido público tipo "post"). Spec en SPEC-030, fase A.
2. **Chats privados de Telegram y WhatsApp (chats y grupos)**: **no se implementan** salvo enmienda del Art. III con estas condiciones mínimas: lista blanca de conversaciones, opt-in explícito por conversación, indicador visible en el popup, datos solo locales (sin Telegram como sink), y aviso legal/consentimiento del propietario. SPEC-030, fase B (bloqueada).
3. **WhatsApp Channels** (difusión pública) → evaluar en reconocimiento; si es DOM público, entra como fase A.

## Alternativas
- Implementar todo el chat privado sin salvaguardas: rechazada (riesgo legal y de privacidad de terceros).
- Excluir por completo Telegram/WhatsApp: posible; la fase A cubre el caso público sin riesgo.

## Consecuencias
Cualquier adaptador de mensajería es **solo-DOM** (sin interceptor de red), con mayor fragilidad y mayor coste de mantenimiento.
