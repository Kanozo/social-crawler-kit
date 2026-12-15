# SPEC-033 — Navegación Mastodon (piloto)

- **Estado:** borrador (bloqueada por ADR-010, SPEC-031 y SPEC-032)
- **Depende de:** SPEC-021 (adaptador de captura Mastodon), SPEC-031 (motor y gestor), SPEC-032 (UI), ADR-010
- **ADR relacionados:** ADR-001 (scripts clásicos), ADR-004 (captura pasiva), ADR-005 (pruebas), ADR-009 (no aplica: host estático), ADR-010 (navegación)
- **Agentes:** architect · platform-recon · parser-dev · implementer · qa-tester · reviewer
- **Ficha:** `docs/platforms/mastodon.md` (captura verificada parcialmente; **DOM sin verificar**)

> **Art. VIII — regla de esta spec:** hoy el adaptador de Mastodon es **solo de red** (`dom: null`) y **no
> existe ninguna evidencia del DOM** de búsqueda, perfil ni home. Todos los selectores de §4.4 son
> **hipótesis**. La primera tarea es `/recon` + fixtures HTML saneadas; hasta que existan, no se implementa
> ni se marca ningún CA de selectores.

> **Art. I/ADR-010:** la navegación usa **solo controles del sitio**. No se fabrican URLs de búsqueda o
> perfil, no se manipula el historial, no se recarga, no se simulan teclas (salvo `Enter` en el buscador),
> no se toca `<video>` y no se evade ningún muro.

## 1. Contexto y problema

Mastodon es la primera red del nivel 2 y la única con captura implementada (SPEC-021). Su adaptador lee la
API REST que la UI web ya solicita: home, etiqueta, detalle, contexto, perfil, tendencias y búsqueda. Pero
la captura depende de que el usuario navegue: hoy no hay forma de pedir «busca esto», «abre este perfil» o
«recorre la home» desde la extensión.

El piloto del ADR-010 es exactamente eso: **búsqueda, perfil público y home** en `mastodon.social`, con la
navegación acotada de SPEC-031. La dificultad no está en la API (ya resuelta), sino en el **DOM de la UI
web**, del que no hay ninguna captura. Escribir selectores a ciegas violaría Art. VIII.

## 2. Objetivos

- Reconocer el DOM real de Mastodon (búsqueda, resultados, perfil, home) y dejar **fixtures HTML saneadas**.
- Implementar el adaptador de navegación de Mastodon con el contrato de SPEC-031 §4.5:
  `match`, `getScrollContainer`, `getItemSelector`, `search`, `openProfile`, `isBlocked`.
- Que la navegación alimente la captura existente: al buscar o abrir un perfil, la UI pide
  `accounts/:id/statuses` o `statuses/:id` y el interceptor los captura sin cambios.
- Añadir `https://mastodon.social/*` a `content_scripts.matches` con los scripts de navegación.
- No tocar el adaptador de captura, `post@2`, los sinks ni el payload legacy.
- Cerrar, si el recon lo permite, el hueco de **búsqueda** de SPEC-021 (hoy sin fixture de cuerpo).

## 3. Fuera de alcance

- Otras redes (X, Bluesky, Threads, Pinterest, Reddit, YouTube, TikTok): ver §9 para las hipótesis heredadas.
- Feeds de vídeo vertical (Reels, Shorts, TikTok): spec y ADR propios.
- Instancias distintas de `mastodon.social` (ADR-009 no aplica en fase 1).
- Login, 2FA, captchas, mensajería directa, notificaciones, publicación, respuestas, boosts o seguimiento.
- Navegar por URL directa a un perfil o a una búsqueda; solo se llega por el buscador del sitio.
- Extracción DOM de posts (la captura sigue siendo de red; `dom: null` no cambia).
- Cambios en `post@2`, sinks o config de entrega.
- E2E real en Firefox: la hace el propietario (CA-11, pendiente).

## 4. Diseño

### 4.1 Superficies del piloto

| Tarea | Punto de partida | Acciones permitidas | Captura que provoca |
|---|---|---|---|
| `home` | Raíz `https://mastodon.social/` (pestaña nueva) o pestaña activa ya en el sitio | Scroll del contenedor de la timeline | `GET /api/v1/timelines/home` |
| `search` | Buscador del sitio | Escribir término, `Enter` o botón, elegir resultados, scroll | `GET /api/v2/search` y, al abrir un estado, `statuses/:id` |
| `profile` | Buscador del sitio | Escribir cuenta/término, `Enter`, elegir resultado de cuenta, scroll del perfil | `GET /api/v1/accounts/:id/statuses` |

