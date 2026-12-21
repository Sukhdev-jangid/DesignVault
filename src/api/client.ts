import type {
  AppSettings,
  BoundingBox,
  DashboardSummary,
  DesignItem,
  DxfSummary,
  DxfTraceOptions,
  FavoriteItem,
  ImportPdfResult,
  PdfDocument,
  PdfPage,
  QueueStatus,
  SearchHistoryEntry,
  SearchMode,
  SearchResponse,
} from '@/types/api';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'ApiError';
  }
}

export class DesignVaultApiClient {
  private baseUrl: string;
  private token: string;

  constructor(baseUrl: string, token: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token;
  }

  public updateConnection(baseUrl: string, token: string): void {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.token = token;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public getToken(): string {
    return this.token;
  }

  public getAssetUrl(filePath: string, cacheBust?: string | number): string {
    if (!filePath) return '';
    const params = new URLSearchParams();
    params.set('path', filePath);
    if (this.token) params.set('token', this.token);
    if (cacheBust !== undefined) params.set('v', String(cacheBust));
    return `${this.baseUrl}/api/files/view?${params.toString()}`;
  }

  public getPdfStreamUrl(pdfId: number): string {
    const params = new URLSearchParams();
    if (this.token) params.set('token', this.token);
    return `${this.baseUrl}/api/pdfs/${pdfId}/file?${params.toString()}`;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.token) {
      headers.set('X-DesignVault-Token', this.token);
    }
    if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!res.ok) {
      let detail = `Request failed (${res.status})`;
      try {
        const body = (await res.json()) as { detail?: string };
        if (body.detail) detail = body.detail;
      } catch {
        // ignore JSON parse failure
      }
      throw new ApiError(res.status, detail);
    }

    if (res.status === 204) {
      return undefined as T;
    }

