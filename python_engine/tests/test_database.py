from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy import text

from app.config import StoragePaths
from app.db.database import DatabaseManager
from app.db.migrations import run_migrations
from app.db.models import Design, Favorite, PdfDocument, PdfPage, SearchHistory
from app.schemas.schemas import AppSettingsUpdateSchema
from app.services.settings_service import SettingsService


def test_migrations_and_foreign_keys_cascade(tmp_path: Path) -> None:
    paths = StoragePaths.from_root(tmp_path / "DesignVaultData")
    db = DatabaseManager(paths.database_file)
    try:
        applied_first = run_migrations(db.engine)
        assert applied_first == 3
        applied_second = run_migrations(db.engine)
        assert applied_second == 0

        with db.session_scope() as session:
            fk_enabled = session.execute(text("PRAGMA foreign_keys")).scalar()
            assert fk_enabled == 1

            pdf = PdfDocument(
                filename="catalog.pdf",
                original_path="/tmp/catalog.pdf",
                stored_path=str(paths.pdfs_original_dir / "catalog.pdf"),
                file_hash="a" * 64,
                total_pages=1,
                processed_pages=1,
                file_size=1024,
                processing_status="indexed",
            )
            session.add(pdf)
            session.flush()

            page = PdfPage(
                pdf_id=pdf.id,
                page_number=1,
                rendered_image_path=str(paths.cache_dir / "p1.png"),
                thumbnail_path=str(paths.thumbnails_pages_dir / "p1.webp"),
                page_width=1654,
                page_height=2339,
                processing_status="indexed",
            )
            session.add(page)
            session.flush()

            design = Design(
                pdf_id=pdf.id,
                page_id=page.id,
                design_number=1,
                crop_image_path=str(paths.extracted_designs_dir / "d1.png"),
                thumbnail_path=str(paths.thumbnails_designs_dir / "d1.webp"),
                bounding_box=json.dumps({"x": 10, "y": 20, "w": 200, "h": 200}),
                feature_data=b"features",
            )
            session.add(design)
            session.flush()

            fav = Favorite(design_id=design.id)
            session.add(fav)
            session.add(
                SearchHistory(
                    reference_image_path=str(paths.searches_dir / "ref.png"),
                    search_threshold=90.0,
                    results_count=1,
                )
            )

        with db.session_scope() as session:
            pdf_row = session.query(PdfDocument).first()
            assert pdf_row is not None
            session.delete(pdf_row)

        with db.session_scope() as session:
            assert session.query(PdfDocument).count() == 0
            assert session.query(PdfPage).count() == 0
            assert session.query(Design).count() == 0
            assert session.query(Favorite).count() == 0
    finally:
        db.dispose()


def test_settings_persistence_defaults_and_updates(tmp_path: Path) -> None:
    paths = StoragePaths.from_root(tmp_path / "DesignVaultData")
    db = DatabaseManager(paths.database_file)
    try:
        run_migrations(db.engine)
        svc = SettingsService(db, paths.root)
        defaults = svc.get_settings()
        assert defaults.default_similarity_threshold == 90.0
        assert defaults.thumbnail_quality == 95
        assert defaults.pdf_render_dpi == 200
        assert defaults.storage_dir == str(paths.root)

        updated = svc.update_settings(
            AppSettingsUpdateSchema(default_similarity_threshold=94.5, pdf_render_dpi=240)
        )
        assert updated.default_similarity_threshold == 94.5
        assert updated.pdf_render_dpi == 240

        reloaded = svc.get_settings()
        assert reloaded.default_similarity_threshold == 94.5
        assert reloaded.pdf_render_dpi == 240
    finally:
        db.dispose()
