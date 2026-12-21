import React, { useCallback, useEffect, useState } from 'react';
import {
  Crop,
  Download,
  FileCode2,
  FileText,
  Grid2x2,
  Heart,
} from 'lucide-react';
import { DesignPreviewModal } from '@/components/designs/DesignPreviewModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { CardGridSkeleton } from '@/components/ui/Skeleton';
import { RegionEditorModal } from '@/features/designs/RegionEditorModal';
import { useApp } from '@/store/AppContext';
import type { DesignItem, PdfDocument, PdfPage } from '@/types/api';
import { exportDesignAsDxf } from '@/utils/dxfExportHelper';

export const AllDesignsView: React.FC = () => {
  const { api, pushToast, openPdfViewer, libraryRefreshKey, setActiveView } = useApp();

  const [pdfs, setPdfs] = useState<PdfDocument[]>([]);
  const [selectedPdfId, setSelectedPdfId] = useState<number | undefined>(undefined);
  const [pageNumberFilter, setPageNumberFilter] = useState<string>('');
  const [designs, setDesigns] = useState<DesignItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [previewDesign, setPreviewDesign] = useState<DesignItem | null>(null);

  // Region editor state
  const [editorPage, setEditorPage] = useState<PdfPage | null>(null);
  const [editorFilename, setEditorFilename] = useState('');

  const loadDesigns = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    try {
      const pageNum = pageNumberFilter.trim() ? Number(pageNumberFilter) : undefined;
      const res = await api.listDesigns({
        pdf_id: selectedPdfId,
        page_number: pageNum && Number.isFinite(pageNum) ? pageNum : undefined,
        limit: 120,
        offset: 0,
      });
      setDesigns(res.items);
      setTotal(res.total);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Failed to Load Designs',
        description: err instanceof Error ? err.message : 'Unable to query designs',
      });
    } finally {
      setLoading(false);
    }
  }, [api, selectedPdfId, pageNumberFilter, pushToast]);

  useEffect(() => {
    if (!api) return;
    api
      .listPdfs()
      .then((list) => setPdfs(list))
      .catch(() => setPdfs([]));
  }, [api, libraryRefreshKey]);

  useEffect(() => {
    void loadDesigns();
  }, [loadDesigns, libraryRefreshKey]);

  const handleToggleFavorite = async (design: DesignItem) => {
    if (!api) return;
    try {
      const next = !design.is_favorite;
      await api.toggleFavorite(design.id, next);
      setDesigns((prev) =>
        prev.map((d) => (d.id === design.id ? { ...d, is_favorite: next } : d)),
      );
      if (previewDesign?.id === design.id) {
        setPreviewDesign({ ...previewDesign, is_favorite: next });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Favorite Error',
        description: err instanceof Error ? err.message : 'Unable to update favorite',
      });
    }
  };

  const handleExport = async (design: DesignItem) => {
    if (!window.designVault) return;
    try {
      const base = design.pdf_filename.replace(/\.pdf$/i, '');
      const res = await window.designVault.exportFile(
        design.crop_image_path,
        `${base}_p${design.page_number}_d${design.design_number}.png`,
      );
      if (res.exported) {
        pushToast({
          type: 'success',
          title: 'Design Crop Exported',
          description: res.destination ?? undefined,
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Export Failed',
        description: err instanceof Error ? err.message : 'Unable to export image',
      });
    }
  };

  const handleOpenInPdf = (design: DesignItem) => {
    setPreviewDesign(null);
    openPdfViewer({
      pdfId: design.pdf_id,
      pdfFilename: design.pdf_filename,
      storedPdfPath: design.stored_pdf_path,
      originalPdfPath: design.original_pdf_path,
      pageNumber: design.page_number,
      highlightDesignId: design.id,
      highlightBox: design.bounding_box,
    });
  };

  const handleOpenRegionEditor = async (design: DesignItem) => {
    if (!api) return;
    try {
      const detail = await api.getPdfDetails(design.pdf_id);
      const pg = detail.pages.find((p) => p.id === design.page_id);
      if (!pg) return;
      setEditorFilename(detail.pdf.filename);
      setEditorPage(pg);
    } catch {
      pushToast({
        type: 'error',
        title: 'Unable to Open Region Editor',
      });
    }
  };

  return (
    <div className="space-y-5">
      <Card padding="sm" className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={selectedPdfId ?? ''}
            onChange={(e) =>
              setSelectedPdfId(e.target.value ? Number(e.target.value) : undefined)
            }
            className="h-9 px-3 rounded-lg bg-surface-canvas border border-line text-sm text-ink-primary max-w-[280px]"
            aria-label="Filter by PDF catalog"
          >
            <option value="">All PDF Catalogs</option>
            {pdfs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.filename} ({p.extracted_designs_count})
              </option>
            ))}
          </select>

          <input
            type="number"
            min={1}
            value={pageNumberFilter}
            onChange={(e) => setPageNumberFilter(e.target.value)}
            placeholder="Page #"
            className="w-24 h-9 px-3 rounded-lg bg-surface-canvas border border-line text-sm text-ink-primary tabular-nums"
          />
        </div>

        <div className="text-xs text-ink-secondary tabular-nums">
          Showing {designs.length} of {total.toLocaleString()} extracted designs
        </div>
      </Card>

      {loading ? (
        <CardGridSkeleton count={10} />
      ) : designs.length === 0 ? (
        <EmptyState
          icon={<Grid2x2 className="w-5 h-5" />}
          title="No extracted designs found"
          description="Import and index a PDF catalog to browse individual designs and fine-tune detection regions."
          action={
            <Button variant="primary" size="sm" onClick={() => setActiveView('library')}>
              Import PDF Catalog
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
          {designs.map((design) => (
            <Card
              key={design.id}
              padding="sm"
              className="flex flex-col justify-between gap-2.5 hover:border-line-strong transition-colors"
            >
              <button
                type="button"
                onClick={() => setPreviewDesign(design)}
                className="aspect-square w-full rounded-lg bg-white border border-line overflow-hidden flex items-center justify-center p-2 cursor-pointer"
              >
                {api ? (
                  <img
                    src={api.getAssetUrl(design.thumbnail_path, design.created_at)}
                    alt={`${design.pdf_filename} page ${design.page_number} design ${design.design_number}`}
                    className="max-w-full max-h-full object-contain"
                    loading="lazy"
                  />
                ) : null}
              </button>

              <div className="min-w-0">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-ink-primary tabular-nums">
                    Design #{design.design_number}
                  </span>
                  {design.is_manual ? <Badge tone="accent">Manual</Badge> : null}
                </div>
                <div
                  className="text-xs text-ink-secondary truncate mt-0.5"
                  title={design.pdf_filename}
                >
                  {design.pdf_filename}
                </div>
                <div className="text-[11px] text-ink-muted tabular-nums">
                  Page {design.page_number} · {design.bounding_box.w}×{design.bounding_box.h}
                </div>
              </div>

              <div className="flex items-center justify-between gap-1 pt-1 border-t border-line">
                <Button
                  variant="ghost"
                  size="sm"
                  className="px-2"
                  icon={<FileText className="w-3.5 h-3.5" />}
                  title="Open in PDF Viewer"
                  onClick={() => handleOpenInPdf(design)}
                >
                  PDF
                </Button>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleOpenRegionEditor(design)}
                    className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
                    title="Adjust page segmentation regions"
                  >
                    <Crop className="w-3.5 h-3.5" />
                  </button>
                  {api ? (
                    <button
                      type="button"
                      onClick={() => void exportDesignAsDxf(api, design, pushToast)}
                      className="p-1.5 rounded-md text-accent hover:bg-accent-soft transition-colors"
                      title="Export CNC .DXF"
                    >
                      <FileCode2 className="w-3.5 h-3.5" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleExport(design)}
                    className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
                    title="Export crop"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleFavorite(design)}
                    className="p-1.5 rounded-md text-ink-muted hover:text-red-500 hover:bg-surface-hover transition-colors"
                    title={design.is_favorite ? 'Remove favorite' : 'Save favorite'}
                  >
                    <Heart
                      className={`w-3.5 h-3.5 ${
                        design.is_favorite ? 'fill-red-500 text-red-500' : ''
                      }`}
                    />
                  </button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <DesignPreviewModal
        design={previewDesign}
        onClose={() => setPreviewDesign(null)}
        onToggleFavorite={(d) => void handleToggleFavorite(d)}
        onOpenInPdf={handleOpenInPdf}
        onSelectDesign={(d) => setPreviewDesign(d)}
      />

      <RegionEditorModal
        open={Boolean(editorPage)}
        page={editorPage}
        pdfFilename={editorFilename}
        onClose={() => setEditorPage(null)}
        onChanged={() => void loadDesigns()}
      />
    </div>
  );
};