- **URL de entrada**: la raíz `https://mastodon.social/`, declarada en `NAVIGATION_PLATFORMS`
  (`task-model.js`) y usada solo cuando hay que abrir pestaña. No es una URL de búsqueda ni de perfil. Si la
  pestaña activa ya está en el sitio, se reutiliza.
- **Perfil**: se llega **por el buscador**, nunca por `https://mastodon.social/@cuenta`. Es la decisión del
  propietario y evita fabricar URLs.
- **Home**: si la raíz muestra una landing por no haber sesión, la tarea se estanca y termina; no se intenta
  login (Art. X: el login lo hace una persona).

### 4.2 Recon y fixtures (primera tarea, obligatoria)

1. `/recon` en `mastodon.social` con la sesión del propietario (MCP de Chromium; el login lo hace una
   persona). Ritmo humano y una sola sesión corta (Art. X).
2. Registrar en `docs/platforms/mastodon.md` (sección nueva «DOM de navegación»):
   - hosts y rutas de búsqueda, resultados, perfil y home;
   - contenedor de scroll real (¿`window`, `.columns-area`, `.column`, un `div` con overflow?);
   - selector de ítem (estado/tarjeta) estable (`article.status`, `.status__wrapper`, `data-*`…);
   - buscador: input, botón, comportamiento de `Enter`, pestañas de resultados (cuentas/estados/etiquetas);
   - resultado de cuenta y resultado de estado;
   - marcadores de captcha/checkpoint/actividad inusual/rate limit, si existen;
   - comportamiento al llegar al final (texto «fin», spinner, «cargar más»).
3. Capturar **HTML saneado** (no cuerpos de API) en `tests/fixtures/mastodon/dom/`:
   `search-empty.html`, `search-results.html`, `profile.html`, `home.html` y, si aparece,
   `blocked.html`. Cada uno con `.meta.json` (`platform`, `name`, `captured_at`, `source:"dom"`, `url`,
   `covers`, `sanitized:true`) y saneado con `scripts/sanitize-fixture.mjs`.
4. Si se observa el **cuerpo** de `/api/v2/search`, capturarlo también como fixture de red: cierra el hueco
   de SPEC-021 §9 y permite probar `parse`/`extract` de búsqueda con evidencia real.

**Sin estos pasos no se escribe el adaptador.** Los selectores de §4.4 solo pasan de ❓ a ✅ con fixture y
test.

### 4.3 Archivos

| Archivo | Contexto | Responsabilidad |
|---|---|---|
| `src/lib/platforms/mastodon/navigation.js` | content script | Registra el adaptador en `SC.navigation.adapters`. Sin `fetch`, sin `browser.*`, sin imports. |
| `src/lib/navigation/engine.js` | content script | Motor de SPEC-031 (no se modifica aquí salvo bug). |
| `src/lib/navigation/navigation-content.js` | content script | Puente de mensajes de SPEC-031. |
| `src/lib/core/namespace.js` | content script | Ya añadido por SPEC-031. |
| `src/manifest.json` | — | Nueva entrada en `content_scripts` para Mastodon (§4.7). Sin permisos nuevos. |
| `src/lib/platforms/mastodon/index.js` | background | **No se toca** (`dom: null`; captura de red intacta). |
| `docs/platforms/mastodon.md` | — | Sección «DOM de navegación» con evidencia del recon. |

Separar `navigation.js` del adaptador de captura mantiene el adaptador de red puro y evita cargar código DOM
en el background (Art. VI). `navigation.js` solo se carga en el content script de Mastodon.

### 4.4 Contrato y selectores (hipótesis hasta recon)

```js
SC.navigation.adapters.register({
  id: "mastodon",
  match(url) { /* host === "mastodon.social" */ },
  getScrollContainer(doc) { /* ❓ ver tabla */ },
  getItemSelector() { /* ❓ ver tabla */ },
  search(query) { /* plan declarativo §4.5 */ },
  openProfile(query) { /* plan declarativo §4.5 */ },
  isBlocked(doc) { /* marcadores §4.6 */ }
});
```

La `entryUrl` (`https://mastodon.social/`) vive en `NAVIGATION_PLATFORMS` de `task-model.js`, no en este
adaptador: el gestor la necesita antes de que exista el content script.

