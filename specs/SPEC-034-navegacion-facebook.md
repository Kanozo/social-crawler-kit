# SPEC-034 — Navegación Facebook (piloto)

- **Estado:** aprobada (ADR-010 aceptado 2026-12-18; se implementa tras SPEC-031/032)
- **Depende de:** SPEC-003 (adaptador de captura FB), SPEC-031 (motor y gestor), SPEC-032 (UI), ADR-010
- **ADR relacionados:** ADR-001 (scripts clásicos), ADR-002 (legacy congelado), ADR-004 (captura pasiva), ADR-005 (pruebas), ADR-010 (navegación, §1b)
- **Agentes:** architect · platform-recon · implementer · qa-tester · reviewer
- **Ficha:** `docs/platforms/facebook.md` (captura legacy v2.16 verificada; **DOM de navegación sin verificar**)

> **Art. VIII — regla de esta spec:** los selectores de navegación de Facebook (feed, menú «Grupos»,
> buscador de grupos, página pública) son **hipótesis** hasta el `/recon` con fixtures HTML saneadas.
> La captura DOM que ya existe (stories/Reels, SPEC-003) **no** cubre las superficies de navegación.

> **Art. I/ADR-010 §1b:** Facebook navega solo por el **home de la cuenta**, **sus grupos** (controles
> del sitio) y **destinos públicos configurados** (URLs literales del usuario, única excepción a la
> prohibición de URLs). No hay búsqueda por palabras clave en esta fase. Sin `fetch`, sin fabricar URLs,
> sin `history`, sin recargas, sin teclas simuladas (salvo `Enter`), sin tocar `<video>`.

## 1. Contexto y problema

Facebook es la red originaria del proyecto (Meta Crawler v2.16): su captura es la más madura —
interceptor de GraphQL + escáner DOM (`collectStories`, `collectEntityIndex`) — pero la navegación
todavía no existe: nada recorre el home, entra a los grupos del usuario o abre las páginas públicas
que le interesan.

El ADR-010 §1b (enmienda del propietario, 2026-12-18) da a Facebook un ámbito propio: **home de la
cuenta, grupos de la cuenta y destinos públicos configurados**. El propietario decidió además
(2026-12-18) que Facebook sea el **piloto** de navegación, antes que Mastodon (SPEC-033).

La dificultad es el **DOM**: Facebook renderiza con clases ofuscadas que cambian a menudo; la
evidencia existente es de stories/Reels, no del feed, del menú «Grupos» ni de las páginas públicas.
Escribir selectores a ciegas violaría Art. VIII.

## 2. Objetivos

- Reconocer el DOM real de las tres superficies (home, grupos, destino público) y dejar **fixtures
  HTML saneadas** en `tests/fixtures/facebook/dom/`.
- Implementar el adaptador de navegación de Facebook con el contrato de SPEC-031 §4.5, **solo** con:
  `match`, `getScrollContainer`, `getItemSelector`, `openGroup`, `isBlocked`. Sin `search` ni
  `openProfile` en fase 1 (política del propietario).
- Que la navegación alimente la **captura existente**: el scroll provoca que el sitio pida más
  contenido y el interceptor/DOM scanner lo capturan sin cambios.
- Añadir la entrada de `content_scripts` para `https://*.facebook.com/*` con los scripts de
  navegación (§4.7), sin permisos nuevos.
- Documentar en la ficha qué operaciones GraphQL provoca cada superficie y si el adaptador actual
  las captura (§4.8: posible hueco de captura en grupos).

## 3. Fuera de alcance

- **Búsqueda por palabras clave en Facebook** (fase 1): el §1b del propietario no la incluye para
  Facebook. Si más adelante se quiere, exige enmienda de esta spec + `/recon` propio del buscador.
- Feeds de vídeo vertical (Reels): ADR-010 §4, spec y ADR propios. El scroll del feed normal puede
  atravesar vídeos; nunca se tocan (`<video>` intocable).
