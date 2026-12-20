from __future__ import annotations

from pathlib import Path

from app.config import StoragePaths
from app.services.storage_service import StorageService, compute_file_sha256


def test_storage_directory_structure_and_copy(tmp_path: Path) -> None:
    root = tmp_path / "CustomVaultData"
    paths = StoragePaths.from_root(root)
    storage = StorageService(paths)

    assert paths.database_dir.is_dir()
    assert paths.pdfs_original_dir.is_dir()
    assert paths.extracted_designs_dir.is_dir()
    assert paths.thumbnails_pages_dir.is_dir()
    assert paths.thumbnails_designs_dir.is_dir()
    assert paths.searches_dir.is_dir()
    assert paths.cache_dir.is_dir()
    assert paths.logs_dir.is_dir()

    src_pdf = tmp_path / "My Jali Catalog (2026)!.pdf"
    src_pdf.write_bytes(b"%PDF-1.4\nhello world\n")

    digest = compute_file_sha256(src_pdf)
    assert len(digest) == 64

    copied = storage.copy_pdf_to_library(src_pdf, digest)
    assert copied.exists()
    assert storage.is_within_storage(copied)
    assert not storage.is_within_storage(tmp_path / "outside.pdf")
    assert storage.get_storage_usage_bytes() >= len(b"%PDF-1.4\nhello world\n")

    # Deleting outside storage must do nothing
    outside = tmp_path / "keep_me.pdf"
    outside.write_bytes(b"safe")
    storage.delete_file_if_in_storage(str(outside))
    assert outside.exists()
