import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { DesignVaultApiClient } from '@/api/client';
import type {
  AppSettings,
  DesignItem,
  NavigationView,
  PdfViewerTarget,
  QueueStatus,
  ToastMessage,
} from '@/types/api';

interface AppContextValue {
  ready: boolean;
  connectionError: string | null;
  api: DesignVaultApiClient | null;
  dataDir: string;
  appVersion: string;
  platform: string;
  theme: 'light' | 'dark';
  toggleTheme: () => Promise<void>;
  activeView: NavigationView;
  setActiveView: (view: NavigationView) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  queueStatus: QueueStatus | null;
  refreshQueueStatus: () => Promise<void>;
  settings: AppSettings | null;
  refreshSettings: () => Promise<void>;
  viewerTarget: PdfViewerTarget | null;
  openPdfViewer: (target: PdfViewerTarget) => void;
  closePdfViewer: () => void;
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
  switchStorageDirectory: (newDir: string) => Promise<void>;
  searchTriggerCounter: number;
  pendingSearchImagePath: string | null;
  setPendingSearchImagePath: (path: string | null) => void;
  pendingDxfDesign: DesignItem | null;
  openInDxfStudio: (design: DesignItem) => void;
  clearPendingDxfDesign: () => void;
  libraryRefreshKey: number;
  bumpLibraryRefresh: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [ready, setReady] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [api, setApi] = useState<DesignVaultApiClient | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [appVersion, setAppVersion] = useState('1.0.0');
  const [platform, setPlatform] = useState('win32');
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [activeView, setActiveView] = useState<NavigationView>('dashboard');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [queueStatus, setQueueStatus] = useState<QueueStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [viewerTarget, setViewerTarget] = useState<PdfViewerTarget | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [pendingSearchImagePath, setPendingSearchImagePath] = useState<string | null>(null);
  const [searchTriggerCounter, setSearchTriggerCounter] = useState(0);
  const [pendingDxfDesign, setPendingDxfDesign] = useState<DesignItem | null>(null);
  const [libraryRefreshKey, setLibraryRefreshKey] = useState(0);
  const prevRunningRef = useRef(false);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<ToastMessage, 'id'>) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setToasts((prev) => [...prev.slice(-4), { ...toast, id }]);
      window.setTimeout(() => {
        dismissToast(id);
      }, 4500);
    },
    [dismissToast],
  );

  const bumpLibraryRefresh = useCallback(() => {
    setLibraryRefreshKey((k) => k + 1);
  }, []);

  // Apply theme class to <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  // Bootstrap connection with Electron main process (or local dev fallback)
  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        if (window.designVault) {
          const cfg = await window.designVault.getBackendConfig();
          if (cancelled) return;
          setDataDir(cfg.dataDir);
          setAppVersion(cfg.appVersion);
          setPlatform(cfg.platform);
          setTheme(cfg.theme);

          if (!cfg.ready || !cfg.baseUrl || !cfg.token) {
            setConnectionError('Local Python processing engine is not running.');
            return;
          }

          const client = new DesignVaultApiClient(cfg.baseUrl, cfg.token);
          await client.health();
          if (cancelled) return;
          setApi(client);
          setReady(true);
        } else {
          // Pure browser preview fallback against default dev backend port
          const client = new DesignVaultApiClient('http://127.0.0.1:8765', '');
          await client.health();
          if (cancelled) return;
          setApi(client);
          setReady(true);
        }
      } catch (err) {
        if (!cancelled) {
          setConnectionError(
            err instanceof Error ? err.message : 'Failed to connect to local engine',
          );
        }
      }
    }

    void init();
    return () => {
      cancelled = true;
    };
  }, []);

  const refreshSettings = useCallback(async () => {
    if (!api) return;
    try {
      const s = await api.getSettings();
      setSettings(s);
    } catch {
      // Phase 2+ endpoint may not be mounted in Phase 1 health check
    }
  }, [api]);

  const refreshQueueStatus = useCallback(async () => {
    if (!api) return;
    try {
      const status = await api.getQueueStatus();
      setQueueStatus(status);
      if (prevRunningRef.current && !status.is_running) {
        bumpLibraryRefresh();
      }
      prevRunningRef.current = status.is_running;
    } catch {
      // ignore if queue endpoint not ready
    }
  }, [api, bumpLibraryRefresh]);

  useEffect(() => {
    if (!ready || !api) return;
    void refreshSettings();
    void refreshQueueStatus();
  }, [ready, api, refreshSettings, refreshQueueStatus]);

  // Poll queue status rapidly when processing, gently when idle
  useEffect(() => {
    if (!ready || !api) return;
    const intervalMs = queueStatus?.is_running ? 900 : 4000;
    const timer = window.setInterval(() => {
      void refreshQueueStatus();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [ready, api, queueStatus?.is_running, refreshQueueStatus]);

  const toggleTheme = useCallback(async () => {
    const next: 'light' | 'dark' = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    if (window.designVault) {
      try {
        await window.designVault.setTheme(next);
      } catch {
        // non-blocking
      }
    }
  }, [theme]);

  const switchStorageDirectory = useCallback(
    async (newDir: string) => {
      if (!window.designVault) {
        throw new Error('Storage directory switching requires desktop runtime.');
      }
      const res = await window.designVault.setStorageDir(newDir);
      setDataDir(res.dataDir);
      const client = new DesignVaultApiClient(res.baseUrl, res.token);
      setApi(client);
      await client.health();
      const s = await client.getSettings();
      setSettings(s);
      bumpLibraryRefresh();
      await refreshQueueStatus();
      pushToast({
        type: 'success',
        title: 'Storage Directory Updated',
        description: `DesignVault now stores data in ${res.dataDir}`,
      });
    },
    [bumpLibraryRefresh, pushToast, refreshQueueStatus],
  );

  const openPdfViewer = useCallback((target: PdfViewerTarget) => {
    setViewerTarget(target);
  }, []);

  const closePdfViewer = useCallback(() => {
    setViewerTarget(null);
  }, []);

  const openInDxfStudio = useCallback((design: DesignItem) => {
    setPendingDxfDesign(design);
    setActiveView('dxf');
  }, []);

  const clearPendingDxfDesign = useCallback(() => {
    setPendingDxfDesign(null);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      ready,
      connectionError,
      api,
      dataDir,
      appVersion,
      platform,
      theme,
      toggleTheme,
      activeView,
      setActiveView,
      sidebarCollapsed,
      setSidebarCollapsed,
      queueStatus,
      refreshQueueStatus,
      settings,
      refreshSettings,
      viewerTarget,
      openPdfViewer,
      closePdfViewer,
      toasts,
      pushToast,
      dismissToast,
      switchStorageDirectory,
      searchTriggerCounter,
      pendingSearchImagePath,
      setPendingSearchImagePath: (p: string | null) => {
        setPendingSearchImagePath(p);
        if (p) setSearchTriggerCounter((c) => c + 1);
      },
      pendingDxfDesign,
      openInDxfStudio,
      clearPendingDxfDesign,
      libraryRefreshKey,
      bumpLibraryRefresh,
    }),
    [
      ready,
      connectionError,
      api,
      dataDir,
      appVersion,
      platform,
      theme,
      toggleTheme,
      activeView,
      sidebarCollapsed,
      queueStatus,
      refreshQueueStatus,
      settings,
      refreshSettings,
      viewerTarget,
      openPdfViewer,
      closePdfViewer,
      toasts,
      pushToast,
      dismissToast,
      switchStorageDirectory,
      searchTriggerCounter,
      pendingSearchImagePath,
      pendingDxfDesign,
      openInDxfStudio,
      clearPendingDxfDesign,
      libraryRefreshKey,
      bumpLibraryRefresh,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return ctx;
}
