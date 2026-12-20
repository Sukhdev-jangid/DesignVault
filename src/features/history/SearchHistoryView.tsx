import React, { useCallback, useEffect, useState } from 'react';
import { History, Play, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useApp } from '@/store/AppContext';
import type { SearchHistoryEntry } from '@/types/api';
import { formatDateTime } from '@/utils/format';

export const SearchHistoryView: React.FC = () => {
  const { api, pushToast, setPendingSearchImagePath, setActiveView } = useApp();
  const [entries, setEntries] = useState<SearchHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const loadHistory = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    try {
      const list = await api.listSearchHistory(100);
      setEntries(list);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to Load History',
        description: err instanceof Error ? err.message : 'Unable to fetch search history',
      });
    } finally {
      setLoading(false);
    }
  }, [api, pushToast]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const handleDeleteEntry = async (id: number) => {
    if (!api) return;
    try {
      await api.deleteSearchHistory(id);
      setEntries((prev) => prev.filter((e) => e.id !== id));
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Delete Failed',
        description: err instanceof Error ? err.message : 'Unable to delete entry',
      });
    }
  };

  const handleClearAll = async () => {
    if (!api) return;
    try {
      await api.clearSearchHistory();
      setEntries([]);
      setConfirmClearOpen(false);
      pushToast({ type: 'info', title: 'Search History Cleared' });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Clear Failed',
        description: err instanceof Error ? err.message : 'Unable to clear history',
      });
    }
  };

  return (
    <div className="space-y-5">
      {entries.length > 0 ? (
        <div className="flex justify-between items-center">
          <p className="text-xs text-ink-secondary tabular-nums">
            {entries.length} recorded visual search{entries.length === 1 ? '' : 'es'}
          </p>
          <Button
            variant="secondary"
            size="sm"
            icon={<Trash2 className="w-3.5 h-3.5" />}
            onClick={() => setConfirmClearOpen(true)}
          >
            Clear History
          </Button>
        </div>
      ) : null}

      {loading ? (
        <Card className="space-y-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </Card>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<History className="w-5 h-5" />}
          title="No search history recorded"
          description="Every visual image search you run is logged locally so you can re-run or audit matches anytime."
          action={
            <Button variant="primary" size="sm" onClick={() => setActiveView('search')}>
              Run Image Search
            </Button>
          }
        />
      ) : (
        <Card padding="none" className="overflow-hidden divide-y divide-line">
          {entries.map((entry) => (
            <div
              key={entry.id}
              className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 hover:bg-surface-hover/40 transition-colors"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-14 h-14 rounded-lg border border-line bg-white flex items-center justify-center overflow-hidden p-1 shrink-0">
                  {api ? (
                    <img
                      src={api.getAssetUrl(entry.reference_image_path)}
                      alt="Search query"
                      className="max-w-full max-h-full object-contain"
                    />
                  ) : null}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-ink-primary tabular-nums">
                      {entry.results_count} matching result
                      {entry.results_count === 1 ? '' : 's'}
                    </span>
                    <Badge tone="neutral">
                      Threshold {entry.search_threshold.toFixed(0)}%
                    </Badge>
                  </div>
                  <div className="text-xs text-ink-muted tabular-nums mt-1">
                    {formatDateTime(entry.created_at)}
                  </div>
                  <div
                    className="text-[11px] text-ink-muted truncate max-w-md mt-0.5"
                    title={entry.reference_image_path}
                  >
                    {entry.reference_image_path}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Play className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setPendingSearchImagePath(entry.reference_image_path);
                    setActiveView('search');
                  }}
                >
                  Re-run Search
                </Button>
                <button
                  type="button"
                  onClick={() => void handleDeleteEntry(entry.id)}
                  className="p-2 rounded-lg text-ink-muted hover:text-red-600 hover:bg-surface-hover transition-colors"
                  title="Delete entry"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </Card>
      )}

      <ConfirmDialog
        open={confirmClearOpen}
        onClose={() => setConfirmClearOpen(false)}
        onConfirm={() => void handleClearAll()}
        title="Clear Search History?"
        description="This deletes all saved search history logs from the local database."
        confirmLabel="Clear History"
        danger
      />
    </div>
  );
};
