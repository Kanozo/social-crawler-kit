# Compatibilidad con la versión de opencode

> Confirmado: el propietario usa **opencode desktop 2** → formato V2 (el del kit).

Este kit sigue el formato **actual de la documentación (V2)**:
`permissions` como **lista** de reglas `{action, resource, effect}`, `mcp.servers`, agentes en `.opencode/agents/`, comandos en `.opencode/commands/`, skills en `.opencode/skills/<id>/SKILL.md`. La **última regla que coincide gana**.

## Si tu opencode es anterior (V1)
Cambios necesarios (no tocan specs ni docs):
| V2 (kit) | V1 |
|---|---|
| `permissions: [ {action, resource, effect} ]` | `permission: { edit: "deny", bash: { "git status *": "allow", "*": "ask" } }` |
| acción `shell` | `bash` |
| acción `subagent` | `task` |
| `mcp.servers.<nombre>` | `mcp.<nombre>` con `{ "type": "local", "command": [...] }` y `enabled` |
| frontmatter de agente `permissions:` lista | `permission:` objeto (+ `tools:` para activar/desactivar herramientas) |
| comando `subagent: true` | `subtask: true` |

Los directorios en plural (`agents/`, `commands/`, `skills/`) los leen ambas generaciones; si no, renómbralos a singular.

## Cómo comprobar tu versión
`opencode --version` y revisa `https://opencode.ai/docs/`. Si un agente no aplica sus permisos, es casi siempre este desajuste de formato.

## MCP con otros nombres
Los permisos de los agentes usan los nombres `chrome-devtools` y `playwright` (acciones `chrome-devtools_*`, `playwright_*`).
Si tus MCP ya están definidos globalmente con otros nombres, quita el bloque `mcp` de `opencode.json` y reemplaza esos prefijos en `.opencode/agents/*.md`.
