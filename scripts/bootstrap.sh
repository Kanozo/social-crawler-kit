#!/usr/bin/env bash
# bootstrap.sh — mueve el código original de la extensión (raíz del repo) a src/.
# Idempotente: si src/manifest.json ya existe, no hace nada.
# Uso: bash scripts/bootstrap.sh   (desde la raíz del repo, donde conviven el kit y el código)
set -euo pipefail

cd "$(dirname "$0")/.."

if [ -f src/manifest.json ]; then
  echo "src/manifest.json ya existe: nada que hacer."
  exit 0
fi
if [ ! -f manifest.json ]; then
  echo "ERROR: no encuentro manifest.json en la raíz. Copia primero aquí los archivos de la extensión." >&2
  exit 1
fi

mkdir -p src
for item in manifest.json background.js content-script.js popup.html popup.css popup.js icons lib; do
  if [ -e "$item" ]; then
    mv "$item" "src/$item"
    echo "movido: $item -> src/$item"
  else
    echo "AVISO: no existe $item (se omite)" >&2
  fi
done

# Aviso de seguridad: busca tokens de bot de Telegram en el código movido
if grep -rEq "[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}" src 2>/dev/null; then
  echo >&2
  echo "⚠  ATENCIÓN: hay un token de bot de Telegram en el código (src/lib/config.js)." >&2
  echo "   1) Revócalo YA en @BotFather (/revoke)." >&2
  echo "   2) Vacía los valores por defecto (SPEC-001) ANTES del primer commit." >&2
  echo "   Ver docs/audit-baseline.md S-01." >&2
fi
echo "Listo. Siguiente paso: abre opencode y ejecuta /status."
