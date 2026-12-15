# SPEC-017 — Panel del popup: actividad, plataformas y destinos

- **Estado:** aprobada (propietario, 2026-12-08) — lista para `implementer`
- **Depende de:** SPEC-006 (popup multi-plataforma), SPEC-014 (correcciones UI/UX), SPEC-004 (sinks), SPEC-015 (gate por adaptador)
- **ADR relacionados:** ADR-003 (JSON local), ADR-006 (API de ingesta), ADR-008 (permiso `downloads`)
- **Agentes:** architect · implementer · qa-tester · reviewer
- **Artefacto de diseño:** `docs/design/popup-v2.html` (mockup estático, sin dependencias)

## 1. Contexto y problema

El popup actual (`src/popup.html`, 380 px) nació para Meta Crawler: cinco contadores globales, listas de
operaciones GraphQL y superficies, y dos pestañas de configuración. Con ocho plataformas en juego, el
popup no responde a las tres preguntas que el usuario se hace al abrirlo:

1. **¿Está capturando?** (y de qué redes)
2. **¿Qué está entrando y qué se está entregando?**
3. **¿Qué está fallando y dónde?**

Además, la información está desordenada: los contadores globales no dicen nada por plataforma, los
errores no se asocian a una red y la configuración mezcla Telegram, API y acciones de datos.

## 2. Objetivos

- Un panel que se lea en **menos de 5 segundos**: estado, embudo de captura y errores.
- Una fila por plataforma con su estado real (activa / inactiva / sin datos / con errores).
- Estadísticas honestas: solo lo que el núcleo ya sabe (o puede saber con un cambio aditivo y barato).
- Configuración agrupada por destino, sin perder ningún campo ni acción existente.
- Accesible: contraste, foco visible, teclado, `prefers-reduced-motion`.

## 3. Fuera de alcance

- Nuevos adaptadores o cambios en `post@2`.
- Gráficas históricas por fecha: no hay serie temporal y no se inventa (Art. VIII).
- Un panel en pestaña completa (`browser.tabs.create`): el popup sigue siendo el único lienzo.
- Cambios en el pipeline, los sinks o el payload legacy.
- Permisos nuevos.

## 4. Diseño

### 4.1 Principio visual: registro de a bordo

El popup se lee como la hoja de bitácora de un receptor: números tabulares, reglas finas, una sola
pieza que llama la atención. La pieza memorable es la **cinta de captura**: una banda horizontal que
reparte el total capturado en entregado, duplicado, rechazado y fallido. Todo lo demás es silencio
visual: filas, sin sombras ni tarjetas idénticas.

- **Tipografía.** UI: pila del sistema (`-apple-system, "Segoe UI", Roboto, sans-serif`), 12.5 px.
  Cifras y títulos de dato: `Georgia, "Times New Roman", serif` con `font-variant-numeric: tabular-nums`.
  Georgia está en todas las instalaciones de Firefox: no se carga ninguna fuente remota (Art. IV).
- **Color.**
  | Token | Valor | Uso |
  |---|---|---|
  | `--ink` | `#0E1417` | Fondo |
  | `--panel` | `#141C20` | Superficie de pestaña |
  | `--line` | `#243037` | Reglas y bordes (1 px) |
  | `--text` | `#E8EEF1` | Texto principal |
  | `--muted` | `#93A6AE` | Texto secundario |
  | `--signal` | `#E0A458` | Punto “en vivo”, pestaña activa, foco |
  | `--ok` | `#6FBF8B` | Entregado |
  | `--dup` | `#6F8494` | Duplicado |
  | `--reject` | `#D9A05B` | Rechazado |
  | `--fail` | `#E4695F` | Fallido |
- **Hues por plataforma** (solo borde de 3 px y logo): facebook `#6E8FD1`, instagram `#C77BA6`,
  bluesky `#6FA8C9`, x `#A9B4BB`, threads `#C9C2B4`, pinterest `#C9616A`, mastodon `#9B84D6`.
  El resto de la interfaz no usa color de marca: el color informa, no decora.
