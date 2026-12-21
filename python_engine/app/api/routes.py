from __future__ import annotations

import logging
import os
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
import pymupdf
from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import func

from app.db.models import Design, Favorite, PdfDocument, PdfPage, SearchHistory
from app.schemas.schemas import (
    AppSettingsSchema,
    AppSettingsUpdateSchema,
    BackupCreateRequest,
    BackupRestoreRequest,
    DashboardSummarySchema,
    DesignItemSchema,
    ExportClientSheetRequest,
    FavoriteItemSchema,
    ImportPdfRequest,
    ImportPdfResponse,
    ManualDesignRequest,
    MatchingSettingsSchema,
    PdfDocumentSchema,
    PdfPageSchema,
    QueueStatusSchema,
    RelatedResultItemSchema,
    RetryQueueRequest,
    SearchByPathRequest,
    SearchHistorySchema,
    SearchResponseSchema,
    SearchResultItemSchema,
    SegmentationSettingsSchema,
)
from app.services.feature_service import DesignFeatureBundle, FeatureService
from app.services.indexing_service import IndexingService
from app.services.matching_service import IndexedDesignRecord, MatchingService
from app.services.storage_service import sanitize_filename

logger = logging.getLogger("designvault.api")

router = APIRouter(prefix="/api")


def _get_services(request: Request):
    return request.app.state.services


def _build_pdf_schema(session, doc: PdfDocument) -> PdfDocumentSchema:
    design_count = session.query(func.count(Design.id)).filter(Design.pdf_id == doc.id).scalar() or 0
    return PdfDocumentSchema(
        id=doc.id,
        filename=doc.filename,
        original_path=doc.original_path,
        stored_path=doc.stored_path,
        file_hash=doc.file_hash,
        total_pages=doc.total_pages,
        processed_pages=doc.processed_pages,
        extracted_designs_count=int(design_count),
        file_size=doc.file_size,
        processing_status=doc.processing_status,
        error_message=doc.error_message,
        imported_at=doc.imported_at,
        indexed_at=doc.indexed_at,
    )


@router.get("/health")
def health(request: Request) -> dict[str, str]:
    svcs = _get_services(request)
    return {
        "status": "ok",
        "version": "1.0.0",
        "data_dir": str(svcs.paths.root),
    }


@router.get("/dashboard", response_model=DashboardSummarySchema)
def get_dashboard(request: Request) -> DashboardSummarySchema:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        total_pdfs = session.query(func.count(PdfDocument.id)).scalar() or 0
        indexed_pdfs = (
            session.query(func.count(PdfDocument.id))
            .filter(PdfDocument.processing_status == "indexed")
            .scalar()
            or 0
        )
        total_pages = session.query(func.count(PdfPage.id)).scalar() or 0
        total_designs = session.query(func.count(Design.id)).scalar() or 0
        total_favorites = session.query(func.count(Favorite.id)).scalar() or 0

        recent_pdf_rows = (
            session.query(PdfDocument)
            .order_by(PdfDocument.imported_at.desc(), PdfDocument.id.desc())
            .limit(6)
            .all()
        )
        recent_pdfs = [_build_pdf_schema(session, doc) for doc in recent_pdf_rows]

        recent_search_rows = (
            session.query(SearchHistory)
            .order_by(SearchHistory.created_at.desc(), SearchHistory.id.desc())
            .limit(6)
            .all()
        )
        recent_searches = [
            SearchHistorySchema(
                id=s.id,
                reference_image_path=s.reference_image_path,
                search_threshold=s.search_threshold,
                results_count=s.results_count,
                created_at=s.created_at,
            )
            for s in recent_search_rows
        ]

    storage_bytes = svcs.storage.get_storage_usage_bytes()
    return DashboardSummarySchema(
        total_pdfs=int(total_pdfs),
        indexed_pdfs=int(indexed_pdfs),
        total_pages=int(total_pages),
        total_designs=int(total_designs),
        total_favorites=int(total_favorites),
        total_storage_bytes=storage_bytes,
        storage_dir=str(svcs.paths.root),
        recent_pdfs=recent_pdfs,
        recent_searches=recent_searches,
    )