- Login, 2FA, captchas, checkpoint, mensajería, notificaciones, publicar, comentar, compartir, seguir.
- Navegar a perfiles/páginas por el buscador del sitio: para Facebook los destinos públicos son
  **configurados** (excepción de URL), no buscados.
- Otras redes (Mastodon: SPEC-033; el resto: §9.2 de SPEC-033).
- Extender el adaptador de **captura** (`post-extractor.js`, `index.js`), `post@2`, el payload legacy
  o los sinks (§4.8: el hueco de captura de grupos se documenta aquí y se resuelve en su propia spec).
- Cambios en el motor/gestor de SPEC-031 (salvo bug).

## 4. Diseño

### 4.1 Superficies del piloto

| Tarea | Punto de partida | Acciones permitidas | Captura que provoca |
|---|---|---|---|
| `home` | Raíz `https://www.facebook.com/` (pestaña nueva) o pestaña activa ya en el sitio | Scroll del contenedor del feed | Paginación GraphQL del feed + `dom.scan` existente |
| `group` | Menú «Grupos» **del sitio** | Clic en el menú, buscar el grupo por nombre en el buscador de grupos del sitio, elegir resultado, scroll del feed del grupo | Las operaciones GraphQL que la UI del grupo pida (§4.8) |
| `destination` | URL del destino configurado (la abre el **gestor**, excepción ADR-010 §1b) | Solo scroll (sin plan) | Las operaciones que la propia página pida al cargar y paginar |

- **URL de entrada**: `https://www.facebook.com/`, declarada en `NAVIGATION_PLATFORMS`
  (SPEC-031 §4.3). Para `destination`, el gestor abre la URL configurada por el usuario, validada al
  guardarla (https, host bajo `facebook.com`, sin userinfo; SPEC-031 §4.8).
- **Grupo**: se llega **solo** con controles del sitio (menú «Grupos» + buscador de grupos). Nunca se
  fabrica `/groups/<id>` ni se pega una URL de grupo en la barra; los grupos públicos que el usuario
  quiera fijos van en `destinations`.
- **Sin sesión**: la raíz muestra el muro de login; la tarea se estanca y termina (`end_of_feed`);
  no se automatiza el login (Art. X).

### 4.2 Recon y fixtures (primera tarea, obligatoria)

1. `/recon` en `facebook.com` con la sesión del propietario (MCP de Chromium; login manual). Ritmo
   humano, una sesión corta, **sin tocar Reels** (Art. X / ADR-010 §4).
2. Registrar en `docs/platforms/facebook.md` (sección nueva «DOM de navegación»):
   - feed del home: contenedor de scroll real e ítem estable;
   - menú «Grupos»: control en la barra lateral/nav, página o panel que abre;
   - buscador de grupos dentro de esa superficie y el resultado de grupo;
   - feed de un grupo: contenedor e ítem;
   - una página pública configurada (perfil/página/grupo público): estructura de scroll (puede
     diferir del home);
   - marcadores de checkpoint/captcha/«actividad inusual» si aparecen;
   - comportamiento al llegar al final (spinner, «no hay más publicaciones», …);
   - qué operaciones GraphQL provoca cada superficie (nombres `fb_api_req_friendly_name`) y cuáles
     captura hoy el adaptador.
3. Capturar **HTML saneado** en `tests/fixtures/facebook/dom/`: `home.html`, `groups.html`,
   `group-feed.html`, `destination-page.html` y, si aparece, `blocked.html`; si no aparece,
   fixture sintética mínima marcada `synthetic:true` en `.meta.json`. Cada uno con
   `platform:"facebook"`, `source:"dom"`, `sanitized:true`, saneado con `scripts/sanitize-fixture.mjs`
   (que debe soportar HTML: recorta scripts, estilos y datos personales del DOM, no solo JSON).
4. El DOM de Facebook es enorme: las fixtures se **reducen** al subárbol relevante de cada superficie
   (feed/panel buscador), no la página entera.

