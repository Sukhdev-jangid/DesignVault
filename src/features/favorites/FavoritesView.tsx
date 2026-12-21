import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileCode2, FileText, Heart, Trash2 } from 'lucide-react';
import { DesignPreviewModal } from '@/components/designs/DesignPreviewModal';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { CardGridSkeleton } from '@/components/ui/Skeleton';
import { useApp } from '@/store/AppContext';
import type { DesignItem, FavoriteItem } from '@/types/api';
import { exportDesignAsDxf } from '@/utils/dxfExportHelper';
import { formatDateTime } from '@/utils/format';

export const FavoritesView: React.FC = () => {
  const { api, pushToast, openPdfViewer, setActiveView } = useApp();
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [previewDesign, setPreviewDesign] = useState<DesignItem | null>(null);

  const fetchFavorites = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    try {
      const items = await api.listFavorites();
      setFavorites(items);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Load Failed',
        description: err instanceof Error ? err.message : 'Unable to load favorites',
      });
    } finally {
      setLoading(false);
    }
  }, [api, pushToast]);

  useEffect(() => {
    void fetchFavorites();
  }, [fetchFavorites]);

  const handleRemoveFavorite = async (design: DesignItem) => {
    if (!api) return;
    try {
      await api.toggleFavorite(design.id, false);
      setFavorites((prev) => prev.filter((f) => f.design_id !== design.id));
      if (previewDesign?.id === design.id) setPreviewDesign(null);
      pushToast({ type: 'info', title: 'Removed from Favorites' });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Update Failed',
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
        description: err instanceof Error ? err.message : 'Unable to export design',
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

  return (
    <div className="space-y-5">
      {loading ? (
        <CardGridSkeleton count={8} />
      ) : favorites.length === 0 ? (
        <EmptyState
          icon={<Heart className="w-5 h-5" />}
          title="No favorite designs saved yet"
          description="Star or heart any design from Image Search results or All Designs to build your studio shortlist."
          action={
            <Button variant="primary" size="sm" onClick={() => setActiveView('search')}>
              Search Designs
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-4">
          {favorites.map(({ id, design, created_at }) => (
            <Card
              key={id}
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
                    alt={`Favorite design ${design.design_number}`}
                    className="max-w-full max-h-full object-contain"
                  />
                ) : null}
              </button>

              <div className="min-w-0">
                <div className="text-xs font-semibold text-ink-primary truncate">
                  {design.pdf_filename}
                </div>
                <div className="text-xs text-ink-secondary tabular-nums mt-0.5">
                  Page {design.page_number} · Design #{design.design_number}
                </div>
                <div className="text-[11px] text-ink-muted tabular-nums mt-0.5">
                  Saved {formatDateTime(created_at)}
                </div>
              </div>

              <div className="flex items-center justify-between gap-1 pt-1 border-t border-line">
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<FileText className="w-3.5 h-3.5" />}
                  onClick={() => handleOpenInPdf(design)}
                >
                  Open PDF
                </Button>
                <div className="flex items-center gap-1">
                  {api ? (
                    <button
                      type="button"
                      onClick={() => void exportDesignAsDxf(api, design, pushToast)}
                      className="p-1.5 rounded-md text-accent hover:bg-accent-soft"
                      title="Export CNC .DXF"
                    >
                      <FileCode2 className="w-3.5 h-3.5" />
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => void handleExport(design)}
                    className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-surface-hover"
                    title="Export crop"
                  >
                    <Download className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemoveFavorite(design)}
                    className="p-1.5 rounded-md text-ink-muted hover:text-red-600 hover:bg-surface-hover"
                    title="Remove from favorites"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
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
        onToggleFavorite={(d) => void handleRemoveFavorite(d)}
        onOpenInPdf={handleOpenInPdf}
        onSelectDesign={(d) => setPreviewDesign(d)}
      />
    </div>
  );
};