    return (await res.json()) as T;
  }

  public health(): Promise<{ status: string; version: string; data_dir: string }> {
    return this.request('/api/health');
  }

  public getDashboard(): Promise<DashboardSummary> {
    return this.request('/api/dashboard');
  }

  public listPdfs(params?: {
    search?: string;
    status?: string;
    date_from?: string;
    date_to?: string;
  }): Promise<PdfDocument[]> {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.date_from) qs.set('date_from', params.date_from);
    if (params?.date_to) qs.set('date_to', params.date_to);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/pdfs${suffix}`);
  }

  public importPdfs(filePaths: string[]): Promise<ImportPdfResult> {
    return this.request('/api/pdfs/import', {
      method: 'POST',
      body: JSON.stringify({ file_paths: filePaths }),
    });
  }

  public getPdfDetails(pdfId: number): Promise<{ pdf: PdfDocument; pages: PdfPage[] }> {
    return this.request(`/api/pdfs/${pdfId}`);
  }

  public reindexPdf(pdfId: number): Promise<{ queued: boolean; pdf_id: number }> {
    return this.request(`/api/pdfs/${pdfId}/reindex`, { method: 'POST' });
  }

  public deletePdf(pdfId: number): Promise<{ deleted: boolean }> {
    return this.request(`/api/pdfs/${pdfId}`, { method: 'DELETE' });
  }

  public listDesigns(params?: {
    pdf_id?: number;
    page_number?: number;
    page_id?: number;
    limit?: number;
    offset?: number;
  }): Promise<{ items: DesignItem[]; total: number }> {
    const qs = new URLSearchParams();
    if (params?.pdf_id !== undefined) qs.set('pdf_id', String(params.pdf_id));
    if (params?.page_number !== undefined) qs.set('page_number', String(params.page_number));
    if (params?.page_id !== undefined) qs.set('page_id', String(params.page_id));
    if (params?.limit !== undefined) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request(`/api/designs${suffix}`);
  }

  public createManualDesign(
    pageId: number,
    boundingBox: BoundingBox,
  ): Promise<DesignItem> {
    return this.request(`/api/pages/${pageId}/designs`, {
      method: 'POST',
      body: JSON.stringify({ bounding_box: boundingBox }),
    });
  }

  public updateDesignBox(
    designId: number,
    boundingBox: BoundingBox,
  ): Promise<DesignItem> {
    return this.request(`/api/designs/${designId}`, {
      method: 'PATCH',
      body: JSON.stringify({ bounding_box: boundingBox }),
    });
  }

  public deleteDesign(designId: number): Promise<{ deleted: boolean }> {
    return this.request(`/api/designs/${designId}`, { method: 'DELETE' });
  }

  public resegmentPage(
    pageId: number,
    overrides?: Partial<AppSettings['segmentation']>,
  ): Promise<{ page_id: number; designs: DesignItem[] }> {
    return this.request(`/api/pages/${pageId}/resegment`, {
      method: 'POST',
      body: JSON.stringify(overrides ?? {}),
    });
  }

  public searchByUpload(
    file: File,
    options?: {
      threshold?: number;
      max_results?: number;
      search_mode?: SearchMode;
      related_threshold?: number;
      max_related?: number;
      orb_weight?: number;
      template_weight?: number;
      contour_weight?: number;
      structural_weight?: number;
    },
  ): Promise<SearchResponse> {
    const form = new FormData();
    form.append('file', file);
    if (options?.threshold !== undefined) form.append('threshold', String(options.threshold));
    if (options?.max_results !== undefined) form.append('max_results', String(options.max_results));
    if (options?.search_mode !== undefined) form.append('search_mode', options.search_mode);
    if (options?.related_threshold !== undefined)
      form.append('related_threshold', String(options.related_threshold));
    if (options?.max_related !== undefined)
      form.append('max_related', String(options.max_related));
    if (options?.orb_weight !== undefined) form.append('orb_weight', String(options.orb_weight));
    if (options?.template_weight !== undefined)
      form.append('template_weight', String(options.template_weight));
    if (options?.contour_weight !== undefined)
      form.append('contour_weight', String(options.contour_weight));
    if (options?.structural_weight !== undefined)
      form.append('structural_weight', String(options.structural_weight));

    return this.request('/api/search/upload', {
      method: 'POST',
      body: form,
    });
  }

  public searchByPath(
    imagePath: string,
    options?: {
      threshold?: number;
      max_results?: number;
      search_mode?: SearchMode;
      related_threshold?: number;
      max_related?: number;
      orb_weight?: number;
      template_weight?: number;
      contour_weight?: number;
      structural_weight?: number;
    },
  ): Promise<SearchResponse> {
    return this.request('/api/search/path', {
      method: 'POST',
      body: JSON.stringify({
        image_path: imagePath,
        ...options,
      }),
    });
  }

  public listFavorites(): Promise<FavoriteItem[]> {
    return this.request('/api/favorites');
  }

  public toggleFavorite(designId: number, favorite: boolean): Promise<{ is_favorite: boolean }> {
    if (favorite) {
      return this.request(`/api/favorites/${designId}`, { method: 'POST' });
    }
    return this.request(`/api/favorites/${designId}`, { method: 'DELETE' });
  }

  public listSearchHistory(limit = 50): Promise<SearchHistoryEntry[]> {
    return this.request(`/api/history?limit=${limit}`);
  }

  public deleteSearchHistory(historyId: number): Promise<{ deleted: boolean }> {
    return this.request(`/api/history/${historyId}`, { method: 'DELETE' });
  }

  public clearSearchHistory(): Promise<{ cleared: boolean }> {
    return this.request('/api/history', { method: 'DELETE' });
  }

  public getQueueStatus(): Promise<QueueStatus> {
    return this.request('/api/queue/status');
  }

  public cancelQueue(): Promise<{ cancelled: boolean }> {
    return this.request('/api/queue/cancel', { method: 'POST' });
  }

  public retryFailedProcessing(pdfId?: number): Promise<{ requeued: number }> {
    return this.request('/api/queue/retry', {
      method: 'POST',
      body: JSON.stringify(pdfId ? { pdf_id: pdfId } : {}),
    });
  }

  public getSettings(): Promise<AppSettings> {
    return this.request('/api/settings');
  }

  public updateSettings(settings: Partial<AppSettings>): Promise<AppSettings> {
    return this.request('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
  }

  public createBackup(destinationPath: string): Promise<{ backup_path: string; size_bytes: number }> {
    return this.request('/api/backup/create', {
      method: 'POST',
      body: JSON.stringify({ destination_path: destinationPath }),
    });
  }

  public restoreBackup(sourcePath: string): Promise<{ restored: boolean; message: string }> {
    return this.request('/api/backup/restore', {
      method: 'POST',
      body: JSON.stringify({ source_path: sourcePath }),
    });
  }

  public exportClientSheet(
    designIds: number[],
    destinationPath: string,
    title = 'DesignVault — Client CNC Selection',
    exportFormat: 'auto' | 'pdf' | 'png_zip' | 'dxf_zip' = 'auto',
    dxfUnits: 'mm' | 'inch' = 'mm',
    dxfTargetWidth = 600.0,
  ): Promise<{ export_path: string; count: number; format: string }> {
    return this.request('/api/designs/export-sheet', {
      method: 'POST',
      body: JSON.stringify({
        design_ids: designIds,
        destination_path: destinationPath,
        title,
        export_format: exportFormat,
        units: dxfUnits,
        target_width: dxfTargetWidth,
      }),
    });
  }

  public previewDesignDxf(designId: number, options?: DxfTraceOptions): Promise<DxfSummary> {
    return this.request(`/api/dxf/preview-design/${designId}`, {
      method: 'POST',
      body: JSON.stringify(options ?? {}),
    });
  }

  public exportDesignDxf(
    designId: number,
    destinationPath: string,
    options?: DxfTraceOptions,
  ): Promise<DxfSummary> {
    return this.request(`/api/dxf/export-design/${designId}`, {
      method: 'POST',
      body: JSON.stringify({
        destination_path: destinationPath,
        ...(options ?? {}),
      }),
    });
  }

  public async downloadDesignDxfBlob(
    designId: number,
    options?: DxfTraceOptions,
  ): Promise<Blob> {
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (this.token) headers.set('X-DesignVault-Token', this.token);
    const res = await fetch(`${this.baseUrl}/api/dxf/download-design/${designId}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(options ?? {}),
    });
    if (!res.ok) {
      throw new ApiError(res.status, `DXF download failed (${res.status})`);
    }
    return res.blob();
  }

  private buildUploadDxfForm(file: File, options?: DxfTraceOptions, destinationPath?: string): FormData {
    const form = new FormData();
    form.append('file', file);
    if (destinationPath) form.append('destination_path', destinationPath);
    if (options?.threshold_mode !== undefined) form.append('threshold_mode', options.threshold_mode);
    if (options?.threshold_value !== undefined) form.append('threshold_value', String(options.threshold_value));
    if (options?.invert !== undefined) form.append('invert', String(options.invert));
    if (options?.smoothness !== undefined) form.append('smoothness', String(options.smoothness));
    if (options?.min_area_px !== undefined) form.append('min_area_px', String(options.min_area_px));
    if (options?.include_outer_frame !== undefined) form.append('include_outer_frame', String(options.include_outer_frame));
    if (options?.units !== undefined) form.append('units', options.units);
    if (options?.target_width !== undefined) form.append('target_width', String(options.target_width));
    if (options?.despeckle !== undefined) form.append('despeckle', String(options.despeckle));
    return form;
  }

  public previewUploadDxf(file: File, options?: DxfTraceOptions): Promise<DxfSummary> {
    return this.request('/api/dxf/preview-upload', {
      method: 'POST',
      body: this.buildUploadDxfForm(file, options),
    });
  }

  public exportUploadDxfToPath(
    file: File,
    destinationPath: string,
    options?: DxfTraceOptions,
  ): Promise<DxfSummary> {
    return this.request('/api/dxf/export-upload', {
      method: 'POST',
      body: this.buildUploadDxfForm(file, options, destinationPath),
    });
  }

  public async downloadUploadDxfBlob(file: File, options?: DxfTraceOptions): Promise<Blob> {
    const headers = new Headers();
    if (this.token) headers.set('X-DesignVault-Token', this.token);
    const res = await fetch(`${this.baseUrl}/api/dxf/export-upload`, {
      method: 'POST',
      headers,
      body: this.buildUploadDxfForm(file, options),
    });
    if (!res.ok) {
      throw new ApiError(res.status, `DXF conversion failed (${res.status})`);
    }
    return res.blob();
  }
}
