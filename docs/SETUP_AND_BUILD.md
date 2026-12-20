# DesignVault — Setup, Architecture & Build Guide

DesignVault is a 100% offline, AI-free desktop application for visual design search and multi-page PDF catalog management.

## Architecture Overview

1. **Electron Shell (`electron/`)**:
   - `main.ts`: Window management, single-instance lock, strict Content Security Policy blocking all external requests, and lifecycle cleanup.
   - `pythonManager.ts`: Spawns and monitors the local FastAPI engine on an ephemeral `127.0.0.1:<port>` with a per-session `DESIGNVAULT_TOKEN` header.
   - `ipcHandlers.ts`: Safe native file/folder dialogs, path validation, crop export, and storage directory switching.
   - `preload.ts`: Exposes a strictly typed `window.designVault` bridge (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).
2. **React + TypeScript + PDF.js Frontend (`src/`)**:
   - 8 workspace views: Dashboard, PDF Library, Image Search, All Designs, Favorites, Search History, Processing Queue, Settings.
   - Integrated offline PDF.js viewer (`PdfViewerModal.tsx`) with thumbnails, zoom, fit-to-width, fullscreen, match stepping, and exact bounding-box coordinate highlight overlays.
   - Interactive manual region editor (`RegionEditorModal.tsx`) to add, delete, or re-segment designs on any PDF page.
3. **Python 3.11+ Computer Vision & SQLite Engine (`python_engine/`)**:
   - **PyMuPDF (`pymupdf`)**: PDF metadata inspection and page rendering at configurable DPI (default 200 DPI).
   - **OpenCV (`opencv-python-headless`) + NumPy**: Adaptive multi-threshold segmentation, morphological grouping, connected-components & projection splitting for grid/borderless/jali/floral/peacock/laser-cut designs.
   - **Multi-Algorithm Visual Matcher**: Combines ORB (`BFMatcher` + `NORM_HAMMING` + Lowe ratio test + RANSAC), Template Matching (`TM_CCOEFF_NORMED` gray + edge with micro-tilt compensation), Contour/Hu Shape similarity, and 384-D spatial+HOG structural similarity, calibrated for a **90%** default threshold (scoring true matches in **90%–100%**).
   - **SQLite + SQLAlchemy**: Local WAL-mode database (`pdf_documents`, `pdf_pages`, `designs`, `search_history`, `favorites`, `app_settings`, `schema_migrations`).

## Local Development Setup

### Prerequisites
- Node.js 20+ and npm
- Python 3.11+ (or `uv`)

### Install Dependencies
```bash
npm install

cd python_engine
uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -e ".[dev]"
```

### Run in Development Mode
```bash
npm run dev
```

### Run Automated Tests & Typechecks
```bash
npm run typecheck
npm test

cd python_engine
.venv/bin/pytest -v
```

## Building the Windows Installer (`x64` NSIS)

### Option A: Building on Windows 10 / Windows 11
1. Bundle the standalone Python engine using PyInstaller:
   ```powershell
   .\scripts\build-python-win.ps1
   ```
2. Build the React/Electron app and Windows NSIS installer:
   ```powershell
   npm run dist:win
   ```
   The installer is generated in `release/DesignVault-Setup-1.0.0-x64.exe` with Desktop & Start Menu shortcuts, bundled Python engine, and automatic SQLite initialization.

### Option B: Cross-building Windows x64 Bundle on Linux (via Embeddable Python + NSIS)
```bash
chmod +x scripts/build-python-win-cross.sh
./scripts/build-python-win-cross.sh
npm run dist:win:cross
```