| Elemento | Hipótesis inicial (❓) | Cómo se confirma |
|---|---|---|
| Host | `mastodon.social` (ya en `permissions`) | manifest + test |
| Buscador | `input[type="search"]` / `input.search__input` | fixture `search-*.html` |
| Envío | `Enter` en el buscador o botón de buscar | fixture + jsdom |
| Pestañas de resultados | `Cuentas` / `Estados` / `Etiquetas` | fixture `search-results.html` |
| Resultado de cuenta | enlace `a[href^="/@"]` dentro de resultados | fixture |
| Resultado de estado | `article.status` / `.status__wrapper` | fixture |
| Contenedor de scroll | `window` / `.columns-area` / `.column` / `div[class*="scroll"]` | fixture + recon |
| Ítem de timeline | `article.status` / `.status__wrapper` / `[data-id]` | fixture `home.html` |
| Fin de timeline | texto «fin», spinner ausente, botón «cargar más» | recon |
| Muro | marcadores de captcha/checkpoint/rate limit | fixture `blocked.html` (si existe) |

Ninguna fila se da por buena sin fixture. Si el recon no encuentra un selector estable, el adaptador **no
se implementa** y se anota el bloqueo en §9; no se inventa un fallback silencioso.

### 4.5 Planes declarativos

Solo las acciones de SPEC-031 §4.5 (`focus`, `type`, `press Enter`, `click`, `waitFor`, `wait`). **No hay
`navigate` ni URL.**

**`search(query)`** (hipótesis, ajustar al recon):

```js
{ steps: [
  { action: "focus",   selector: SEARCH_INPUT },
  { action: "type",    selector: SEARCH_INPUT, text: query },
  { action: "press",   selector: SEARCH_INPUT, key: "Enter" }   // último paso: navega el sitio
] }
```

**`openProfile(query)`** (hipótesis):

```js
{ steps: [
  { action: "focus",   selector: SEARCH_INPUT },
  { action: "type",    selector: SEARCH_INPUT, text: query },
  { action: "press",   selector: SEARCH_INPUT, key: "Enter" },   // ← último paso si no hay clic
  // o, si el recon muestra resultados sin recarga:
  { action: "waitFor", selector: ACCOUNT_RESULT },
  { action: "click",   selector: ACCOUNT_RESULT }                // ← último paso
] }
```

- El **último paso** es el que provoca la navegación; el motor marca `phase:"scroll"` antes de ejecutarlo
  (SPEC-031 §4.4/§4.6). Así, si Mastodon recarga, la tarea continúa en scroll.
- Si el buscador no está visible en la página actual, el plan puede empezar con un `click` en el control de
  búsqueda del sitio (nunca navegando por URL). El recon decide si hace falta.
- `home` no tiene plan: el motor empieza en scroll sobre la home.
- Si no hay resultado de cuenta, el motor emite `stalled` con `reason:"empty"` y pasa al siguiente término;
  **no** fabrica `/@cuenta`.

### 4.6 Scroll, ítems y bloqueo

- **Scroll**: se usa el contenedor que devuelve `getScrollContainer`. Mastodon puede tener columnas con
  scroll propio; si el contenedor real es `window`, el motor usa `scrollTo` sobre la ventana. El avance es
  el 90 % de la altura visible (mín. 300 px). Nada de `scrollBy` de rescate.
- **Ítems**: `getItemSelector()` debe casar con estados/tarjetas de la timeline, no con comentarios ni
  elementos de navegación. El motor solo **cuenta** nodos nuevos (`item_visible`); no lee su contenido.
- **Estancamiento**: si en 8 s no aparecen ítems nuevos tres veces seguidas, el término termina
  (`end_of_feed`). Algunos finales de Mastodon muestran un texto; si el recon lo confirma, puede usarse como
  señal adicional, nunca como sustituto de la ausencia de ítems.
- **Bloqueo** (`isBlocked`): solo códigos verificados en `blocked.html` o en el recon:
  `captcha`, `checkpoint`, `unusual_activity`, `rate_limit`. Un «Something went wrong» genérico **no** es
  bloqueo: es `stalled`/`error` sin reintento. Ante `blocked`, el motor para y el gestor marca `blocked` sin
  reintento.
- **Rate limit**: si el recon muestra un aviso de límite de la instancia, se trata como `rate_limit`
  (bloqueo, sin reintento). La extensión no cambia de instancia ni espera para reintentar.

