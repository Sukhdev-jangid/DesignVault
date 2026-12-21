import { contextBridge, ipcRenderer, webUtils } from 'electron';

export interface BackendConfigResponse {
  ready: boolean;
  baseUrl: string | null;
  token: string | null;
  dataDir: string;
  theme: 'light' | 'dark';
  appVersion: string;
  platform: string;
}

export interface ExportFileResponse {
  exported: boolean;
  destination: string | null;
}

export interface StorageSwitchResponse {
  baseUrl: string;
  token: string;
  dataDir: string;
}

const api = {
  getBackendConfig: (): Promise<BackendConfigResponse> =>
    ipcRenderer.invoke('dv:get-backend-config'),
  selectPdfs: (): Promise<string[]> => ipcRenderer.invoke('dv:select-pdfs'),
  selectFolder: (title?: string): Promise<string | null> =>
    ipcRenderer.invoke('dv:select-folder', title),
  scanPdfFolder: (folderPath: string): Promise<string[]> =>
    ipcRenderer.invoke('dv:scan-pdf-folder', folderPath),
  selectImage: (): Promise<string | null> => ipcRenderer.invoke('dv:select-image'),
  selectBackupDestination: (defaultFilename?: string): Promise<string | null> =>
    ipcRenderer.invoke('dv:select-backup-destination', defaultFilename),
  selectRestoreFile: (): Promise<string | null> =>
    ipcRenderer.invoke('dv:select-restore-file'),
  selectClientExportDestination: (
    defaultFilename?: string,
    mode?: 'client' | 'dxf_zip',
  ): Promise<string | null> =>
    ipcRenderer.invoke('dv:select-client-export-destination', defaultFilename, mode),
  selectDxfDestination: (defaultFilename?: string): Promise<string | null> =>
    ipcRenderer.invoke('dv:select-dxf-destination', defaultFilename),
  exportFile: (sourcePath: string, suggestedFilename: string): Promise<ExportFileResponse> =>
    ipcRenderer.invoke('dv:export-file', sourcePath, suggestedFilename),
  openInFolder: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('dv:open-in-folder', targetPath),
  openPdfExternally: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('dv:open-pdf-externally', targetPath),
  setStorageDir: (newDir: string): Promise<StorageSwitchResponse> =>
    ipcRenderer.invoke('dv:set-storage-dir', newDir),
  setTheme: (theme: 'light' | 'dark'): Promise<'light' | 'dark'> =>
    ipcRenderer.invoke('dv:set-theme', theme),
  toggleFullscreen: (): Promise<boolean> =>
    ipcRenderer.invoke('dv:toggle-fullscreen'),
  validatePdfPaths: (paths: string[]): Promise<string[]> =>
    ipcRenderer.invoke('dv:validate-pdf-paths', paths),
  getDroppedFilePath: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
};

contextBridge.exposeInMainWorld('designVault', api);

export type DesignVaultBridge = typeof api;