**Sin estos pasos no se implementa el adaptador** (Art. VIII). Los selectores de §4.4 solo pasan de
❓ a ✅ con fixture y test.

### 4.3 Archivos

| Archivo | Contexto | Responsabilidad |
|---|---|---|
| `src/lib/platforms/facebook/navigation.js` | content script | Registra el adaptador en `SC.navigation.adapters`. Sin `fetch`, sin `browser.*`, sin imports. |
| `src/lib/navigation/engine.js` | content script | Motor de SPEC-031 (no se modifica salvo bug). |
| `src/lib/navigation/navigation-content.js` | content script | Puente de mensajes de SPEC-031. |
| `src/lib/core/namespace.js` | content script | Ya añadido por SPEC-031. |
| `src/manifest.json` | — | Nueva entrada en `content_scripts` para Facebook (§4.7). Sin permisos nuevos. |
| `src/lib/platforms/facebook/index.js` · `post-extractor.js` | background | **No se tocan** (captura legacy intacta, Art. XI). |
| `docs/platforms/facebook.md` | — | Sección «DOM de navegación» con evidencia del recon. |

`navigation.js` se separa del adaptador de captura para no cargar código DOM en el background
(Art. VI) ni mezclar la navegación con el monolito `post-extractor.js` (Art. XI).

### 4.4 Contrato y selectores (hipótesis hasta recon)

```js
SC.navigation.adapters.register({
  id: "facebook",
  match(url) { /* host facebook.com o *.facebook.com */ },
  getScrollContainer(doc) { /* ❓ ver tabla */ },
  getItemSelector() { /* ❓ ver tabla */ },
  openGroup(query) { /* plan declarativo §4.5 */ },
  isBlocked(doc) { /* marcadores §4.6 */ }
});
```

Sin `search` ni `openProfile` en fase 1: el kind `search` en Facebook se rechaza con
`unsupported_kind` (SPEC-031 §4.3); los perfiles/páginas públicas van por `destination`.

| Elemento | Hipótesis inicial (❓) | Cómo se confirma |
|---|---|---|
| Host | `facebook.com` y subdominios (ya en `permissions` y `content_scripts`) | manifest + test |
| Feed (home/grupo) | `div[role="feed"]` | fixture `home.html` / `group-feed.html` |
| Ítem de feed | `div[role="article"]` | fixtures |
| Menú «Grupos» | enlace/nav `a[href*="/groups"]` en la barra lateral | fixture `groups.html` |
| Buscador de grupos | `input[type="search"]` dentro de la superficie de grupos | fixture |
| Resultado de grupo | enlace a `/groups/<id>` con el nombre | fixture |
| Página pública (destino) | `main` / contenedor propio distinto del feed | fixture `destination-page.html` |
| Fin de feed | spinner ausente, texto «fin», botón «cargar más» | recon |
| Muro | marcadores de checkpoint/captcha/«actividad inusual» | fixture `blocked.html` (o sintética) |

Regla FB: los selectores usan **roles y atributos ARIA** (`role`, `aria-label`), no clases CSS
ofuscadas. Si una superficie no tiene un selector estable, no se implementa y se anota el bloqueo
(§9); no se inventa un fallback silencioso.

### 4.5 Plan declarativo (`openGroup`)

Solo acciones de SPEC-031 §4.5 (`focus`, `type`, `press Enter`, `click`, `waitFor`, `wait`). **No hay
`navigate` ni URL.** `home` y `destination` no tienen plan.

**`openGroup(query)`** (hipótesis, ajustar al recon):

```js
{ steps: [
  { action: "click",   selector: GROUPS_MENU },              // menú del sitio
  { action: "waitFor", selector: GROUPS_SEARCH, timeoutMs: 5000 },
  { action: "focus",    selector: GROUPS_SEARCH },
  { action: "type",     selector: GROUPS_SEARCH, text: query },
  { action: "waitFor",  selector: GROUP_RESULT, timeoutMs: 5000 },
  { action: "click",    selector: GROUP_RESULT }              // ← último paso: navega el sitio
] }
```

