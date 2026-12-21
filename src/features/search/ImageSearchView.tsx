import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Download,
  ExternalLink,
  FileCode2,
  FileDown,
  FileText,
  FolderOpen,
  Heart,
  ImagePlus,
  Layers,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Upload,
} from 'lucide-react';
import { DesignPreviewModal } from '@/components/designs/DesignPreviewModal';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { CardGridSkeleton } from '@/components/ui/Skeleton';
import { useApp } from '@/store/AppContext';
import type {
  DesignItem,
  RelatedResultItem,
  SearchMode,
  SearchResponse,
  SearchResultItem,
} from '@/types/api';
import { exportDesignAsDxf } from '@/utils/dxfExportHelper';
import { formatDurationMs } from '@/utils/format';

type PreviewSelection =
  | { kind: 'exact'; item: SearchResultItem }
  | { kind: 'related'; item: RelatedResultItem }
  | { kind: 'design'; design: DesignItem };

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

  const [searchMode, setSearchMode] = useState<SearchMode>('both');
  const [threshold, setThreshold] = useState<number>(
    settings?.default_similarity_threshold ?? 90,
  );
  const [relatedThreshold, setRelatedThreshold] = useState<number>(65);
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
  const [previewSelection, setPreviewSelection] = useState<PreviewSelection | null>(null);
  const [relatedStyleFilter, setRelatedStyleFilter] = useState<string>('all');
  const [selectedForClient, setSelectedForClient] = useState<number[]>([]);
  const [exportingClientPack, setExportingClientPack] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setThreshold(settings.default_similarity_threshold);
    setMaxResults(settings.max_search_results);
    setOrbWeight(settings.matching.orb_weight);
    setTemplateWeight(settings.matching.template_weight);
    setContourWeight(settings.matching.contour_weight);
    setStructuralWeight(settings.matching.structural_weight);
  }, [settings]);

  const buildSearchOptions = useCallback(
    (overrides?: { threshold?: number; searchMode?: SearchMode; relatedThreshold?: number }) => ({
      threshold: overrides?.threshold ?? threshold,
      max_results: maxResults,
      search_mode: overrides?.searchMode ?? searchMode,
      related_threshold: overrides?.relatedThreshold ?? relatedThreshold,
      max_related: 24,
      orb_weight: orbWeight,
      template_weight: templateWeight,
      contour_weight: contourWeight,
      structural_weight: structuralWeight,
    }),
    [
      threshold,
      maxResults,
      searchMode,
      relatedThreshold,
      orbWeight,
      templateWeight,
      contourWeight,
      structuralWeight,
    ],
  );

  const executeSearchWithFile = useCallback(
    async (
      file: File,
      overrides?: { threshold?: number; searchMode?: SearchMode; relatedThreshold?: number },
    ) => {
      if (!api) return;
      setSearching(true);
      try {
        const res = await api.searchByUpload(file, buildSearchOptions(overrides));
        setSearchResponse(res);
        setRelatedStyleFilter('all');
        setSelectedForClient([]);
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
    [api, buildSearchOptions, pushToast],
  );

  const executeSearchWithPath = useCallback(
    async (
      imgPath: string,
      overrides?: { threshold?: number; searchMode?: SearchMode; relatedThreshold?: number },
    ) => {
      if (!api) return;
      setSearching(true);
      try {
        const res = await api.searchByPath(imgPath, buildSearchOptions(overrides));
        setSearchResponse(res);
        setRelatedStyleFilter('all');
        setSelectedForClient([]);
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
    [api, buildSearchOptions, pushToast],
  );

  useEffect(() => {
    if (!pendingSearchImagePath || !api) return;
    const p = pendingSearchImagePath;
    setPendingSearchImagePath(null);
    void executeSearchWithPath(p);
  }, [
    pendingSearchImagePath,
    searchTriggerCounter,
    api,
    setPendingSearchImagePath,
    executeSearchWithPath,
  ]);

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
    if (file) handleSelectedFile(file);
  };

  const handleBrowseNative = async () => {
    if (window.designVault) {
      const chosenPath = await window.designVault.selectImage();
      if (chosenPath) void executeSearchWithPath(chosenPath);
    } else {
      fileInputRef.current?.click();
    }
  };

  const rerunCurrent = (overrides?: {
    threshold?: number;
    searchMode?: SearchMode;
    relatedThreshold?: number;
  }) => {
    if (queryPath) void executeSearchWithPath(queryPath, overrides);
    else if (queryFile) void executeSearchWithFile(queryFile, overrides);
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
              related_results: prev.related_results.map((r) =>
                r.design.id === design.id
                  ? { ...r, design: { ...r.design, is_favorite: next } }
                  : r,
              ),
            }
          : null,
      );
      if (previewSelection) {
        if (previewSelection.kind === 'exact' && previewSelection.item.design.id === design.id) {
          setPreviewSelection({
            kind: 'exact',
            item: {
              ...previewSelection.item,
              design: { ...previewSelection.item.design, is_favorite: next },
            },
          });
        } else if (
          previewSelection.kind === 'related' &&
          previewSelection.item.design.id === design.id
        ) {
          setPreviewSelection({
            kind: 'related',
            item: {
              ...previewSelection.item,
              design: { ...previewSelection.item.design, is_favorite: next },
            },
          });
        } else if (previewSelection.kind === 'design' && previewSelection.design.id === design.id) {
          setPreviewSelection({
            kind: 'design',
            design: { ...previewSelection.design, is_favorite: next },
          });
        }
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

  const handleOpenDesignInPdf = (design: DesignItem, matches?: SearchResultItem[]) => {
    setPreviewSelection(null);
    openPdfViewer({
      pdfId: design.pdf_id,
      pdfFilename: design.pdf_filename,
      storedPdfPath: design.stored_pdf_path,
      originalPdfPath: design.original_pdf_path,
      pageNumber: design.page_number,
      highlightDesignId: design.id,
      highlightBox: design.bounding_box,
      searchMatches: matches ?? searchResponse?.results ?? [],
    });
  };

  const toggleSelectForClient = (designId: number) => {
    setSelectedForClient((prev) =>
      prev.includes(designId) ? prev.filter((id) => id !== designId) : [...prev, designId],
    );
  };

  const handleExportDxfPack = async () => {
    if (!api || selectedForClient.length === 0) return;
    if (!window.designVault) {
      pushToast({
        type: 'info',
        title: 'Desktop Export Required',
        description: 'Run inside DesignVault desktop to pick export destination.',
      });
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = await window.designVault.selectClientExportDestination(
      `DesignVault-CNC-DXF-${stamp}.zip`,
      'dxf_zip',
    );
    if (!dest) return;
    setExportingClientPack(true);
    try {
      const res = await api.exportClientSheet(
        selectedForClient,
        dest,
        'DesignVault — CNC DXF Pack',
        'dxf_zip',
      );
      pushToast({
        type: 'success',
        title: `Exported ${res.count} CNC .DXF Files (ZIP)`,
        description: res.export_path,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'DXF Pack Export Failed',
        description: err instanceof Error ? err.message : 'Unable to export DXF pack',
      });
    } finally {
      setExportingClientPack(false);
    }
  };

  const handleExportClientPack = async () => {
    if (!api || selectedForClient.length === 0) return;
    if (!window.designVault) {
      pushToast({
        type: 'info',
        title: 'Desktop Export Required',
        description: 'Run inside DesignVault desktop to pick export destination.',
      });
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const dest = await window.designVault.selectClientExportDestination(
      `DesignVault-Client-Options-${stamp}.pdf`,
    );
    if (!dest) return;
    setExportingClientPack(true);
    try {
      const res = await api.exportClientSheet(selectedForClient, dest);
      pushToast({
        type: 'success',
        title: `Exported ${res.count} Designs (${res.format.toUpperCase()})`,
        description: `Ready to send to client: ${res.export_path}`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Client Export Failed',
        description: err instanceof Error ? err.message : 'Unable to export client selection',
      });
    } finally {
      setExportingClientPack(false);
    }
  };

  const availableRelatedTags = useMemo(() => {
    if (!searchResponse?.related_results) return [];
    const seen = new Set<string>();
    for (const rel of searchResponse.related_results) {
      if (rel.style_tags[0]) seen.add(rel.style_tags[0]);
    }
    return Array.from(seen);
  }, [searchResponse?.related_results]);

  const filteredRelatedResults = useMemo(() => {
    if (!searchResponse?.related_results) return [];
    if (relatedStyleFilter === 'all') return searchResponse.related_results;
    return searchResponse.related_results.filter((r) =>
      r.style_tags.includes(relatedStyleFilter),
    );
  }, [searchResponse?.related_results, relatedStyleFilter]);

  const renderCardActions = (design: DesignItem, onInspect: () => void, matches?: SearchResultItem[]) => {
    const isSelected = selectedForClient.includes(design.id);
    return (
    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-2.5 border-t border-line">
      <div className="flex items-center gap-1.5">
        <Button
          variant="primary"
          size="sm"
          icon={<FileText className="w-3.5 h-3.5" />}
          onClick={() => handleOpenDesignInPdf(design, matches)}
        >
          Page {design.page_number}
        </Button>
        <button
          type="button"
          onClick={() => toggleSelectForClient(design.id)}
          className={`h-8 px-2 rounded-md border text-xs font-medium inline-flex items-center gap-1 transition-colors ${
            isSelected
              ? 'bg-accent-soft text-accent-ink border-accent/40'
              : 'bg-surface-panel text-ink-secondary border-line hover:bg-surface-hover'
          }`}
          title="Select design for Client PDF / ZIP export"
        >
          {isSelected ? (
            <CheckSquare className="w-3.5 h-3.5 text-accent" />
          ) : (
            <Square className="w-3.5 h-3.5" />
          )}
          <span>Select</span>
        </button>
      </div>

      <div className="flex items-center gap-1">
        <Button variant="secondary" size="sm" onClick={onInspect}>
          Inspect
        </Button>
        <button
          type="button"
          onClick={() => void handleToggleFavorite(design)}
          className="p-1.5 rounded-md text-ink-muted hover:text-red-500 hover:bg-surface-hover transition-colors"
          title={design.is_favorite ? 'Remove favorite' : 'Save favorite'}
        >
          <Heart
            className={`w-4 h-4 ${design.is_favorite ? 'fill-red-500 text-red-500' : ''}`}
          />
        </button>
        {api ? (
          <button
            type="button"
            onClick={() => void exportDesignAsDxf(api, design, pushToast)}
            className="h-7 px-1.5 rounded-md border border-line bg-surface-panel text-[11px] font-semibold text-accent-ink hover:bg-accent-soft transition-colors inline-flex items-center gap-1"
            title="Export design as CNC .DXF vector file"
          >
            <FileCode2 className="w-3 h-3 text-accent" />
            <span>DXF</span>
          </button>
        ) : null}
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
              onClick={() => void window.designVault?.openInFolder(design.original_pdf_path)}
              className="p-1.5 rounded-md text-ink-muted hover:text-ink-primary hover:bg-surface-hover transition-colors"
              title="Show containing PDF in folder"
            >
              <FolderOpen className="w-4 h-4" />
            </button>
          </>
        ) : null}
      </div>
    </div>
    );
  };

  const previewModalProps = (() => {
    if (!previewSelection) return null;
    if (previewSelection.kind === 'exact') {
      return {
        design: previewSelection.item.design,
        similarityScore: previewSelection.item.similarity_score,
        scoreLabel: 'Exact Match',
        algorithmDetails: previewSelection.item.algorithm_details,
      };
    }
    if (previewSelection.kind === 'related') {
      return {
        design: previewSelection.item.design,
        relatedDetails: {
          score: previewSelection.item.related_score,
          tags: previewSelection.item.style_tags,
          matchReason: previewSelection.item.match_reason,
          breakdown: previewSelection.item.style_breakdown,
        },
      };
    }
    return { design: previewSelection.design };
  })();

  const modeOptions: Array<{ id: SearchMode; label: string }> = [
    { id: 'both', label: 'Exact + Related' },
    { id: 'exact', label: 'Exact Match Only' },
    { id: 'related', label: 'Related Suggestions Only' },
  ];

  const showExactSection = searchMode === 'both' || searchMode === 'exact';
  const showRelatedSection = searchMode === 'both' || searchMode === 'related';

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Reference Image Dropzone */}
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
                    onClick={() => rerunCurrent()}
                  >
                    Re-run Search
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          {/* Detected inner pattern summary for uploaded reference */}
          {searchResponse?.query_style_summary ? (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
              <span className="font-medium text-ink-secondary">
                Detected CNC Style:
              </span>
              {searchResponse.query_style_summary.tags.map((tag) => (
                <Badge key={tag} tone="accent">
                  {tag}
                </Badge>
              ))}
              <span className="text-ink-muted tabular-nums">
                ({searchResponse.query_style_summary.inner_cutouts_count} cutouts ·{' '}
                {searchResponse.query_style_summary.open_area_percent.toFixed(0)}% open area)
              </span>
            </div>
          ) : null}
        </Card>

        {/* Right: Dual Search Mode & Threshold Parameters */}
        <Card className="lg:col-span-5 space-y-3.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink-primary">
              <SlidersHorizontal className="w-4 h-4 text-accent" />
              <span>Search Mode & Parameters</span>
            </div>
            <Badge tone="accent">
              {searchMode === 'related'
                ? `${relatedThreshold.toFixed(0)}% Style`
                : `${threshold.toFixed(0)}% Exact`}
            </Badge>
          </div>

          {/* Search Mode Segmented Selector */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-surface-canvas border border-line">
            {modeOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSearchMode(opt.id);
                  if (queryPath || queryFile) {
                    rerunCurrent({ searchMode: opt.id });
                  }
                }}
                className={`px-2 py-1.5 rounded-md text-xs font-medium transition-colors truncate ${
                  searchMode === opt.id
                    ? 'bg-accent text-white shadow-sm'
                    : 'text-ink-secondary hover:text-ink-primary hover:bg-surface-hover'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {showExactSection ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-ink-secondary">
                <span>Exact Match Threshold</span>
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
          ) : null}

          {showRelatedSection ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-ink-secondary">
                <span>Related Pattern Threshold</span>
                <span className="tabular-nums font-medium text-ink-primary">
                  {relatedThreshold.toFixed(0)}% (CNC Style & Inner Pattern)
                </span>
              </div>
              <input
                type="range"
                min={35}
                max={90}
                step={1}
                value={relatedThreshold}
                onChange={(e) => setRelatedThreshold(Number(e.target.value))}
                className="w-full accent-accent"
              />
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-3">
            <label className="text-xs text-ink-secondary">Max Exact Results</label>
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

          <div className="border-t border-line pt-2">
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

      {/* Results Header Summary & Client Export Bar */}
      {searchResponse ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {showExactSection ? (
              <Badge tone="success">
                Exact Matches: {searchResponse.results_count}
              </Badge>
            ) : null}
            {showRelatedSection ? (
              <Badge tone="accent">
                Related Suggestions: {searchResponse.related_count}
              </Badge>
            ) : null}
            <Badge tone="neutral">
              {searchResponse.total_candidates_scanned} designs scanned in{' '}
              {formatDurationMs(searchResponse.elapsed_ms)}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {selectedForClient.length > 0 ? (
              <>
                <Button
                  variant="primary"
                  size="sm"
                  icon={<FileDown className="w-3.5 h-3.5" />}
                  loading={exportingClientPack}
                  onClick={() => void handleExportClientPack()}
                >
                  Export {selectedForClient.length} Selected for Client (PDF/ZIP)
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<FileCode2 className="w-3.5 h-3.5" />}
                  loading={exportingClientPack}
                  onClick={() => void handleExportDxfPack()}
                >
                  Export CNC .DXF Pack (ZIP)
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelectedForClient([])}
                >
                  Clear
                </Button>
              </>
            ) : null}
            {showExactSection && searchResponse.results_count === 0 && threshold > 75 ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setThreshold(75);
                  rerunCurrent({ threshold: 75 });
                }}
              >
                Lower Exact Threshold to 75%
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Main Results Body */}
      {searching ? (
        <CardGridSkeleton count={8} />
      ) : !searchResponse ? (
        <EmptyState
          icon={<Search className="w-5 h-5" />}
          title="Ready for Offline Visual Search"
          description="Upload, drag-drop, or paste a reference design image above. Choose Exact + Related to find exact catalog matches alongside related square, rounded, or similar inner-pattern suggestions."
        />
      ) : searchResponse.total_candidates_scanned === 0 ? (
        <EmptyState
          icon={<Sparkles className="w-5 h-5" />}
          title="Your catalog library is empty"
          description="Import and index a PDF catalog first so DesignVault can search exact and related designs."
          action={
            <Button variant="primary" size="sm" onClick={() => setActiveView('library')}>
              Import PDF Catalogs
            </Button>
          }
        />
      ) : (
        <div className="space-y-8">
          {/* SECTION 1: EXACT MATCHES */}
          {showExactSection ? (
            <section className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-ink-primary flex items-center gap-2">
                  <span>Exact Matching Designs ({searchResponse.results_count})</span>
                  <Badge tone="neutral">≥ {searchResponse.threshold.toFixed(0)}%</Badge>
                </h3>
              </div>

              {searchResponse.results.length === 0 ? (
                <Card className="text-xs text-ink-secondary py-5 text-center">
                  No exact design matched ≥ {searchResponse.threshold.toFixed(0)}%.
                  {searchResponse.related_count > 0
                    ? ' Review the Related & Similar Pattern Suggestions below or lower the exact threshold.'
                    : ' Try lowering the exact threshold slider.'}
                </Card>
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
                            onClick={() => setPreviewSelection({ kind: 'exact', item })}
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
                                Exact #{idx + 1}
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

                        {renderCardActions(
                          design,
                          () => setPreviewSelection({ kind: 'exact', item }),
                          searchResponse.results,
                        )}
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}

          {/* SECTION 2: RELATED & SIMILAR STYLE SUGGESTIONS */}
          {showRelatedSection ? (
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink-primary flex items-center gap-2">
                  <Layers className="w-4 h-4 text-accent" />
                  <span>
                    Related & Similar CNC Pattern Suggestions ({filteredRelatedResults.length})
                  </span>
                  <Badge tone="accent">
                    Style ≥ {searchResponse.related_threshold.toFixed(0)}%
                  </Badge>
                </h3>
                <span className="text-xs text-ink-muted">
                  Matches across Square/Brick, Rounded, Diamond, Honeycomb, Louver/Wave, Radial Mandala, Voronoi & Floral
                </span>
              </div>

              {availableRelatedTags.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setRelatedStyleFilter('all')}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                      relatedStyleFilter === 'all'
                        ? 'bg-accent text-white border-transparent'
                        : 'bg-surface-panel text-ink-secondary border-line hover:bg-surface-hover'
                    }`}
                  >
                    All Styles ({searchResponse.related_results.length})
                  </button>
                  {availableRelatedTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setRelatedStyleFilter(tag)}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
                        relatedStyleFilter === tag
                          ? 'bg-accent text-white border-transparent'
                          : 'bg-surface-panel text-ink-secondary border-line hover:bg-surface-hover'
                      }`}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              ) : null}

              {filteredRelatedResults.length === 0 ? (
                <Card className="text-xs text-ink-secondary py-5 text-center">
                  No additional related designs matched ≥{' '}
                  {searchResponse.related_threshold.toFixed(0)}%. Lower the Related Pattern
                  Threshold slider to broaden style suggestions.
                </Card>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {filteredRelatedResults.map((rel, idx) => {
                    const { design, related_score, style_tags, match_reason } = rel;
                    return (
                      <Card
                        key={design.id}
                        padding="md"
                        className="flex flex-col justify-between gap-3.5 hover:border-line-strong transition-colors"
                      >
                        <div className="flex gap-3.5">
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewSelection({ kind: 'related', item: rel })
                            }
                            className="w-28 h-28 rounded-lg bg-white border border-line flex items-center justify-center p-1.5 shrink-0 cursor-pointer hover:border-accent transition-colors"
                            title="Click to inspect style similarity"
                          >
                            {api ? (
                              <img
                                src={api.getAssetUrl(design.thumbnail_path, design.created_at)}
                                alt={`Related #${idx + 1}`}
                                className="max-w-full max-h-full object-contain"
                              />
                            ) : null}
                          </button>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-medium text-ink-muted tabular-nums">
                                Related #{idx + 1}
                              </span>
                              <Badge tone="accent">{related_score.toFixed(1)}% Style</Badge>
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

                            <div className="flex flex-wrap gap-1 pt-0.5">
                              {style_tags.slice(0, 2).map((tag) => (
                                <span
                                  key={tag}
                                  className="px-1.5 py-0.5 rounded bg-accent-soft text-accent-ink text-[10px] font-medium"
                                >
                                  {tag}
                                </span>
                              ))}
                            </div>

                            <div className="text-[11px] text-ink-muted line-clamp-2">
                              {match_reason}
                            </div>
                          </div>
                        </div>

                        {renderCardActions(design, () =>
                          setPreviewSelection({ kind: 'related', item: rel }),
                        )}
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>
          ) : null}
        </div>
      )}

      <DesignPreviewModal
        design={previewModalProps?.design ?? null}
        similarityScore={previewModalProps?.similarityScore}
        scoreLabel={previewModalProps?.scoreLabel}
        algorithmDetails={previewModalProps?.algorithmDetails}
        relatedDetails={previewModalProps?.relatedDetails}
        referenceImageUrl={queryPreviewUrl ?? undefined}
        onClose={() => setPreviewSelection(null)}
        onToggleFavorite={(d) => void handleToggleFavorite(d)}
        onOpenInPdf={(d) => {
          const isExact = previewSelection?.kind === 'exact';
          handleOpenDesignInPdf(d, isExact ? searchResponse?.results : undefined);
        }}
        onSelectDesign={(d) => {
          const exactMatch = searchResponse?.results.find((r) => r.design.id === d.id);
          if (exactMatch) {
            setPreviewSelection({ kind: 'exact', item: exactMatch });
            return;
          }
          const relMatch = searchResponse?.related_results.find((r) => r.design.id === d.id);
          if (relMatch) {
            setPreviewSelection({ kind: 'related', item: relMatch });
            return;
          }
          setPreviewSelection({ kind: 'design', design: d });
        }}
      />
    </div>
  );
};
