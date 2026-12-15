# ADR-004 — Captura pasiva únicamente

- Estado: **Aceptada** · Fecha: 2026-11-08

## Decisión
La extensión solo procesa (a) respuestas de red que la propia página ya solicitó y (b) el DOM/JSON embebido ya renderizado.
No emite peticiones a las APIs de las redes, no pagina por su cuenta, no sigue enlaces, no descarga medios.

## Motivos
- Riesgo de bloqueo/cuenta marcada: las peticiones propias tienen huella distinta a la de la app.
- Privacidad y alcance: solo lo que el usuario ve.
- Simplicidad: sin gestión de tokens CSRF/cabeceras de cada red (que además cambian).

## Consecuencias
- La cobertura depende de lo que el usuario navega (o de herramientas externas que desplacen la página).
- Datos que la red entrega en operaciones separadas (p. ej. comentarios de FB) se reúnen con buffers, no pidiéndolos.
- `enrichCaptions` (descarga de subtítulos de vídeo de FB, existente en v2.16) **es una petición propia**: queda marcada como excepción heredada a **eliminar o poner tras un flag** en SPEC-007; decisión pendiente del propietario.
