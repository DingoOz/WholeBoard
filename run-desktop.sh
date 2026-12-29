#!/usr/bin/env bash
# Launch the WholeBoard Electron desktop client.
# Ensures the Python venv and Electron dependencies are installed, then starts the app.
set -euo pipefail
cd "$(dirname "$0")"

PY=${PYTHON:-python3}
if [ ! -x .venv/bin/python ]; then
  "$PY" -m venv .venv
  .venv/bin/pip install --upgrade pip >/dev/null
fi
if [ ! -f .venv/.installed ] || [ pyproject.toml -nt .venv/.installed ]; then
  .venv/bin/pip install -e .
  touch .venv/.installed
fi

if [ ! -d desktop/node_modules/electron ]; then
  (cd desktop && npm install)
fi

cd desktop
EXTRA_ARGS=()
if [ "$(uname -s)" = "Linux" ]; then
  SB="node_modules/electron/dist/chrome-sandbox"
  if [ -e "$SB" ] && [ "$(stat -c '%u:%a' "$SB" 2>/dev/null || echo '')" != "0:4755" ]; then
    EXTRA_ARGS+=(--no-sandbox)
  fi
fi
exec npx electron "${EXTRA_ARGS[@]}" . "$@"
