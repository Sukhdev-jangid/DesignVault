import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

export interface BootstrapConfig {
  storageDir: string;
  theme: 'light' | 'dark';
}

function getConfigFilePath(): string {
  return path.join(app.getPath('userData'), 'designvault-config.json');
}

export function getDefaultStorageDir(): string {
  return path.join(app.getPath('userData'), 'DesignVaultData');
}

export function ensureStorageDirectories(baseDir: string): void {
  const subdirs = [
    '',
    'database',
    path.join('pdfs', 'original'),
    path.join('extracted', 'designs'),
    path.join('thumbnails', 'pdf-pages'),
    path.join('thumbnails', 'design-thumbnails'),
    path.join('searches', 'reference-images'),
    'cache',
    'logs',
  ];
  for (const sub of subdirs) {
    fs.mkdirSync(path.join(baseDir, sub), { recursive: true });
  }
}

export function loadBootstrapConfig(): BootstrapConfig {
  const configPath = getConfigFilePath();
  const defaultDir = getDefaultStorageDir();

  try {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<BootstrapConfig>;
      const storageDir =
        typeof parsed.storageDir === 'string' && parsed.storageDir.trim().length > 0
          ? path.resolve(parsed.storageDir)
          : defaultDir;
      const theme = parsed.theme === 'dark' ? 'dark' : 'light';
      ensureStorageDirectories(storageDir);
      return { storageDir, theme };
    }
  } catch {
    // Fall back cleanly to default config if corrupted
  }

  ensureStorageDirectories(defaultDir);
  const initial: BootstrapConfig = { storageDir: defaultDir, theme: 'light' };
  saveBootstrapConfig(initial);
  return initial;
}

export function saveBootstrapConfig(config: BootstrapConfig): void {
  const configPath = getConfigFilePath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  ensureStorageDirectories(config.storageDir);
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
}
