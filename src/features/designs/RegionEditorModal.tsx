import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useApp } from '@/store/AppContext';
import type { BoundingBox, DesignItem, PdfPage } from '@/types/api';

interface RegionEditorModalProps {
  open: boolean;
  page: PdfPage | null;
  pdfFilename: string;
  onClose: () => void;
  onChanged: () => void;
}

export const RegionEditorModal: React.FC<RegionEditorModalProps> = ({
  open,
  page,
  pdfFilename,
  onClose,
  onChanged,
}) => {
  const { api, settings, pushToast } = useApp();
  const [designs, setDesigns] = useState<DesignItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [resegmenting, setResegmenting] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [morphRatio, setMorphRatio] = useState(
    settings?.segmentation.morph_kernel_ratio ?? 0.011,
  );
  const [adaptiveC, setAdaptiveC] = useState(settings?.segmentation.adaptive_c ?? 10);

  // Drawing state in normalized page pixel coordinates
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);

  const loadPageDesigns = useCallback(async () => {
    if (!api || !page) return;
    setLoading(true);
    try {
      const res = await api.listDesigns({ page_id: page.id, limit: 200 });
      setDesigns(res.items);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Load Failed',
        description: err instanceof Error ? err.message : 'Unable to load page designs',
      });
    } finally {
      setLoading(false);
    }
  }, [api, page, pushToast]);

  useEffect(() => {
    if (open && page) {
      void loadPageDesigns();
      setSelectedId(null);
    }
  }, [open, page, loadPageDesigns]);

  if (!open || !page || !api) return null;

  const pageW = Math.max(page.page_width, 1);
  const pageH = Math.max(page.page_height, 1);

  const clientToPageCoords = (e: React.MouseEvent<HTMLDivElement>) => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return {
      x: Math.round(nx * pageW),
      y: Math.round(ny * pageH),
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const pt = clientToPageCoords(e);
    if (!pt) return;
    setDragStart(pt);
    setDragCurrent(pt);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!dragStart) return;
    const pt = clientToPageCoords(e);
    if (pt) setDragCurrent(pt);
  };

  const handleMouseUp = async () => {
    if (!dragStart || !dragCurrent) {
      setDragStart(null);
      setDragCurrent(null);
      return;
    }

    const x = Math.min(dragStart.x, dragCurrent.x);
    const y = Math.min(dragStart.y, dragCurrent.y);
    const w = Math.abs(dragCurrent.x - dragStart.x);
    const h = Math.abs(dragCurrent.y - dragStart.y);

    setDragStart(null);
    setDragCurrent(null);

    if (w < 24 || h < 24) return;

    try {
      const box: BoundingBox = {
        x,
        y,
        w,
        h,
        page_width: pageW,
        page_height: pageH,
      };
      const created = await api.createManualDesign(page.id, box);
      setDesigns((prev) => [...prev, created]);
      setSelectedId(created.id);
      onChanged();
      pushToast({
        type: 'success',
        title: `Added Design #${created.design_number}`,
        description: `Manual crop (${w} × ${h} px) indexed for visual search.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Add Region Failed',
        description: err instanceof Error ? err.message : 'Unable to save manual region',
      });
    }
  };

  const handleDeleteRegion = async (designId: number) => {
    try {
      await api.deleteDesign(designId);
      setDesigns((prev) => prev.filter((d) => d.id !== designId));
      if (selectedId === designId) setSelectedId(null);
      onChanged();
      pushToast({
        type: 'info',
        title: 'Region Removed',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Delete Failed',
        description: err instanceof Error ? err.message : 'Unable to remove region',
      });
    }
  };

  const handleResegment = async () => {
    if (!settings) return;
    setResegmenting(true);
    try {
      const res = await api.resegmentPage(page.id, {
        ...settings.segmentation,
        morph_kernel_ratio: morphRatio,
        adaptive_c: adaptiveC,
      });
      setDesigns(res.designs);
      setSelectedId(null);
      onChanged();
      pushToast({
        type: 'success',
        title: 'Page Re-segmented',
        description: `Detected ${res.designs.length} design regions on Page ${page.page_number}.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Re-segmentation Failed',
        description: err instanceof Error ? err.message : 'Unable to re-segment page',
      });
    } finally {
      setResegmenting(false);
    }
  };

  const draftRect =
    dragStart && dragCurrent
      ? {
          x: Math.min(dragStart.x, dragCurrent.x),
          y: Math.min(dragStart.y, dragCurrent.y),
          w: Math.abs(dragCurrent.x - dragStart.x),
          h: Math.abs(dragCurrent.y - dragStart.y),
        }
      : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Region Correction — ${pdfFilename} (Page ${page.page_number})`}
      subtitle="Click and drag on the page to add a missed design region, or remove/re-segment detected regions."
      maxWidthClass="max-w-6xl"
    >
      <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Interactive Page Canvas */}
        <div className="lg:col-span-8 bg-surface-canvas border border-line rounded-xl p-4 flex flex-col items-center overflow-auto max-h-[72vh]">
          <div className="text-xs text-ink-muted mb-2 flex items-center gap-2">
            <Plus className="w-3.5 h-3.5 text-accent" />
            <span>Drag across any design on the page to add a custom bounding box</span>
          </div>

          <div
            className="relative inline-block select-none cursor-crosshair border border-line-strong bg-white shadow-sm"
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={() => void handleMouseUp()}
          >
            <img
              ref={imgRef}
              src={api.getAssetUrl(page.rendered_image_path)}
              alt={`Page ${page.page_number}`}
              draggable={false}
              className="max-h-[64vh] w-auto block"
            />

            {designs.map((d) => {
              const left = `${(d.bounding_box.x / pageW) * 100}%`;
              const top = `${(d.bounding_box.y / pageH) * 100}%`;
              const width = `${(d.bounding_box.w / pageW) * 100}%`;
              const height = `${(d.bounding_box.h / pageH) * 100}%`;
              const isSelected = d.id === selectedId;
              return (
                <div
                  key={d.id}
                  onMouseDown={(ev) => {
                    ev.stopPropagation();
                    setSelectedId(d.id);
                  }}
                  style={{ left, top, width, height }}
                  className={`absolute border-2 transition-colors ${
                    isSelected
                      ? 'border-amber-500 bg-amber-400/15 z-20'
                      : d.is_manual
                        ? 'border-emerald-600 bg-emerald-500/10 hover:bg-emerald-500/20'
                        : 'border-accent bg-accent/10 hover:bg-accent/20'
                  }`}
                >
                  <span
                    className={`absolute -top-5 left-0 px-1.5 py-0.5 text-[10px] font-semibold rounded text-white tabular-nums ${
                      isSelected
                        ? 'bg-amber-600'
                        : d.is_manual
                          ? 'bg-emerald-700'
                          : 'bg-accent'
                    }`}
                  >
                    #{d.design_number}
                  </span>
                </div>
              );
            })}

            {draftRect && draftRect.w > 4 && draftRect.h > 4 ? (
              <div
                style={{
                  left: `${(draftRect.x / pageW) * 100}%`,
                  top: `${(draftRect.y / pageH) * 100}%`,
                  width: `${(draftRect.w / pageW) * 100}%`,
                  height: `${(draftRect.h / pageH) * 100}%`,
                }}
                className="absolute border-2 border-dashed border-emerald-600 bg-emerald-500/20 pointer-events-none z-30"
              />
            ) : null}
          </div>
        </div>

        {/* Right: Controls & Region List */}
        <div className="lg:col-span-4 space-y-4 flex flex-col">
          <div className="bg-surface-canvas border border-line rounded-xl p-4 space-y-3">
            <div className="text-xs font-semibold text-ink-primary">
              Re-run Automatic Segmentation
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-ink-secondary">
                <span>Motif Grouping Radius</span>
                <span className="tabular-nums font-medium">
                  {(morphRatio * 100).toFixed(2)}%
                </span>
              </div>
              <input
                type="range"
                min={0.004}
                max={0.025}
                step={0.001}
                value={morphRatio}
                onChange={(e) => setMorphRatio(Number(e.target.value))}
                className="w-full accent-accent"
              />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-ink-secondary">
                <span>Threshold Sensitivity (C)</span>
                <span className="tabular-nums font-medium">{adaptiveC}</span>
              </div>
              <input
                type="range"
                min={3}
                max={25}
                step={1}
                value={adaptiveC}
                onChange={(e) => setAdaptiveC(Number(e.target.value))}
                className="w-full accent-accent"
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              className="w-full"
              loading={resegmenting}
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              onClick={() => void handleResegment()}
            >
              Re-Segment Page Automatically
            </Button>
          </div>

          <div className="flex-1 bg-surface-canvas border border-line rounded-xl p-4 flex flex-col min-h-[240px] max-h-[42vh]">
            <div className="text-xs font-semibold text-ink-primary mb-2.5 flex items-center justify-between">
              <span>Extracted Regions ({designs.length})</span>
              {loading ? <span className="text-ink-muted">Loading...</span> : null}
            </div>
            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {designs.map((d) => (
                <div
                  key={d.id}
                  onClick={() => setSelectedId(d.id)}
                  className={`p-2 rounded-lg border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    d.id === selectedId
                      ? 'border-accent bg-accent-soft/40'
                      : 'border-line bg-surface-panel hover:bg-surface-hover'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={api.getAssetUrl(d.thumbnail_path, d.created_at)}
                      alt={`Design ${d.design_number}`}
                      className="w-10 h-10 object-contain bg-white rounded border border-line shrink-0"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-ink-primary tabular-nums flex items-center gap-1.5">
                        <span>Design #{d.design_number}</span>
                        {d.is_manual ? <Badge tone="accent">Manual</Badge> : null}
                      </div>
                      <div className="text-[11px] text-ink-muted tabular-nums">
                        {d.bounding_box.w} × {d.bounding_box.h} px
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      void handleDeleteRegion(d.id);
                    }}
                    className="p-1.5 rounded-md text-ink-muted hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50 transition-colors"
                    title="Delete region"
                    aria-label={`Delete design #${d.design_number}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
};
