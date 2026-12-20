from __future__ import annotations

import logging
import os
import shutil
import sqlite3
import zipfile
from pathlib import Path

from app.config import StoragePaths
from app.db.database import DatabaseManager, create_sqlite_engine
from app.db.migrations import run_migrations

logger = logging.getLogger("designvault.backup")


class BackupService:
    """Safe offline SQLite backup and full-library archive/restore service."""

    def __init__(self, paths: StoragePaths, db: DatabaseManager) -> None:
        self.paths = paths
        self.db = db

    def _create_sqlite_snapshot(self, target_db: Path) -> None:
        target_db.parent.mkdir(parents=True, exist_ok=True)
        if target_db.exists():
            target_db.unlink()

        src_conn = sqlite3.connect(str(self.paths.database_file))
        dst_conn = sqlite3.connect(str(target_db))
        try:
            src_conn.backup(dst_conn)
        finally:
            dst_conn.close()
            src_conn.close()

    def create_backup(self, destination_path: Path) -> tuple[Path, int]:
        dest = destination_path.resolve()
        dest.parent.mkdir(parents=True, exist_ok=True)

        if dest.suffix.lower() == ".db":
            tmp_db = self.paths.cache_dir / "backup_snapshot.db"
            self._create_sqlite_snapshot(tmp_db)
            os.replace(tmp_db, dest)
            return dest, dest.stat().st_size

        # Default: full .zip backup containing SQLite snapshot + stored PDFs + extracted crops + thumbnails
        if dest.suffix.lower() != ".zip":
            dest = dest.with_suffix(".zip")

        tmp_db = self.paths.cache_dir / "backup_snapshot.db"
        tmp_zip = self.paths.cache_dir / "backup_archive.zip.tmp"
        self._create_sqlite_snapshot(tmp_db)

        try:
            with zipfile.ZipFile(tmp_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
                zf.write(tmp_db, arcname="database/designvault.db")
                for folder_rel in ("pdfs", "extracted", "thumbnails", "searches"):
                    folder = self.paths.root / folder_rel
                    if not folder.exists():
                        continue
                    for dirpath, _dirnames, filenames in os.walk(folder):
                        for fname in filenames:
                            full = Path(dirpath) / fname
                            rel = full.relative_to(self.paths.root).as_posix()
                            zf.write(full, arcname=rel)
            os.replace(tmp_zip, dest)
            return dest, dest.stat().st_size
        finally:
            if tmp_db.exists():
                tmp_db.unlink()
            if tmp_zip.exists():
                tmp_zip.unlink()

    @staticmethod
    def _validate_sqlite_file(db_file: Path) -> None:
        conn = sqlite3.connect(str(db_file))
        try:
            integrity = conn.execute("PRAGMA integrity_check").fetchone()
            if not integrity or integrity[0] != "ok":
                raise ValueError("SQLite database integrity check failed")
            tables = {
                row[0]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            required = {"pdf_documents", "pdf_pages", "designs"}
            if not required.issubset(tables):
                raise ValueError("Selected database is not a valid DesignVault database")
        finally:
            conn.close()

    def restore_backup(self, source_path: Path) -> str:
        src = source_path.resolve()
        if not src.exists() or not src.is_file():
            raise FileNotFoundError(f"Backup file not found: {src}")

        staging = self.paths.cache_dir / "restore_staging"
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        staging.mkdir(parents=True, exist_ok=True)

        try:
            if src.suffix.lower() == ".db":
                staged_db = staging / "designvault.db"
                shutil.copy2(src, staged_db)
                self._validate_sqlite_file(staged_db)
                self._swap_database_file(staged_db)
                return "SQLite database restored successfully."

            if src.suffix.lower() == ".zip":
                with zipfile.ZipFile(src, "r") as zf:
                    for member in zf.infolist():
                        # Prevent zip-slip directory traversal
                        member_path = (staging / member.filename).resolve()
                        if staging.resolve() not in member_path.parents and member_path != staging.resolve():
                            raise ValueError(f"Unsafe path in backup archive: {member.filename}")
                    zf.extractall(staging)

                staged_db = staging / "database" / "designvault.db"
                if not staged_db.exists():
                    raise ValueError("Backup archive does not contain database/designvault.db")
                self._validate_sqlite_file(staged_db)

                self._swap_database_file(staged_db)
                for folder_rel in ("pdfs", "extracted", "thumbnails", "searches"):
                    src_dir = staging / folder_rel
                    if src_dir.exists() and src_dir.is_dir():
                        dest_dir = self.paths.root / folder_rel
                        shutil.copytree(src_dir, dest_dir, dirs_exist_ok=True)
                return "Full DesignVault archive and database restored successfully."

            raise ValueError("Unsupported backup format. Choose a .zip archive or .db file.")
        finally:
            shutil.rmtree(staging, ignore_errors=True)

    def _swap_database_file(self, validated_db: Path) -> None:
        self.db.dispose()
        for suffix in ("", "-wal", "-shm"):
            p = Path(f"{self.paths.database_file}{suffix}")
            if p.exists():
                p.unlink()
        shutil.copy2(validated_db, self.paths.database_file)
        new_engine = create_sqlite_engine(self.paths.database_file)
        self.db.engine = new_engine
        self.db.SessionLocal.configure(bind=new_engine)
        run_migrations(new_engine)
