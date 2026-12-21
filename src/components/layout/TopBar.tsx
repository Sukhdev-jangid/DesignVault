import React from 'react';
import {
  Activity,
  FilePlus2,
  ImagePlus,
  Moon,
  Sun,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { useApp } from '@/store/AppContext';
import type { NavigationView } from '@/types/api';

const VIEW_META: Record<NavigationView, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Dashboard',
    subtitle: 'Overview of indexed PDF catalogs, designs, and recent activity',
  },
  library: {
    title: 'PDF Library',
    subtitle: 'Import, organize, preview, and manage multi-page design catalogs',
  },
  search: {
    title: 'Visual Image Search',
    subtitle: 'Find matching catalog designs offline using OpenCV feature & shape matching',
  },
  dxf: {
    title: 'CNC DXF Studio',
    subtitle: 'Convert PNG/JPG artwork or catalog designs into AutoCAD .DXF CNC vector files',
  },
  designs: {
    title: 'All Designs',
    subtitle: 'Browse extracted design crops and refine page region boundaries',
  },
  favorites: {
    title: 'Favorites',
    subtitle: 'Saved designs pinned for fast studio reference and export',
  },
  history: {
    title: 'Search History',
    subtitle: 'Review and re-run past visual reference searches',
  },
  queue: {
    title: 'Processing Queue',
    subtitle: 'Live page rendering, segmentation, and feature indexing progress',
  },
  settings: {
    title: 'Settings',
    subtitle: 'Configure storage location, matching calibration, and database backups',
  },
};

export const TopBar: React.FC<{ onQuickImport?: () => void }> = ({ onQuickImport }) => {
  const { activeView, setActiveView, theme, toggleTheme, queueStatus } = useApp();
  const meta = VIEW_META[activeView];
  const currentJob = queueStatus?.current_job;

  return (
    <header className="h-14 px-6 bg-surface-panel border-b border-line flex items-center justify-between gap-4 shrink-0">
      <div className="min-w-0">
        <h1 className="text-base font-semibold text-ink-primary leading-tight truncate">
          {meta.title}
        </h1>
        <p className="text-xs text-ink-muted truncate">{meta.subtitle}</p>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {currentJob ? (
          <button
            type="button"
            onClick={() => setActiveView('queue')}
            className="hidden md:inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-accent-soft text-accent-ink text-xs font-medium hover:opacity-90 transition-opacity"
          >
            <Activity className="w-3.5 h-3.5 animate-pulse" />
            <span className="max-w-[160px] truncate">{currentJob.filename}</span>
            <span className="tabular-nums font-semibold">
              {currentJob.progress_percent.toFixed(0)}%
            </span>
          </button>
        ) : null}

        <Button
          variant="secondary"
          size="sm"
          icon={<ImagePlus className="w-3.5 h-3.5" />}
          onClick={() => setActiveView('search')}
        >
          Quick Search
        </Button>

        <Button
          variant="primary"
          size="sm"
          icon={<FilePlus2 className="w-3.5 h-3.5" />}
          onClick={() => {
            if (onQuickImport) onQuickImport();
            else setActiveView('library');
          }}
        >
          Import PDF
        </Button>

        <button
          type="button"
          onClick={() => void toggleTheme()}
          className="w-8 h-8 rounded-lg border border-line bg-surface-panel text-ink-secondary hover:text-ink-primary hover:bg-surface-hover inline-flex items-center justify-center transition-colors"
          title={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
          aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
        >
          {theme === 'light' ? (
            <Moon className="w-4 h-4" />
          ) : (
            <Sun className="w-4 h-4" />
          )}
        </button>
      </div>
    </header>
  );
};
