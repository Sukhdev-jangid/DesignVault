import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { PythonEngineManager } from './pythonManager';
import {
  BootstrapConfig,
  ensureStorageDirectories,
  saveBootstrapConfig,
} from './storageConfig';

function isSubPath(parentDir: string, candidatePath: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(candidatePath));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function collectPdfFilesInFolder(rootFolder: string, maxDepth = 10): string[] {
  const resolvedRoot = path.resolve(rootFolder);
  const results: string[] = [];

  function walk(currentDir: string, depth: number): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) {
        results.push(fullPath);
      }
    }
  }

  walk(resolvedRoot, 0);
  results.sort((a, b) => a.localeCompare(b));
  return results;
}

function showOpenDialogSafe(
  win: BrowserWindow | null,
  options: Electron.OpenDialogOptions,
): Promise<Electron.OpenDialogReturnValue> {
  return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
}

function showSaveDialogSafe(
  win: BrowserWindow | null,
  options: Electron.SaveDialogOptions,
): Promise<Electron.SaveDialogReturnValue> {
  return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
}

export function registerIpcHandlers(
  getWindow: () => BrowserWindow | null,
  pythonManager: PythonEngineManager,
  configState: { current: BootstrapConfig },
): void {
  ipcMain.handle('dv:get-backend-config', async () => {
    const info = pythonManager.getConnectionInfo();
    return {
      ready: Boolean(info),
      baseUrl: info?.baseUrl ?? null,
      token: info?.token ?? null,
      dataDir: configState.current.storageDir,
      theme: configState.current.theme,
      appVersion: app.getVersion(),
      platform: process.platform,
    };
  });

  ipcMain.handle('dv:select-pdfs', async () => {
    const res = await showOpenDialogSafe(getWindow(), {
      title: 'Import PDF Catalogs',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF Documents', extensions: ['pdf'] }],
    });
    if (res.canceled) return [];
    return res.filePaths.filter((p) => p.toLowerCase().endsWith('.pdf') && fs.existsSync(p));
  });

  ipcMain.handle('dv:select-folder', async (_event, title?: string) => {
    const res = await showOpenDialogSafe(getWindow(), {
      title: title || 'Select Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return path.resolve(res.filePaths[0]);
  });

  ipcMain.handle('dv:scan-pdf-folder', async (_event, folderPath: string) => {
    if (typeof folderPath !== 'string' || !folderPath.trim()) {
      throw new Error('Invalid folder path');
    }
    const resolved = path.resolve(folderPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error('Selected path is not a valid directory');
    }
    return collectPdfFilesInFolder(resolved);
  });

  ipcMain.handle('dv:select-image', async () => {
    const res = await showOpenDialogSafe(getWindow(), {
      title: 'Select Reference Design Image',
      properties: ['openFile'],
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const chosen = path.resolve(res.filePaths[0]);
    return fs.existsSync(chosen) ? chosen : null;
  });

  ipcMain.handle('dv:select-backup-destination', async (_event, defaultFilename?: string) => {
    const safeName = (defaultFilename || 'designvault-backup.zip').replace(/[^a-zA-Z0-9._-]/g, '_');
    const res = await showSaveDialogSafe(getWindow(), {
      title: 'Save DesignVault Backup',
      defaultPath: safeName,
      filters: [
        { name: 'Backup Archive', extensions: ['zip'] },
        { name: 'SQLite Database', extensions: ['db'] },
      ],
    });
    if (res.canceled || !res.filePath) return null;
    return path.resolve(res.filePath);
  });

  ipcMain.handle('dv:select-restore-file', async () => {
    const res = await showOpenDialogSafe(getWindow(), {
      title: 'Restore DesignVault Database or Backup',
      properties: ['openFile'],
      filters: [
        { name: 'Backup Files', extensions: ['zip', 'db'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return path.resolve(res.filePaths[0]);
  });

  ipcMain.handle(
    'dv:select-client-export-destination',
    async (_event, defaultFilename?: string, mode?: 'client' | 'dxf_zip') => {
      const safeName = (
        defaultFilename ||
        (mode === 'dxf_zip'
          ? 'DesignVault-CNC-DXF-Pack.zip'
          : 'DesignVault-Client-Selection.pdf')
      ).replace(/[^a-zA-Z0-9._-]/g, '_');
      const filters =
        mode === 'dxf_zip'
          ? [{ name: 'CNC DXF Bundle (ZIP)', extensions: ['zip'] }]
          : [
              { name: 'Client Presentation PDF', extensions: ['pdf'] },
              { name: 'PNG Design Crops Archive', extensions: ['zip'] },
            ];
      const res = await showSaveDialogSafe(getWindow(), {
        title:
          mode === 'dxf_zip'
            ? 'Export Selected Designs as DXF Archive'
            : 'Export Client Design Sheet or ZIP',
        defaultPath: safeName,
        filters,
      });
      if (res.canceled || !res.filePath) return null;
      return path.resolve(res.filePath);
    },
  );

  ipcMain.handle(
    'dv:select-dxf-destination',
    async (_event, defaultFilename?: string) => {
      const safeName = (defaultFilename || 'design-cnc.dxf').replace(
        /[^a-zA-Z0-9._-]/g,
        '_',
      );
      const res = await showSaveDialogSafe(getWindow(), {
        title: 'Save CNC Vector Drawing (.DXF)',
        defaultPath: safeName,
        filters: [{ name: 'AutoCAD DXF Drawing', extensions: ['dxf'] }],
      });
      if (res.canceled || !res.filePath) return null;
      return path.resolve(res.filePath);
    },
  );

  ipcMain.handle(
    'dv:export-file',
    async (_event, sourcePath: string, suggestedFilename: string) => {
      if (typeof sourcePath !== 'string' || !sourcePath.trim()) {
        throw new Error('Invalid source file path');
      }
      const resolvedSrc = path.resolve(sourcePath);
      const dataDir = configState.current.storageDir;

      if (!isSubPath(dataDir, resolvedSrc) && path.dirname(resolvedSrc) !== dataDir) {
        throw new Error('Access denied: export source must be inside DesignVault storage directory');
      }
      if (!fs.existsSync(resolvedSrc) || !fs.statSync(resolvedSrc).isFile()) {
        throw new Error('Source image file does not exist');
      }

      const ext = path.extname(resolvedSrc).replace('.', '') || 'png';
      const safeName = (suggestedFilename || `design.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');
      const res = await showSaveDialogSafe(getWindow(), {
        title: 'Export Design Image',
        defaultPath: safeName,
        filters: [{ name: 'Image File', extensions: [ext, 'png', 'jpg'] }],
      });

      if (res.canceled || !res.filePath) {
        return { exported: false, destination: null };
      }

      const destPath = path.resolve(res.filePath);
      fs.copyFileSync(resolvedSrc, destPath);
      return { exported: true, destination: destPath };
    },
  );

  ipcMain.handle('dv:open-in-folder', async (_event, targetPath: string) => {
    if (typeof targetPath !== 'string' || !targetPath.trim()) {
      throw new Error('Invalid path');
    }
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved)) {
      throw new Error('File no longer exists on disk');
    }
    shell.showItemInFolder(resolved);
    return true;
  });

  ipcMain.handle('dv:open-pdf-externally', async (_event, targetPath: string) => {
    if (typeof targetPath !== 'string' || !targetPath.trim()) {
      throw new Error('Invalid path');
    }
    const resolved = path.resolve(targetPath);
    if (
      !resolved.toLowerCase().endsWith('.pdf') ||
      !fs.existsSync(resolved) ||
      !fs.statSync(resolved).isFile()
    ) {
      throw new Error('Only existing local PDF files can be opened');
    }
    const err = await shell.openPath(resolved);
    if (err) throw new Error(err);
    return true;
  });

  ipcMain.handle('dv:set-storage-dir', async (_event, newDir: string) => {
    if (typeof newDir !== 'string' || !newDir.trim()) {
      throw new Error('Storage directory path cannot be empty');
    }
    const resolved = path.resolve(newDir);
    ensureStorageDirectories(resolved);

    // Verify write permission
    const probe = path.join(resolved, 'cache', '.write-probe');
    fs.writeFileSync(probe, 'ok', 'utf-8');
    fs.unlinkSync(probe);

    configState.current = { ...configState.current, storageDir: resolved };
    saveBootstrapConfig(configState.current);
    const info = await pythonManager.restart(resolved);
    return {
      baseUrl: info.baseUrl,
      token: info.token,
      dataDir: resolved,
    };
  });

  ipcMain.handle('dv:set-theme', async (_event, theme: 'light' | 'dark') => {
    const normalized = theme === 'dark' ? 'dark' : 'light';
    configState.current = { ...configState.current, theme: normalized };
    saveBootstrapConfig(configState.current);
    return normalized;
  });

  ipcMain.handle('dv:toggle-fullscreen', async () => {
    const win = getWindow();
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });

  ipcMain.handle('dv:validate-pdf-paths', async (_event, paths: string[]) => {
    if (!Array.isArray(paths)) return [];
    const valid: string[] = [];
    for (const p of paths) {
      if (typeof p !== 'string') continue;
      const resolved = path.resolve(p);
      try {
        if (fs.existsSync(resolved)) {
          const stat = fs.statSync(resolved);
          if (stat.isFile() && resolved.toLowerCase().endsWith('.pdf')) {
            valid.push(resolved);
          } else if (stat.isDirectory()) {
            valid.push(...collectPdfFilesInFolder(resolved));
          }
        }
      } catch {
        // ignore unreadable entries
      }
    }
    return Array.from(new Set(valid));
  });
}
