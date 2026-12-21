export type NavigationView =
  | 'dashboard'
  | 'library'
  | 'search'
  | 'dxf'
  | 'designs'
  | 'favorites'
  | 'history'
  | 'queue'
  | 'settings';

export interface BoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
  page_width?: number;
  page_height?: number;
}

export type PdfProcessingStatus =
  | 'pending'
  | 'queued'
  | 'processing'
  | 'indexed'
  | 'partial_error'
  | 'failed'
  | 'cancelled';

export interface PdfDocument {
  id: number;
  filename: string;
  original_path: string;
  stored_path: string;
  file_hash: string;
  total_pages: number;
  processed_pages: number;
  extracted_designs_count: number;
  file_size: number;
  processing_status: PdfProcessingStatus;
  error_message?: string | null;
  imported_at: string;
  indexed_at?: string | null;
}

export interface PdfPage {
  id: number;
  pdf_id: number;
  page_number: number;
  rendered_image_path: string;
  thumbnail_path: string;
  page_width: number;
  page_height: number;
  processing_status: string;
  designs_count: number;
  error_message?: string | null;
}

export interface DesignItem {
  id: number;
  pdf_id: number;
  page_id: number;
  pdf_filename: string;
  original_pdf_path: string;
  stored_pdf_path: string;
  page_number: number;
  design_number: number;
  crop_image_path: string;
  thumbnail_path: string;
  bounding_box: BoundingBox;
  is_manual: boolean;
  is_favorite: boolean;
  created_at: string;
}

export interface AlgorithmBreakdown {
  orb_score: number;
  template_score: number;
  contour_score: number;
  structural_score: number;
  orb_good_matches: number;
  orb_query_keypoints: number;
  orb_target_keypoints: number;
  avg_hamming_distance: number;
  polarities_tested: string;
}

export type SearchMode = 'both' | 'exact' | 'related';

export interface StyleSummary {
  dominant_pattern: string;
  tags: string[];
  privacy_level: string;
  open_area_percent: number;
  square_ratio: number;
  rounded_ratio: number;
  diamond_ratio: number;
  hexagon_ratio: number;
  linear_wave_ratio: number;
  organic_ratio: number;
  radial_symmetry: number;
  symmetry_score: number;
  inner_cutouts_count: number;
}

export interface RelatedStyleBreakdown {
  inner_shape_score: number;
  orientation_score: number;
  symmetry_layout_score: number;
}

export interface RelatedResultItem {
  design: DesignItem;
  related_score: number;
  style_tags: string[];
  match_reason: string;
  style_breakdown: RelatedStyleBreakdown;
}

export interface SearchResultItem {
  design: DesignItem;
  similarity_score: number;
  algorithm_details: AlgorithmBreakdown;
}

export interface SearchResponse {
  history_id: number;
  reference_image_path: string;
  threshold: number;
  search_mode: SearchMode;
  related_threshold: number;
  total_candidates_scanned: number;
  results_count: number;
  related_count: number;
  elapsed_ms: number;
  query_style_summary?: StyleSummary | null;
  results: SearchResultItem[];
  related_results: RelatedResultItem[];
}

export interface SearchHistoryEntry {
  id: number;
  reference_image_path: string;
  search_threshold: number;
  results_count: number;
  created_at: string;
}

export interface FavoriteItem {
  id: number;
  design_id: number;
  created_at: string;
  design: DesignItem;
}

export interface DashboardSummary {
  total_pdfs: number;
  indexed_pdfs: number;
  total_pages: number;
  total_designs: number;
  total_favorites: number;
  total_storage_bytes: number;
  storage_dir: string;
  recent_pdfs: PdfDocument[];
  recent_searches: SearchHistoryEntry[];
}

export interface ImportPdfResult {
  imported: PdfDocument[];
  duplicates: Array<{
    source_path: string;
    existing_pdf_id: number;
    existing_filename: string;
    file_hash: string;
  }>;
  errors: Array<{
    source_path: string;
    error: string;
  }>;
}

export interface QueueJobInfo {
  pdf_id: number;
  filename: string;
  status: string;
  total_pages: number;
  processed_pages: number;
  failed_pages: number;
  extracted_designs: number;
  progress_percent: number;
  failed_page_numbers: number[];
  error_message?: string | null;
}

export interface QueueStatus {
  is_running: boolean;
  cancel_requested: boolean;
  current_job: QueueJobInfo | null;
  queued_jobs: QueueJobInfo[];
  recent_jobs: QueueJobInfo[];
}

export interface SegmentationSettings {
  adaptive_block_size: number;
  adaptive_c: number;
  morph_kernel_ratio: number;
  merge_gap_ratio: number;
  min_area_ratio: number;
  max_area_ratio: number;
  ignore_outer_border: boolean;
  split_oversized_blobs: boolean;
}

export interface MatchingSettings {
  orb_weight: number;
  template_weight: number;
  contour_weight: number;
  structural_weight: number;
  orb_max_features: number;
  check_inverted_polarity: boolean;
  check_rotations: boolean;
}

export interface AppSettings {
  storage_dir: string;
  default_similarity_threshold: number;
  pdf_render_dpi: number;
  max_search_results: number;
  processing_concurrency: number;
  thumbnail_quality: number;
  segmentation: SegmentationSettings;
  matching: MatchingSettings;
}

export interface PdfViewerTarget {
  pdfId: number;
  pdfFilename: string;
  storedPdfPath: string;
  originalPdfPath: string;
  pageNumber: number;
  highlightDesignId?: number;
  highlightBox?: BoundingBox;
  searchMatches?: SearchResultItem[];
}

export interface DxfTraceOptions {
  threshold_mode?: 'auto' | 'adaptive' | 'manual';
  threshold_value?: number;
  invert?: boolean;
  smoothness?: number;
  min_area_px?: number;
  include_outer_frame?: boolean;
  units?: 'mm' | 'inch';
  target_width?: number;
  force_raster_trace?: boolean;
  despeckle?: number;
}

export interface DxfSummary {
  vector_source: 'pdf_native_vectors' | 'opencv_contour_trace' | string;
  path_count: number;
  outer_count: number;
  cutout_count: number;
  open_count: number;
  vertex_count: number;
  width_units: number;
  height_units: number;
  units: 'mm' | 'inch' | string;
  threshold_used: number;
  preview_png_data_url?: string | null;
  export_path?: string | null;
}

export interface ToastMessage {
  id: string;
  type: 'info' | 'success' | 'warning' | 'error';
  title: string;
  description?: string;
}