- El **último paso** es el que provoca la navegación; el motor marca `phase:"scroll"` antes de
  ejecutarlo (SPEC-031 §4.4/§4.6). Si Facebook recarga, la tarea continúa en scroll.
- Si el grupo no aparece en los resultados: `stalled` con `reason:"end_of_feed"`/`empty` y se pasa
  al siguiente término; **nunca** se fabrica `/groups/<id>`.
- El nombre del grupo viaja en `terms` de la tarea (dato del usuario, Art. III).

### 4.6 Scroll, ítems y bloqueo

- **Scroll**: contenedor devuelto por `getScrollContainer` según la superficie (feed vs página
  pública); avance del 90 % de la altura visible (mín. 300 px), sin `scrollBy` de rescate.
- **Ítems**: `getItemSelector()` casa con `div[role="article"]` (o el que confirme el recon). El motor
  solo **cuenta** (`item_visible`); no lee contenido.
- **Estancamiento**: 8 s sin ítems nuevos, tres veces seguidas → `end_of_feed` y cierre del término.
- **Vídeo**: los vídeos del feed se cruzan con el scroll pero **nunca** se reproducen/pausan/escuchan
  (ADR-010 §2). El feed vertical de Reels no se navega.
- **Bloqueo** (`isBlocked`): solo códigos verificados: `checkpoint`, `captcha`, `unusual_activity`.
  «Something went wrong» o similar **no** es bloqueo (es `stalled`/`error` sin reintento). Grupo
  privado sin permiso no es bloqueo: el resultado no aparece y el término termina en `empty`.
- **Sin sesión** (muro de login): no hay ítems; termina en `end_of_feed`. No se automatiza el login.

### 4.7 Manifest

Entrada nueva en `content_scripts` (Art. IV), **adicional** a la existente del escáner DOM:

```json
{
  "matches": ["https://*.facebook.com/*"],
  "js": [
    "lib/core/namespace.js",
    "lib/navigation/engine.js",
    "lib/platforms/facebook/navigation.js",
    "lib/navigation/navigation-content.js"
  ],
  "run_at": "document_idle"
}
```

- `permissions` **no cambia**: `https://*.facebook.com/*` ya está declarado. No se añade `tabs`,
  `webNavigation`, `scripting` ni `<all_urls>`.
- La entrada existente de `content_scripts` (namespace, registro, adaptadores, `content-script.js`)
  **se conserva**; dos entradas con el mismo `matches` están permitidas.
- `background.scripts` recibe `task-model.js` y `navigation-manager.js` por SPEC-031.

### 4.8 Integración con la captura (y hueco conocido)

- **Home**: el scroll provoca la paginación del feed (GraphQL) y el render de más artículos; el
  interceptor y `dom.scan` existentes capturan. Dedup por `key` evita repetidos al reanudar.
- **Grupos** ⚠️ **hueco de captura conocido**: el feed de un grupo probablemente pide operaciones
  GraphQL que el adaptador v2.16 **no mapea** (fue construido para home/stories). El `/recon` debe
  listar los `fb_api_req_friendly_name` observados y marcar cuáles captura hoy el adaptador. Esta
  spec entrega la **navegación** del grupo; si el cuerpo no se captura, extender el adaptador de
  captura es una **spec propia posterior** (fuera de alcance, §3). Se documenta el hueco, no se
  tapa con código improvisado.
- **Destinos**: la página pública carga su propio contenido (GraphQL + DOM); misma regla: se captura
  lo que el adaptador ya sabe capturar; lo nuevo se anota en la ficha para una spec futura.
- La navegación **no añade peticiones propias**: todo lo pide la UI del sitio (ADR-004 vigente).

## 5. Requisitos

- **RF-1** `/recon` y fixtures HTML saneadas de home, grupos, feed de grupo y destino antes de
  implementar (Art. VIII).
