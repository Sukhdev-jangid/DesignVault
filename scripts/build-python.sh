#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PY_DIR="$ROOT_DIR/python_engine"
OUT_DIR="$ROOT_DIR/resources/python-engine"

cd "$PY_DIR"

if [ ! -d ".venv" ]; then
  uv venv --python 3.11 .venv
  uv pip install --python .venv/bin/python -e ".[dev]"
fi

rm -rf build dist "$OUT_DIR"
.venv/bin/pyinstaller --noconfirm --clean designvault-engine.spec

mkdir -p "$OUT_DIR"
cp -a dist/designvault-engine/. "$OUT_DIR/"
echo "Bundled Python engine into $OUT_DIR"
