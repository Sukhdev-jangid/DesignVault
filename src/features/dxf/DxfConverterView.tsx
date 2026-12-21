import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  FileCode2,
  Layers,
  RefreshCw,
  RotateCcw,
  Sliders,
  Upload,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { useApp } from '@/store/AppContext';
import type { DesignItem, DxfSummary, DxfTraceOptions } from '@/types/api';
import { exportDesignAsDxf, triggerBlobDownload } from '@/utils/dxfExportHelper';

export const DxfConverterView: React.FC = () => {
  const { api, pushToast, pendingDxfDesign, clearPendingDxfDesign } = useApp();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sourceDesign, setSourceDesign] = useState<DesignItem | null>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [sourcePreviewUrl, setSourcePreviewUrl] = useState<string | null>(null);
  const [sourceLabel, setSourceLabel] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);

  // Tracing & CAD dimensions
  const [thresholdMode, setThresholdMode] = useState<'auto' | 'adaptive' | 'manual'>('auto');
  const [thresholdValue, setThresholdValue] = useState(128);
  const [invert, setInvert] = useState(false);
  const [smoothness, setSmoothness] = useState(0.35);
  const [minAreaPx, setMinAreaPx] = useState(24);
  const [despeckle, setDespeckle] = useState(1);
  const [includeOuterFrame, setIncludeOuterFrame] = useState(true);
  const [units, setUnits] = useState<'mm' | 'inch'>('mm');
  const [targetWidth, setTargetWidth] = useState(600);
  const [forceRasterTrace, setForceRasterTrace] = useState(false);

  const [summary, setSummary] = useState<DxfSummary | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Load pending catalog design if navigated from Search / All Designs / Preview Modal
  useEffect(() => {
    if (!pendingDxfDesign || !api) return;
    setUploadedFile(null);
    setSourceDesign(pendingDxfDesign);
    setSourcePreviewUrl(api.getAssetUrl(pendingDxfDesign.crop_image_path, pendingDxfDesign.created_at));
    setSourceLabel(
      `${pendingDxfDesign.pdf_filename} · Page ${pendingDxfDesign.page_number} · Design #${pendingDxfDesign.design_number}`,
    );
    setForceRasterTrace(false);
    clearPendingDxfDesign();
  }, [pendingDxfDesign, api, clearPendingDxfDesign]);

  // Manage local object URL cleanup
  useEffect(() => {
    return () => {
      if (sourcePreviewUrl && sourcePreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(sourcePreviewUrl);
      }
    };
  }, [sourcePreviewUrl]);

  const handleLoadImageFile = useCallback((file: File) => {
    const valid = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/bmp'];
    if (
      !valid.includes(file.type.toLowerCase()) &&
      !/\.(png|jpe?g|webp|bmp)$/i.test(file.name)
    ) {
      pushToast({
        type: 'warning',
        title: 'Unsupported File',
        description: 'Please choose a PNG, JPG, JPEG, WebP, or BMP image.',
      });
      return;
    }
    setSourceDesign(null);
    setUploadedFile(file);
    setSourcePreviewUrl(URL.createObjectURL(file));
    setSourceLabel(file.name);
    setForceRasterTrace(true);
  }, [pushToast]);

  // Clipboard Ctrl+V paste support
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            const file = new File([blob], 'pasted-design.png', { type: item.type });
            handleLoadImageFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleLoadImageFile]);

  const currentOptions: DxfTraceOptions = {
    threshold_mode: thresholdMode,
    threshold_value: thresholdValue,
    invert,
    smoothness,
    min_area_px: minAreaPx,
    despeckle,
    include_outer_frame: includeOuterFrame,
    units,
    target_width: Math.max(1, targetWidth || (units === 'mm' ? 600 : 24)),
    force_raster_trace: forceRasterTrace,
  };

  // Debounced live CAD vector preview
  useEffect(() => {
    if (!api || (!uploadedFile && !sourceDesign)) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      try {
        const res = sourceDesign
          ? await api.previewDesignDxf(sourceDesign.id, currentOptions)
          : await api.previewUploadDxf(uploadedFile!, currentOptions);
        if (!cancelled) {
          setSummary(res);
        }
      } catch (err) {
        if (!cancelled) {
          pushToast({
            type: 'error',
            title: 'DXF Vector Preview Failed',
            description: err instanceof Error ? err.message : 'Unable to trace image vectors',
          });
        }
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    }, 160);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    api,
    uploadedFile,
    sourceDesign,
    thresholdMode,
    thresholdValue,
    invert,
    smoothness,
    minAreaPx,
    despeckle,
    includeOuterFrame,
    units,
    targetWidth,
    forceRasterTrace,
  ]);

  const handleSaveDxf = async () => {
    if (!api || (!uploadedFile && !sourceDesign)) return;
    setExporting(true);
    try {
      if (sourceDesign) {
        await exportDesignAsDxf(api, sourceDesign, pushToast, currentOptions);
        return;
      }

      const file = uploadedFile!;
      const stem = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_');
      const suggested = `${stem || 'cnc-design'}-${units}.dxf`;

      if (window.designVault) {
        const dest = await window.designVault.selectDxfDestination(suggested);
        if (!dest) return;
        const res = await api.exportUploadDxfToPath(file, dest, currentOptions);
        pushToast({
          type: 'success',
          title: 'CNC .DXF File Exported',
          description: `${res.cutout_count} cutouts · ${res.width_units}×${res.height_units} ${res.units} -> ${res.export_path ?? dest}`,
        });
      } else {
        const blob = await api.downloadUploadDxfBlob(file, currentOptions);
        triggerBlobDownload(blob, suggested);
        pushToast({
          type: 'success',
          title: 'CNC .DXF Downloaded',
          description: suggested,
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'DXF Export Failed',
        description: err instanceof Error ? err.message : 'Unable to save DXF file',
      });
    } finally {
      setExporting(false);
    }
  };

  const resetTraceDefaults = () => {
    setThresholdMode('auto');
    setThresholdValue(128);
    setInvert(false);
    setSmoothness(0.35);
    setMinAreaPx(24);
    setDespeckle(1);
    setIncludeOuterFrame(true);
    setForceRasterTrace(false);
  };

  const switchUnits = (nextUnits: 'mm' | 'inch') => {
    if (nextUnits === units) return;
    const converted =
      nextUnits === 'inch'
        ? Math.round((targetWidth / 25.4) * 10) / 10
        : Math.round(targetWidth * 25.4);
    setUnits(nextUnits);
    setTargetWidth(Math.max(1, converted));
  };

  const sizePresets =
    units === 'mm'
      ? [
          { label: '600 mm (2 ft)', value: 600 },
          { label: '1220 mm (4 ft)', value: 1220 },
          { label: '2440 mm (8 ft)', value: 2440 },
        ]
      : [
          { label: '24 in (2 ft)', value: 24 },
          { label: '48 in (4 ft)', value: 48 },
          { label: '96 in (8 ft)', value: 96 },
        ];

  const hasInput = Boolean(uploadedFile || sourceDesign);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left column: Upload & Tracing Parameters */}
        <Card className="xl:col-span-4 space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-ink-primary flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-accent" />
              PNG / JPG to CNC .DXF Converter
            </h2>
            <p className="text-xs text-ink-muted mt-1">
              Convert any PNG/JPG image into closed AutoCAD R2010 LWPOLYLINE vectors for CNC routers & laser cutters, or extract native PDF vectors directly.
            </p>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/bmp,.png,.jpg,.jpeg,.webp,.bmp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleLoadImageFile(file);
              e.target.value = '';
            }}
          />

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) handleLoadImageFile(file);
            }}
            className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
              isDragging
                ? 'border-accent bg-accent-soft/40'
                : 'border-line hover:border-line-strong bg-surface-canvas'
            }`}
          >
            <div className="space-y-2.5">
              <div className="w-10 h-10 mx-auto rounded-lg bg-surface-panel border border-line flex items-center justify-center text-accent">
                <Upload className="w-5 h-5" />
              </div>
              <div className="text-xs font-medium text-ink-primary truncate px-2">
                {sourceLabel || 'Drop PNG / JPG / JPEG image here or paste (Ctrl+V)'}
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Upload className="w-3.5 h-3.5" />}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose PNG / JPG Image
                </Button>
              </div>
            </div>
          </div>

          {/* Native PDF vs Raster Toggle when inspecting a catalog design */}
          {sourceDesign ? (
            <div className="p-3 rounded-lg bg-accent-soft/40 border border-accent/25 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-accent-ink">
                  Catalog Design Loaded
                </span>
                <button
                  type="button"
                  onClick={() => setForceRasterTrace((f) => !f)}
                  className="text-[11px] font-medium underline text-accent hover:opacity-80"
                >
                  {forceRasterTrace ? 'Try Native PDF Vectors' : 'Tune OpenCV Image Trace'}
                </button>
              </div>
              <p className="text-[11px] text-ink-secondary">
                {summary?.vector_source === 'pdf_native_vectors' && !forceRasterTrace
                  ? 'Using exact native PDF vector paths (no raster pixels). Toggle "Tune OpenCV Image Trace" if you want manual raster thresholding.'
                  : 'Tracing high-resolution design crop into closed CNC polylines.'}
              </p>
            </div>
          ) : null}

          {/* Real-World CNC Panel Dimensions */}
          <div className="space-y-2.5 pt-2 border-t border-line">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-ink-muted" />
                Target Sheet Size ({units})
              </span>
              <div className="inline-flex rounded-md border border-line bg-surface-canvas p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => switchUnits('mm')}
                  className={`px-2 py-0.5 rounded font-medium ${
                    units === 'mm' ? 'bg-accent text-white' : 'text-ink-secondary'
                  }`}
                >
                  mm
                </button>
                <button
                  type="button"
                  onClick={() => switchUnits('inch')}
                  className={`px-2 py-0.5 rounded font-medium ${
                    units === 'inch' ? 'bg-accent text-white' : 'text-ink-secondary'
                  }`}
                >
                  inch
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-xs text-ink-secondary whitespace-nowrap">Width:</label>
              <input
                type="number"
                min={1}
                max={100000}
                step={units === 'mm' ? 10 : 1}
                value={targetWidth}
                onChange={(e) => setTargetWidth(Math.max(1, Number(e.target.value) || 1))}
                className="w-28 h-8 px-2.5 rounded-md border border-line bg-surface-canvas text-xs text-ink-primary tabular-nums focus:outline-none focus:ring-2 focus:ring-accent"
              />
              <span className="text-xs text-ink-muted">
                × {summary ? summary.height_units : '—'} {units} (proportional)
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {sizePresets.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => setTargetWidth(preset.value)}
                  className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors ${
                    Math.abs(targetWidth - preset.value) < 0.2
                      ? 'bg-accent-soft text-accent-ink border-accent/40'
                      : 'bg-surface-canvas text-ink-secondary border-line hover:bg-surface-hover'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          {/* OpenCV Vector Tracing Controls */}
          <div className="space-y-3 pt-2 border-t border-line">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink-primary flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5 text-ink-muted" />
                Tracing & Cutout Controls
              </span>
              <button
                type="button"
                onClick={resetTraceDefaults}
                className="text-[11px] text-ink-muted hover:text-ink-primary inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            </div>

            <div>
              <div className="text-[11px] text-ink-secondary mb-1">Threshold Mode</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'auto', label: 'Auto Otsu' },
                    { id: 'adaptive', label: 'Shadow Fix' },
                    { id: 'manual', label: 'Manual' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setThresholdMode(m.id);
                      if (sourceDesign) setForceRasterTrace(true);
                    }}
                    className={`py-1.5 px-2 rounded-md border text-[11px] font-medium transition-colors ${
                      thresholdMode === m.id
                        ? 'bg-accent text-white border-accent'
                        : 'bg-surface-canvas text-ink-secondary border-line hover:bg-surface-hover'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {thresholdMode === 'manual' ? (
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-ink-secondary">Manual Cutoff</span>
                  <span className="font-semibold tabular-nums">{thresholdValue}</span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={240}
                  value={thresholdValue}
                  onChange={(e) => setThresholdValue(Number(e.target.value))}
                  className="w-full accent-accent"
                />
              </div>
            ) : null}

            <div>
              <div className="flex justify-between text-xs mb-1">
                <span className="text-ink-secondary">Curve Smoothness (Nodes)</span>
                <span className="font-semibold tabular-nums">
                  {Math.round(smoothness * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(smoothness * 100)}
                onChange={(e) => {
                  setSmoothness(Number(e.target.value) / 100);
                  if (sourceDesign) setForceRasterTrace(true);
                }}
                className="w-full accent-accent"
              />
              <div className="flex justify-between text-[10px] text-ink-muted">
                <span>Sharp Geometric Corners</span>
                <span>Smooth Curves</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-ink-secondary">Ignore Dust</span>
                  <span className="font-semibold tabular-nums">{minAreaPx}px</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={250}
                  step={4}
                  value={minAreaPx}
                  onChange={(e) => setMinAreaPx(Number(e.target.value))}
                  className="w-full accent-accent"
                />
              </div>
              <div>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-ink-secondary">Despeckle</span>
                  <span className="font-semibold tabular-nums">{despeckle}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={3}
                  value={despeckle}
                  onChange={(e) => setDespeckle(Number(e.target.value))}
                  className="w-full accent-accent"
                />
              </div>
            </div>

            <div className="space-y-2 pt-1 text-xs">
              <label className="flex items-center gap-2 cursor-pointer text-ink-secondary">
                <input
                  type="checkbox"
                  checked={invert}
                  onChange={(e) => {
                    setInvert(e.target.checked);
                    if (sourceDesign) setForceRasterTrace(true);
                  }}
                  className="rounded border-line accent-accent"
                />
                <span>Invert Cutout Polarity (flip black vs white holes)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer text-ink-secondary">
                <input
                  type="checkbox"
                  checked={includeOuterFrame}
                  onChange={(e) => setIncludeOuterFrame(e.target.checked)}
                  className="rounded border-line accent-accent"
                />
                <span>Include OUTER_FRAME Panel Border Layer</span>
              </label>
            </div>
          </div>

          <Button
            variant="primary"
            className="w-full"
            icon={<Download className="w-4 h-4" />}
            disabled={!hasInput || !summary || summary.path_count === 0}
            loading={exporting}
            onClick={() => void handleSaveDxf()}
          >
            Download CNC .DXF File
          </Button>
        </Card>

        {/* Right column: Side-by-Side Source vs CAD Blueprint Vector Preview */}
        <div className="xl:col-span-8 space-y-4">
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-ink-primary">
                  CAD Toolpath Vector Preview
                </span>
                {summary ? (
                  <>
                    <Badge
                      tone={
                        summary.vector_source === 'pdf_native_vectors'
                          ? 'success'
                          : 'accent'
                      }
                    >
                      {summary.vector_source === 'pdf_native_vectors'
                        ? 'Exact PDF Native Vectors'
                        : 'OpenCV Contour Trace'}
                    </Badge>
                    <Badge tone="neutral">
                      {summary.cutout_count} Cutouts · {summary.path_count} Loops ·{' '}
                      {summary.vertex_count} Vertices
                    </Badge>
                    <Badge tone="neutral">
                      {summary.width_units} × {summary.height_units} {summary.units}
                    </Badge>
                  </>
                ) : null}
              </div>
              {loadingPreview ? (
                <span className="text-xs text-accent inline-flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  Tracing vectors...
                </span>
              ) : null}
            </div>

            {!hasInput ? (
              <div className="rounded-xl border border-dashed border-line bg-surface-canvas py-20 text-center px-6 space-y-2">
                <FileCode2 className="w-8 h-8 text-ink-muted mx-auto" />
                <div className="text-sm font-semibold text-ink-primary">
                  Upload any PNG / JPG or send a catalog design to convert to .DXF
                </div>
                <p className="text-xs text-ink-muted max-w-md mx-auto">
                  Generates standard AutoCAD R2010 closed LWPOLYLINE vectors separated into OUTER_FRAME and INNER_CUTOUTS layers — compatible with ArtCAM, Aspire, AutoCAD, CypCut, RDWorks, and CorelDRAW.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-ink-secondary">
                    Original Artwork
                  </div>
                  <div className="aspect-square rounded-xl border border-line bg-white p-3 flex items-center justify-center overflow-hidden">
                    {sourcePreviewUrl ? (
                      <img
                        src={sourcePreviewUrl}
                        alt="Original artwork"
                        className="max-w-full max-h-full object-contain"
                      />
                    ) : null}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-ink-secondary">
                      Extracted DXF Vectors (Blue = Outer Frame, Cyan = Cutouts)
                    </span>
                  </div>
                  <div className="aspect-square rounded-xl border border-line bg-[#0F172A] p-3 flex items-center justify-center overflow-hidden">
                    {summary?.preview_png_data_url ? (
                      <img
                        src={summary.preview_png_data_url}
                        alt="CAD DXF vector preview"
                        className="max-w-full max-h-full object-contain"
                      />
                    ) : (
                      <div className="text-xs text-slate-400">
                        {loadingPreview ? 'Tracing...' : 'Preparing preview...'}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {summary && summary.path_count > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line text-xs text-ink-secondary">
                <div className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>
                    Ready for CNC export ({summary.outer_count} outer frame,{' '}
                    {summary.cutout_count} closed inner cutouts
                    {summary.open_count > 0 ? `, ${summary.open_count} open paths` : ''}).
                  </span>
                </div>
                <span className="text-[11px] text-ink-muted">
                  Verify kerf/bit diameter in ArtCAM / AutoCAD before cutting.
                </span>
              </div>
            ) : summary && summary.path_count === 0 ? (
              <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300">
                No contours detected at current threshold ({summary.threshold_used}). Try toggling <strong>Invert Cutout Polarity</strong> or switching to <strong>Shadow Fix / Manual Slider</strong>.
              </div>
            ) : null}
          </Card>
        </div>
      </div>
    </div>
  );
};
