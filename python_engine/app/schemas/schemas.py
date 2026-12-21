from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field


class BoundingBoxSchema(BaseModel):
    x: int = Field(..., ge=0)
    y: int = Field(..., ge=0)
    w: int = Field(..., gt=0)
    h: int = Field(..., gt=0)
    page_width: int | None = None
    page_height: int | None = None


class PdfDocumentSchema(BaseModel):
    id: int
    filename: str
    original_path: str
    stored_path: str
    file_hash: str
    total_pages: int
    processed_pages: int
    extracted_designs_count: int = 0
    file_size: int
    processing_status: str
    error_message: str | None = None
    imported_at: datetime
    indexed_at: datetime | None = None


class PdfPageSchema(BaseModel):
    id: int
    pdf_id: int
    page_number: int
    rendered_image_path: str
    thumbnail_path: str
    page_width: int
    page_height: int
    processing_status: str
    designs_count: int = 0
    error_message: str | None = None


class DesignItemSchema(BaseModel):
    id: int
    pdf_id: int
    page_id: int
    pdf_filename: str
    original_pdf_path: str
    stored_pdf_path: str
    page_number: int
    design_number: int
    crop_image_path: str
    thumbnail_path: str
    bounding_box: BoundingBoxSchema
    is_manual: bool
    is_favorite: bool
    created_at: datetime


class AlgorithmBreakdownSchema(BaseModel):
    orb_score: float
    template_score: float
    contour_score: float
    structural_score: float
    orb_good_matches: int
    orb_query_keypoints: int
    orb_target_keypoints: int
    avg_hamming_distance: float
    polarities_tested: str


class StyleSummarySchema(BaseModel):
    dominant_pattern: str
    tags: list[str] = Field(default_factory=list)
    privacy_level: str = "Semi-Private"
    open_area_percent: float = 50.0
    square_ratio: float
    rounded_ratio: float
    diamond_ratio: float
    hexagon_ratio: float = 0.0
    linear_wave_ratio: float = 0.0
    organic_ratio: float
    radial_symmetry: float = 0.0
    symmetry_score: float
    inner_cutouts_count: int


class ExportClientSheetRequest(BaseModel):
    design_ids: list[int] = Field(..., min_length=1, max_length=100)
    destination_path: str
    title: str = "DesignVault — Client CNC Selection"
    export_format: str = "auto"  # "auto" | "pdf" | "png_zip" | "dxf_zip"
    units: str = "mm"
    target_width: float = Field(default=600.0, gt=1.0, le=100000.0)


class RelatedStyleBreakdownSchema(BaseModel):
    inner_shape_score: float
    orientation_score: float
    symmetry_layout_score: float


class RelatedResultItemSchema(BaseModel):
    design: DesignItemSchema
    related_score: float
    style_tags: list[str] = Field(default_factory=list)
    match_reason: str
    style_breakdown: RelatedStyleBreakdownSchema


class SearchResultItemSchema(BaseModel):
    design: DesignItemSchema
    similarity_score: float
    algorithm_details: AlgorithmBreakdownSchema


class SearchResponseSchema(BaseModel):
    history_id: int
    reference_image_path: str
    threshold: float
    search_mode: str = "both"
    related_threshold: float = 65.0
    total_candidates_scanned: int
    results_count: int
    related_count: int = 0
    elapsed_ms: float
    query_style_summary: StyleSummarySchema | None = None
    results: list[SearchResultItemSchema]
    related_results: list[RelatedResultItemSchema] = Field(default_factory=list)


class SearchHistorySchema(BaseModel):
    id: int
    reference_image_path: str
    search_threshold: float
    results_count: int
    created_at: datetime


class FavoriteItemSchema(BaseModel):
    id: int
    design_id: int
    created_at: datetime
    design: DesignItemSchema


class DashboardSummarySchema(BaseModel):
    total_pdfs: int
    indexed_pdfs: int
    total_pages: int
    total_designs: int
    total_favorites: int
    total_storage_bytes: int
    storage_dir: str
    recent_pdfs: list[PdfDocumentSchema]
    recent_searches: list[SearchHistorySchema]


class ImportPdfRequest(BaseModel):
    file_paths: list[str]


class DuplicatePdfInfo(BaseModel):
    source_path: str
    existing_pdf_id: int
    existing_filename: str
    file_hash: str


class ImportErrorInfo(BaseModel):
    source_path: str
    error: str


class ImportPdfResponse(BaseModel):
    imported: list[PdfDocumentSchema]
    duplicates: list[DuplicatePdfInfo]
    errors: list[ImportErrorInfo]


class QueueJobInfoSchema(BaseModel):
    pdf_id: int
    filename: str
    status: str
    total_pages: int
    processed_pages: int
    failed_pages: int
    extracted_designs: int
    progress_percent: float
    failed_page_numbers: list[int] = Field(default_factory=list)
    error_message: str | None = None


class QueueStatusSchema(BaseModel):
    is_running: bool
    cancel_requested: bool
    current_job: QueueJobInfoSchema | None = None
    queued_jobs: list[QueueJobInfoSchema] = Field(default_factory=list)
    recent_jobs: list[QueueJobInfoSchema] = Field(default_factory=list)


