import path from 'node:path';
import { app, BrowserWindow, dialog, session } from 'electron';
import { registerIpcHandlers } from './ipcHandlers';
import { PythonEngineManager } from './pythonManager';
import { loadBootstrapConfig } from './storageConfig';

const isDev = process.env.NODE_ENV === 'development';

let mainWindow: BrowserWindow | null = null;
const pythonManager = new PythonEngineManager();

function isAllowedLocalUrl(url: string): boolean {
  return (
    url.startsWith('http://127.0.0.1:') ||
    url.startsWith('file://') ||
    url.startsWith('devtools://')
  );
}

function configureSecurityPolicies(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const csp = isDev
      ? "default-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; script-src 'self' 'unsafe-inline' 'unsafe-eval' http://127.0.0.1:*; style-src 'self' 'unsafe-inline' http://127.0.0.1:*; img-src 'self' data: blob: http://127.0.0.1:*; connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*; worker-src 'self' blob:; font-src 'self' data:;"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; connect-src 'self' http://127.0.0.1:*; worker-src 'self' blob:; font-src 'self' data:;";

    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });

  // Block any unintended external network request from Electron renderer
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (isAllowedLocalUrl(details.url) || details.url.startsWith('blob:') || details.url.startsWith('data:')) {
      callback({ cancel: false });
      return;
    }
    callback({ cancel: true });
  });
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    title: 'DesignVault',
    backgroundColor: '#F8FAFC',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedLocalUrl(url)) {
      event.preventDefault();
    }
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  if (isDev) {
    void win.loadURL('http://127.0.0.1:5173');
  } else {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  win.on('closed', () => {
    mainWindow = null;
  });

  return win;
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    configureSecurityPolicies();

    const configState = { current: loadBootstrapConfig() };

    registerIpcHandlers(() => mainWindow, pythonManager, configState);

    try {
      await pythonManager.start(configState.current.storageDir);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox(
        'DesignVault Engine Startup Error',
        `Unable to start the local Python processing engine.\n\nDetails: ${msg}`,
      );
    }

    mainWindow = createMainWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (pythonManager.getConnectionInfo()) {
      event.preventDefault();
      void pythonManager.stop().finally(() => {
        app.exit(0);
      });
    }
  });
}
