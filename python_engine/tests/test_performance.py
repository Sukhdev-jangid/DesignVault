from __future__ import annotations

import time
from pathlib import Path

import cv2

from app.db.models import Design, PdfDocument
from app.schemas.schemas import MatchingSettingsSchema
from app.services.feature_service import DesignFeatureBundle
from app.services.indexing_service import IndexingService
from app.services.matching_service import IndexedDesignRecord, MatchingService
from app.services.queue_service import ProcessingQueueService
from tests.conftest import generate_synthetic_catalog_pdf


def test_thirty_page_catalog_360_designs_acceptance_and_speed(tmp_path: Path, temp_env) -> None:
    """
    Acceptance criteria benchmark:
    1. Import a 30-page PDF catalog with 12 designs/page (~360 designs).
    2. Process entire PDF cleanly.
    3. Upload/query a reference image and retrieve exact Rank #1 match with filename, page, crop,
       bounding box, and calibrated score >= 80%.
    """
    paths, db, storage, settings = temp_env
    pdf_path, _ = generate_synthetic_catalog_pdf(
        tmp_path / "Master_Jali_Catalog_30p.pdf",
        pages=30,
        designs_per_page=12,
        include_borders=False,
    )

    t_start = time.perf_counter()
    indexing = IndexingService(db, storage, settings)
    queue_svc = ProcessingQueueService(db, storage, settings, page_processor=indexing.process_page)
    queue_svc.start()
    try:
        queue_svc.import_pdfs([str(pdf_path)])
        deadline = time.time() + 120.0
        while time.time() < deadline:
            if not queue_svc.get_status().is_running:
                break
            time.sleep(0.1)
    finally:
        queue_svc.stop()
    index_elapsed = time.perf_counter() - t_start

    with db.session_scope() as session:
        doc = session.query(PdfDocument).first()
        assert doc is not None
        assert doc.processing_status == "indexed"
        assert doc.total_pages == 30
        assert doc.processed_pages == 30

        rows = session.query(Design).order_by(Design.id.asc()).all()
        assert len(rows) >= 340, f"Expected ~360 extracted designs across 30 pages, got {len(rows)}"

        candidates = [
            IndexedDesignRecord(
                design_id=r.id,
                bundle=DesignFeatureBundle.from_bytes(r.feature_data),
            )
            for r in rows
        ]
        # Pick a design deep in the catalog (around page 22)
        target = rows[min(len(rows) - 1, 255)]

    crop_bgr = cv2.imread(target.crop_image_path, cv2.IMREAD_COLOR)
    assert crop_bgr is not None
    ok, jpg_bytes = cv2.imencode(".jpg", crop_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 75])
    assert ok
    query_bgr = cv2.imdecode(jpg_bytes, cv2.IMREAD_COLOR)

    matcher = MatchingService()
    results, search_ms = matcher.search(
        query_bgr,
        candidates,
        MatchingSettingsSchema(),
        threshold=90.0,
        max_results=20,
    )
    assert len(results) >= 1
    assert results[0].design_id == target.id
    assert 90.0 <= results[0].similarity_score <= 100.0
    assert search_ms < 4000.0, f"Search over 360 designs took too long: {search_ms} ms"
    print(
        f"\n[30-page Benchmark] Indexed {len(rows)} designs in {index_elapsed:.2f}s; "
        f"matched #{target.id} at {results[0].similarity_score:.1f}% in {search_ms:.1f}ms"
    )
