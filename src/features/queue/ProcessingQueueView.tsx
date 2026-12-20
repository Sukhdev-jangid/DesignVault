import React from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  RotateCcw,
  Square,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { useApp } from '@/store/AppContext';

function jobBadge(status: string) {
  switch (status) {
    case 'indexed':
      return <Badge tone="success">Indexed</Badge>;
    case 'processing':
      return <Badge tone="accent">Processing</Badge>;
    case 'queued':
      return <Badge tone="warning">Queued</Badge>;
    case 'partial_error':
      return <Badge tone="warning">Partial Error</Badge>;
    case 'failed':
      return <Badge tone="danger">Failed</Badge>;
    case 'cancelled':
      return <Badge tone="neutral">Cancelled</Badge>;
    default:
      return <Badge tone="neutral">{status}</Badge>;
  }
}

export const ProcessingQueueView: React.FC = () => {
  const { api, queueStatus, refreshQueueStatus, pushToast, setActiveView } = useApp();

  const handleCancel = async () => {
    if (!api) return;
    try {
      await api.cancelQueue();
      await refreshQueueStatus();
      pushToast({
        type: 'warning',
        title: 'Processing Cancelled',
        description: 'Active and queued PDF indexing jobs were cancelled.',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Cancel Failed',
        description: err instanceof Error ? err.message : 'Unable to cancel queue',
      });
    }
  };

  const handleRetryAll = async (pdfId?: number) => {
    if (!api) return;
    try {
      const res = await api.retryFailedProcessing(pdfId);
      await refreshQueueStatus();
      pushToast({
        type: res.requeued > 0 ? 'success' : 'info',
        title: res.requeued > 0 ? 'Jobs Re-queued' : 'Nothing to Retry',
        description:
          res.requeued > 0
            ? `Queued ${res.requeued} PDF${res.requeued === 1 ? '' : 's'} for processing.`
            : 'No failed, partial, or cancelled PDFs found.',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Retry Failed',
        description: err instanceof Error ? err.message : 'Unable to retry failed processing',
      });
    }
  };

  const current = queueStatus?.current_job;
  const queued = queueStatus?.queued_jobs ?? [];
  const recent = queueStatus?.recent_jobs ?? [];

  return (
    <div className="space-y-6">
      {/* Controls bar */}
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink-primary">
            Background Indexing Engine
          </h2>
          <p className="text-xs text-ink-muted mt-0.5">
            Renders pages via PyMuPDF, extracts individual designs via OpenCV, and builds
            offline search indexes without blocking the UI.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <Button
            variant="secondary"
            size="sm"
            icon={<RotateCcw className="w-3.5 h-3.5" />}
            onClick={() => void handleRetryAll()}
          >
            Retry Failed
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={!queueStatus?.is_running}
            icon={<Square className="w-3.5 h-3.5" />}
            onClick={() => void handleCancel()}
          >
            Cancel Processing
          </Button>
        </div>
      </Card>

      {/* Active Job */}
      {current ? (
        <Card className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <Activity className="w-5 h-5 text-accent animate-pulse shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-ink-primary truncate">
                  {current.filename}
                </div>
                <div className="text-xs text-ink-muted mt-0.5">
                  Status: {current.status}
                </div>
              </div>
            </div>
            <div className="text-lg font-semibold text-accent tabular-nums">
              {current.progress_percent.toFixed(1)}%
            </div>
          </div>

          <div className="w-full h-2.5 rounded-full bg-surface-subtle overflow-hidden">
            <div
              className="h-full bg-accent transition-[width] duration-200"
              style={{ width: `${Math.min(100, Math.max(0, current.progress_percent))}%` }}
            />
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="bg-surface-canvas border border-line rounded-lg p-3">
              <div className="text-ink-muted">Total Pages</div>
              <div className="text-base font-semibold tabular-nums mt-0.5">
                {current.total_pages}
              </div>
            </div>
            <div className="bg-surface-canvas border border-line rounded-lg p-3">
              <div className="text-ink-muted">Processed Pages</div>
              <div className="text-base font-semibold tabular-nums mt-0.5">
                {current.processed_pages}
              </div>
            </div>
            <div className="bg-surface-canvas border border-line rounded-lg p-3">
              <div className="text-ink-muted">Extracted Designs</div>
              <div className="text-base font-semibold tabular-nums mt-0.5">
                {current.extracted_designs}
              </div>
            </div>
            <div className="bg-surface-canvas border border-line rounded-lg p-3">
              <div className="text-ink-muted">Failed Pages</div>
              <div
                className={`text-base font-semibold tabular-nums mt-0.5 ${
                  current.failed_pages > 0 ? 'text-red-600 dark:text-red-400' : ''
                }`}
              >
                {current.failed_pages}
              </div>
            </div>
          </div>

          {current.failed_page_numbers.length > 0 ? (
            <div className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1.5">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>Failed pages: {current.failed_page_numbers.join(', ')}</span>
            </div>
          ) : null}
        </Card>
      ) : (
        <EmptyState
          icon={<CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />}
          title="Processing queue is idle"
          description="All imported PDF catalogs have finished processing. Import more PDFs or folders from the Library."
          action={
            <Button variant="primary" size="sm" onClick={() => setActiveView('library')}>
              Go to PDF Library
            </Button>
          }
        />
      )}

      {/* Pending queue */}
      {queued.length > 0 ? (
        <Card padding="none" className="overflow-hidden">
          <div className="px-5 py-3 border-b border-line text-sm font-semibold text-ink-primary">
            Queued PDFs ({queued.length})
          </div>
          <div className="divide-y divide-line">
            {queued.map((job) => (
              <div
                key={job.pdf_id}
                className="px-5 py-3 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Clock className="w-4 h-4 text-ink-muted shrink-0" />
                  <span className="text-sm font-medium truncate">{job.filename}</span>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-xs text-ink-muted tabular-nums">
                    {job.total_pages} pages
                  </span>
                  {jobBadge(job.status)}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {/* Recent jobs */}
      {recent.length > 0 ? (
        <Card padding="none" className="overflow-hidden">
          <div className="px-5 py-3 border-b border-line text-sm font-semibold text-ink-primary">
            Recent Processing Runs
          </div>
          <div className="divide-y divide-line">
            {recent.map((job, idx) => (
              <div
                key={`${job.pdf_id}-${idx}`}
                className="px-5 py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink-primary truncate">
                    {job.filename}
                  </div>
                  <div className="text-xs text-ink-muted tabular-nums mt-0.5">
                    {job.processed_pages}/{job.total_pages} pages · {job.extracted_designs}{' '}
                    designs extracted
                    {job.failed_pages > 0
                      ? ` · Failed pages: ${job.failed_page_numbers.join(', ')}`
                      : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {jobBadge(job.status)}
                  {job.status === 'failed' ||
                  job.status === 'partial_error' ||
                  job.status === 'cancelled' ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RotateCcw className="w-3.5 h-3.5" />}
                      onClick={() => void handleRetryAll(job.pdf_id)}
                    >
                      Retry
                    </Button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}
    </div>
  );
};
