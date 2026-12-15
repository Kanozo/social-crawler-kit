# SPEC-007 — Correcciones de la auditoría

- **Estado:** hecha
- **Depende de:** SPEC-002 (cada arreglo empieza con un test que falla)
- **Referencia:** `docs/audit-baseline.md`

## Alcance (una tarea = un commit = un test rojo→verde)
| Tarea | ID | Cambio | Test | Hecha |
|---|---|---|---|---|
| T1 | B-01 | Un `TextDecoder` por petición con `stream:true`; `decode()` final en `onstop` | Fragmentar un body con "ñ"/emoji en cada posición de corte → texto idéntico | [x] |
| T2 | B-09 | `PostDispatcher.init()` **no vacía** la cola ni `_commentsBuffer` | Encolar, llamar `init(cfg)`, comprobar que el item sigue | [x] |
| T3 | B-04 | `init()` devuelve promesa; `enqueue` espera `_loadSeen`; `_persistSeen` con *debounce* (≈1 s) | Reinicio simulado no reenvía duplicados; N enqueues = ≤1 escritura/debounce | [x] |
| T4 | B-02 | Una sola clave `session.settleMs` (migrar `commentSettleMs`) | La config 6000 se respeta | [x] |
| T5 | B-07 | `SET_CONFIG` hace fusión profunda con defaults (nunca reemplazo) | Guardar config parcial conserva claves ajenas | [x] |
| T6 | B-05 | Quitar `processedRequests` o acotarlo (p. ej. 2000 ids, FIFO) | Memoria acotada tras 10k peticiones simuladas | [x] |
| T7 | ADR-004 | `enrichCaptions` tras flag `session.fetchCaptions` **desactivado por defecto** (confirmado por el propietario) | Con flag off no hay `fetch` | [x] |
| T8 | S-02 | ~~No persistir el token en `*_config_draft`; borrar el borrador al guardar~~ **Enmendada 2026-11-30** (decisión del propietario, SPEC-014 §8.3): se permite `token`/`chatId` en `fb_config_draft` (`storage.local`) por UX CA-3, con `savedAt`/TTL 24 h y borrado al pulsar Guardar; nunca en el repo ni en logs | Inspección de `storage` simulado (`tests/unit/t8-draft-no-secret.test.mjs`) | [x] |
| T9 | B-06 | Quitar `fb_errors` de las claves vigiladas | — | [x] |

## Criterios de aceptación
- [x] Cada tarea con su test rojo→verde y commit propio.
- [x] La suite de caracterización de SPEC-000 sigue verde (no hay cambios de contrato). → *`npm test`: 183 pasan / 0 fallan (2026-11-11)*
- [x] T7 solo se aplica con confirmación explícita del propietario (cambia salida de vídeos de FB: `captions_url` quedaría sin convertir). → *el propietario confirmó el 2026-11-09; `session.fetchCaptions` queda en `false` por defecto*

## Notas
B-03 (solo POST) y T-01…T-05 de la auditoría **no** van aquí: se resuelven por diseño en SPEC-003/004.

- **Enmienda de T8 / S-02 (2026-11-30, aprobada por el propietario en SPEC-014 §8.3):** se acepta la opción 1 (draft local con credenciales Telegram) para preservar CA-3. `popup.js` guarda `token`/`chatId` en `fb_config_draft` con `savedAt`, ignora y borra el draft con más de 24 h al cargar la config, y lo borra al pulsar Guardar. El Art. II prohíbe secretos en el **repositorio**, no en `storage.local`; no se requiere ADR para este cambio. El test T8 se actualizó para comprobar las claves reales (antes solo revisaba las obsoletas `tgToken`/`tgChatId` y daba falso positivo). CA-5 (permiso `downloads`) sigue pendiente y sí requiere ADR.