@router.get("/pdfs", response_model=list[PdfDocumentSchema])
def list_pdfs(
    request: Request,
    search: str | None = Query(default=None),
    status: str | None = Query(default=None),
    date_from: str | None = Query(default=None),
    date_to: str | None = Query(default=None),
) -> list[PdfDocumentSchema]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        q = session.query(PdfDocument)
        if search and search.strip():
            term = f"%{search.strip()}%"
            q = q.filter(PdfDocument.filename.ilike(term))
        if status and status != "all":
            q = q.filter(PdfDocument.processing_status == status)
        if date_from:
            try:
                dt_from = datetime.fromisoformat(date_from).replace(tzinfo=timezone.utc)
                q = q.filter(PdfDocument.imported_at >= dt_from)
            except ValueError:
                pass
        if date_to:
            try:
                dt_to = datetime.fromisoformat(date_to).replace(
                    hour=23, minute=59, second=59, tzinfo=timezone.utc
                )
                q = q.filter(PdfDocument.imported_at <= dt_to)
            except ValueError:
                pass

        rows = q.order_by(PdfDocument.imported_at.desc(), PdfDocument.id.desc()).all()
        return [_build_pdf_schema(session, doc) for doc in rows]


@router.post("/pdfs/import", response_model=ImportPdfResponse)
def import_pdfs(request: Request, payload: ImportPdfRequest) -> ImportPdfResponse:
    svcs = _get_services(request)
    return svcs.queue.import_pdfs(payload.file_paths)


@router.get("/pdfs/{pdf_id}")
def get_pdf_details(request: Request, pdf_id: int) -> dict:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        doc = session.get(PdfDocument, pdf_id)
        if not doc:
            raise HTTPException(status_code=404, detail="PDF document not found")

        pages = (
            session.query(PdfPage)
            .filter(PdfPage.pdf_id == pdf_id)
            .order_by(PdfPage.page_number.asc())
            .all()
        )
        design_counts = dict(
            session.query(Design.page_id, func.count(Design.id))
            .filter(Design.pdf_id == pdf_id)
            .group_by(Design.page_id)
            .all()
        )
        page_schemas = [
            PdfPageSchema(
                id=p.id,
                pdf_id=p.pdf_id,
                page_number=p.page_number,
                rendered_image_path=p.rendered_image_path,
                thumbnail_path=p.thumbnail_path,
                page_width=p.page_width,
                page_height=p.page_height,
                processing_status=p.processing_status,
                designs_count=int(design_counts.get(p.id, 0)),
                error_message=p.error_message,
            )
            for p in pages
        ]
        return {"pdf": _build_pdf_schema(session, doc), "pages": page_schemas}


@router.get("/pdfs/{pdf_id}/file")
def stream_pdf_file(request: Request, pdf_id: int):
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        doc = session.get(PdfDocument, pdf_id)
        if not doc:
            raise HTTPException(status_code=404, detail="PDF document not found")
        pdf_path = Path(doc.stored_path)
        if not pdf_path.exists():
            pdf_path = Path(doc.original_path)
        if not pdf_path.exists():
            raise HTTPException(status_code=404, detail="Stored PDF file missing from disk")
        filename = doc.filename

    return FileResponse(
        path=str(pdf_path),
        media_type="application/pdf",
        filename=filename,
    )


@router.post("/pdfs/{pdf_id}/reindex")
def reindex_pdf(request: Request, pdf_id: int) -> dict:
    svcs = _get_services(request)
    queued = svcs.queue.enqueue_pdf(pdf_id, specific_pages=None, force=True)
    if not queued:
        raise HTTPException(status_code=404, detail="PDF document not found")
    return {"queued": True, "pdf_id": pdf_id}


