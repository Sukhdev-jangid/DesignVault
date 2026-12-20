from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
from pathlib import Path

from app.config import StoragePaths

logger = logging.getLogger("designvault.storage")


def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", Path(name).name).strip("._")
    return cleaned or "file"


def compute_file_sha256(file_path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with file_path.open("rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


class StorageService:
    def __init__(self, paths: StoragePaths) -> None:
        self.paths = paths
        self.paths.ensure_directories()

    def is_within_storage(self, target_path: str | Path) -> bool:
        try:
            resolved = Path(target_path).resolve()
            root = self.paths.root.resolve()
            return resolved == root or root in resolved.parents
        except Exception:
            return False

    def copy_pdf_to_library(self, source_path: Path, file_hash: str) -> Path:
        self.paths.ensure_directories()
        safe_stem = sanitize_filename(source_path.stem)[:80]
        dest_name = f"{file_hash[:12]}_{safe_stem}.pdf"
        dest_path = self.paths.pdfs_original_dir / dest_name
        tmp_path = self.paths.cache_dir / f"{dest_name}.tmp"
        shutil.copy2(source_path, tmp_path)
        os.replace(tmp_path, dest_path)
        return dest_path

    def page_image_path(self, pdf_id: int, page_number: int) -> Path:
        folder = self.paths.cache_dir / f"pdf_{pdf_id}" / "pages"
        folder.mkdir(parents=True, exist_ok=True)
        return folder / f"page_{page_number:04d}.png"

    def page_thumbnail_path(self, pdf_id: int, page_number: int) -> Path:
        folder = self.paths.thumbnails_pages_dir / f"pdf_{pdf_id}"
        folder.mkdir(parents=True, exist_ok=True)
        return folder / f"page_{page_number:04d}.webp"

    def design_crop_path(self, pdf_id: int, page_number: int, design_number: int, suffix: str = "") -> Path:
        folder = self.paths.extracted_designs_dir / f"pdf_{pdf_id}" / f"page_{page_number:04d}"
        folder.mkdir(parents=True, exist_ok=True)
        tag = f"_{suffix}" if suffix else ""
        return folder / f"design_{design_number:03d}{tag}.png"

    def design_thumbnail_path(self, pdf_id: int, page_number: int, design_number: int, suffix: str = "") -> Path:
        folder = self.paths.thumbnails_designs_dir / f"pdf_{pdf_id}" / f"page_{page_number:04d}"
        folder.mkdir(parents=True, exist_ok=True)
        tag = f"_{suffix}" if suffix else ""
        return folder / f"design_{design_number:03d}{tag}.webp"

    def save_search_reference_bytes(self, content: bytes, ext: str = ".png") -> Path:
        self.paths.searches_dir.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256(content).hexdigest()[:16]
        clean_ext = ext.lower() if ext.startswith(".") else f".{ext.lower()}"
        if clean_ext not in {".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
            clean_ext = ".png"
        dest = self.paths.searches_dir / f"ref_{digest}{clean_ext}"
        dest.write_bytes(content)
        return dest

    def delete_file_if_in_storage(self, path_str: str | None) -> None:
        if not path_str:
            return
        p = Path(path_str)
        if not self.is_within_storage(p):
            return
        try:
            if p.is_file():
                p.unlink()
        except OSError as exc:
            logger.warning("Failed to delete file %s: %s", p, exc)

    def cleanup_pdf_artifacts(self, pdf_id: int, stored_pdf_path: str | None) -> None:
        if stored_pdf_path:
            self.delete_file_if_in_storage(stored_pdf_path)

        for base in (
            self.paths.cache_dir / f"pdf_{pdf_id}",
            self.paths.thumbnails_pages_dir / f"pdf_{pdf_id}",
            self.paths.extracted_designs_dir / f"pdf_{pdf_id}",
            self.paths.thumbnails_designs_dir / f"pdf_{pdf_id}",
        ):
            if base.exists() and self.is_within_storage(base):
                shutil.rmtree(base, ignore_errors=True)

    def cleanup_page_designs(self, pdf_id: int, page_number: int) -> None:
        for base in (
            self.paths.extracted_designs_dir / f"pdf_{pdf_id}" / f"page_{page_number:04d}",
            self.paths.thumbnails_designs_dir / f"pdf_{pdf_id}" / f"page_{page_number:04d}",
        ):
            if base.exists() and self.is_within_storage(base):
                shutil.rmtree(base, ignore_errors=True)

    def get_storage_usage_bytes(self) -> int:
        total = 0
        root = self.paths.root
        if not root.exists():
            return 0
        for dirpath, _dirnames, filenames in os.walk(root):
            for fname in filenames:
                fp = Path(dirpath) / fname
                try:
                    total += fp.stat().st_size
                except OSError:
                    continue
        return total
