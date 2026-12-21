import React from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Sidebar } from '@/components/layout/Sidebar';
import { ToastContainer } from '@/components/layout/ToastContainer';
import { TopBar } from '@/components/layout/TopBar';
import { PdfViewerModal } from '@/components/pdf/PdfViewerModal';
import { Card } from '@/components/ui/Card';
import { DashboardView } from '@/features/dashboard/DashboardView';
import { AllDesignsView } from '@/features/designs/AllDesignsView';
import { DxfConverterView } from '@/features/dxf/DxfConverterView';
import { FavoritesView } from '@/features/favorites/FavoritesView';
import { SearchHistoryView } from '@/features/history/SearchHistoryView';
import { PdfLibraryView } from '@/features/library/PdfLibraryView';
import { ProcessingQueueView } from '@/features/queue/ProcessingQueueView';
import { ImageSearchView } from '@/features/search/ImageSearchView';
import { SettingsView } from '@/features/settings/SettingsView';
import { AppProvider, useApp } from '@/store/AppContext';
import { runPdfImport } from '@/utils/importHelper';

const AppShell: React.FC = () => {
  const {
    ready,
    connectionError,
    activeView,
    setActiveView,
    api,
    pushToast,
    refreshQueueStatus,
    bumpLibraryRefresh,
  } = useApp();

  const handleQuickImport = async () => {
    if (!api || !window.designVault) {
      setActiveView('library');
      return;
    }
    const files = await window.designVault.selectPdfs();
    if (files.length === 0) return;
    await runPdfImport(api, files, pushToast, () => {
      void refreshQueueStatus();
      bumpLibraryRefresh();
      setActiveView('queue');
    });
  };

  if (connectionError) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-surface-canvas p-6">
        <Card className="max-w-md w-full space-y-3">
          <div className="flex items-center gap-2.5 text-red-600 dark:text-red-400">
            <AlertTriangle className="w-5 h-5" />
            <h1 className="text-base font-semibold">Local Engine Unavailable</h1>
          </div>
          <p className="text-sm text-ink-secondary">{connectionError}</p>
        </Card>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center bg-surface-canvas gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-accent" />
        <div className="text-sm font-medium text-ink-primary">
          Starting DesignVault Local Processing Engine...
        </div>
        <div className="text-xs text-ink-muted">
          Initializing local SQLite database and OpenCV runtime
        </div>
      </div>
    );
  }

  const renderView = () => {
    switch (activeView) {
      case 'dashboard':
        return <DashboardView />;
      case 'library':
        return <PdfLibraryView />;
      case 'search':
        return <ImageSearchView />;
      case 'dxf':
        return <DxfConverterView />;
      case 'designs':
        return <AllDesignsView />;
      case 'favorites':
        return <FavoritesView />;
      case 'history':
        return <SearchHistoryView />;
      case 'queue':
        return <ProcessingQueueView />;
      case 'settings':
        return <SettingsView />;
    }
  };

  return (
    <div className="h-screen w-full flex bg-surface-canvas text-ink-primary overflow-hidden">
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <TopBar onQuickImport={() => void handleQuickImport()} />
        <main className="flex-1 overflow-y-auto p-6">
          <div className="max-w-[1440px] mx-auto">{renderView()}</div>
        </main>
      </div>
      <PdfViewerModal />
      <ToastContainer />
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
};

export default App;