- **Logos de red** (decisión del propietario, 2026-12-08): el logo real de cada plataforma sustituye al
  monograma de iniciales. Se usan los SVG de [Simple Icons](https://simpleicons.org) (licencia CC0 1.0),
  **empaquetados** en `src/icons/platforms/<id>.svg` y pintados como máscara CSS sobre el hue de la red:
  `mask-image` + `background-color: var(--hue)`. Así el logo hereda el color del token en lugar de traer
  su propio relleno, y no hay ninguna petición de red (Art. IV). La placa de 22 px va teñida al 10 % del
  hue con borde al 32 %, para que el logo tenga peso sin convertirse en un semáforo.
  **Nunca se cargan de internet**: el
  popup debe funcionar sin conexión y fallar a un cuadrado vacío, no a un icono roto.
  En el mockup los archivos viven en `docs/design/logos/` (mismos SVG, misma técnica).
  Los logos son marcas de sus titulares y se usan solo para identificar la red (§9).
- **Forma.** Un solo radio (4 px), sin sombras, sin degradados. Separación por reglas de 1 px.
- **Retícula.** 420 px de ancho, 12 px de márgenes, 8 px de ritmo vertical.

### 4.2 Estructura

```
┌──────────────────────────────────────────────────────┐
│ Social Crawler                        ● en vivo  [◉] │
│ 7 plataformas · 2 destinos activos                   │
├──────────────────────────────────────────────────────┤
│ ████████████████████████████████░░░░░░░▒▒▒▓          │  cinta
│ 312 entregados   41 duplicados   12 rech.   5 fallos │
├──────────────────────────────────────────────────────┤
│  Actividad     Destinos     Ajustes                  │
├──────────────────────────────────────────────────────┤
│  ▍Facebook                                  2.140    │
│    activa · 92% entregado            ▁▁▁▁▁▁▁▁▁ 92 %  │
│  ▍Instagram                                 1.002    │
│    activa · 71% entregado            ▁▁▁▁▁▁▁░░ 71 %  │
│  ▍Mastodon                                     0    │
│    activa · sin datos todavía                        │
│  ▍Bluesky                                      0    │
│    inactiva                                  [off]   │
│  …                                                   │
│  ▸ En el roadmap (4): Reddit · YouTube · TikTok ·    │
│    Telegram/WhatsApp público                         │
├──────────────────────────────────────────────────────┤
│  Errores recientes                          ver todos│
│  12:04  Telegram  envio  429 · reintento agotado  ↗  │
│  11:58  X         parse  respuesta no reconocida  ↗  │
└──────────────────────────────────────────────────────┘
```

- **Cabecera**: marca, resumen en una línea (“7 plataformas · 2 destinos activos”), indicador de vivo y
  el interruptor maestro de captura. El interruptor es el único control global.
- **Cinta de captura**: cuatro segmentos proporcionales al total capturado, con separación de 2 px.
  Si `captured = 0`, la cinta es una línea vacía con el texto “Aún no hay capturas”. Cada segmento lleva
  su cifra debajo, alineada a la izquierda del segmento. La cinta tiene una versión textual accesible
  (`aria-label` con los cuatro valores) — no depende solo del color.
- **Pestañas**: tres. `Actividad` (cinta, plataformas, errores), `Destinos` (Telegram, JSON local, API),
  `Ajustes` (captura, reintentos, operaciones ignoradas, datos). Navegación con flechas y `Home`/`End`.
- **Plataformas**: fila por red implementada. Borde izquierdo de 3 px con el hue de la red; placa de
  22 px con el **logo real** de la red (13 px, máscara CSS sobre el hue); nombre; línea de estado
  (`activa · 92 % entregado`, `inactiva`, `sin datos todavía`, `3 fallos`); cifra capturada a la derecha
  en Georgia; micro-barra de entregado y porcentaje. Las redes del roadmap van en un bloque plegable
  “En el roadmap”, sin interruptor ni cifras. La lista hace scroll dentro de su área; **los errores
  quedan fijos abajo** para que se vean sin desplazarse (el mockup lo demuestra a 420×600).
- **Errores**: máximo 3 filas visibles, ordenadas de más reciente a más antigua, con hora, plataforma,
  etapa (`parse`, `validate`, `send`, `register`) como etiqueta, detalle en una línea y enlace al post
  si existe. “Ver todos” abre la lista completa en el mismo panel (sin nueva ventana).
- **Destinos**: una fila por sink con estado (`activo`, `desactivado`, `sin configurar`), contadores
  (`sent_ok` / `failed`) y la acción principal del sink: *Probar* (Telegram/API) y *Exportar* (JSON).
  Los campos de credenciales se quedan en su pestaña, agrupados bajo el destino, no sueltos.
- **Ajustes**: interruptor de captura, layout de JSON local, reintentos, operaciones ignoradas y dos
  acciones destructivas con confirmación en línea (`Resetear contadores`, `Limpiar URLs vistas`).

### 4.3 Datos necesarios

| Dato | Hoy | Cambio |
|---|---|---|
| `captured`, `sent_ok`, `duplicate`, `failed`, `rejected` | `SC.stats` global | — |
| `byPlatform[id].captured/duplicate/rejected` | `SC.stats` | — |
| `byPlatform[id].sent_ok/failed` | **no existe** | aditivo, arranca en 0 |
| `bySink[id].sent_ok/failed` | `SC.stats` | — |
| `lastErrors[]` con `stage`, `url`, `detail` | `SC.stats` | añadir `platform` (nullable) |
| `failedUrls[]`, `diag`, `config` | existen | — |

`fb_stats` gana campos opcionales; la carga ya tolera ausencias (`|| 0`), así que no hay migración.
Ningún dato nuevo sale de la extensión: todo vive en `storage.local` (Art. III).

### 4.4 Estados

- **Primer arranque** (sin capturas y sin sinks): la cinta y las plataformas muestran una invitación a
  configurar un destino, con un botón que lleva a `Destinos`. No se muestran cifras a cero como si fueran
  un resultado.
- **Sin datos por plataforma**: `sin datos todavía`, sin micro-barra.
- **Con errores**: la fila de la plataforma muestra `N fallos` en `--fail`; la pestaña activa no cambia.
- **Sinks apagados**: aviso persistente en `Actividad` y en `Destinos` (equivalente al actual
  `no-sinks-warning`), con enlace directo.
- **Carga**: esqueletos de una línea por fila, sin spinner.

## 5. Requisitos

- **RF-1** Tres pestañas: `Actividad`, `Destinos`, `Ajustes`; ninguna funcionalidad actual se pierde.
- **RF-2** La cinta refleja exactamente `captured = sent_ok + duplicate + failed + rejected`; si no cuadra
  (p. ej. envíos parciales), el resto se pinta como `pendiente`.
- **RF-3** Las siete plataformas implementadas aparecen siempre, activas o no; las del roadmap, plegadas.
- **RF-4** Cada error muestra plataforma y etapa; los que no la tengan, `—`.
- **RF-5** Los campos y claves de configuración existentes se conservan (`token`, `chatId`, `layout`,
  `baseUrl`, `apiKey`, `targets`, `ignoredOperations`, `maxRetries`); el borrador local (`fb_config_draft`,
  TTL 24 h) sigue funcionando.
- **RF-6** Sin recursos externos: ni fuentes, ni iconos remotos, ni scripts de terceros. Los logos de
  plataforma van empaquetados en `src/icons/platforms/` y se pintan con máscara CSS.
- **RF-7** El popup mide 420×600 como máximo; scroll vertical propio, nunca horizontal.
- **RNF-1** Refresco en vivo cada 2 s, pausado cuando el popup está oculto (`document.hidden`).
- **RNF-2** Contraste ≥ 4.5:1 para texto y ≥ 3:1 para elementos gráficos; foco visible en todo control.

## 6. Criterios de aceptación (verificables)

- [x] CA-1 Existen las tres pestañas y toda acción previa (probar Telegram, probar API, exportar, guardar, resetear, limpiar vistas) es alcanzable. → *test DOM + revisión*
- [x] CA-2 La cinta reparte `captured` en cuatro segmentos y su `aria-label` contiene las cuatro cifras. → *test con stats fijas*
- [x] CA-3 Se listan las siete plataformas con estado correcto; las del roadmap están plegadas y sin interruptor. → *test con config y stats fijas*
- [x] CA-4 Un error con `platform` se muestra con su plataforma; sin ella, `—`. → *test*
- [x] CA-5 Primer arranque sin capturas muestra la invitación a configurar un destino, no ceros. → *test de estado vacío*
- [x] CA-6 `byPlatform` acumula `sent_ok`/`failed` y `lastErrors` guarda `platform`; los tests del núcleo siguen pasando con `fb_stats` antiguo (sin los campos nuevos). → *tests unitarios de `stats.js`*
- [x] CA-7 Teclado: `Tab` recorre pestañas, filas y controles; flechas cambian de pestaña; el foco es visible. → *test de teclado (jsdom) + revisión manual*
- [x] CA-8 Contraste y `prefers-reduced-motion`: sin animación de pulso cuando el usuario la desactiva. → *revisión con la checklist de `web-design-guidelines`*
  - Medido 2026-12-08: texto 15.85:1, muted 7.34:1, dim 4.63:1, fail 5.73:1, dup 4.78:1 (todos ≥ 4.5:1); `@media (prefers-reduced-motion: reduce)` desactiva animaciones.
- [ ] CA-9 El popup no desborda a 420×600 con 7 plataformas, 3 errores y 3 destinos. → *captura en Firefox*
  - Verificación estática 2026-12-09 (Chromium, `src/popup.html` con datos simulados): `.app` 420×600, `scrollWidth = clientWidth = 420` (sin desborde horizontal); la lista de plataformas hace scroll interno (363 px en 233 px) y los 3 errores quedan fijos (178 px). Falta la captura real en Firefox.
- [x] CA-10 Los siete logos están empaquetados en `src/icons/platforms/` y se ven **sin conexión**; ningún `src`/`href` del popup apunta a un dominio externo. → *test de recursos locales + revisión del lint*
- [x] CA-11 `npm test` en verde y `web-ext lint -s src` sin errores nuevos. → *CI local*

## 7. Plan de tareas

1. [x] **Tokens y armazón**: `popup.css` con variables, tipografía, retícula de 420 px y pestañas accesibles (roles, flechas, foco).
2. [x] **Cinta de captura**: componente + variante vacía + `aria-label`; cifras en Georgia.
3. [x] **Plataformas**: filas, logos empaquetados (`src/icons/platforms/`), estados, micro-barras, interruptores y bloque “En el roadmap” plegable.
4. [x] **Errores**: fila con etapa y plataforma, “ver todos”, enlace al post.
5. [x] **Destinos**: Telegram, JSON local y API con contadores y acciones; mover los campos de credenciales aquí.
6. [x] **Ajustes**: captura, reintentos, operaciones ignoradas, layout, acciones de datos con confirmación.
7. [x] **`stats.js`**: `byPlatform.sent_ok/failed` y `lastErrors[].platform` (aditivo, retrocompatible) + tests.
8. [ ] **Verificación**: tests DOM, `npm test`, lint, captura en Firefox, `/review`, `memory.md`.
   - Hecho 2026-12-08: `tests/unit/popup-panel.test.mjs` (31) y `tests/unit/stats-panel-fields.test.mjs` (6); `npm test` en verde; lint 0 errores / 7 avisos (`innerHTML`).
   - Pendiente: captura real en Firefox a 420×600 (CA-9), `/review` y cierre.

## 8. Estrategia de pruebas

- **Unitarias (Node + jsdom)**: render de la cinta con distintas combinaciones (incluida la que no cuadra),
  estados de plataforma, errores con y sin plataforma, estado vacío.
- **Contrato de config**: guardar desde la UI produce el mismo objeto que hoy (test de caracterización).
- **`stats.js`**: carga de `fb_stats` antiguo, incrementos nuevos, reset.
- **Manual**: Firefox a 420 px de ancho, teclado y `prefers-reduced-motion`.
- **No** se prueba en Chrome: el popup es de Firefox (Art. IV).

## 9. Riesgos y preguntas abiertas

- **Altura del popup**: Firefox limita la altura a ~600 px; la pestaña `Actividad` debe caber con 7 filas.
  Si no cabe, las plataformas se hacen scroll dentro del panel, no la página entera.
- **Ruido de color**: siete hues distintos pueden parecer un semáforo; se usan solo en el borde y el
  logo, con saturación baja.
- **Logos y marca**: los SVG de Simple Icons (CC0 1.0) son marcas registradas de sus titulares. Se usan
  solo para identificar cada red en la interfaz del propio usuario; no se redistribuyen como identidad
  propia ni se usan en material promocional. Si se publica el `.xpi`, se revisa antes (SPEC-020 §9).
- **Logo ausente o nuevo**: si una red no tiene SVG, la placa queda vacía con el borde de la red; no se
  vuelve a las iniciales ni se carga desde internet.
- **`sent_ok` por plataforma**: no existe hoy; si el propietario no quiere tocar `stats.js`, la fila de
  plataforma muestra solo `capturados` y el porcentaje se calcula sobre duplicados/rechazados.
- **Georgia en Linux**: si no está, cae a `Times New Roman`; el diseño no depende de la métrica exacta.
- **Idioma**: todo en español (Art. XII); cifras con separador de miles local.
- **¿El propietario quiere una vista de pestaña completa?** Fuera de alcance; se decide si el popup se
  queda corto.

## 10. Registro

- 2026-12-08 — creada por `architect` como propuesta de rediseño del popup, con mockup en
  `docs/design/popup-v2.html`. Sin cambios en `src/`.
- 2026-12-08 — **logos reales por decisión del propietario**: se sustituyen los monogramas de iniciales
  por los SVG de Simple Icons (CC0), empaquetados en el mockup (`docs/design/logos/`) y previstos para
  `src/icons/platforms/`. Se pintan con máscara CSS sobre el hue de la red y una placa teñida al 10 %.
  Nada se carga desde internet (Art. IV); sin conexión el logo sigue apareciendo. Verificado en el
  mockup a 420×600: sin desbordes, errores fijos abajo, logos a 13 px.
- 2026-12-08 — **spec aprobada por el propietario** (“así está bien”): se mantiene el logo monocromo
  teñido con el hue de la red (no color de marca) y el panel tal como está en el mockup. Pasa a
  `implementer` para T1–T8; sin cambios de alcance.
- 2026-12-08 — **T1–T7 implementadas** (`implementer`). `popup.html`/`popup.css`/`popup.js` nuevos
  (armazón 420×600, cinta, pestañas ARIA, filas de plataforma con logos y micro-barras, errores con
  “ver todos”, destinos con contadores, ajustes con confirmación en línea). Logos copiados de
  `docs/design/logos/` a `src/icons/platforms/` (SVG, CC0). `stats.js`: `incrementByPlatform` acepta
  `sent_ok`/`failed` y `addError` guarda `platform` (nullable); `post-dispatcher.js` alimenta ambos.
  Tests nuevos: `popup-panel` (22) y `stats-panel-fields` (6); suite completa en verde, lint 0 errores.
- 2026-12-08 — **detalle de implementación (sin cambio de alcance)**: cada fila de destino lleva un
  interruptor pequeño para activar/desactivar el sink, porque el estado “desactivado” de §4.4 debe ser
  alcanzable desde la UI (el mockup solo mostraba botones). El interruptor de la cabecera sigue siendo
  el único control **global**. Los campos de credenciales quedan siempre visibles bajo su destino.
- 2026-12-08 — **correcciones tras `/review`** (`implementer`): (a) «Guardar API» conserva la clave
  existente si el campo se deja vacío (antes la borraba) y solo activa/desactiva el sink con una clave
  nueva; (b) «Ver todos» de errores ya no se colapsa con el refresco de 2 s (la firma del contenido
  decide cuándo reiniciar); (c) **las plataformas activas también llevan interruptor** y se pueden
  desactivar (el mockup adolecía de lo mismo; corrige RF-1); (d) la etapa de un fallo de entrega pasa a
  `send` con el sink en el detalle, y se añade la etiqueta `parse`; (e) las filas inactivas atenúan solo
  borde/placa, no el texto (contraste ≥ 4.5:1); (f) el refresco de cifras actualiza en sitio y no
  recrea los interruptores (no se pierde el foco). Tests: `popup-panel` (27) y `stats-panel-fields` (6).
- 2026-12-09 — **contrapartidas de RF-5 tras el review** (`implementer`): (g) botón explícito
  «Borrar clave» en el destino API (con confirmación en línea): vacía `apiKey` y deja el sink apagado,
  conservando URL y destinos; sin él, conservar la clave al guardar en vacío dejaba al usuario sin forma
  de revocarla desde la UI; (h) «Probar conexión» usa la clave guardada cuando el campo está vacío (la
  clave nunca se repinta en el formulario); (i) `#btn-all-errors` declara `aria-expanded`/`aria-controls`
  estáticos; (j) test de coherencia que ata `PLATFORM_ORDER` a los adaptadores reales, los SVG
  empaquetados y los tokens `--h-*` (evita olvidos al añadir una red, SPEC-020); (k) el armado de
  «Borrar clave» se desarma si el usuario escribe en URL, clave o destinos (`confirmAction` acepta
  `disarmOn`), para que un segundo clic tras teclear no borre la clave guardada. Tests: `popup-panel` (31).
- 2026-12-08 — **retirada consciente**: el nuevo panel no muestra las listas de operaciones/superficies
  GraphQL ni los enlaces fallidos del Resumen antiguo (SPEC-006 §2). El diseño aprobado (§4.2) no las
  incluye y CA-1 no las exige; los contadores y los errores recientes sí se conservan. `GET_DIAG`
  permanece en el background para usos futuros. Si el propietario las quiere de vuelta, se abrirá una
  spec de diagnóstico.
- 2026-12-11 — **ampliación de UI**: SPEC-032 añade una cuarta pestaña «Navegación» (ADR-010 y SPEC-031).
  El CA-1 de esta spec («tres pestañas») queda superado por SPEC-032 §4.1; el test `popup-panel` pasa a
  esperar cuatro. El resto del panel no cambia.
