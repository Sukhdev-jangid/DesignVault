from __future__ import annotations

from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import AsyncIterator

import uvicorn
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.routes import router as api_router
from app.config import EngineConfig, StoragePaths, configure_logging
from app.db.database import DatabaseManager
from app.db.migrations import run_migrations
from app.services.backup_service import BackupService
from app.services.indexing_service import IndexingService
from app.services.queue_service import ProcessingQueueService
from app.services.settings_service import SettingsService
from app.services.storage_service import StorageService


@dataclass
class ServiceContainer:
    paths: StoragePaths
    db: DatabaseManager
    storage: StorageService
    settings: SettingsService
    indexing: IndexingService
    queue: ProcessingQueueService
    backup: BackupService
    feature_cache: dict


def create_app(config: EngineConfig | None = None) -> FastAPI:
    cfg = config or EngineConfig()
    logger = configure_logging(cfg.paths.logs_dir)

    db = DatabaseManager(cfg.paths.database_file)
    run_migrations(db.engine)
    storage = StorageService(cfg.paths)
    settings_svc = SettingsService(db, cfg.paths.root)
    indexing_svc = IndexingService(db, storage, settings_svc)
    queue_svc = ProcessingQueueService(
        db, storage, settings_svc, page_processor=indexing_svc.process_page
    )
    backup_svc = BackupService(cfg.paths, db)

    services = ServiceContainer(
        paths=cfg.paths,
        db=db,
        storage=storage,
        settings=settings_svc,
        indexing=indexing_svc,
        queue=queue_svc,
        backup=backup_svc,
        feature_cache={},
    )

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        logger.info("DesignVault engine started (data_dir=%s)", cfg.paths.root)
        queue_svc.start()
        try:
            yield
        finally:
            logger.info("DesignVault engine shutting down")
            queue_svc.stop()
            db.dispose()

    app = FastAPI(
        title="DesignVault Processing Engine",
        version="1.0.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    app.state.config = cfg
    app.state.services = services

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:5173",
            "http://localhost:5173",
            "null",
        ],
        allow_origin_regex=r"^(file://.*|http://127\.0\.0\.1:\d+)$",
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def verify_session_token(request: Request, call_next):
        if request.method == "OPTIONS":
            return await call_next(request)
        expected = cfg.api_token
        if expected:
            supplied = request.headers.get("X-DesignVault-Token") or request.query_params.get(
                "token"
            )
            if supplied != expected:
                return JSONResponse(status_code=401, content={"detail": "Unauthorized"})
        return await call_next(request)

    app.include_router(api_router)
    return app


app = create_app()


if __name__ == "__main__":
    cfg = EngineConfig()
    uvicorn.run(
        app,
        host="127.0.0.1",
        port=cfg.port,
        log_level="warning",
        access_log=False,
    )
