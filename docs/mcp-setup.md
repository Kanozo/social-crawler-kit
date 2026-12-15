# MCP de navegador

`opencode.json` define dos servidores. Si ya los tienes globalmente, borra el bloque `mcp` del proyecto (ver `opencode-compat.md`).

| Servidor | Para qué | Notas |
|---|---|---|
| `chrome-devtools` | Red (lista y cuerpos de peticiones), consola, `evaluate_script`, instantáneas | Lanza su propio Chrome con perfil persistente. Para usar *tu* Chrome ya abierto: arráncalo con `--remote-debugging-port=9222` y añade `--browser-url=http://127.0.0.1:9222` al comando. |
| `playwright` | Navegación y acciones, `browser_evaluate`, `browser_network_requests` | `--user-data-dir .scratch/profiles/playwright` mantiene la sesión entre ejecuciones (ignorado por git). |

> Los parámetros de línea de comandos cambian entre versiones: verifica con `npx -y @playwright/mcp@latest --help` y `npx -y chrome-devtools-mcp@latest --help`.

## Sesiones de redes sociales
1. Abre una sesión de reconocimiento y **inicia sesión tú** en la ventana del MCP (cuenta de pruebas si es posible).
2. El agente nunca introduce credenciales ni 2FA.
3. Perfiles y capturas crudas viven en `.scratch/` (fuera de git).

## Limitación clave
Ambos controlan **Chromium**. La extensión es Firefox-only y **no se puede cargar** en ellos. Qué se prueba dónde: ADR-005.