- **RF-2** `match(url)` solo acepta `facebook.com` y subdominios; ningún otro host.
- **RF-3** Los planes usan solo `focus/type/press Enter/click/waitFor/wait`; jamás `navigate`, URLs,
  `history` o `reload`. El gestor solo abre la `entryUrl` o un destino configurado validado.
- **RF-4** `getScrollContainer`/`getItemSelector` se resuelven contra el DOM real; si faltan, error
  de navegación `no_container` (no excepción).
- **RF-5** `isBlocked` solo con marcadores verificados; `blocked` detiene sin reintento.
- **RF-6** El grupo se abre solo con el menú y buscador del sitio; sin resultado no se fabrica URL.
- **RF-7** Manifest: entrada de `content_scripts` para Facebook con los cuatro scripts, sin
  permisos nuevos, conservando la entrada existente del escáner DOM.
- **RF-8** El adaptador de captura, `post@2`, el legacy y los sinks no cambian.
- **RNF-1** Sin dependencias de runtime; scripts clásicos `SC` (ADR-001).
- **RNF-2** El adaptador de navegación no hace red ni conoce credenciales (Art. II/IV).
- **RNF-3** Cualquier error se traga y se convierte en evento (Art. V).

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 `docs/platforms/facebook.md` tiene la sección «DOM de navegación» con selectores y
      comportamiento observados; fixtures `home/groups/group-feed/destination-page` (y `blocked` si
      existe) saneadas con `.meta.json`. → *`sanitize-fixture.mjs --check` + revisión*
- [ ] CA-2 `match()` acepta `https://www.facebook.com/...` y rechaza otros hosts. → *test puro*
- [ ] CA-3 El plan de `openGroup` solo contiene acciones permitidas y su último paso es el que
      navega; no hay `navigate`, URL, `history` ni `reload` en el módulo; `search`/`openProfile`
      ausentes. → *test estructural + escaneo de fuentes*
- [ ] CA-4 Sobre `groups.html`, el plan de `openGroup` hace clic en el menú, espera el buscador,
      escribe el nombre y elige el resultado. → *jsdom con fixtures*
- [ ] CA-5 `getScrollContainer`/`getItemSelector` resuelven sobre `home.html`, `group-feed.html` y
      `destination-page.html`; con un DOM sin contenedor, el motor emite `no_container` y no lanza. →
      *jsdom*
- [ ] CA-6 `isBlocked` detecta el marcador de `blocked.html` y el motor no ejecuta ningún paso
      posterior; un texto de error genérico no se clasifica como bloqueo. → *jsdom*
- [ ] CA-7 `openGroup` sin resultado emite `stalled`/`empty` y no construye `/groups/<id>`. → *jsdom*
- [ ] CA-8 `manifest.json` declara la entrada nueva de `content_scripts` para
      `https://*.facebook.com/*` con los cuatro scripts, conserva la existente y no añade permisos
      ni `<all_urls>`. → *test de manifest*
- [ ] CA-9 Integración jsdom con temporizadores falsos: tarea `home` → 3 scrolls →
      `item_visible`/`progress` → `done` por límite; tarea `group` → plan → scroll; sin red. → *test
      de integración*
- [ ] CA-10 La sección «DOM de navegación» lista las operaciones GraphQL de cada superficie y marca
      cuáles captura hoy el adaptador (hueco de grupos documentado). → *revisión*
- [ ] CA-11 Los tests de captura de Facebook (SPEC-003/007) siguen en verde; `npm test` y lint sin
      errores nuevos. → *CI local*
- [ ] CA-12 E2E en Firefox: una tarea corta de `home` y una de `group` con sesión del propietario,
      captura en el sink local y parada manual. → *prueba manual anotada en `memory.md`* (la hace el
      propietario)

## 7. Plan de tareas (pequeñas, ordenadas, cada una deja los tests en verde)

1. [ ] **Recon + fixtures**: capturar DOM de home, grupos, feed de grupo, destino (y bloqueo si
       existe); sanear; actualizar la ficha con selectores y operaciones GraphQL (CA-1/CA-10).
