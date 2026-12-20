from __future__ import annotations

import logging
import os
from dataclasses import dataclass, field
from pathlib import Path


@dataclass
class StoragePaths:
    root: Path
    database_dir: Path
    database_file: Path
    pdfs_original_dir: Path
    extracted_designs_dir: Path
    thumbnails_pages_dir: Path
    thumbnails_designs_dir: Path
    searches_dir: Path
    cache_dir: Path
    logs_dir: Path

    @classmethod
    def from_root(cls, root_dir: str | Path) -> "StoragePaths":
        root = Path(root_dir).resolve()
        paths = cls(
            root=root,
            database_dir=root / "database",
            database_file=root / "database" / "designvault.db",
            pdfs_original_dir=root / "pdfs" / "original",
            extracted_designs_dir=root / "extracted" / "designs",
            thumbnails_pages_dir=root / "thumbnails" / "pdf-pages",
            thumbnails_designs_dir=root / "thumbnails" / "design-thumbnails",
            searches_dir=root / "searches" / "reference-images",
            cache_dir=root / "cache",
            logs_dir=root / "logs",
        )
        paths.ensure_directories()
        return paths

    def ensure_directories(self) -> None:
        for d in (
            self.root,
            self.database_dir,
            self.pdfs_original_dir,
            self.extracted_designs_dir,
            self.thumbnails_pages_dir,
            self.thumbnails_designs_dir,
            self.searches_dir,
            self.cache_dir,
            self.logs_dir,
        ):
            d.mkdir(parents=True, exist_ok=True)


@dataclass
class EngineConfig:
    host: str = field(default_factory=lambda: os.environ.get("DESIGNVAULT_HOST", "127.0.0.1"))
    port: int = field(default_factory=lambda: int(os.environ.get("DESIGNVAULT_PORT", "8765")))
    api_token: str = field(default_factory=lambda: os.environ.get("DESIGNVAULT_TOKEN", ""))
    data_dir: str = field(
        default_factory=lambda: os.environ.get(
            "DESIGNVAULT_DATA_DIR",
            str(Path.home() / "DesignVaultData"),
        )
    )
    paths: StoragePaths = field(init=False)

    def __post_init__(self) -> None:
        self.paths = StoragePaths.from_root(self.data_dir)


def configure_logging(logs_dir: Path) -> logging.Logger:
    logs_dir.mkdir(parents=True, exist_ok=True)
    log_file = logs_dir / "engine.log"

    root_logger = logging.getLogger("designvault")
    if not root_logger.handlers:
        root_logger.setLevel(logging.INFO)
        formatter = logging.Formatter(
            "%(asctime)s [%(levelname)s] %(name)s: %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
        )

        file_handler = logging.FileHandler(log_file, encoding="utf-8")
        file_handler.setFormatter(formatter)
        root_logger.addHandler(file_handler)

        stream_handler = logging.StreamHandler()
        stream_handler.setFormatter(formatter)
        root_logger.addHandler(stream_handler)

    return root_logger
