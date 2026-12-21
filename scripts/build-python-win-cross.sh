#!/usr/bin/env bash
set -euo pipefail

# Cross-build a self-contained Windows x64 embeddable Python engine on Linux
# without needing a Windows host for PyInstaller.

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PY_SRC="$ROOT_DIR/python_engine"
OUT_DIR="$ROOT_DIR/resources/python-engine"
CACHE_DIR="$ROOT_DIR/.build-cache"
PY_VER="3.11.9"
EMBED_ZIP="python-${PY_VER}-embed-amd64.zip"
EMBED_URL="https://www.python.org/ftp/python/${PY_VER}/${EMBED_ZIP}"

mkdir -p "$CACHE_DIR"
if [ ! -f "$CACHE_DIR/$EMBED_ZIP" ]; then
  echo "Downloading Windows embeddable Python ${PY_VER}..."
  curl -fSL "$EMBED_URL" -o "$CACHE_DIR/$EMBED_ZIP"
fi

rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR/python/Lib/site-packages" "$OUT_DIR/app_root"

unzip -q -o "$CACHE_DIR/$EMBED_ZIP" -d "$OUT_DIR/python"

# Configure python311._pth for bundled site-packages and app_root
cat > "$OUT_DIR/python/python311._pth" <<'EOF'
python311.zip
.
Lib/site-packages
../app_root
import site
EOF

echo "Installing Windows x64 wheels into bundled embeddable Python..."
~/.local/bin/uv pip install \
  --target "$OUT_DIR/python/Lib/site-packages" \
  --python-platform x86_64-pc-windows-msvc \
  --python-version 3.11 \
  --only-binary=:all: \
  "fastapi>=0.115.0" \
  "uvicorn>=0.32.0" \
  "python-multipart>=0.0.12" \
  "sqlalchemy>=2.0.36" \
  "pydantic>=2.9.0" \
  "pymupdf>=1.24.10,<2.0" \
  "opencv-python-headless>=4.10.0,<4.12" \
  "numpy>=1.26.4,<2.0" \
  "pillow>=11.0.0" \
  "ezdxf>=1.3.0"

cp -a "$PY_SRC/main.py" "$OUT_DIR/app_root/"
cp -a "$PY_SRC/app" "$OUT_DIR/app_root/"
find "$OUT_DIR" -type d -name "__pycache__" -exec rm -rf {} + || true

echo "Windows embeddable Python engine ready in $OUT_DIR"
