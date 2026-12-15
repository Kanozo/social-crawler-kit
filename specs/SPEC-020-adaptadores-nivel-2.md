# SPEC-020 — Proceso para añadir una red y orden del nivel 2

- **Estado:** borrador (pendiente de aprobación del propietario)
- **Depende de:** SPEC-010 (patrón de adaptador ya probado)
- **ADR relacionados:** ADR-002 (`post@2`), ADR-005 (estrategia de pruebas)
- **Agentes:** architect · platform-recon · implementer · parser-dev · qa-tester · reviewer

## 1. Contexto y problema

Añadir una red nueva toca muchas piezas: ficha de reconocimiento, fixtures saneados, adaptador, manifest, config, popup, tests y E2E. Sin un procedimiento fijo, cada red inventa su propio camino y aparecen adaptadores que se saltan la captura pasiva, los permisos mínimos o el contrato `post@2`.

Las redes de **nivel 2** (Mastodon, Reddit, YouTube, TikTok) tienen riesgos distintos: hosts arbitrarios, dos UIs, renderers cambiantes o anti-automatización. Este documento fija el proceso; **cada red tiene su propia spec**.

## 2. Objetivos

- Un checklist único y corto para incorporar cualquier red.
- Una spec por red, con sus propios criterios de aceptación verificables.
- Que ninguna red obligue a cambiar el core sin spec/ADR.
- Que el propietario sepa en qué orden se abordan y qué evidencia falta.

## 3. Fuera de alcance

- Implementar Mastodon, Reddit, YouTube o TikTok en esta spec.
- Cambiar el contrato de adaptador, el esquema `post@2` o los permisos del manifest: si hace falta, se hace en la spec de la red con su ADR.
- Rediseñar el popup o los sinks.

## 4. Diseño

### 4.1 Checklist para añadir una red

1. **Spec propia** (`SPEC-021+`) copiada de `_templates/spec.md`, con objetivos, fuera de alcance, diseño, CA verificables, plan de tareas y riesgos.
2. **`/recon`** → ficha `docs/platforms/<id>.md` con hosts, métodos, forma de la respuesta, identidad/permalink, paginación, casos límite y fixtures. Nada se implementa sobre una hipótesis (Art. VIII).
3. **`/fixture-capture`** → ≥ 6 fixtures reales saneados con `.meta.json` (una por forma/superficie relevante).
4. **`/adapter-new`** → esqueleto del adaptador y TDD contra fixtures: `parse` → `extract` → `normalize` → `validate`/`dedupKey`.
5. **Manifest y config** → hosts mínimos, `config.platforms.<id>`, prefijo de entrega y popup. Un permiso nuevo o un host no estándar exige **ADR previo** (Art. IV).
6. **`/review`** → revisión contra la constitución (pasiva, sin secretos, sin bloqueo de página, permisos, contrato).
7. **E2E en Firefox** (`npm run start:firefox`) → captura real anotada en `memory.md`.
8. **`/wrap-up`** → índice, memoria y estado de la spec.

### 4.2 Regla de división

- **SPEC-020** es solo el proceso.
- **Una red = una spec** (`SPEC-021` Mastodon, `SPEC-022` Reddit, …). Si una spec de red supera ~8 tareas, se parte por fases (red primero, DOM después).
- Un cambio que afecte a varias redes (contrato, permisos, esquema) se hace en una spec transversal y, si cambia contratos o permisos, con ADR.

### 4.3 Orden del nivel 2

| Orden | Red | Foco del reconocimiento | Dificultad | Spec |
|---|---|---|---|---|
| 1 | **Mastodon** | API REST documentada; instancias arbitrarias → decidir hosts estáticos vs permisos opcionales | Baja (datos) / Media (permisos) | SPEC-021 |
| 2 | **Reddit** | UI nueva (`shreddit-*`, HTML/parciales) vs JSON clásico; decidir red, DOM o ambas | Media | por escribir |
| 3 | **YouTube** | `youtubei/v1/{browse,search,next}` (POST) y `ytInitialData`; renderers y continuaciones | Media-Alta | por escribir |
| 4 | **TikTok** | Feed con parámetros firmados y estado de rehidratación; anti-bot fuerte → recon muy cauteloso (Art. X) | Alta | por escribir |

El propietario puede reordenar; el orden por defecto es el de la tabla.

## 5. Requisitos

- **RF-1** Toda red nueva tiene ficha, fixtures reales saneados y tests antes de considerarse implementada.
- **RF-2** El adaptador no importa código de otra plataforma; lo común sube a `lib/core`.
- **RF-3** Los permisos se limitan a los hosts de la red; nunca `<all_urls>`. Un permiso nuevo requiere ADR.
- **RF-4** La captura es pasiva: la extensión no pagina ni resuelve URLs por su cuenta (Art. I).
- **RF-5** La entrega usa el registro canónico `post@2`; el legacy FB/IG no se toca.
- **RNF-1** El proceso no añade dependencias de runtime a la extensión.

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 Existe este checklist y las specs de red lo referencian. → *revisión de specs*
- [ ] CA-2 Cada red del nivel 2 tiene una spec propia con dependencias, CA y plan de tareas. → *índice `specs/README.md`*
- [ ] CA-3 El índice y `docs/platforms/README.md` enlazan la spec correcta por red. → *revisión de documentos*
- [ ] CA-4 `reviewer` confirma que ninguna red cambió el core ni los contratos sin spec/ADR. → *informe de review*

## 7. Plan de tareas

1. [ ] Aprobar este proceso (propietario).
2. [ ] Crear `SPEC-021` (Mastodon) con la decisión de hosts/permisos.
3. [ ] Crear las specs de Reddit, YouTube y TikTok cuando llegue su turno.
4. [ ] Enlazar specs y fichas desde `specs/README.md`, `specs/ROADMAP.md` y `docs/platforms/README.md`.

## 8. Estrategia de pruebas

- Esta spec no produce código: se verifica revisando que cada spec de red cumple el checklist.
- La evidencia de cada red vive en su propia spec: fixtures, tests y E2E.

## 9. Riesgos y preguntas abiertas

- **Burocracia**: el checklist debe ser corto; si una red pequeña no necesita DOM, no se le exige.
- **Permisos dinámicos**: Mastodon (instancias arbitrarias) puede necesitar hosts opcionales; se decide en SPEC-021/ADR-009.
- **Orden**: ¿Mastodon sigue siendo la prioridad o se prefiere Reddit/YouTube? El propietario decide.

## 10. Registro

- 2026-12-02 — reescrita por `architect`: de borrador con cuatro redes a spec de proceso + una spec por red. Sin cambios de código.
