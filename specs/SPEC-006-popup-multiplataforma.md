# SPEC-006 — Popup multi-plataforma

- **Estado:** borrador
- **Depende de:** SPEC-004, SPEC-005

## Objetivo
Un popup que gestione varias redes y dos destinos sin confundir al usuario.

## Diseño
Pestañas: **Resumen · Plataformas · Destinos · Avanzado**.
- **Resumen**: tarjetas globales + tabla por plataforma (capturados/duplicados/rechazados) y por sink (enviados/fallidos); últimos errores; enlaces fallidos (copiar).
- **Plataformas**: interruptor por red (con aviso si falta permiso de host), nota "solo captura pasiva".
- **Destinos**: Telegram (token, chatId, payload legacy/canonical, probar) y JSON local (activar, layout, incluir `native`, carpeta, *flush*, **Exportar todo**, **Exportar plataforma**, **Borrar datos locales**).
  Aviso si ambos están desactivados.
- **Avanzado**: reintentos, operaciones ignoradas, diagnóstico, limpiar vistas, exportar/importar config **sin secretos**.
- Marca: "Social Crawler"; textos en español.
- El token se muestra enmascarado con botón "ver"; nunca se loguea.

## Criterios de aceptación
- [ ] CA-1 Cambiar a `single` muestra que es exportación manual (no escritura en vivo).
- [ ] CA-2 Activar una plataforma sin permiso de host lo explica y no deja el listener a medias.
- [ ] CA-3 Estados vacíos y errores visibles para ambos sinks.
- [ ] CA-4 Pruebas de la lógica de formulario en Node (sin DOM real: funciones puras de validación/serialización).
- [ ] CA-5 Revisión manual del popup con captura de pantalla (Playwright MCP sobre `popup.html` abierto como página) para layout; el comportamiento real se prueba en Firefox.
