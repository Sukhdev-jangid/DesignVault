import React, { useEffect, useState } from 'react';
import {
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  Heart,
  Layers,
  SlidersHorizontal,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useApp } from '@/store/AppContext';
import type {
  AlgorithmBreakdown,
  DesignItem,
  RelatedStyleBreakdown,
} from '@/types/api';
import { exportDesignAsDxf } from '@/utils/dxfExportHelper';

interface DesignPreviewModalProps {
  design: DesignItem | null;
  similarityScore?: number;
  scoreLabel?: string;
  algorithmDetails?: AlgorithmBreakdown;
  relatedDetails?: {
    score: number;
    tags: string[];
    matchReason: string;
    breakdown: RelatedStyleBreakdown;
  };
  referenceImageUrl?: string;
  onClose: () => void;
  onToggleFavorite: (design: DesignItem) => void;
  onOpenInPdf: (design: DesignItem) => void;
  onSelectDesign?: (design: DesignItem) => void;
}

export const DesignPreviewModal: React.FC<DesignPreviewModalProps> = ({
  design,
  similarityScore,
  scoreLabel,
  algorithmDetails,
  relatedDetails,
  referenceImageUrl,
  onClose,
  onToggleFavorite,
  onOpenInPdf,
  onSelectDesign,
}) => {
  const { api, pushToast, openInDxfStudio } = useApp();
  const [samePageDesigns, setSamePageDesigns] = useState<DesignItem[]>([]);
  const [loadingPageDesigns, setLoadingPageDesigns] = useState(false);
  const [showSamePage, setShowSamePage] = useState(false);

  useEffect(() => {
    setShowSamePage(false);
    setSamePageDesigns([]);
  }, [design?.id]);

  useEffect(() => {
    if (!design || !api || !showSamePage) return;
    let cancelled = false;
    setLoadingPageDesigns(true);
    api
      .listDesigns({ page_id: design.page_id, limit: 100 })
      .then((res) => {
        if (!cancelled) setSamePageDesigns(res.items);
      })
      .catch(() => {
        if (!cancelled) setSamePageDesigns([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingPageDesigns(false);
      });
    return () => {
      cancelled = true;
    };
  }, [design, api, showSamePage]);

  if (!design || !api) return null;

  const handleExportCrop = async () => {
    if (!window.designVault) {
      pushToast({
        type: 'info',
        title: 'Desktop Export',
        description: `Crop stored at ${design.crop_image_path}`,
      });
      return;
    }
    try {
      const base = design.pdf_filename.replace(/\.pdf$/i, '');
      const suggested = `${base}_p${design.page_number}_d${design.design_number}.png`;
      const res = await window.designVault.exportFile(design.crop_image_path, suggested);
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
        description: err instanceof Error ? err.message : 'Unable to export design crop',
      });
    }
  };

  const handleOpenContainingPdf = async () => {
    if (!window.designVault) return;
    try {
      await window.designVault.openPdfExternally(
        design.stored_pdf_path || design.original_pdf_path,
      );
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Unable to Open PDF',
        description: err instanceof Error ? err.message : 'PDF file not accessible',
      });
    }
  };

  return (
    <Modal
      open={Boolean(design)}
      onClose={onClose}
      title={`${design.pdf_filename} — Page ${design.page_number}, Design #${design.design_number}`}
      subtitle={design.original_pdf_path}
      maxWidthClass="max-w-5xl"
      headerActions={
        similarityScore !== undefined ? (
          <Badge tone={similarityScore >= 92 ? 'success' : 'accent'}>
            {similarityScore.toFixed(1)}% {scoreLabel ?? 'Match'}
          </Badge>
        ) : relatedDetails ? (
          <Badge tone="accent">{relatedDetails.score.toFixed(1)}% Style Match</Badge>
        ) : null
      }
    >
      <div className="p-5 space-y-5">
        <div
          className={`grid gap-4 ${
            referenceImageUrl ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {referenceImageUrl ? (
            <div className="border border-line rounded-xl bg-surface-canvas p-3 flex flex-col">
              <div className="text-xs font-medium text-ink-secondary mb-2">
                Reference Query Image
              </div>
              <div className="flex-1 min-h-[260px] flex items-center justify-center bg-white dark:bg-slate-900 rounded-lg border border-line p-3">
                <img
                  src={referenceImageUrl}
                  alt="Search reference"
                  className="max-h-[340px] w-auto object-contain"
                />
              </div>
            </div>
          ) : null}

          <div className="border border-line rounded-xl bg-surface-canvas p-3 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-2">
              <span className="text-xs font-medium text-ink-secondary">
                Extracted Design Crop ({design.bounding_box.w} × {design.bounding_box.h} px)
              </span>
              {design.is_manual ? <Badge tone="accent">Manual Region</Badge> : null}
            </div>
            <div className="flex-1 min-h-[260px] flex items-center justify-center bg-white dark:bg-slate-900 rounded-lg border border-line p-3">
              <img
                src={api.getAssetUrl(design.crop_image_path, design.created_at)}
                alt={`Design ${design.design_number}`}
                className="max-h-[340px] w-auto object-contain"
              />
            </div>
          </div>
        </div>

        {/* Matching algorithm details */}
        {algorithmDetails ? (
          <div className="bg-surface-canvas border border-line rounded-xl p-4">
            <div className="text-xs font-semibold text-ink-primary mb-2.5">
              OpenCV Multi-Algorithm Similarity Breakdown
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="bg-surface-panel border border-line rounded-lg p-2.5">
                <div className="text-ink-muted">ORB + Hamming</div>
                <div className="text-sm font-semibold text-ink-primary tabular-nums mt-0.5">
                  {algorithmDetails.orb_score.toFixed(1)}%
                </div>
                <div className="text-[11px] text-ink-muted tabular-nums mt-0.5">
                  {algorithmDetails.orb_good_matches} inliers · dist{' '}
                  {algorithmDetails.avg_hamming_distance.toFixed(1)}
                </div>
              </div>
              <div className="bg-surface-panel border border-line rounded-lg p-2.5">
                <div className="text-ink-muted">Template NCC</div>
                <div className="text-sm font-semibold text-ink-primary tabular-nums mt-0.5">
                  {algorithmDetails.template_score.toFixed(1)}%
                </div>
                <div className="text-[11px] text-ink-muted mt-0.5">
                  Gray + Edge correlation
                </div>
              </div>
              <div className="bg-surface-panel border border-line rounded-lg p-2.5">
                <div className="text-ink-muted">Contour & Shape</div>
                <div className="text-sm font-semibold text-ink-primary tabular-nums mt-0.5">
                  {algorithmDetails.contour_score.toFixed(1)}%
                </div>
                <div className="text-[11px] text-ink-muted mt-0.5">
                  Hu moments + Envelope
                </div>
              </div>
              <div className="bg-surface-panel border border-line rounded-lg p-2.5">
                <div className="text-ink-muted">Structural Grid</div>
                <div className="text-sm font-semibold text-ink-primary tabular-nums mt-0.5">
                  {algorithmDetails.structural_score.toFixed(1)}%
                </div>
                <div className="text-[11px] text-ink-muted mt-0.5">
                  {algorithmDetails.polarities_tested}
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Related Style Breakdown */}
        {relatedDetails ? (
          <div className="bg-surface-canvas border border-line rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-ink-primary">
                Related Inner-Pattern & Style Analysis
              </div>
              <div className="flex flex-wrap gap-1.5">
                {relatedDetails.tags.map((tag) => (
                  <Badge key={tag} tone="neutral">
                    {tag}
                  </Badge>
                ))}
              </div>
            </div>
            <p className="text-xs text-ink-secondary">{relatedDetails.matchReason}</p>
            <div className="grid grid-cols-3 gap-3 text-xs">
              <div className="bg-surface-panel border border-line rounded-lg p-2.5">
                <div className="text-ink-muted">Inner Cutout Geometry</div>
                <div className="text-sm font-semibold text-ink-primary tabular-nums mt-0.5">
                  {relatedDetails.breakdown.inner_shape_score.toFixed(1)}%
                </div>
              </div>
              <div className="bg-surface-panel border border-line rounded-lg p-2.5">
                <div className="text-ink-muted">Pattern Angles & Scale</div>
                <div className="text-sm font-semibold text-ink-primary tabular-nums mt-0.5">
                  {relatedDetails.breakdown.orientation_score.toFixed(1)}%
                </div>
              </div>
              <div className="bg-surface-panel border border-line rounded-lg p-2.5">
                <div className="text-ink-muted">Symmetry & Layout</div>
                <div className="text-sm font-semibold text-ink-primary tabular-nums mt-0.5">
                  {relatedDetails.breakdown.symmetry_layout_score.toFixed(1)}%
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* Action toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t border-line">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="primary"
              icon={<FileText className="w-4 h-4" />}
              onClick={() => onOpenInPdf(design)}
            >
              Open in PDF Viewer (Page {design.page_number})
            </Button>
            <Button
              variant="secondary"
              icon={<Layers className="w-4 h-4" />}
              onClick={() => setShowSamePage((s) => !s)}
            >
              {showSamePage ? 'Hide Same Page' : 'All Designs on Same Page'}
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              icon={
                <Heart
                  className={`w-4 h-4 ${
                    design.is_favorite ? 'fill-red-500 text-red-500' : ''
                  }`}
                />
              }
              onClick={() => onToggleFavorite(design)}
            >
              {design.is_favorite ? 'Saved' : 'Save Favorite'}
            </Button>
            <Button
              variant="secondary"
              icon={<Download className="w-4 h-4" />}
              onClick={() => void handleExportCrop()}
            >
              Export Crop
            </Button>
            {api ? (
              <>
                <Button
                  variant="secondary"
                  icon={<FileCode2 className="w-4 h-4" />}
                  onClick={() => void exportDesignAsDxf(api, design, pushToast)}
                >
                  Export .DXF
                </Button>
                <Button
                  variant="secondary"
                  icon={<SlidersHorizontal className="w-4 h-4" />}
                  onClick={() => {
                    onClose();
                    openInDxfStudio(design);
                  }}
                >
                  DXF Studio
                </Button>
              </>
            ) : null}
            <Button
              variant="secondary"
              icon={<ExternalLink className="w-4 h-4" />}
              onClick={() => void handleOpenContainingPdf()}
            >
              Open PDF File
            </Button>
            {window.designVault ? (
              <Button
                variant="ghost"
                icon={<FolderOpen className="w-4 h-4" />}
                onClick={() =>
                  void window.designVault?.openInFolder(design.original_pdf_path)
                }
              >
                Show Folder
              </Button>
            ) : null}
          </div>
        </div>

        {/* Same page designs drawer */}
        {showSamePage ? (
          <div className="border-t border-line pt-4">
            <div className="text-xs font-semibold text-ink-secondary mb-3">
              All Designs on Page {design.page_number} ({samePageDesigns.length})
            </div>
            {loadingPageDesigns ? (
              <div className="text-xs text-ink-muted py-4">Loading page designs...</div>
            ) : (
              <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-6 gap-3">
                {samePageDesigns.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectDesign?.(item)}
                    className={`group text-left border rounded-lg p-2 transition-colors bg-surface-panel ${
                      item.id === design.id
                        ? 'border-accent ring-1 ring-accent'
                        : 'border-line hover:border-line-strong'
                    }`}
                  >
                    <div className="aspect-square bg-white rounded overflow-hidden flex items-center justify-center p-1">
                      <img
                        src={api.getAssetUrl(item.thumbnail_path, item.created_at)}
                        alt={`Design ${item.design_number}`}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <div className="mt-1.5 text-[11px] font-medium text-ink-secondary tabular-nums truncate">
                      Design #{item.design_number}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Modal>
  );
};