2. [ ] **Esqueleto del adaptador**: `navigation.js` con `id`, `match` y registro; entrada
       `facebook` en `NAVIGATION_PLATFORMS`; tests de host (CA-2).
3. [ ] **Selectores**: `getScrollContainer`, `getItemSelector` contra las tres fixtures; error claro
       si no existen (CA-5).
4. [ ] **Plan**: `openGroup` con pasos permitidos y último paso navegador; tests jsdom
       (CA-3/CA-4/CA-7).
5. [ ] **Bloqueo**: `isBlocked` con marcadores verificados y códigos; test con `blocked.html`
       (CA-6).
6. [ ] **Manifest**: entrada de `content_scripts` y test de carga/permisos (CA-8).
7. [ ] **Integración**: motor + adaptador sobre fixtures, temporizadores falsos, `item_visible`/`done`
       en `home` y `group` (CA-9).
8. [ ] **Cierre**: `npm test`, lint, `/review`, `memory.md`, E2E del propietario (CA-11/CA-12).

## 8. Estrategia de pruebas

- **Fixtures HTML saneadas y reducidas** en `tests/fixtures/facebook/dom/`; jsdom las carga y el
  adaptador se ejecuta contra ellas.
- **Planes**: se comprueba la secuencia exacta de acciones y que el último paso navega; escaneo de
  fuentes prohibiendo `navigate`/URL/`history`/`reload` (CA-3, heredado de SPEC-031 CA-9).
- **Motor**: integración con el motor de SPEC-031 y temporizadores falsos; sin red.
- **Manifest**: carga en `vm` con el orden real; permisos y `matches` (CA-8).
- **Captura**: los tests de SPEC-003/007 no se tocan (CA-11).
- **E2E (Firefox)**: una tarea `home` corta y una `group`, con pausa y stop; login manual.

## 9. Riesgos, hipótesis y preguntas abiertas

- **DOM no verificado** (riesgo principal): sin fixtures, todo selector es hipótesis; el adaptador no
  se implementa hasta CA-1.
- **Clases ofuscadas cambiantes**: la regla de selectores por `role`/`aria-*` mitiga; si una
  superficie no tiene rol estable, se bloquea y se anota (no fallback silencioso).
- **Hueco de captura en grupos** (§4.8): la navegación puede funcionar y aun así no llegar posts al
  sink si el adaptador no mapea las operaciones GraphQL del grupo. Se documenta en el recon y se
  resuelve en una spec posterior; **no** se improvisan parses nuevos aquí.
- **Estructura distinta por destino**: una página pública puede tener otro contenedor de scroll que
  el home; `getScrollContainer` puede decidir por superficie (mismo contrato).
- **Checkpoint de Facebook**: aparece tras actividad; se trata como `blocked` sin reintento. La
  sesión la mantiene la persona (Art. X).
- **Privacidad**: los nombres de grupos y las URLs de destino son datos del usuario en
  `storage.local`; se borran con la tarea/destino; no van a ningún sink.
- **¿El menú «Grupos» abre SPA o recarga?** Lo decide el recon; la continuidad de SPEC-031
  (`phase:"scroll"`, tope de 5 cargas) cubre ambos.
- **¿Buscador de grupos con `Enter` o solo sugerencias?** El plan se ajusta al recon; `Enter` está
  permitido.
- **¿Varias estructuras de feed (lista vs cuadrícula)?** Si el recon las encuentra, el ítem cubre
  ambas o se anota la limitación.

## 10. Registro

- 2026-12-18 — creada por `architect` por decisión del propietario (piloto Facebook antes que
  Mastodon). Ámbito según ADR-010 §1b: home de la cuenta, grupos propios (controles del sitio) y
  destinos públicos configurados (excepción de URL). Sin búsqueda por palabras clave en fase 1. Se
  marca desde el principio el hueco de captura de grupos (§4.8). Sin código, sin commits.
