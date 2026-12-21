import React from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  FolderOpen,
  Grid2x2,
  Heart,
  History,
  ImagePlus,
  LayoutDashboard,
  Lock,
  Settings,
} from 'lucide-react';
import { useApp } from '@/store/AppContext';
import type { NavigationView } from '@/types/api';

interface NavItem {
  id: NavigationView;
  label: string;
  icon: React.FC<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'library', label: 'PDF Library', icon: FolderOpen },
  { id: 'search', label: 'Image Search', icon: ImagePlus },
  { id: 'dxf', label: 'DXF Converter', icon: FileCode2 },
  { id: 'designs', label: 'All Designs', icon: Grid2x2 },
  { id: 'favorites', label: 'Favorites', icon: Heart },
  { id: 'history', label: 'Search History', icon: History },
  { id: 'queue', label: 'Processing Queue', icon: Activity },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const Sidebar: React.FC = () => {
  const {
    activeView,
    setActiveView,
    sidebarCollapsed,
    setSidebarCollapsed,
    queueStatus,
    appVersion,
  } = useApp();

  const pendingQueueCount =
    (queueStatus?.current_job ? 1 : 0) + (queueStatus?.queued_jobs.length ?? 0);

  return (
    <aside
      className={`bg-surface-sidebar border-r border-line flex flex-col shrink-0 transition-[width] duration-150 ${
        sidebarCollapsed ? 'w-[68px]' : 'w-[236px]'
      }`}
    >
      {/* Brand header */}
      <div className="h-14 px-3.5 border-b border-line flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-accent text-white flex items-center justify-center shrink-0 shadow-sm">
            <svg
              viewBox="0 0 24 24"
              className="w-4 h-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="3" y="3" width="8" height="8" rx="1.5" />
              <rect x="13" y="3" width="8" height="8" rx="1.5" />
              <rect x="3" y="13" width="8" height="8" rx="1.5" />
              <circle cx="17" cy="17" r="3.5" />
            </svg>
          </div>
          {!sidebarCollapsed ? (
            <div className="min-w-0">
              <div className="text-sm font-semibold text-ink-primary tracking-tight truncate">
                DesignVault
              </div>
              <div className="text-[11px] text-ink-muted truncate">
                Visual Catalog Engine
              </div>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setSidebarCollapsed((c) => !c)}
          className="w-7 h-7 rounded-md inline-flex items-center justify-center text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors shrink-0"
          title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {sidebarCollapsed ? (
            <ChevronRight className="w-4 h-4" />
          ) : (
            <ChevronLeft className="w-4 h-4" />
          )}
        </button>
      </div>

      {/* Main navigation */}
      <nav className="flex-1 p-2.5 space-y-1 overflow-y-auto" aria-label="Main navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveView(item.id)}
              title={sidebarCollapsed ? item.label : undefined}
              className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-2 rounded-lg text-sm font-medium transition-colors duration-150 ${
                isActive
                  ? 'bg-accent-soft text-accent-ink'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-accent' : 'text-ink-muted'
                  }`}
                />
                {!sidebarCollapsed ? <span className="truncate">{item.label}</span> : null}
              </span>
              {item.id === 'queue' && pendingQueueCount > 0 ? (
                <span
                  className={`text-[11px] font-semibold px-1.5 py-0.5 rounded-full tabular-nums ${
                    isActive
                      ? 'bg-accent text-white'
                      : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {pendingQueueCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* Local-only offline badge */}
      <div className="p-3 border-t border-line">
        <div
          className={`flex items-center gap-2 rounded-lg bg-surface-panel border border-line px-2.5 py-2 ${
            sidebarCollapsed ? 'justify-center' : ''
          }`}
          title="100% offline processing — no cloud calls or AI APIs"
        >
          <Lock className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          {!sidebarCollapsed ? (
            <div className="min-w-0 flex-1 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-secondary truncate">
                Offline Local
              </span>
              <span className="text-[11px] text-ink-muted tabular-nums">
                v{appVersion}
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </aside>
  );
};
