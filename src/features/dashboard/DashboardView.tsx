import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Clock,
  FileText,
  FolderInput,
  Grid2x2,
  HardDrive,
  ImagePlus,
  Layers,
  Search,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useApp } from '@/store/AppContext';
import type { DashboardSummary, PdfDocument } from '@/types/api';
import { formatBytes, formatDateTime } from '@/utils/format';
import { runPdfImport } from '@/utils/importHelper';

function statusBadge(status: string) {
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

export const DashboardView: React.FC = () => {
  const {
    api,
    setActiveView,
    openPdfViewer,
    pushToast,
    refreshQueueStatus,
    libraryRefreshKey,
    setPendingSearchImagePath,
  } = useApp();

  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);

  const fetchSummary = useCallback(async () => {
    if (!api) return;
    try {
      const data = await api.getDashboard();
      setSummary(data);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Dashboard Load Failed',
        description: err instanceof Error ? err.message : 'Unable to read summary',
      });
    } finally {
      setLoading(false);
    }
  }, [api, pushToast]);

  useEffect(() => {
    void fetchSummary();
  }, [fetchSummary, libraryRefreshKey]);

  const handleImportPdfs = async () => {
    if (!api || !window.designVault) {
      setActiveView('library');
      return;
    }
    setImporting(true);
    try {
      const paths = await window.designVault.selectPdfs();
      await runPdfImport(api, paths, pushToast, () => {
        void refreshQueueStatus();
        void fetchSummary();
      });
    } finally {
      setImporting(false);
    }
  };

  const handleImportFolder = async () => {
    if (!api || !window.designVault) {
      setActiveView('library');
      return;
    }
    setImporting(true);
    try {
      const folder = await window.designVault.selectFolder('Import Folder of PDF Catalogs');
      if (!folder) return;
      const pdfs = await window.designVault.scanPdfFolder(folder);
      if (pdfs.length === 0) {
        pushToast({
          type: 'warning',
          title: 'No PDF Files Found',
          description: `No .pdf files were found inside ${folder}`,
        });
        return;
      }
      await runPdfImport(api, pdfs, pushToast, () => {
        void refreshQueueStatus();
        void fetchSummary();
      });
    } finally {
      setImporting(false);
    }
  };

  const handlePreviewPdf = (pdf: PdfDocument) => {
    openPdfViewer({
      pdfId: pdf.id,
      pdfFilename: pdf.filename,
      storedPdfPath: pdf.stored_path,
      originalPdfPath: pdf.original_path,
      pageNumber: 1,
    });
  };

  const stats = [
    {
      label: 'Total PDF Files',
      value: summary ? summary.total_pdfs.toLocaleString() : '—',
      sub: summary ? `${summary.indexed_pdfs} indexed` : '',
      icon: FileText,
    },
    {
      label: 'Total Indexed Pages',
      value: summary ? summary.total_pages.toLocaleString() : '—',
      sub: 'Multi-page A4 catalogs',
      icon: Layers,
    },
    {
      label: 'Total Extracted Designs',
      value: summary ? summary.total_designs.toLocaleString() : '—',
      sub: summary ? `${summary.total_favorites} favorited` : '',
      icon: Grid2x2,
    },
    {
      label: 'Total Storage Used',
      value: summary ? formatBytes(summary.total_storage_bytes) : '—',
      sub: summary?.storage_dir ?? 'Local DesignVaultData',
      icon: HardDrive,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Quick actions banner */}
      <Card className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-ink-primary">
            Offline Visual Catalog Workspace
          </h2>
          <p className="text-sm text-ink-secondary">
            Import multi-page PDF catalogs, extract every design automatically, and match photos
            locally with OpenCV.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Button
            variant="primary"
            icon={<ImagePlus className="w-4 h-4" />}
            onClick={() => setActiveView('search')}
          >
            Quick Search
          </Button>
          <Button
            variant="secondary"
            icon={<FileText className="w-4 h-4" />}
            loading={importing}
            onClick={() => void handleImportPdfs()}
          >
            Import PDF
          </Button>
          <Button
            variant="secondary"
            icon={<FolderInput className="w-4 h-4" />}
            loading={importing}
            onClick={() => void handleImportFolder()}
          >
            Import Folder
          </Button>
        </div>
      </Card>

      {/* KPI cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((item) => {
          const Icon = item.icon;
          return (
            <Card key={item.label} padding="md">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-ink-secondary">
                    {item.label}
                  </div>
                  {loading ? (
                    <Skeleton className="h-7 w-20 mt-2" />
                  ) : (
                    <div className="text-2xl font-semibold text-ink-primary tabular-nums mt-1.5">
                      {item.value}
                    </div>
                  )}
                  <div
                    className="text-xs text-ink-muted truncate mt-1"
                    title={item.sub}
                  >
                    {item.sub}
                  </div>
                </div>
                <div className="w-9 h-9 rounded-lg bg-surface-subtle border border-line flex items-center justify-center text-ink-secondary shrink-0">
                  <Icon className="w-4 h-4" />
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      {/* Recent PDFs and Recent Searches */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card padding="none" className="overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink-primary">
              Recent Imported PDFs
            </h3>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setActiveView('library')}
              icon={<ArrowRight className="w-3.5 h-3.5" />}
            >
              View Library
            </Button>
          </div>
          <div className="divide-y divide-line">
            {loading ? (
              <div className="p-5 space-y-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : !summary || summary.recent_pdfs.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<FileText className="w-5 h-5" />}
                  title="No PDF catalogs imported yet"
                  description="Import one or more A4 design PDF catalogs to automatically extract and index every motif."
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => void handleImportPdfs()}
                    >
                      Import First PDF
                    </Button>
                  }
                />
              </div>
            ) : (
              summary.recent_pdfs.map((pdf) => (
                <div
                  key={pdf.id}
                  className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-surface-hover/50 transition-colors"
                >
                  <div className="min-w-0">
                    <button
                      type="button"
                      onClick={() => handlePreviewPdf(pdf)}
                      className="text-sm font-medium text-ink-primary hover:text-accent truncate block text-left"
                    >
                      {pdf.filename}
                    </button>
                    <div className="text-xs text-ink-muted tabular-nums mt-0.5">
                      {pdf.total_pages} pages · {pdf.extracted_designs_count} designs ·{' '}
                      {formatBytes(pdf.file_size)} · {formatDateTime(pdf.imported_at)}
                    </div>
                  </div>
                  <div className="shrink-0">{statusBadge(pdf.processing_status)}</div>
                </div>
              ))
            )}
          </div>
        </Card>

        <Card padding="none" className="overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-line flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink-primary">
              Recent Image Searches
            </h3>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setActiveView('history')}
              icon={<ArrowRight className="w-3.5 h-3.5" />}
            >
              View History
            </Button>
          </div>
          <div className="divide-y divide-line">
            {loading ? (
              <div className="p-5 space-y-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : !summary || summary.recent_searches.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Search className="w-5 h-5" />}
                  title="No visual searches yet"
                  description="Upload, drop, or paste a reference design image to locate matching catalog pages."
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => setActiveView('search')}
                    >
                      Open Image Search
                    </Button>
                  }
                />
              </div>
            ) : (
              summary.recent_searches.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    setPendingSearchImagePath(entry.reference_image_path);
                    setActiveView('search');
                  }}
                  className="w-full px-5 py-3 flex items-center justify-between gap-3 hover:bg-surface-hover/50 transition-colors text-left"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-lg border border-line bg-white overflow-hidden flex items-center justify-center shrink-0">
                      {api ? (
                        <img
                          src={api.getAssetUrl(entry.reference_image_path)}
                          alt="Query thumbnail"
                          className="max-w-full max-h-full object-contain"
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-ink-primary tabular-nums">
                        {entry.results_count} match
                        {entry.results_count === 1 ? '' : 'es'} found
                      </div>
                      <div className="text-xs text-ink-muted flex items-center gap-2 tabular-nums mt-0.5">
                        <span>Threshold {entry.search_threshold.toFixed(0)}%</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3" />
                          {formatDateTime(entry.created_at)}
                        </span>
                      </div>
                    </div>
                  </div>
                  <Badge tone="neutral">Re-run</Badge>
                </button>
              ))
            )}
          </div>
        </Card>
      </div>
    </div>
  );
};
