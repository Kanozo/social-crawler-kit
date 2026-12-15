# SPEC-030 — Mensajería: Telegram público y WhatsApp

- **Estado:** **bloqueada** hasta decisión sobre ADR-007
- **Depende de:** ADR-007, SPEC-010

## Fases
- **Fase A (permitida sin enmienda tras `/recon`)**: contenido **público** — vista previa de canales de Telegram (`t.me/s/<canal>`) y, si se confirma que es DOM público, WhatsApp Channels. Solo escáner DOM (no hay JSON de red capturable). Cada mensaje público → `post@2` (`kind:"post"`, `context:{type:"page"}`).
- **Fase B (bloqueada por Art. III)**: chats privados/grupos de WhatsApp y Telegram. **No se implementa** sin ADR-007 aceptado con: lista blanca de conversaciones, opt-in por conversación, indicador en el popup, **solo sinks locales** (nunca Telegram), consentimiento/aviso legal del propietario.

## Criterios de aceptación (fase A)
- [ ] CA-1 Ficha ✅ con selectores/estructura reales y fragilidad documentada.
- [ ] CA-2 El escáner DOM se valida en Chromium con el arnés (`fixture-capture` §5) y con fixtures HTML saneados.
- [ ] CA-3 No se captura nada fuera de las URL públicas declaradas.
- [ ] CA-4 `reviewer` confirma ausencia de lectura de chats privados.

## Notas
Los adaptadores solo-DOM no registran `network`; el contrato lo permite (`network: null`, `dom: {...}`).
