# SPEC-015 — Gate de entrega por adaptador (plataformas no-Meta)

- **Estado:** hecha
- **Depende de:** SPEC-003, SPEC-004, SPEC-011
- **ADR relacionados:** ADR-002 (legacy congelado), ADR-006
- **Agentes:** architect · implementer · qa-tester
- **Evidencia:** `src/lib/post-dispatcher.js` (`ALLOWED_HOSTS`, `validatePost`, `_processItem`), adaptadores X y Bluesky.

## 1. Contexto y problema

`PostDispatcher._processItem` valida SIEMPRE con `PostDispatcher.validatePost(item.post, postUrl)`, que:
- exige `post.id` (los nativos de X son `{tweet, promoted, operation, surface}` y los de Bluesky son `postView`, ninguno con `.id` de primer nivel);
- restringe la URL a `ALLOWED_HOSTS` (solo dominios Meta).

Resultado: los posts de X y Bluesky, aunque `normalize` produzca un `post@2` válido, se **rechazan en la entrega** ("post sin id" o "dominio no permitido") y nunca llegan a `SC.sinks.dispatch`. El `validate` del adaptador no se consulta en ese punto. Es un vacío de integración de SPEC-003/004 (la migración de la validación al adaptador no cubrió este gate). Afecta tanto a la captura por red como a la futura captura DOM (SPEC-016).

## 2. Objetivos

- Que el gate de entrega consulte `adapter.validate` para plataformas registradas no-Meta.
- Mantener intacto el comportamiento de Facebook/Instagram (contrato congelado, ADR-002).

## 3. Fuera de alcance

- Cambiar el `normalize`/`validate` de cada adaptador.
- Reescritura del dispatcher o del legacy Meta.
- Captura DOM (SPEC-016).

## 4. Diseño

`SC.pipeline` ya fija `item.delivery.platform` vía `hintsFor(native, url)`. Se añade un helper y se usa en `_processItem`:

```js
function validateForItem(item) {
  const platform = (item.delivery && item.delivery.platform) || null;
  const adapter = platform && typeof SC !== "undefined" && SC.registry
    ? SC.registry.get(platform)
    : null;
  const isMeta = platform === "facebook" || platform === "instagram";
  if (adapter && !isMeta && typeof adapter.validate === "function") {
    try {
      const r = adapter.validate(item.canonical || item.post, item.postUrl);
      if (r === true) return { valid: true, reason: "" };
      if (r && typeof r === "object") return { valid: !!r.valid, reason: r.reason || "" };
      return { valid: false, reason: "adapter.validate rechazó" };
    } catch (_) {
      return { valid: false, reason: "adapter.validate lanzó" };
    }
  }
  return PostDispatcher.validatePost(item.canonical || item.post, item.postUrl);
}
```

- `_processItem` usa `validateForItem(item)` en vez de la llamada directa a `validatePost`.
- `deliveryItem.post = item.canonical` se mantiene; `native`/`legacy` no cambian.
- Se aceptan dos formas de `validate`: booleano (X) y objeto `{ valid, reason }` (FB/IG).

## 5. Requisitos

- **RF-1** El gate consulta `adapter.validate` para plataformas no-Meta registradas.
- **RF-2** Facebook/Instagram conservan `PostDispatcher.validatePost` sin cambios de comportamiento.
- **RF-3** Soporta `validate` booleano y `{ valid, reason }`.
- **RF-4** Sin adaptador o `platform` nulo/desconocido → legacy `validatePost`.
- **RNF-1** Nunca lanza; un `validate` que lance cuenta como rechazo (Art. V).

## 6. Criterios de aceptación (verificables)

- [ ] CA-1 Un `post@2` de X con `delivery.platform="x"` pasa el gate y llama a `SC.sinks.dispatch`. → *test con dispatcher + stub de sinks*
- [ ] CA-2 Un `post@2` de Bluesky pasa el gate igual. → *test*
- [ ] CA-3 FB/IG: caracterización intacta (suite existente verde). → *tests*
- [ ] CA-4 `validate` booleano y `{ valid, reason }` se interpretan bien. → *test unit del helper*
- [ ] CA-5 `platform` nulo/desconocido → `validatePost` legacy. → *test*

## 7. Plan de tareas

1. [ ] Helper `validateForItem(item)` + tests unit (boolean/objeto/nulo/lanza).
2. [ ] Integrar el helper en `_processItem`.
3. [ ] Test de entrega X (fixture → `SC.sinks` stub).
4. [ ] Test de entrega Bluesky.
5. [ ] Confirmar FB/IG verde y suite completa.

## 8. Estrategia de pruebas

- Unit del helper con `validate` falso (booleano, objeto, lanza).
- Integración: cargar `post-dispatcher.js` + `SC.registry` + adaptador X/Bluesky + stub `SC.sinks`; encolar el `post@2` y drenar la cola; comprobar que `SC.sinks.dispatch` recibe `deliveryItem.post.platform`.
- Regresión: los tests de FB/IG no cambian.

## 9. Riesgos y preguntas abiertas

- No alterar el gate Meta (contrato congelado, ADR-002).
- `validate` de adaptadores no es homogéneo (boolean vs objeto): se normaliza en el helper.
- El gate usa `canonical || post`; si no hay canonical, cae al legacy.

## 10. Registro

- 2026-11-23 — Creada por el architect al detectar que X y Bluesky se rechazan en la entrega (nativo sin `id` + `ALLOWED_HOSTS` solo Meta).