### 4.7 Manifest

Entrada nueva en `content_scripts` (Art. IV):

```json
{
  "matches": ["https://mastodon.social/*"],
  "js": [
    "lib/core/namespace.js",
    "lib/navigation/engine.js",
    "lib/platforms/mastodon/navigation.js",
    "lib/navigation/navigation-content.js"
  ],
  "run_at": "document_idle"
}
```

- `permissions` **no cambia**: `https://mastodon.social/*` ya está declarado por SPEC-021. No se añade
  `tabs`, `webNavigation`, `scripting` ni `<all_urls>`.
- `background.scripts` recibe `task-model.js` y `navigation-manager.js` por SPEC-031.
- El adaptador de captura (`index.js`) sigue solo en `background.scripts`; no se carga en el content script.
- `content-script.js` (escáner DOM) **no** se añade para Mastodon: su `dom` es `null` y la captura es de red.

### 4.8 Integración con la captura

- Al escribir y enviar una búsqueda, la propia UI llama a `/api/v2/search`; el interceptor de SPEC-021 lo
  captura con el adaptador de red existente. Si el cuerpo real confirma la forma, se añade fixture y se
  refuerzan los tests de `parse`/`extract`.
- Al abrir un perfil desde un resultado, la UI pide `/api/v1/accounts/:id/statuses`; ya está cubierto por
  `account-statuses.json`.
- Al abrir un estado, `/api/v1/statuses/:id` y `/context`; ya cubiertos.
- El dedup por `mastodon:<uri>` evita duplicados al reanudar o repetir un término. `itemsSeen` es solo
  progreso, no identidad.
- La navegación **no** añade peticiones propias: todo lo pide la UI del sitio (ADR-004 sigue vigente).

## 5. Requisitos

- **RF-1** `/recon` y fixtures HTML saneadas de búsqueda, resultados, perfil y home antes de implementar.
- **RF-2** `match(url)` solo acepta `mastodon.social`; ningún otro host.
- **RF-3** Los planes usan solo `focus/type/press Enter/click/waitFor/wait`; jamás `navigate`, URLs,
  `history` o `reload`.
- **RF-4** `getScrollContainer`/`getItemSelector` se resuelven contra el DOM real; si faltan, error de
  navegación (no excepción).
- **RF-5** `isBlocked` solo con marcadores verificados; `blocked` detiene sin reintento.
- **RF-6** El perfil se abre desde el buscador; sin resultado no se fabrica URL.
- **RF-7** Manifest: entrada de `content_scripts` para Mastodon con los cuatro scripts, sin permisos nuevos.
- **RF-8** El adaptador de captura, `post@2`, sinks y payload legacy no cambian.
- **RNF-1** Sin dependencias de runtime; scripts clásicos `SC` (ADR-001).
- **RNF-2** El adaptador de navegación no hace red ni conoce credenciales (Art. II/IV).
- **RNF-3** Cualquier error se traga y se convierte en evento (Art. V).

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 `docs/platforms/mastodon.md` tiene la sección «DOM de navegación» con selectores y
      comportamiento observados; las fixtures `search-empty/search-results/profile/home` (y `blocked` si
      existe) están saneadas con `.meta.json`. → *`sanitize-fixture.mjs --check` + revisión*
- [ ] CA-2 `match()` acepta `https://mastodon.social/...` y rechaza otros hosts/instancias. → *test puro*
- [ ] CA-3 Los planes de `search`/`openProfile` solo contienen acciones permitidas y su último paso es el
      que navega; no hay `navigate`, URL, `history` ni `reload` en el módulo. → *test estructural + escaneo
      de fuentes*
- [ ] CA-4 Sobre `search-results.html`, el plan de búsqueda enfoca el input, escribe el término y envía
      `Enter`; el de perfil selecciona un resultado de cuenta. → *jsdom con fixtures*
- [ ] CA-5 `getScrollContainer`/`getItemSelector` resuelven sobre `home.html` y `profile.html`; con un DOM
      sin contenedor, el motor emite `no_container` y no lanza. → *jsdom*
- [ ] CA-6 `isBlocked` detecta el marcador de `blocked.html` y el motor no ejecuta ningún paso posterior;
      un texto de error genérico no se clasifica como bloqueo. → *jsdom*