class RetryQueueRequest(BaseModel):
    pdf_id: int | None = None


class ManualDesignRequest(BaseModel):
    bounding_box: BoundingBoxSchema


class SearchByPathRequest(BaseModel):
    image_path: str
    threshold: float | None = None
    max_results: int | None = None
    search_mode: str = "both"
    related_threshold: float | None = None
    max_related: int | None = None
    orb_weight: float | None = None
    template_weight: float | None = None
    contour_weight: float | None = None
    structural_weight: float | None = None


class SegmentationSettingsSchema(BaseModel):
    adaptive_block_size: int = Field(default=35, ge=5, le=151)
    adaptive_c: int = Field(default=10, ge=1, le=50)
    morph_kernel_ratio: float = Field(default=0.011, ge=0.002, le=0.05)
    merge_gap_ratio: float = Field(default=0.008, ge=0.0, le=0.04)
    min_area_ratio: float = Field(default=0.002, ge=0.0002, le=0.05)
    max_area_ratio: float = Field(default=0.38, ge=0.05, le=0.95)
    ignore_outer_border: bool = True
    split_oversized_blobs: bool = True


class MatchingSettingsSchema(BaseModel):
    orb_weight: float = Field(default=0.30, ge=0.0, le=1.0)
    template_weight: float = Field(default=0.35, ge=0.0, le=1.0)
    contour_weight: float = Field(default=0.15, ge=0.0, le=1.0)
    structural_weight: float = Field(default=0.20, ge=0.0, le=1.0)
    orb_max_features: int = Field(default=500, ge=100, le=2000)
    check_inverted_polarity: bool = True
    check_rotations: bool = True


class AppSettingsSchema(BaseModel):
    storage_dir: str
    default_similarity_threshold: float = Field(default=90.0, ge=0.0, le=100.0)
    pdf_render_dpi: int = Field(default=200, ge=72, le=400)
    max_search_results: int = Field(default=40, ge=1, le=500)
    processing_concurrency: int = Field(default=2, ge=1, le=8)
    thumbnail_quality: int = Field(default=95, ge=30, le=100)
    segmentation: SegmentationSettingsSchema = Field(default_factory=SegmentationSettingsSchema)
    matching: MatchingSettingsSchema = Field(default_factory=MatchingSettingsSchema)


class AppSettingsUpdateSchema(BaseModel):
    default_similarity_threshold: float | None = Field(default=None, ge=0.0, le=100.0)
    pdf_render_dpi: int | None = Field(default=None, ge=72, le=400)
    max_search_results: int | None = Field(default=None, ge=1, le=500)
    processing_concurrency: int | None = Field(default=None, ge=1, le=8)
    thumbnail_quality: int | None = Field(default=None, ge=30, le=100)
    segmentation: SegmentationSettingsSchema | None = None
    matching: MatchingSettingsSchema | None = None


class BackupCreateRequest(BaseModel):
    destination_path: str


class BackupRestoreRequest(BaseModel):
    source_path: str


class GenericDictResponse(BaseModel):
    model_config = {"extra": "allow"}
    status: str = "ok"
    data: dict[str, Any] = Field(default_factory=dict)


class DxfSummarySchema(BaseModel):
    vector_source: str
    path_count: int
    outer_count: int
    cutout_count: int
    open_count: int
    vertex_count: int
    width_units: float
    height_units: float
    units: str
    threshold_used: int
    preview_png_data_url: str | None = None
    export_path: str | None = None


class DesignDxfPreviewRequest(BaseModel):
    threshold_mode: str = "auto"
    threshold_value: int = Field(default=128, ge=1, le=254)
    invert: bool = False
    smoothness: float = Field(default=0.35, ge=0.0, le=1.0)
    min_area_px: int = Field(default=24, ge=4, le=5000)
    include_outer_frame: bool = True
    units: str = "mm"
    target_width: float = Field(default=600.0, gt=1.0, le=100000.0)
    force_raster_trace: bool = False
    despeckle: int = Field(default=1, ge=0, le=3)


class DesignDxfExportRequest(BaseModel):
    destination_path: str
    threshold_mode: str = "auto"
    threshold_value: int = Field(default=128, ge=1, le=254)
    invert: bool = False
    smoothness: float = Field(default=0.35, ge=0.0, le=1.0)
    min_area_px: int = Field(default=24, ge=4, le=5000)
    include_outer_frame: bool = True
    units: str = "mm"
    target_width: float = Field(default=600.0, gt=1.0, le=100000.0)
    force_raster_trace: bool = False
    despeckle: int = Field(default=1, ge=0, le=3)


class ImageDxfExportByPathRequest(BaseModel):
    image_path: str
    destination_path: str
    threshold_mode: str = "auto"
    threshold_value: int = Field(default=128, ge=1, le=254)
    invert: bool = False
    smoothness: float = Field(default=0.35, ge=0.0, le=1.0)
    min_area_px: int = Field(default=24, ge=4, le=5000)
    include_outer_frame: bool = True
    units: str = "mm"
    target_width: float = Field(default=600.0, gt=1.0, le=100000.0)
    despeckle: int = Field(default=1, ge=0, le=3)
