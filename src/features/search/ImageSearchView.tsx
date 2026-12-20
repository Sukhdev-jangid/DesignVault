import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Heart,
  ImagePlus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from 'lucide-react';
import { DesignPreviewModal } from '@/components/designs/DesignPreviewModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { CardGridSkeleton } from '@/components/ui/Skeleton';
import { useApp } from '@/store/AppContext';
import type { DesignItem, SearchResponse, SearchResultItem } from '@/types/api';
import { formatDurationMs } from '@/utils/format';

export const ImageSearchView: React.FC = () => {
  const {
    api,
    settings,
    pushToast,
    openPdfViewer,
    pendingSearchImagePath,
    setPendingSearchImagePath,
    searchTriggerCounter,
    setActiveView,
  } = useApp();

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const [queryPreviewUrl, setQueryPreviewUrl] = useState<string | null>(null);
  const [queryFile, setQueryFile] = useState<File | null>(null);
  const [queryPath, setQueryPath] = useState<string | null>(null);

  const [threshold, setThreshold] = useState<number>(
    settings?.default_similarity_threshold ?? 90,
  );
  const [maxResults, setMaxResults] = useState<number>(
    settings?.max_search_results ?? 40,
  );
  const [showAlgoWeights, setShowAlgoWeights] = useState(false);
  const [orbWeight, setOrbWeight] = useState(settings?.matching.orb_weight ?? 0.3);
  const [templateWeight, setTemplateWeight] = useState(
    settings?.matching.template_weight ?? 0.35,
  );
  const [contourWeight, setContourWeight] = useState(
    settings?.matching.contour_weight ?? 0.15,
  );
  const [structuralWeight, setStructuralWeight] = useState(
    settings?.matching.structural_weight ?? 0.2,
  );

  const [searching, setSearching] = useState(false);
  const [searchResponse, setSearchResponse] = useState<SearchResponse | null>(null);
  const [previewItem, setPreviewItem] = useState<SearchResultItem | null>(null);

  // Sync defaults when settings arrive
  useEffect(() => {
    if (!settings) return;
    setThreshold(settings.default_similarity_threshold);
    setMaxResults(settings.max_search_results);
    setOrbWeight(settings.matching.orb_weight);
    setTemplateWeight(settings.matching.template_weight);
    setContourWeight(settings.matching.contour_weight);
    setStructuralWeight(settings.matching.structural_weight);
  }, [settings]);

  const executeSearchWithFile = useCallback(
    async (file: File, effThreshold?: number) => {
      if (!api) return;
      setSearching(true);
      try {
        const res = await api.searchByUpload(file, {
          threshold: effThreshold ?? threshold,
          max_results: maxResults,
          orb_weight: orbWeight,
          template_weight: templateWeight,
          contour_weight: contourWeight,
          structural_weight: structuralWeight,
        });
        setSearchResponse(res);
        setQueryPreviewUrl(api.getAssetUrl(res.reference_image_path));
        setQueryPath(res.reference_image_path);
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Visual Search Failed',
          description: err instanceof Error ? err.message : 'Unable to run OpenCV search',
        });
      } finally {
        setSearching(false);
      }
    },
    [
      api,
      threshold,
      maxResults,
      orbWeight,
      templateWeight,
      contourWeight,
      structuralWeight,
      pushToast,
    ],
  );

  const executeSearchWithPath = useCallback(
    async (imgPath: string, effThreshold?: number) => {
      if (!api) return;
      setSearching(true);
      try {
        const res = await api.searchByPath(imgPath, {
          threshold: effThreshold ?? threshold,
          max_results: maxResults,
          orb_weight: orbWeight,
          template_weight: templateWeight,
          contour_weight: contourWeight,
          structural_weight: structuralWeight,
        });
        setSearchResponse(res);
        setQueryPreviewUrl(api.getAssetUrl(res.reference_image_path));
        setQueryPath(res.reference_image_path);
        setQueryFile(null);
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Visual Search Failed',
          description: err instanceof Error ? err.message : 'Unable to run search on image',
        });
      } finally {
        setSearching(false);
      }
    },
    [
      api,
      threshold,
      maxResults,
      orbWeight,
      templateWeight,
      contourWeight,
      structuralWeight,
      pushToast,
    ],
  );

  // Triggered when coming from Dashboard / Search History "Re-run"
  useEffect(() => {
    if (!pendingSearchImagePath || !api) return;
    const p = pendingSearchImagePath;
    setPendingSearchImagePath(null);
    void executeSearchWithPath(p);
  }, [pendingSearchImagePath, searchTriggerCounter, api, setPendingSearchImagePath, executeSearchWithPath]);

  // Clipboard image paste support (Ctrl+V)
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            const ext = blob.type.split('/')[1] || 'png';
            const pastedFile = new File([blob], `pasted-query.${ext}`, {
              type: blob.type,
            });
            setQueryFile(pastedFile);
            setQueryPath(null);
            setQueryPreviewUrl(URL.createObjectURL(pastedFile));
            void executeSearchWithFile(pastedFile);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [executeSearchWithFile]);

  const handleSelectedFile = (file: File) => {
    const valid = /\.(png|jpe?g|webp|bmp)$/i.test(file.name) || file.type.startsWith('image/');
    if (!valid) {
      pushToast({
        type: 'warning',
        title: 'Unsupported Image',
        description: 'Please upload a JPG, JPEG, PNG, WEBP, or BMP reference image.',
      });
      return;
    }
    setQueryFile(file);
    setQueryPath(null);
    setQueryPreviewUrl(URL.createObjectURL(file));
    void executeSearchWithFile(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleSelectedFile(file);
    }
  };

  const handleBrowseNative = async () => {
    if (window.designVault) {
      const chosenPath = await window.designVault.selectImage();
      if (chosenPath) {
        void executeSearchWithPath(chosenPath);
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleRerunCurrent = () => {
    if (queryPath) {
      void executeSearchWithPath(queryPath);
    } else if (queryFile) {
      void executeSearchWithFile(queryFile);
    }
  };

  const handleToggleFavorite = async (design: DesignItem) => {
    if (!api) return;
    try {
      const next = !design.is_favorite;
      await api.toggleFavorite(design.id, next);
      setSearchResponse((prev) =>
        prev
          ? {
              ...prev,
              results: prev.results.map((r) =>
                r.design.id === design.id
                  ? { ...r, design: { ...r.design, is_favorite: next } }
                  : r,
              ),
            }
          : null,
      );
      if (previewItem && previewItem.design.id === design.id) {
        setPreviewItem({
          ...previewItem,
          design: { ...previewItem.design, is_favorite: next },
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Favorite Error',
        description: err instanceof Error ? err.message : 'Unable to update favorite',
      });
    }
  };

  const handleExportCrop = async (design: DesignItem) => {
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

  const handleOpenInPdf = (item: SearchResultItem) => {
    setPreviewItem(null);
    openPdfViewer({
      pdfId: item.design.pdf_id,
      pdfFilename: item.design.pdf_filename,
      storedPdfPath: item.design.stored_pdf_path,
      originalPdfPath: item.design.original_pdf_path,
      pageNumber: item.design.page_number,
      highlightDesignId: item.design.id,
      highlightBox: item.design.bounding_box,
      searchMatches: searchResponse?.results ?? [],
    });
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left/Top: Reference Image Dropzone */}
        <Card className="lg:col-span-7 flex flex-col justify-between gap-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={(e) => {
              if (e.currentTarget === e.target) setDragActive(false);
            }}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-xl p-5 transition-colors flex flex-col sm:flex-row items-center gap-5 ${
              dragActive
                ? 'border-accent bg-accent-soft/40'
                : 'border-line-strong bg-surface-canvas'
            }`}
          >
            <div className="w-32 h-32 rounded-xl border border-line bg-white dark:bg-slate-900 flex items-center justify-center overflow-hidden shrink-0">
              {queryPreviewUrl ? (
                <img
                  src={queryPreviewUrl}
                  alt="Reference preview"
                  className="max-w-full max-h-full object-contain p-1.5"
                />
              ) : (
                <ImagePlus className="w-8 h-8 text-ink-muted" />
              )}
            </div>

            <div className="flex-1 text-center sm:text-left space-y-2">
              <h2 className="text-sm font-semibold text-ink-primary">
                Upload Reference Design Image
              </h2>
              <p className="text-xs text-ink-secondary leading-relaxed">
                Drag and drop a JPG, JPEG, or PNG image, browse from disk, or press{' '}
                <kbd className="px-1.5 py-0.5 rounded bg-surface-panel border border-line text-[11px] font-mono">
                  Ctrl+V
                </kbd>{' '}
                to paste an image from clipboard.
              </p>

              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,.bmp,image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleSelectedFile(f);
                  e.target.value = '';
                }}
              />

              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  icon={<Upload className="w-3.5 h-3.5" />}
                  loading={searching}
                  onClick={() => void handleBrowseNative()}
                >
                  Select Reference Image
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<ClipboardPaste className="w-3.5 h-3.5" />}
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose File
                </Button>
                {queryPreviewUrl ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Search className="w-3.5 h-3.5" />}
                    loading={searching}
                    onClick={handleRerunCurrent}
                  >
                    Re-run Search
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </Card>

        {/* Right: Similarity Threshold & Algorithm Parameters */}
        <Card className="lg:col-span-5 space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
              <SlidersHorizontal className="w-4 h-4 text-accent" />
              <span>Matching Parameters</span>
            </div>
            <Badge tone="accent">{threshold.toFixed(0)}% Min</Badge>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-ink-secondary">
              <span>Minimum Similarity Threshold</span>
              <span className="tabular-nums font-medium text-ink-primary">
                {threshold.toFixed(0)}% (Default 90%)
              </span>
            </div>
            <input
              type="range"
              min={10}
              max={98}
              step={1}
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="w-full accent-accent"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <label className="text-xs text-ink-secondary">Max Results</label>
            <select
              value={maxResults}
              onChange={(e) => setMaxResults(Number(e.target.value))}
              className="h-8 px-2.5 rounded-lg bg-surface-canvas border border-line text-xs text-ink-primary tabular-nums"
            >
              <option value={15}>Top 15</option>
              <option value={40}>Top 40</option>
              <option value={80}>Top 80</option>
              <option value={150}>Top 150</option>
            </select>
          </div>

          <div className="border-t border-line pt-2.5">
            <button
              type="button"
              onClick={() => setShowAlgoWeights((s) => !s)}
              className="w-full flex items-center justify-between text-xs font-medium text-ink-secondary hover:text-ink-primary"
            >
              <span>Hybrid OpenCV Algorithm Weights</span>
              {showAlgoWeights ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </button>

            {showAlgoWeights ? (
              <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                <div>
                  <div className="flex justify-between text-ink-muted">
                    <span>ORB + BFMatcher</span>
                    <span className="tabular-nums">{Math.round(orbWeight * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={orbWeight}
                    onChange={(e) => setOrbWeight(Number(e.target.value))}
                    className="w-full accent-accent"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-ink-muted">
                    <span>Template NCC</span>
                    <span className="tabular-nums">{Math.round(templateWeight * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={templateWeight}
                    onChange={(e) => setTemplateWeight(Number(e.target.value))}
                    className="w-full accent-accent"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-ink-muted">
                    <span>Contour & Shape</span>
                    <span className="tabular-nums">{Math.round(contourWeight * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={contourWeight}
                    onChange={(e) => setContourWeight(Number(e.target.value))}
                    className="w-full accent-accent"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-ink-muted">
                    <span>Structural Grid</span>
                    <span className="tabular-nums">{Math.round(structuralWeight * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={structuralWeight}
                    onChange={(e) => setStructuralWeight(Number(e.target.value))}
                    className="w-full accent-accent"
                  />
                </div>
              </div>
            ) : null}
          </div>
        </Card>
      </div>

      {/* Results Header */}
      {searchResponse ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-sm font-semibold text-ink-primary">
              Ranked Matching Results ({searchResponse.results_count})
            </h3>
            <Badge tone="neutral">
              {searchResponse.total_candidates_scanned} designs scanned in{' '}
              {formatDurationMs(searchResponse.elapsed_ms)}
            </Badge>
          </div>
          {searchResponse.results_count === 0 && threshold > 75 ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setThreshold(75);
                if (queryPath) void executeSearchWithPath(queryPath, 75);
                else if (queryFile) void executeSearchWithFile(queryFile, 75);
              }}
            >
              Try Lowering Threshold to 75%
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Results Content */}
      {searching ? (
        <CardGridSkeleton count={8} />
      ) : !searchResponse ? (
        <EmptyState
          icon={<Search className="w-5 h-5" />}
          title="Ready for Offline Visual Search"
          description="Upload, drag-drop, or paste a reference design photograph or screenshot above. DesignVault matches ORB features, normalized templates, contours, and structural gradients locally."
        />
      ) : searchResponse.results.length === 0 ? (
        <EmptyState
          icon={<Sparkles className="w-5 h-5" />}
          title={`No designs matched above ${searchResponse.threshold.toFixed(0)}%`}
          description={
            searchResponse.total_candidates_scanned === 0
              ? 'Your library has no indexed designs yet. Import a PDF catalog first.'
              : 'Lower the similarity threshold slider or adjust algorithm weights if searching a heavily skewed or cropped photograph.'
          }
          action={
            searchResponse.total_candidates_scanned === 0 ? (
              <Button variant="primary" size="sm" onClick={() => setActiveView('library')}>
                Import PDF Catalogs
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {searchResponse.results.map((item, idx) => {
            const { design, similarity_score, algorithm_details } = item;
            return (
              <Card
                key={design.id}
                padding="md"
                className="flex flex-col justify-between gap-3.5 hover:border-line-strong transition-colors"
              >
                <div className="flex gap-3.5">
                  <button
                    type="button"
                    onClick={() => setPreviewItem(item)}
                    className="w-28 h-28 rounded-lg bg-white border border-line flex items-center justify-center p-1.5 shrink-0 cursor-pointer hover:border-accent transition-colors"
                    title="Click for large comparison preview"
                  >
                    {api ? (
                      <img
                        src={api.getAssetUrl(design.thumbnail_path, design.created_at)}
                        alt={`Match #${idx + 1}`}
                        className="max-w-full max-h-full object-contain"
                      />
                    ) : null}
                  </button>

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink-muted tabular-nums">
                        Rank #{idx + 1}
                      </span>
                      <Badge tone={similarity_score >= 92 ? 'success' : 'accent'}>
                        {similarity_score.toFixed(1)}%
                      </Badge>
                    </div>

                    <div
                      className="text-sm font-semibold text-ink-primary truncate"
                      title={design.pdf_filename}
                    >
                      {design.pdf_filename}
                    </div>

                    <div className="text-xs text-ink-secondary tabular-nums">
                      Page {design.page_number} · Design #{design.design_number}
                    </div>

                    <div
                      className="text-[11px] text-ink-muted truncate"
                      title={design.original_pdf_path}
                    >
                      {design.original_pdf_path}
                    </div>

                    {/* Compact algorithm details pills */}
                    <div className="flex flex-wrap gap-1 pt-1 text-[10px] text-ink-muted tabular-nums">
                      <span className="px-1.5 py-0.5 rounded bg-surface-subtle">
                        ORB {algorithm_details.orb_score.toFixed(0)}% (
                        {algorithm_details.orb_good_matches})
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-surface-subtle">
                        TPL {algorithm_details.template_score.toFixed(0)}%
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-surface-subtle">
                        SHP {algorithm_details.contour_score.toFixed(0)}%
                      </span>
                    </div>
                  </div>
                </div>

                {/* Result action toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2.5 border-t border-line">
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<FileText className="w-3.5 h-3.5" />}
                    onClick={() => handleOpenInPdf(item)}
                  >
                    Open Page {design.page_number}
                  </Button>

                  <div className="flex items-center gap-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setPreviewItem(item)}
                    >
                      Inspect
                    </Button>
                    <button
                      type="button"
                      onClick={() => void handleToggleFavorite(design)}
                      className="p-1.5 rounded-md text-ink-muted hover:text-red-500 hover:bg-surface-hover transition-colors"
                      title={design.is_favorite ? 'Remove favorite' : 'Save favorite'}
                    >
                      <Heart
                        className={`w-4 h-4 ${
                          design.is_favorite ? 'fill-red-500 text-red-500' : ''
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportCrop(design)}
                      className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
                      title="Export crop"
                    >
                      <Download className="w-4 h-4" />
                    </button>
                    {window.designVault ? (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            void window.designVault?.openPdfExternally(
                              design.stored_pdf_path || design.original_pdf_path,
                            )
                          }
                          className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
                          title="Open PDF in external reader"
                        >
                          <ExternalLink className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void window.designVault?.openInFolder(design.original_pdf_path)
                          }
                          className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
                          title="Show containing PDF in folder"
                        >
                          <FolderOpen className="w-4 h-4" />
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Large Preview & Side-by-Side Comparison Modal */}
      <DesignPreviewModal
        design={previewItem?.design ?? null}
        similarityScore={previewItem?.similarity_score}
        algorithmDetails={previewItem?.algorithm_details}
        referenceImageUrl={queryPreviewUrl ?? undefined}
        onClose={() => setPreviewItem(null)}
        onToggleFavorite={(d) => void handleToggleFavorite(d)}
        onOpenInPdf={() => {
          if (previewItem) handleOpenInPdf(previewItem);
        }}
        onSelectDesign={(d) => {
          setPreviewItem({
            design: d,
            similarity_score:
              searchResponse?.results.find((r) => r.design.id === d.id)?.similarity_score ??
              0,
            algorithm_details:
              searchResponse?.results.find((r) => r.design.id === d.id)?.algorithm_details ??
              previewItem!.algorithm_details,
          });
        }}
      />
    </div>
  );
};