- [ ] CA-7 `openProfile` sin resultado emite `stalled`/`empty` y no construye `/@cuenta`. → *jsdom*
- [ ] CA-8 `manifest.json` declara `https://mastodon.social/*` en `content_scripts` con los cuatro scripts,
      mantiene `background.scripts` con el gestor y no añade permisos ni `<all_urls>`. → *test de manifest*
- [ ] CA-9 Integración jsdom con temporizadores falsos: tarea `search` con un término → plan → 3 scrolls →
      `item_visible`/`progress` → `done` por límite; sin red y sin salir del DOM simulado. → *test de
      integración*
- [ ] CA-10 Los tests de captura de Mastodon (SPEC-021) siguen en verde; `npm test` y lint sin errores
      nuevos. → *CI local*
- [ ] CA-11 E2E en Firefox: una tarea corta de búsqueda en `mastodon.social` con sesión del propietario,
      captura en el sink local y parada manual. → *prueba manual anotada en `memory.md`* (pendiente; la hace
      el propietario)

## 7. Plan de tareas (pequeñas, ordenadas, cada una deja los tests en verde)

1. [ ] **Recon + fixtures**: capturar DOM de búsqueda, resultados, perfil, home (y bloqueo si existe);
       sanear; actualizar la ficha; intentar el cuerpo de `/api/v2/search` (CA-1).
2. [ ] **Esqueleto del adaptador**: `navigation.js` con `id`, `match` y registro; entrada `mastodon` en
       `NAVIGATION_PLATFORMS`; tests de host (CA-2).
3. [ ] **Selectores**: `getScrollContainer`, `getItemSelector` contra fixtures; error claro si no existen
       (CA-5).
4. [ ] **Planes**: `search` y `openProfile` con pasos permitidos y último paso navegador; tests jsdom
       (CA-3/CA-4/CA-7).
5. [ ] **Bloqueo**: `isBlocked` con marcadores verificados y códigos; test con `blocked.html` (CA-6).
6. [ ] **Manifest**: entrada de `content_scripts` y test de carga/permisos (CA-8).
7. [ ] **Integración**: motor + adaptador sobre fixtures, temporizadores falsos, `item_visible`/`done`
       (CA-9).
8. [ ] **Cierre**: `npm test`, lint, `/review`, `memory.md`, E2E del propietario (CA-10/CA-11).

## 8. Estrategia de pruebas

- **Fixtures HTML saneadas** en `tests/fixtures/mastodon/dom/`; jsdom las carga y el adaptador se ejecuta
  contra ellas.
- **Planes**: se comprueba la secuencia exacta de acciones y que el último paso navega; se prohíbe
  `navigate`/URL/`history`.
- **Motor**: un test de integración con el motor de SPEC-031 y temporizadores falsos; sin red.
- **Bloqueo**: fixture sintética mínima si el recon no encuentra un muro real; marcada como sintética en
  `.meta.json`.
- **Manifest**: carga en `vm` con el orden real; comprobación de permisos y `matches`.
- **Captura**: los tests de SPEC-021 no se tocan; si se añade fixture de búsqueda, se amplían.
- **E2E (Firefox)**: una búsqueda corta, una pausa y un stop; login manual. No se prueba TikTok/Reels/Shorts
  en esta entrega.

## 9. Riesgos, hipótesis y preguntas abiertas

### 9.1 Riesgos del piloto

- **DOM no verificado**: es el riesgo principal. Sin fixtures, cualquier selector es una hipótesis; el
  adaptador no se implementa hasta CA-1.
- **Mastodon multi-columna**: el contenedor de scroll puede ser `window` o una columna; el recon debe
  decidirlo. Un contenedor equivocado produce `no_container` y la tarea falla con error visible.
- **Búsqueda con recarga vs SPA**: si `Enter` recarga, la continuidad de SPEC-031 (`phase:"scroll"`, tope de
  5 cargas) debe verificarse; si es SPA, el flujo es más simple.
- **Resultados de búsqueda sin pestaña de cuentas**: si el buscador solo muestra estados, `openProfile`
  puede no tener resultado de cuenta; se emite `empty` y no se inventa una URL.
- **Rate limit de la instancia**: se trata como bloqueo; la extensión no cambia de instancia ni reintenta.
- **Sesión caducada**: la raíz muestra login; la tarea se estanca y termina. No se automatiza el login.
- **Cambios de la UI**: los selectores se encapsulan en constantes al inicio de `navigation.js`; se
  actualizan con un fixture nuevo (SPEC-020).
