import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Maximize2,
  Minimize2,
  PanelLeft,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useApp } from '@/store/AppContext';
import type { BoundingBox, PdfViewerTarget, SearchResultItem } from '@/types/api';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface ThumbnailCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  active: boolean;
  hasMatch: boolean;
  onSelect: () => void;
}

const PdfThumbnailItem: React.FC<ThumbnailCanvasProps> = ({
  pdfDoc,
  pageNumber,
  active,
  hasMatch,
  onSelect,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    async function renderThumb() {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: 0.22 });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;
      } catch {
        // Ignore cancelled thumbnail render
      }
    }

    void renderThumb();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNumber]);

  return (
    <button
      type="button"
      onClick={onSelect}
      className={`w-full p-2 rounded-lg border text-center transition-colors ${
        active
          ? 'border-accent bg-accent-soft/50'
          : 'border-line bg-surface-panel hover:bg-surface-hover'
      }`}
    >
      <div className="bg-white rounded border border-line overflow-hidden flex items-center justify-center">
        <canvas ref={canvasRef} className="max-w-full h-auto block" />
      </div>
      <div className="mt-1.5 flex items-center justify-center gap-1.5 text-[11px] font-medium text-ink-secondary tabular-nums">
        <span>Page {pageNumber}</span>
        {hasMatch ? (
          <span className="w-2 h-2 rounded-full bg-amber-500" title="Contains search match" />
        ) : null}
      </div>
    </button>
  );
};

