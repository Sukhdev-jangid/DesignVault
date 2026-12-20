from __future__ import annotations

import time
from pathlib import Path

from app.db.models import PdfDocument, PdfPage
from app.services.pdf_service import PdfService
from app.services.queue_service import ProcessingQueueService
from tests.conftest import generate_synthetic_catalog_pdf


def test_pdf_inspection_render_and_duplicate_import(tmp_path: Path, temp_env) -> None:
    paths, db, storage, settings = temp_env
    pdf_path, _ = generate_synthetic_catalog_pdf(tmp_path / "jali_catalog.pdf", pages=3, designs_per_page=12)

    meta = PdfService.inspect_pdf(pdf_path)
    assert meta.page_count == 3
    assert meta.file_size > 0

    bgr = PdfService.render_page_to_bgr(pdf_path, 1, dpi=150)
    assert bgr.ndim == 3 and bgr.shape[2] == 3
    assert bgr.shape[0] > 1000 and bgr.shape[1] > 800

    queue_svc = ProcessingQueueService(db, storage, settings)
    queue_svc.start()
    try:
        res1 = queue_svc.import_pdfs([str(pdf_path)])
        assert len(res1.imported) == 1
        assert len(res1.duplicates) == 0
        assert len(res1.errors) == 0

        # Wait for queue to finish all 3 pages
        deadline = time.time() + 15.0
        while time.time() < deadline:
            status = queue_svc.get_status()
            if not status.is_running:
                break
            time.sleep(0.1)

        with db.session_scope() as session:
            doc = session.query(PdfDocument).first()
            assert doc is not None
            assert doc.processing_status == "indexed"
            assert doc.processed_pages == 3
            pages = session.query(PdfPage).filter(PdfPage.pdf_id == doc.id).all()
            assert len(pages) == 3
            for p in pages:
                assert p.processing_status == "indexed"
                assert Path(p.rendered_image_path).exists()
                assert Path(p.thumbnail_path).exists()

        # Re-importing the exact same file (even from a copy with another filename) detects duplicate via SHA-256
        dup_copy = tmp_path / "jali_catalog_copy.pdf"
        dup_copy.write_bytes(pdf_path.read_bytes())
        res2 = queue_svc.import_pdfs([str(dup_copy)])
        assert len(res2.imported) == 0
        assert len(res2.duplicates) == 1
        assert res2.duplicates[0].existing_filename == "jali_catalog.pdf"
    finally:
        queue_svc.stop()
