import React, { useCallback, useEffect, useState } from 'react';
import {
  Crop,
  Eye,
  FilePlus2,
  FolderInput,
  FolderOpen,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Modal } from '@/components/ui/Modal';
import { Skeleton } from '@/components/ui/Skeleton';
import { RegionEditorModal } from '@/features/designs/RegionEditorModal';
import { useApp } from '@/store/AppContext';
import type { PdfDocument, PdfPage } from '@/types/api';
import { formatBytes, formatDateTime } from '@/utils/format';
import { runPdfImport } from '@/utils/importHelper';

function pdfStatusBadge(status: string) {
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

export const PdfLibraryView: React.FC = () => {
  const {
    api,
    pushToast,
    openPdfViewer,
    refreshQueueStatus,
    libraryRefreshKey,
    bumpLibraryRefresh,
  } = useApp();

  const [pdfs, setPdfs] = useState<PdfDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Details & page inspector modal
  const [detailPdf, setDetailPdf] = useState<PdfDocument | null>(null);
  const [detailPages, setDetailPages] = useState<PdfPage[]>([]);
  const [loadingDetails, setLoadingDetails] = useState(false);

  // Region editor modal
  const [editingPage, setEditingPage] = useState<PdfPage | null>(null);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<PdfDocument | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchPdfs = useCallback(async () => {
    if (!api) return;
    try {
      const items = await api.listPdfs({
        search: searchQuery || undefined,
        status: statusFilter,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
      });
      setPdfs(items);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to Load Library',
        description: err instanceof Error ? err.message : 'Unable to fetch PDF list',
      });
    } finally {
      setLoading(false);
    }
  }, [api, searchQuery, statusFilter, dateFrom, dateTo, pushToast]);

  useEffect(() => {
    void fetchPdfs();
  }, [fetchPdfs, libraryRefreshKey]);

  const handleImportFiles = async () => {
    if (!api || !window.designVault) return;
    setImporting(true);
    try {
      const files = await window.designVault.selectPdfs();
      await runPdfImport(api, files, pushToast, () => {
        void refreshQueueStatus();
        void fetchPdfs();
      });
    } finally {
      setImporting(false);
    }
  };

  const handleImportFolder = async () => {
    if (!api || !window.designVault) return;
    setImporting(true);
    try {
      const folder = await window.designVault.selectFolder('Import Folder of PDF Catalogs');
      if (!folder) return;
      const files = await window.designVault.scanPdfFolder(folder);
      if (files.length === 0) {
        pushToast({
          type: 'warning',
          title: 'No PDFs Found',
          description: `No .pdf files found inside ${folder}`,
        });
        return;
      }
      await runPdfImport(api, files, pushToast, () => {
        void refreshQueueStatus();
        void fetchPdfs();
      });
    } finally {
      setImporting(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (!api || !window.designVault) return;
    const rawFiles = Array.from(e.dataTransfer.files);
    const paths = rawFiles
      .map((f) => window.designVault?.getDroppedFilePath(f) ?? '')
      .filter(Boolean);

    if (paths.length === 0) return;
    setImporting(true);
    try {
      const validPdfs = await window.designVault.validatePdfPaths(paths);
      if (validPdfs.length === 0) {
        pushToast({
          type: 'warning',
          title: 'No PDF Files Found',
          description: 'Drop .pdf catalog files or folders containing PDFs.',
        });
        return;
      }
      await runPdfImport(api, validPdfs, pushToast, () => {
        void refreshQueueStatus();
        void fetchPdfs();
      });
    } finally {
      setImporting(false);
    }
  };

  const openDetails = async (pdf: PdfDocument) => {
    if (!api) return;
    setDetailPdf(pdf);
    setLoadingDetails(true);
    try {
      const data = await api.getPdfDetails(pdf.id);
      setDetailPdf(data.pdf);
      setDetailPages(data.pages);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Unable to Load PDF Details',
        description: err instanceof Error ? err.message : 'Error reading pages',
      });
    } finally {
      setLoadingDetails(false);
    }
  };

  const handleReindex = async (pdf: PdfDocument) => {
    if (!api) return;
    try {
      await api.reindexPdf(pdf.id);
      await refreshQueueStatus();
      void fetchPdfs();
      pushToast({
        type: 'info',
        title: 'Re-indexing Queued',
        description: `${pdf.filename} queued for fresh segmentation and feature extraction.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Re-index Failed',
        description: err instanceof Error ? err.message : 'Unable to re-index PDF',
      });
    }
  };

  const confirmDelete = async () => {
    if (!api || !deleteTarget) return;
    setDeleting(true);
    try {
      await api.deletePdf(deleteTarget.id);
      if (detailPdf?.id === deleteTarget.id) setDetailPdf(null);
      setDeleteTarget(null);
      bumpLibraryRefresh();
      void fetchPdfs();
      pushToast({
        type: 'info',
        title: 'PDF Deleted',
        description: `${deleteTarget.filename} and its extracted designs were removed.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Delete Failed',
        description: err instanceof Error ? err.message : 'Unable to delete PDF',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="space-y-5"
      onDragOver={(e) => {
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={(e) => void handleDrop(e)}
    >
      {/* Drag & Drop Import Zone */}
      <div
        className={`border-2 border-dashed rounded-xl p-5 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4 ${
          dragActive
            ? 'border-accent bg-accent-soft/40'
            : 'border-line-strong bg-surface-panel'
        }`}
      >
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-accent-soft text-accent flex items-center justify-center shrink-0">
            <Upload className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-ink-primary">
              Import PDF Design Catalogs
            </h2>
            <p className="text-xs text-ink-secondary mt-0.5">
              Drag and drop PDF files or entire folders here. Original files are archived
              locally and deduplicated by SHA-256 hash.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Button
            variant="primary"
            icon={<FilePlus2 className="w-4 h-4" />}
            loading={importing}
            onClick={() => void handleImportFiles()}
          >
            Import PDFs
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
      </div>

      {/* Filters toolbar */}
      <Card padding="sm" className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search PDFs by filename..."
            className="w-full h-9 pl-9 pr-3 rounded-lg bg-surface-canvas border border-line text-sm text-ink-primary placeholder:text-ink-muted"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-9 px-3 rounded-lg bg-surface-canvas border border-line text-sm text-ink-primary"
          aria-label="Filter by status"
        >
          <option value="all">All Statuses</option>
          <option value="indexed">Indexed</option>
          <option value="processing">Processing</option>
          <option value="queued">Queued</option>
          <option value="partial_error">Partial Error</option>
          <option value="failed">Failed</option>
          <option value="cancelled">Cancelled</option>
        </select>

        <div className="flex items-center gap-2 text-xs text-ink-secondary">
          <span>From</span>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="h-9 px-2.5 rounded-lg bg-surface-canvas border border-line text-xs text-ink-primary"
          />
          <span>To</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="h-9 px-2.5 rounded-lg bg-surface-canvas border border-line text-xs text-ink-primary"
          />
        </div>
      </Card>

      {/* Catalog Table */}
      <Card padding="none" className="overflow-hidden">
        {loading ? (
          <div className="p-5 space-y-3">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : pdfs.length === 0 ? (
          <div className="p-8">
            <EmptyState
              icon={<FolderOpen className="w-5 h-5" />}
              title="No matching PDFs in library"
              description="Import multi-page PDF catalogs or adjust your search and status filters."
              action={
                <Button variant="primary" size="sm" onClick={() => void handleImportFiles()}>
                  Import PDF Catalogs
                </Button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-line bg-surface-subtle/60 text-xs font-medium text-ink-secondary">
                  <th className="py-3 px-4">Catalog File</th>
                  <th className="py-3 px-3">Pages</th>
                  <th className="py-3 px-3">Designs</th>
                  <th className="py-3 px-3">Size</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Imported</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line text-sm">
                {pdfs.map((pdf) => (
                  <tr
                    key={pdf.id}
                    className="hover:bg-surface-hover/40 transition-colors"
                  >
                    <td className="py-3 px-4 max-w-[300px]">
                      <div className="font-medium text-ink-primary truncate">
                        {pdf.filename}
                      </div>
                      <div
                        className="text-xs text-ink-muted truncate"
                        title={pdf.original_path}
                      >
                        {pdf.original_path}
                      </div>
                    </td>
                    <td className="py-3 px-3 tabular-nums text-ink-secondary text-xs">
                      {pdf.processed_pages}/{pdf.total_pages}
                    </td>
                    <td className="py-3 px-3 tabular-nums font-medium text-ink-primary text-xs">
                      {pdf.extracted_designs_count}
                    </td>
                    <td className="py-3 px-3 tabular-nums text-ink-secondary text-xs">
                      {formatBytes(pdf.file_size)}
                    </td>
                    <td className="py-3 px-3">{pdfStatusBadge(pdf.processing_status)}</td>
                    <td className="py-3 px-3 tabular-nums text-ink-muted text-xs whitespace-nowrap">
                      {formatDateTime(pdf.imported_at)}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Eye className="w-3.5 h-3.5" />}
                          onClick={() =>
                            openPdfViewer({
                              pdfId: pdf.id,
                              pdfFilename: pdf.filename,
                              storedPdfPath: pdf.stored_path,
                              originalPdfPath: pdf.original_path,
                              pageNumber: 1,
                            })
                          }
                        >
                          Preview
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Crop className="w-3.5 h-3.5" />}
                          onClick={() => void openDetails(pdf)}
                        >
                          Pages
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          title="Re-index PDF"
                          icon={<RefreshCw className="w-3.5 h-3.5" />}
                          onClick={() => void handleReindex(pdf)}
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          title="Delete PDF"
                          className="text-red-600 hover:text-red-700"
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                          onClick={() => setDeleteTarget(pdf)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* PDF Details & Page Inspector Modal */}
      <Modal
        open={Boolean(detailPdf)}
        onClose={() => setDetailPdf(null)}
        title={detailPdf?.filename ?? 'PDF Details'}
        subtitle={detailPdf ? `SHA-256: ${detailPdf.file_hash.slice(0, 16)}… · ${detailPdf.original_path}` : undefined}
        maxWidthClass="max-w-5xl"
        headerActions={
          detailPdf ? (
            <Button
              variant="primary"
              size="sm"
              icon={<Eye className="w-3.5 h-3.5" />}
              onClick={() =>
                openPdfViewer({
                  pdfId: detailPdf.id,
                  pdfFilename: detailPdf.filename,
                  storedPdfPath: detailPdf.stored_path,
                  originalPdfPath: detailPdf.original_path,
                  pageNumber: 1,
                })
              }
            >
              Open PDF Viewer
            </Button>
          ) : null
        }
      >
        <div className="p-5 space-y-4">
          {loadingDetails ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Skeleton className="h-44" />
              <Skeleton className="h-44" />
              <Skeleton className="h-44" />
              <Skeleton className="h-44" />
            </div>
          ) : detailPages.length === 0 ? (
            <p className="text-sm text-ink-muted">No pages indexed yet.</p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
              {detailPages.map((pg) => (
                <div
                  key={pg.id}
                  className="bg-surface-canvas border border-line rounded-xl p-2.5 flex flex-col gap-2"
                >
                  <div className="aspect-[3/4] bg-white rounded-lg border border-line overflow-hidden flex items-center justify-center">
                    {pg.thumbnail_path && api ? (
                      <img
                        src={api.getAssetUrl(pg.thumbnail_path)}
                        alt={`Page ${pg.page_number}`}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-ink-muted">Pending</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-ink-primary tabular-nums">
                      Page {pg.page_number}
                    </span>
                    <Badge tone="neutral">{pg.designs_count} designs</Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!pg.rendered_image_path}
                      onClick={() => setEditingPage(pg)}
                    >
                      Fix Regions
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (!detailPdf) return;
                        openPdfViewer({
                          pdfId: detailPdf.id,
                          pdfFilename: detailPdf.filename,
                          storedPdfPath: detailPdf.stored_path,
                          originalPdfPath: detailPdf.original_path,
                          pageNumber: pg.page_number,
                        });
                      }}
                    >
                      View Page
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* Manual Design Segmentation Editor */}
      <RegionEditorModal
        open={Boolean(editingPage)}
        page={editingPage}
        pdfFilename={detailPdf?.filename ?? ''}
        onClose={() => setEditingPage(null)}
        onChanged={() => {
          if (detailPdf) void openDetails(detailPdf);
          void fetchPdfs();
        }}
      />

      {/* Delete confirmation */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
        title="Delete PDF Catalog?"
        description={`Are you sure you want to delete "${deleteTarget?.filename}"? This removes the archived PDF copy and all ${deleteTarget?.extracted_designs_count ?? 0} extracted design crops from DesignVault. Your original file outside DesignVault is never touched.`}
        confirmLabel="Delete Catalog"
        danger
        loading={deleting}
      />
    </div>
  );
};