export const PdfViewerModal: React.FC = () => {
  const { api, viewerTarget, closePdfViewer, openPdfViewer, pushToast } = useApp();

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [totalPages, setTotalPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [renderingPage, setRenderingPage] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [fitWidth, setFitWidth] = useState(true);
  const [zoomScale, setZoomScale] = useState(1.0);
  const [showThumbnails, setShowThumbnails] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [canvasDims, setCanvasDims] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportContainerRef = useRef<HTMLDivElement | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(800);

  // Sync currentPage when viewerTarget changes
  useEffect(() => {
    if (!viewerTarget) return;
    setCurrentPage(Math.max(1, viewerTarget.pageNumber));
    setPageInput(String(Math.max(1, viewerTarget.pageNumber)));
  }, [viewerTarget]);

  // Measure viewport container for Fit Width
  useEffect(() => {
    const el = viewportContainerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 100) {
          setContainerWidth(entry.contentRect.width);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewerTarget, showThumbnails]);

  // Load PDF.js document whenever target pdfId changes
  useEffect(() => {
    if (!viewerTarget || !api) {
      setPdfDoc(null);
      setTotalPages(0);
      return;
    }

    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    setLoadingPdf(true);
    setErrorMsg(null);

    const loadingTask = pdfjsLib.getDocument({
      url: api.getPdfStreamUrl(viewerTarget.pdfId),
      withCredentials: false,
    });

    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void doc.destroy();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setTotalPages(doc.numPages);
        setCurrentPage((prev) => Math.min(Math.max(1, prev), doc.numPages));
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Unable to load PDF document');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPdf(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy();
      if (loadedDoc) {
        void loadedDoc.destroy();
      }
    };
  }, [viewerTarget?.pdfId, api]);

  // Render active page to canvas
  useEffect(() => {
    if (!pdfDoc || currentPage < 1 || currentPage > pdfDoc.numPages) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    async function renderActivePage() {
      setRenderingPage(true);
      try {
        const page = await pdfDoc!.getPage(currentPage);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1.0 });
        const targetScale = fitWidth
          ? Math.max(0.4, Math.min(3.0, (containerWidth - 56) / baseViewport.width))
          : zoomScale;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssViewport = page.getViewport({ scale: targetScale });
        const renderViewport = page.getViewport({ scale: targetScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;

        setCanvasDims({
          width: Math.floor(cssViewport.width),
          height: Math.floor(cssViewport.height),
        });

        renderTask = page.render({ canvasContext: ctx, viewport: renderViewport });
        await renderTask.promise;

        if (!cancelled && highlightRef.current) {
          highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== 'RenderingCancelledException') {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to render PDF page');
        }
      } finally {
        if (!cancelled) setRenderingPage(false);
      }
    }

    void renderActivePage();
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, currentPage, fitWidth, zoomScale, containerWidth]);

  // Keyboard shortcuts inside PDF Viewer (Escape, ArrowLeft/Right)
  useEffect(() => {
    if (!viewerTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isFullscreen) {
          void handleToggleFullscreen();
        } else {
          closePdfViewer();
        }
      } else if (e.key === 'ArrowLeft' && document.activeElement?.tagName !== 'INPUT') {
        goToPage(currentPage - 1);
      } else if (e.key === 'ArrowRight' && document.activeElement?.tagName !== 'INPUT') {
        goToPage(currentPage + 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const goToPage = useCallback(
    (pg: number) => {
      if (!totalPages) return;
      const clamped = Math.max(1, Math.min(totalPages, pg));
      setCurrentPage(clamped);
      setPageInput(String(clamped));
    },
    [totalPages],
  );

  const handleToggleFullscreen = async () => {
    if (window.designVault) {
      const next = await window.designVault.toggleFullscreen();
      setIsFullscreen(next);
    } else if (containerRef.current) {
      if (!document.fullscreenElement) {
        await containerRef.current.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    }
  };

  // Search matches support (prev/next match navigation across results)
  const matches = viewerTarget?.searchMatches ?? [];
  const currentMatchIndex = useMemo(() => {
    if (!viewerTarget || matches.length === 0) return -1;
    return matches.findIndex((m) => m.design.id === viewerTarget.highlightDesignId);
  }, [viewerTarget, matches]);

  const navigateMatch = (delta: number) => {
    if (matches.length === 0) return;
    const baseIdx = currentMatchIndex >= 0 ? currentMatchIndex : 0;
    const nextIdx = (baseIdx + delta + matches.length) % matches.length;
    const nextMatch: SearchResultItem = matches[nextIdx];
    const nextTarget: PdfViewerTarget = {
      pdfId: nextMatch.design.pdf_id,
      pdfFilename: nextMatch.design.pdf_filename,
      storedPdfPath: nextMatch.design.stored_pdf_path,
      originalPdfPath: nextMatch.design.original_pdf_path,
      pageNumber: nextMatch.design.page_number,
      highlightDesignId: nextMatch.design.id,
      highlightBox: nextMatch.design.bounding_box,
      searchMatches: matches,
    };
    openPdfViewer(nextTarget);
  };

  // Determine active highlight box if we are on the matching page
  const activeHighlightBox: BoundingBox | null = useMemo(() => {
    if (!viewerTarget) return null;
    if (
      viewerTarget.highlightBox &&
      currentPage === viewerTarget.pageNumber
    ) {
      return viewerTarget.highlightBox;
    }
    const matchOnPage = matches.find(
      (m) => m.design.pdf_id === viewerTarget.pdfId && m.design.page_number === currentPage,
    );
    return matchOnPage ? matchOnPage.design.bounding_box : null;
  }, [viewerTarget, currentPage, matches]);

  const pagesWithMatchesInPdf = useMemo(() => {
    if (!viewerTarget) return new Set<number>();
    const s = new Set<number>();
    if (viewerTarget.highlightBox) s.add(viewerTarget.pageNumber);
    for (const m of matches) {
      if (m.design.pdf_id === viewerTarget.pdfId) s.add(m.design.page_number);
    }
    return s;
  }, [viewerTarget, matches]);

  if (!viewerTarget) return null;

  const boxStyle =
    activeHighlightBox &&
    activeHighlightBox.page_width &&
    activeHighlightBox.page_height
      ? {
          left: `${(activeHighlightBox.x / activeHighlightBox.page_width) * 100}%`,
          top: `${(activeHighlightBox.y / activeHighlightBox.page_height) * 100}%`,
          width: `${(activeHighlightBox.w / activeHighlightBox.page_width) * 100}%`,
          height: `${(activeHighlightBox.h / activeHighlightBox.page_height) * 100}%`,
        }
      : null;

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-[60] bg-surface-canvas flex flex-col"
      role="dialog"
      aria-modal="true"
      aria-label={`PDF Viewer: ${viewerTarget.pdfFilename}`}
    >
      {/* Top Toolbar */}
      <div className="h-14 px-4 bg-surface-panel border-b border-line flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setShowThumbnails((s) => !s)}
            className="w-8 h-8 rounded-lg border border-line bg-surface-panel text-ink-secondary hover:text-ink-primary hover:bg-surface-hover inline-flex items-center justify-center shrink-0"
            title="Toggle page thumbnails"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-ink-primary truncate">
              {viewerTarget.pdfFilename}
            </div>
            <div className="text-[11px] text-ink-muted truncate">
              {viewerTarget.originalPdfPath}
            </div>
          </div>
        </div>

        {/* Page navigation + Zoom controls */}
        <div className="flex items-center gap-2 shrink-0">
          {matches.length > 1 ? (
            <div className="flex items-center gap-1 mr-2 px-2 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-1.5"
                onClick={() => navigateMatch(-1)}
                title="Previous matching result"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </Button>
              <span className="text-xs font-medium text-amber-800 dark:text-amber-300 tabular-nums px-1">
                Match {currentMatchIndex >= 0 ? currentMatchIndex + 1 : 1}/{matches.length}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-1.5"
                onClick={() => navigateMatch(1)}
                title="Next matching result"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          ) : null}

          <div className="flex items-center gap-1 border border-line rounded-lg px-1.5 py-0.5 bg-surface-canvas">
            <button
              type="button"
              onClick={() => goToPage(currentPage - 1)}
              disabled={currentPage <= 1}
              className="p-1 text-ink-secondary hover:text-ink-primary disabled:opacity-40"
              aria-label="Previous page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = Number(pageInput);
                if (Number.isFinite(parsed)) goToPage(parsed);
              }}
              className="flex items-center gap-1 text-xs tabular-nums"
            >
              <input
                type="text"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value)}
                className="w-10 text-center bg-surface-panel border border-line rounded px-1 py-0.5 text-xs"
                aria-label="Page number"
              />
              <span className="text-ink-muted">/ {totalPages || '—'}</span>
            </form>
            <button
              type="button"
              onClick={() => goToPage(currentPage + 1)}
              disabled={currentPage >= totalPages}
              className="p-1 text-ink-secondary hover:text-ink-primary disabled:opacity-40"
              aria-label="Next page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="hidden sm:flex items-center gap-1 border border-line rounded-lg px-1.5 py-0.5 bg-surface-canvas">
            <button
              type="button"
              onClick={() => {
                setFitWidth(false);
                setZoomScale((z) => Math.max(0.5, +(z - 0.15).toFixed(2)));
              }}
              className="p-1 text-ink-secondary hover:text-ink-primary"
              title="Zoom out"
              aria-label="Zoom out"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setFitWidth((fw) => !fw)}
              className={`px-2 py-0.5 rounded text-xs font-medium tabular-nums ${
                fitWidth
                  ? 'bg-accent-soft text-accent-ink'
                  : 'text-ink-secondary hover:text-ink-primary'
              }`}
            >
              {fitWidth ? 'Fit Width' : `${Math.round(zoomScale * 100)}%`}
            </button>
            <button
              type="button"
              onClick={() => {
                setFitWidth(false);
                setZoomScale((z) => Math.min(3.0, +(z + 0.15).toFixed(2)));
              }}
              className="p-1 text-ink-secondary hover:text-ink-primary"
              title="Zoom in"
              aria-label="Zoom in"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>

          {window.designVault ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<ExternalLink className="w-3.5 h-3.5" />}
              onClick={() =>
                void window.designVault
                  ?.openPdfExternally(
                    viewerTarget.storedPdfPath || viewerTarget.originalPdfPath,
                  )
                  .catch((err) =>
                    pushToast({
                      type: 'error',
                      title: 'External Open Failed',
                      description: err instanceof Error ? err.message : 'Unable to open PDF',
                    }),
                  )
              }
            >
              Open File
            </Button>
          ) : null}

          <button
            type="button"
            onClick={() => void handleToggleFullscreen()}
            className="w-8 h-8 rounded-lg border border-line bg-surface-panel text-ink-secondary hover:text-ink-primary hover:bg-surface-hover inline-flex items-center justify-center"
            title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen mode'}
            aria-label="Toggle fullscreen"
          >
            {isFullscreen ? (
              <Minimize2 className="w-4 h-4" />
            ) : (
              <Maximize2 className="w-4 h-4" />
            )}
          </button>

          <Button
            variant="secondary"
            size="sm"
            icon={<X className="w-4 h-4" />}
            onClick={() => {
              if (isFullscreen && window.designVault) {
                void window.designVault.toggleFullscreen();
              }
              closePdfViewer();
            }}
          >
            Close
          </Button>
        </div>
      </div>

      {/* Main Viewer Body */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Page Thumbnails Sidebar */}
        {showThumbnails ? (
          <aside className="w-48 bg-surface-sidebar border-r border-line overflow-y-auto p-3 space-y-2.5 shrink-0">
            {pdfDoc
              ? Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => (
                  <PdfThumbnailItem
                    key={pg}
                    pdfDoc={pdfDoc}
                    pageNumber={pg}
                    active={pg === currentPage}
                    hasMatch={pagesWithMatchesInPdf.has(pg)}
                    onSelect={() => goToPage(pg)}
                  />
                ))
              : null}
          </aside>
        ) : null}

        {/* Active PDF Page Canvas + Highlight Overlay */}
        <div
          ref={viewportContainerRef}
          className="flex-1 overflow-auto p-6 flex flex-col items-center bg-surface-canvas"
        >
          {errorMsg ? (
            <div className="bg-surface-panel border border-red-300 dark:border-red-800 rounded-xl p-6 max-w-md text-center space-y-2 mt-12">
              <div className="text-sm font-semibold text-red-600 dark:text-red-400">
                Unable to Render PDF
              </div>
              <div className="text-xs text-ink-secondary">{errorMsg}</div>
            </div>
          ) : loadingPdf ? (
            <div className="text-sm text-ink-secondary mt-20">
              Loading PDF document locally...
            </div>
          ) : (
            <div className="relative inline-block shadow-xl border border-line-strong bg-white">
              <canvas ref={canvasRef} className="block" />
              {boxStyle && canvasDims.width > 0 ? (
                <div
                  ref={highlightRef}
                  style={boxStyle}
                  className="absolute border-[3px] border-amber-500 bg-amber-400/20 rounded-sm pointer-events-none shadow-[0_0_0_3px_rgba(245,158,11,0.25)]"
                >
                  <div className="absolute -top-6 left-0 whitespace-nowrap">
                    <Badge tone="warning" className="shadow-sm font-semibold">
                      Matched Design Region
                    </Badge>
                  </div>
                </div>
              ) : null}
              {renderingPage ? (
                <div className="absolute top-3 right-3 px-2 py-1 rounded bg-slate-900/75 text-white text-[11px]">
                  Rendering...
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