@router.delete("/pdfs/{pdf_id}")
def delete_pdf(request: Request, pdf_id: int) -> dict[str, bool]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        doc = session.get(PdfDocument, pdf_id)
        if not doc:
            raise HTTPException(status_code=404, detail="PDF document not found")
        stored_path = doc.stored_path
        session.delete(doc)

    svcs.storage.cleanup_pdf_artifacts(pdf_id, stored_path)
    return {"deleted": True}


@router.get("/designs")
def list_designs(
    request: Request,
    pdf_id: int | None = Query(default=None),
    page_number: int | None = Query(default=None),
    page_id: int | None = Query(default=None),
    limit: int = Query(default=60, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        fav_ids = {row[0] for row in session.query(Favorite.design_id).all()}

        q = (
            session.query(Design, PdfDocument, PdfPage)
            .join(PdfDocument, Design.pdf_id == PdfDocument.id)
            .join(PdfPage, Design.page_id == PdfPage.id)
        )
        if pdf_id is not None:
            q = q.filter(Design.pdf_id == pdf_id)
        if page_id is not None:
            q = q.filter(Design.page_id == page_id)
        if page_number is not None:
            q = q.filter(PdfPage.page_number == page_number)

        total = q.count()
        rows = (
            q.order_by(PdfDocument.id.desc(), PdfPage.page_number.asc(), Design.design_number.asc())
            .offset(offset)
            .limit(limit)
            .all()
        )
        items = [
            IndexingService.to_design_schema(d, doc, page, is_favorite=(d.id in fav_ids))
            for d, doc, page in rows
        ]
        return {"items": items, "total": total}


@router.post("/pages/{page_id}/designs", response_model=DesignItemSchema)
def create_manual_design(
    request: Request, page_id: int, payload: ManualDesignRequest
) -> DesignItemSchema:
    svcs = _get_services(request)
    try:
        return svcs.indexing.create_manual_design(page_id, payload.bounding_box)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.patch("/designs/{design_id}", response_model=DesignItemSchema)
def update_design_box(
    request: Request, design_id: int, payload: ManualDesignRequest
) -> DesignItemSchema:
    svcs = _get_services(request)
    try:
        return svcs.indexing.update_design_bounding_box(design_id, payload.bounding_box)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/designs/{design_id}")
def delete_design(request: Request, design_id: int) -> dict[str, bool]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        design = session.get(Design, design_id)
        if not design:
            raise HTTPException(status_code=404, detail="Design not found")
        crop_p = design.crop_image_path
        thumb_p = design.thumbnail_path
        session.delete(design)
    svcs.storage.delete_file_if_in_storage(crop_p)
    svcs.storage.delete_file_if_in_storage(thumb_p)
    return {"deleted": True}


@router.post("/designs/export-sheet")
def export_client_sheet(request: Request, payload: ExportClientSheetRequest) -> dict:
    """Export multiple selected designs as a client presentation PDF or PNG crops ZIP."""
    svcs = _get_services(request)
    dest = Path(payload.destination_path).resolve()
    dest.parent.mkdir(parents=True, exist_ok=True)

    with svcs.db.session_scope() as session:
        rows = (
            session.query(Design, PdfDocument, PdfPage)
            .join(PdfDocument, Design.pdf_id == PdfDocument.id)
            .join(PdfPage, Design.page_id == PdfPage.id)
            .filter(Design.id.in_(payload.design_ids))
            .all()
        )
        by_id = {d.id: (d, doc, page) for d, doc, page in rows}
        ordered = [by_id[did] for did in payload.design_ids if did in by_id]

    if not ordered:
        raise HTTPException(status_code=404, detail="No matching designs found to export")

    if dest.suffix.lower() == ".zip":
        tmp_zip = svcs.paths.cache_dir / "client_export.zip.tmp"
        with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            for idx, (d, doc, page) in enumerate(ordered, start=1):
                src = Path(d.crop_image_path)
                if not src.exists():
                    continue
                stem = sanitize_filename(Path(doc.filename).stem)[:50]
                arcname = f"{idx:02d}_{stem}_p{page.page_number}_d{d.design_number}.png"
                zf.write(src, arcname=arcname)
        os.replace(tmp_zip, dest)
        return {"export_path": str(dest), "count": len(ordered), "format": "zip"}

    if dest.suffix.lower() != ".pdf":
        dest = dest.with_suffix(".pdf")

    pdf_doc = pymupdf.open()
    page_w, page_h = 595.28, 841.89  # A4 portrait
    cols, rows_per_page = 2, 3
    per_page = cols * rows_per_page
    margin_x, top_margin, bottom_margin = 36.0, 68.0, 34.0
    gap_x, gap_y = 18.0, 18.0
    cell_w = (page_w - 2 * margin_x - gap_x * (cols - 1)) / cols
    cell_h = (page_h - top_margin - bottom_margin - gap_y * (rows_per_page - 1)) / rows_per_page

    total_pages = max(1, (len(ordered) + per_page - 1) // per_page)
    for page_idx in range(total_pages):
        pg = pdf_doc.new_page(width=page_w, height=page_h)
        # Header
        pg.insert_text(
            (margin_x, 34.0),
            payload.title[:80],
            fontsize=14,
            fontname="helv",
            color=(0.06, 0.09, 0.16),
        )
        pg.insert_text(
            (margin_x, 50.0),
            f"Prepared {datetime.now().strftime('%Y-%m-%d')}  |  Page {page_idx + 1} of {total_pages}  |  {len(ordered)} Designs",
            fontsize=9,
            fontname="helv",
            color=(0.35, 0.42, 0.52),
        )
        pg.draw_line((margin_x, 56.0), (page_w - margin_x, 56.0), color=(0.85, 0.88, 0.92), width=0.8)

        chunk = ordered[page_idx * per_page : (page_idx + 1) * per_page]
        for slot_i, (d, doc, page) in enumerate(chunk):
            r = slot_i // cols
            c = slot_i % cols
            x0 = margin_x + c * (cell_w + gap_x)
            y0 = top_margin + r * (cell_h + gap_y)
            card_rect = pymupdf.Rect(x0, y0, x0 + cell_w, y0 + cell_h)
            pg.draw_rect(card_rect, color=(0.84, 0.87, 0.91), fill=(1, 1, 1), width=0.8)

            img_rect = pymupdf.Rect(x0 + 10, y0 + 10, x0 + cell_w - 10, y0 + cell_h - 34)
            src = Path(d.crop_image_path)
            if src.exists():
                pg.insert_image(img_rect, filename=str(src), keep_proportion=True)

            label = f"Option {page_idx * per_page + slot_i + 1}: {doc.filename[:28]} (P{page.page_number} · D#{d.design_number})"
            pg.insert_text(
                (x0 + 10, y0 + cell_h - 14),
                label,
                fontsize=8.5,
                fontname="helv",
                color=(0.15, 0.20, 0.28),
            )

    tmp_pdf = svcs.paths.cache_dir / "client_sheet.pdf.tmp"
    pdf_doc.save(str(tmp_pdf), deflate=True)
    pdf_doc.close()
    os.replace(tmp_pdf, dest)
    return {"export_path": str(dest), "count": len(ordered), "format": "pdf"}


@router.post("/pages/{page_id}/resegment")
def resegment_page(
    request: Request,
    page_id: int,
    seg_override: SegmentationSettingsSchema | None = None,
) -> dict:
    svcs = _get_services(request)
    try:
        designs = svcs.indexing.resegment_page(page_id, seg_override)
        return {"page_id": page_id, "designs": designs}
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


def _run_visual_search(
    request: Request,
    query_bgr: np.ndarray,
    ref_path: Path,
    threshold: float | None,
    max_results: int | None,
    search_mode: str,
    related_threshold: float | None,
    max_related: int | None,
    orb_weight: float | None,
    template_weight: float | None,
    contour_weight: float | None,
    structural_weight: float | None,
) -> SearchResponseSchema:
    svcs = _get_services(request)
    settings = svcs.settings.get_settings()

    eff_threshold = (
        threshold if threshold is not None else settings.default_similarity_threshold
    )
    eff_max = max_results if max_results is not None else settings.max_search_results
    eff_mode = search_mode if search_mode in ("both", "exact", "related") else "both"
    eff_rel_threshold = related_threshold if related_threshold is not None else 65.0
    eff_max_related = max_related if max_related is not None else 24

    match_cfg = settings.matching.model_copy()
    if orb_weight is not None:
        match_cfg.orb_weight = orb_weight
    if template_weight is not None:
        match_cfg.template_weight = template_weight
    if contour_weight is not None:
        match_cfg.contour_weight = contour_weight
    if structural_weight is not None:
        match_cfg.structural_weight = structural_weight

    with svcs.db.session_scope() as session:
        fav_ids = {row[0] for row in session.query(Favorite.design_id).all()}
        rows = (
            session.query(Design, PdfDocument, PdfPage)
            .join(PdfDocument, Design.pdf_id == PdfDocument.id)
            .join(PdfPage, Design.page_id == PdfPage.id)
            .all()
        )
        candidates: list[IndexedDesignRecord] = []
        meta_by_id: dict[int, DesignItemSchema] = {}
        active_ids: set[int] = set()
        cache: dict = getattr(svcs, "feature_cache", {})
        for d, doc, page in rows:
            active_ids.add(d.id)
            try:
                blob_sig = (len(d.feature_data), d.created_at)
                cached = cache.get(d.id)
                if cached is not None and cached[0] == blob_sig:
                    bundle = cached[1]
                else:
                    bundle = DesignFeatureBundle.from_bytes(d.feature_data)
                    # Upgrade legacy indexed rows missing inner-pattern style_vec lazily
                    if not bundle.has_style_features and d.crop_image_path:
                        crop_p = Path(d.crop_image_path)
                        if crop_p.exists():
                            crop_img = cv2.imread(str(crop_p), cv2.IMREAD_COLOR)
                            if crop_img is not None:
                                bundle = FeatureService.extract_features(
                                    crop_img, orb_max_features=settings.matching.orb_max_features
                                )
                                d.feature_data = bundle.to_bytes()
                                blob_sig = (len(d.feature_data), d.created_at)
                    cache[d.id] = (blob_sig, bundle)
                candidates.append(IndexedDesignRecord(design_id=d.id, bundle=bundle))
                meta_by_id[d.id] = IndexingService.to_design_schema(
                    d, doc, page, is_favorite=(d.id in fav_ids)
                )
            except Exception as exc:
                logger.warning("Skipping corrupt feature blob for design %s: %s", d.id, exc)
        # Prune deleted designs from in-memory cache
        for stale_id in list(cache.keys()):
            if stale_id not in active_ids:
                cache.pop(stale_id, None)

    matcher = MatchingService()
    matches, related_matches, query_summary, elapsed_ms = matcher.search_dual(
        query_bgr,
        candidates,
        match_cfg,
        threshold=eff_threshold,
        max_results=eff_max,
        search_mode=eff_mode,
        related_threshold=eff_rel_threshold,
        max_related=eff_max_related,
    )

    result_items = [
        SearchResultItemSchema(
            design=meta_by_id[m.design_id],
            similarity_score=m.similarity_score,
            algorithm_details=m.breakdown,
        )
        for m in matches
        if m.design_id in meta_by_id
    ]

    related_items = [
        RelatedResultItemSchema(
            design=meta_by_id[r.design_id],
            related_score=r.related_score,
            style_tags=r.style_tags,
            match_reason=r.match_reason,
            style_breakdown=r.breakdown,
        )
        for r in related_matches
        if r.design_id in meta_by_id
    ]

    with svcs.db.session_scope() as session:
        hist = SearchHistory(
            reference_image_path=str(ref_path),
            search_threshold=float(eff_threshold),
            results_count=len(result_items),
        )
        session.add(hist)
        session.flush()
        history_id = hist.id

    return SearchResponseSchema(
        history_id=history_id,
        reference_image_path=str(ref_path),
        threshold=float(eff_threshold),
        search_mode=eff_mode,
        related_threshold=float(eff_rel_threshold),
        total_candidates_scanned=len(candidates),
        results_count=len(result_items),
        related_count=len(related_items),
        elapsed_ms=elapsed_ms,
        query_style_summary=query_summary,
        results=result_items,
        related_results=related_items,
    )


@router.post("/search/upload", response_model=SearchResponseSchema)
async def search_by_upload(
    request: Request,
    file: UploadFile = File(...),
    threshold: float | None = Form(default=None),
    max_results: int | None = Form(default=None),
    search_mode: str = Form(default="both"),
    related_threshold: float | None = Form(default=None),
    max_related: int | None = Form(default=None),
    orb_weight: float | None = Form(default=None),
    template_weight: float | None = Form(default=None),
    contour_weight: float | None = Form(default=None),
    structural_weight: float | None = Form(default=None),
) -> SearchResponseSchema:
    svcs = _get_services(request)
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded reference image is empty")

    arr = np.frombuffer(content, dtype=np.uint8)
    query_bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if query_bgr is None:
        raise HTTPException(status_code=400, detail="Unsupported or corrupted image format")

    ext = Path(sanitize_filename(file.filename or "query.png")).suffix or ".png"
    ref_path = svcs.storage.save_search_reference_bytes(content, ext=ext)

    return _run_visual_search(
        request,
        query_bgr,
        ref_path,
        threshold,
        max_results,
        search_mode,
        related_threshold,
        max_related,
        orb_weight,
        template_weight,
        contour_weight,
        structural_weight,
    )


@router.post("/search/path", response_model=SearchResponseSchema)
def search_by_path(request: Request, payload: SearchByPathRequest) -> SearchResponseSchema:
    svcs = _get_services(request)
    src = Path(payload.image_path).resolve()
    if not src.exists() or not src.is_file():
        raise HTTPException(status_code=404, detail="Reference image file not found")

    raw = src.read_bytes()
    arr = np.frombuffer(raw, dtype=np.uint8)
    query_bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if query_bgr is None:
        raise HTTPException(status_code=400, detail="Unsupported or corrupted image format")

    if svcs.storage.is_within_storage(src):
        ref_path = src
    else:
        ref_path = svcs.storage.save_search_reference_bytes(raw, ext=src.suffix or ".png")

    return _run_visual_search(
        request,
        query_bgr,
        ref_path,
        payload.threshold,
        payload.max_results,
        payload.search_mode,
        payload.related_threshold,
        payload.max_related,
        payload.orb_weight,
        payload.template_weight,
        payload.contour_weight,
        payload.structural_weight,
    )


@router.get("/favorites", response_model=list[FavoriteItemSchema])
def list_favorites(request: Request) -> list[FavoriteItemSchema]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        rows = (
            session.query(Favorite, Design, PdfDocument, PdfPage)
            .join(Design, Favorite.design_id == Design.id)
            .join(PdfDocument, Design.pdf_id == PdfDocument.id)
            .join(PdfPage, Design.page_id == PdfPage.id)
            .order_by(Favorite.created_at.desc(), Favorite.id.desc())
            .all()
        )
        return [
            FavoriteItemSchema(
                id=fav.id,
                design_id=fav.design_id,
                created_at=fav.created_at,
                design=IndexingService.to_design_schema(d, doc, page, is_favorite=True),
            )
            for fav, d, doc, page in rows
        ]


@router.post("/favorites/{design_id}")
def add_favorite(request: Request, design_id: int) -> dict[str, bool]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        design = session.get(Design, design_id)
        if not design:
            raise HTTPException(status_code=404, detail="Design not found")
        existing = session.query(Favorite).filter(Favorite.design_id == design_id).first()
        if not existing:
            session.add(Favorite(design_id=design_id))
    return {"is_favorite": True}


@router.delete("/favorites/{design_id}")
def remove_favorite(request: Request, design_id: int) -> dict[str, bool]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        session.query(Favorite).filter(Favorite.design_id == design_id).delete()
    return {"is_favorite": False}


@router.get("/history", response_model=list[SearchHistorySchema])
def list_search_history(
    request: Request, limit: int = Query(default=50, ge=1, le=200)
) -> list[SearchHistorySchema]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        rows = (
            session.query(SearchHistory)
            .order_by(SearchHistory.created_at.desc(), SearchHistory.id.desc())
            .limit(limit)
            .all()
        )
        return [
            SearchHistorySchema(
                id=r.id,
                reference_image_path=r.reference_image_path,
                search_threshold=r.search_threshold,
                results_count=r.results_count,
                created_at=r.created_at,
            )
            for r in rows
        ]


@router.delete("/history/{history_id}")
def delete_search_history(request: Request, history_id: int) -> dict[str, bool]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        row = session.get(SearchHistory, history_id)
        if row:
            session.delete(row)
    return {"deleted": True}


@router.delete("/history")
def clear_search_history(request: Request) -> dict[str, bool]:
    svcs = _get_services(request)
    with svcs.db.session_scope() as session:
        session.query(SearchHistory).delete()
    return {"cleared": True}


@router.get("/queue/status", response_model=QueueStatusSchema)
def get_queue_status(request: Request) -> QueueStatusSchema:
    svcs = _get_services(request)
    return svcs.queue.get_status()


@router.post("/queue/cancel")
def cancel_queue(request: Request) -> dict[str, bool]:
    svcs = _get_services(request)
    return {"cancelled": svcs.queue.cancel_current()}


@router.post("/queue/retry")
def retry_queue(request: Request, payload: RetryQueueRequest | None = None) -> dict[str, int]:
    svcs = _get_services(request)
    count = svcs.queue.retry_failed(payload.pdf_id if payload else None)
    return {"requeued": count}


@router.get("/settings", response_model=AppSettingsSchema)
def get_settings(request: Request) -> AppSettingsSchema:
    svcs = _get_services(request)
    return svcs.settings.get_settings()


@router.put("/settings", response_model=AppSettingsSchema)
def update_settings(request: Request, payload: AppSettingsUpdateSchema) -> AppSettingsSchema:
    svcs = _get_services(request)
    return svcs.settings.update_settings(payload)


@router.post("/backup/create")
def create_backup(request: Request, payload: BackupCreateRequest) -> dict:
    svcs = _get_services(request)
    dest, size_bytes = svcs.backup.create_backup(Path(payload.destination_path))
    return {"backup_path": str(dest), "size_bytes": size_bytes}


@router.post("/backup/restore")
def restore_backup(request: Request, payload: BackupRestoreRequest) -> dict:
    svcs = _get_services(request)
    try:
        msg = svcs.backup.restore_backup(Path(payload.source_path))
        return {"restored": True, "message": msg}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/files/view")
def view_storage_file(request: Request, path: str = Query(...)):
    svcs = _get_services(request)
    resolved = Path(path).resolve()
    if not svcs.storage.is_within_storage(resolved):
        raise HTTPException(status_code=403, detail="Access outside DesignVault storage denied")
    if not resolved.exists() or not resolved.is_file():
        raise HTTPException(status_code=404, detail="File not found")

    ext = resolved.suffix.lower()
    media = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".pdf": "application/pdf",
    }.get(ext, "application/octet-stream")
    return FileResponse(path=str(resolved), media_type=media)
