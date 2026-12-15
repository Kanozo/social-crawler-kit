# SPEC-001 — Cimientos del repositorio

- **Estado:** hecha
- **Depende de:** —
- **Agentes:** implementer

## 1. Contexto
El código está en la raíz, sin `package.json`, sin git/tests, con un **token de Telegram real** como valor por defecto (S-01) y nombres de Meta (`fb_*`, `fbCrawler*`).

## 2. Objetivos
Repo ordenado y seguro, sin cambiar el comportamiento: mover a `src/`, herramientas de desarrollo, eliminar el secreto, renombrar a Social Crawler con migración de datos.

## 3. Fuera de alcance
Cambios funcionales, nuevas plataformas, refactor de extractores.

## 4. Diseño
- `scripts/bootstrap.sh` mueve `manifest.json background.js content-script.js popup.* icons/ lib/` a `src/` (idempotente).
- `package.json` (scripts del README) y `.gitignore`.
- `config.js`: `DEFAULT_CONFIG.delivery.telegram = { token: "", chatId: "" }`.
- Renombrado **solo de metadatos y claves de storage**: `name: "Social Crawler"`, `description`, claves `fb_* → sc_*`, `__fbCrawlerHTMLInjected → __scCrawlerInjected`, `data-fb-crawler-scanned → data-sc-scanned`.
  Migración one-shot en `init()`: si existe `fb_*` y no `sc_*`, copiar a `sc_*` y marcar `sc_migrated=1`. No borrar `fb_*` en esta versión.
- **No** se cambia el `id` de `browser_specific_settings.gecko` (cambiarlo = extensión distinta y se pierden los datos).
- Versión del manifest: `3.0.0-dev`.

## 5. Requisitos
- RF-1 Ningún secreto en el árbol de trabajo (`grep` de patrón de token de bot = 0 resultados).
- RF-2 Con config vacía el dispatcher **no envía nada** y cuenta `failed` con el error "Falta token o chat_id" (comportamiento actual con config incompleta).
- RNF-1 `web-ext lint -s src` sin errores.

## 6. Criterios de aceptación
- [x] CA-1 `git ls-files | xargs grep -E "[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}"` no devuelve nada. *(verificable)*
- [ ] CA-2 El usuario confirma que **revocó** el token antiguo en @BotFather (paso manual; pendiente de confirmación del propietario; registrar en `memory.md`).
- [x] CA-3 `npm run lint:ext` pasa.
- [x] CA-4 Tras actualizar una instalación con datos `fb_*`, la config, el historial de vistas y los contadores siguen ahí (test de migración con `storage` simulado).
- [ ] CA-5 `npm run start:firefox` carga la extensión y captura un post de FB y uno de IG como antes (prueba manual en Firefox real; pendiente).

## 7. Plan
1. [x] `git init`, `.gitignore`, primer commit **sin** el token (limpiar `config.js` antes del primer commit; si ya hubo historial, `git filter-repo`).
2. [x] Ejecutar `scripts/bootstrap.sh`; commit "chore: mover a src/". (ya estaba en `src/`, idempotente)
3. [x] `package.json` + `npm i`; scripts operativos.
4. [x] Vaciar defaults de Telegram; ajustar el mensaje de popup si procede.
5. [x] Renombrado de metadatos y migración de storage (con test).
6. [ ] Actualizar `memory.md` (estado, token revocado). → pendiente de CA-2 (revocación del usuario).

## 8. Riesgos
- Perder datos del usuario por la migración → conservar `fb_*`.
- El zip original puede estar compartido: el token debe considerarse comprometido aunque se borre del código.