- **Privacidad**: los términos de búsqueda son datos del usuario; se guardan en `storage.local` y se borran
  con la tarea. No se envían a ningún sink.

### 9.2 Hipótesis heredadas de los borradores antiguos (NO adoptadas)

Los borradores informales SPEC-031/032/033 proponían selectores y lógicas para otras redes y para vídeo.
**Nada de esto es evidencia ni está en el alcance del piloto.** Se conserva aquí como punto de partida para
futuras specs, siempre marcado ❓ y sujeto a `/recon` (Art. VIII).

| Red | Hipótesis heredada (❓) | Estado / decisión |
|---|---|---|
| Facebook | Feed `div[role="feed"]`, ítems `div[role="article"]`; Reels `div[data-pagelet^="Reel"]` | ❓ no verificado; Reels **fuera de alcance** (vídeo) |
| Instagram | Contenedor `main` / `div._aano`; ítems `article` / `a[href*="/p/"]`; Reels por `<video>` | ❓ clases ofuscadas; Reels **fuera de alcance** |
| X | `[data-testid="primaryColumn"]`, `article[data-testid="tweet"]` | ❓ no verificado para navegación; el escáner de captura de X es otra cosa |
| Bluesky | `main`, `[data-testid^="feedItem-by-"]` | ❓ no verificado para navegación |
| Threads | `main`, `article` | ❓ no verificado |
| Pinterest | `div[data-test-id="masonry-container"]`, `div[data-test-id="pin"]` | ❓ no verificado |
| Reddit | `shreddit-app` / `#siteTable`, `shreddit-post` | ❓ no verificado; DOM virtualizado |
| YouTube | `#contents`, `ytd-rich-item-renderer`; Shorts `ytd-reel-video-renderer` | ❓ no verificado; Shorts **fuera de alcance** |
| TikTok | `div[data-e2e="recommend-list-item-container"]`, `div[data-e2e="recommend-list-item"]` | ❓ no verificado; feed vertical **fuera de alcance** |

**Estrategias del borrador antiguo que quedan PROHIBIDAS** (no son hipótesis: son decisiones del ADR-010):

- `getSearchUrl(query)` y cualquier URL de búsqueda fabricada (`/search?q=`, `/explore/tags/`,
  `/search/?q=`): **prohibido**. Se sustituye por `search(query)` con pasos sobre el buscador del sitio.
- Recarga con `window.location.reload()` tras «Something went wrong» («estrategia Schuifmaat»):
  **prohibido**; un error se trata como `stalled`/`error` sin reintento.
- `scrollBy` de rescate para «despertar» el lazy-load (Pinterest): **prohibido**; el estancamiento termina
  el término.
- Avanzar Reels/Shorts/TikTok con `ended` del `<video>` o simulando `ArrowDown`/swipe: **prohibido** y
  **fuera de alcance** (vídeo).
- `match()` dinámico de instancias Mastodon por meta-etiquetas o APIs: **fuera de alcance**; host estático
  `mastodon.social` (ADR-009 no aplica).
- Escuchar WebSocket de Mastodon para inyectar estados: **prohibido** por Art. I (no se abre ni se
  intercepta streaming) y no hace falta para el piloto.
- «Inyectar suavemente» estados o manipular el DOM de la red: **fuera de alcance**; solo se desplaza y se
  usan controles.

### 9.3 Preguntas abiertas

- ¿La búsqueda de Mastodon recarga o es SPA? Lo decide el recon y afecta solo a la continuidad, no al
  contrato.
- ¿Hay un botón explícito de buscar o solo `Enter`? El plan se ajusta al recon; `Enter` está permitido.
- ¿El perfil tiene scroll propio o comparte el de la columna? Lo decide el recon.
- ¿Se captura el cuerpo de `/api/v2/search` en el mismo recon? Si sí, se cierra el hueco de SPEC-021 §9.
- ¿El propietario quiere añadir «etiqueta» como tipo de tarea además de búsqueda/perfil/home? Fuera de esta
  entrega; se puede añadir después sin cambiar el motor (solo un plan nuevo).

## 10. Registro

- 2026-12-11 — creada por `architect` a partir del borrador informal SPEC-033 (sin extensión). Se reduce el
  alcance a **piloto Mastodon** (búsqueda, perfil, home), se sustituyen URLs y recargas por planes sobre
  controles del sitio, y se marcan como hipótesis todos los selectores y las redes futuras. Sin código, sin
  commits.
