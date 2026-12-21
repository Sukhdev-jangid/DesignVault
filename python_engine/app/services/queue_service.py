from __future__ import annotations

import logging
import queue
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from app.db.database import DatabaseManager
from app.db.models import Design, PdfDocument, PdfPage
from app.schemas.schemas import (
    DuplicatePdfInfo,
    ImportErrorInfo,
    ImportPdfResponse,
    PdfDocumentSchema,
    QueueJobInfoSchema,
    QueueStatusSchema,
)
from app.services.pdf_service import PdfService
from app.services.settings_service import SettingsService
from app.services.storage_service import StorageService, compute_file_sha256

logger = logging.getLogger("designvault.queue")

PageProcessorFn = Callable[[int, int, Path, int], int]


class ProcessingQueueService:
    """Background PDF indexing queue with concurrency, cancellation, and retry support."""

    def __init__(
        self,
        db: DatabaseManager,
        storage: StorageService,
        settings_service: SettingsService,
        page_processor: PageProcessorFn | None = None,
    ) -> None:
        self.db = db
        self.storage = storage
        self.settings_service = settings_service
        self.page_processor = page_processor or self._default_render_only_processor

        self._job_queue: queue.Queue[tuple[int, list[int] | None]] = queue.Queue()
        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._cancel_event = threading.Event()
        self._current_job: QueueJobInfoSchema | None = None
        self._queued_pdf_ids: list[int] = []
        self._recent_jobs: list[QueueJobInfoSchema] = []
        self._worker_thread: threading.Thread | None = None

    def start(self) -> None:
        if self._worker_thread and self._worker_thread.is_alive():
            return
        self._stop_event.clear()
        self._requeue_interrupted_jobs()
        self._worker_thread = threading.Thread(
            target=self._run_loop, name="dv-processing-worker", daemon=True
        )
        self._worker_thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        self._cancel_event.set()
        self._job_queue.put((-1, None))
        if self._worker_thread and self._worker_thread.is_alive():
            self._worker_thread.join(timeout=3.0)

    def _requeue_interrupted_jobs(self) -> None:
        with self.db.session_scope() as session:
            stuck = (
                session.query(PdfDocument)
                .filter(PdfDocument.processing_status.in_(["queued", "processing"]))
                .all()
            )
            for pdf in stuck:
                pdf.processing_status = "queued"
                self._enqueue_unlocked(pdf.id, None)

    def _enqueue_unlocked(self, pdf_id: int, specific_pages: list[int] | None) -> None:
        if pdf_id not in self._queued_pdf_ids:
            self._queued_pdf_ids.append(pdf_id)
            self._job_queue.put((pdf_id, specific_pages))

    def _default_render_only_processor(
        self, pdf_id: int, page_number: int, pdf_path: Path, dpi: int
    ) -> int:
        settings = self.settings_service.get_settings()
        bgr = PdfService.render_page_to_bgr(pdf_path, page_number, dpi=dpi)
        img_path = self.storage.page_image_path(pdf_id, page_number)
        thumb_path = self.storage.page_thumbnail_path(pdf_id, page_number)
        width, height = PdfService.save_rendered_page_and_thumbnail(
            bgr, img_path, thumb_path, thumbnail_quality=settings.thumbnail_quality
        )
        with self.db.session_scope() as session:
            page_row = (
                session.query(PdfPage)
                .filter(PdfPage.pdf_id == pdf_id, PdfPage.page_number == page_number)
                .first()
            )
            if page_row:
                page_row.rendered_image_path = str(img_path)
                page_row.thumbnail_path = str(thumb_path)
                page_row.page_width = width
                page_row.page_height = height
                page_row.processing_status = "indexed"
                page_row.error_message = None
        return 0

    def import_pdfs(self, file_paths: list[str]) -> ImportPdfResponse:
        imported: list[PdfDocumentSchema] = []
        duplicates: list[DuplicatePdfInfo] = []
        errors: list[ImportErrorInfo] = []

        for raw_path in file_paths:
            src = Path(raw_path).resolve()
            try:
                if not src.exists() or not src.is_file():
                    errors.append(ImportErrorInfo(source_path=raw_path, error="File not found"))
                    continue
                if src.suffix.lower() != ".pdf":
                    errors.append(
                        ImportErrorInfo(source_path=raw_path, error="Not a .pdf document")
                    )
                    continue

                file_hash = compute_file_sha256(src)
                with self.db.session_scope() as session:
                    existing = (
                        session.query(PdfDocument)
                        .filter(PdfDocument.file_hash == file_hash)
                        .first()
                    )
                    if existing:
                        duplicates.append(
                            DuplicatePdfInfo(
                                source_path=str(src),
                                existing_pdf_id=existing.id,
                                existing_filename=existing.filename,
                                file_hash=file_hash,
                            )
                        )
                        continue

                meta = PdfService.inspect_pdf(src)
                stored_path = self.storage.copy_pdf_to_library(src, file_hash)

                with self.db.session_scope() as session:
                    doc = PdfDocument(
                        filename=src.name,
                        original_path=str(src),
                        stored_path=str(stored_path),
                        file_hash=file_hash,
                        total_pages=meta.page_count,
                        processed_pages=0,
                        file_size=meta.file_size,
                        processing_status="queued",
                    )
                    session.add(doc)
                    session.flush()

                    for p_num in range(1, meta.page_count + 1):
                        session.add(
                            PdfPage(
                                pdf_id=doc.id,
                                page_number=p_num,
                                processing_status="pending",
                            )
                        )
                    session.flush()
                    pdf_id = doc.id
                    imported.append(self._to_pdf_schema(doc, 0))

                self.enqueue_pdf(pdf_id)

            except Exception as exc:
                logger.exception("Error importing PDF %s", raw_path)
                errors.append(ImportErrorInfo(source_path=raw_path, error=str(exc)))

        return ImportPdfResponse(imported=imported, duplicates=duplicates, errors=errors)

    def enqueue_pdf(
        self, pdf_id: int, specific_pages: list[int] | None = None, force: bool = False
    ) -> bool:
        with self.db.session_scope() as session:
            doc = session.get(PdfDocument, pdf_id)
            if not doc:
                return False
            if not force and doc.processing_status == "indexed" and specific_pages is None:
                # Skip reprocessing unchanged already-indexed PDF unless explicitly requested
                current_hash = compute_file_sha256(Path(doc.stored_path))
                if current_hash == doc.file_hash:
                    return False

            if specific_pages is None:
                self.storage.cleanup_pdf_artifacts(pdf_id, None)
                session.query(Design).filter(Design.pdf_id == pdf_id).delete()
                for page_row in session.query(PdfPage).filter(PdfPage.pdf_id == pdf_id).all():
                    page_row.processing_status = "pending"
                    page_row.error_message = None
                doc.processed_pages = 0
                doc.indexed_at = None
            else:
                for page_row in (
                    session.query(PdfPage)
                    .filter(PdfPage.pdf_id == pdf_id, PdfPage.page_number.in_(specific_pages))
                    .all()
                ):
                    page_row.processing_status = "pending"
                    page_row.error_message = None

            doc.processing_status = "queued"
            doc.error_message = None

        with self._lock:
            self._cancel_event.clear()
            self._enqueue_unlocked(pdf_id, specific_pages)
        return True

    def cancel_current(self) -> bool:
        with self._lock:
            self._cancel_event.set()
            # Drain pending queue items and mark them cancelled
            while not self._job_queue.empty():
                try:
                    pid, _ = self._job_queue.get_nowait()
                    self._job_queue.task_done()
                    if pid in self._queued_pdf_ids:
                        self._queued_pdf_ids.remove(pid)
                    if pid > 0:
                        self._mark_pdf_cancelled(pid)
                except queue.Empty:
                    break
        return True

    def _mark_pdf_cancelled(self, pdf_id: int) -> None:
        with self.db.session_scope() as session:
            doc = session.get(PdfDocument, pdf_id)
            if doc and doc.processing_status in {"queued", "processing"}:
                doc.processing_status = "cancelled"

    def retry_failed(self, pdf_id: int | None = None) -> int:
        requeued = 0
        with self.db.session_scope() as session:
            query = session.query(PdfDocument)
            if pdf_id is not None:
                query = query.filter(PdfDocument.id == pdf_id)
            else:
                query = query.filter(
                    PdfDocument.processing_status.in_(["failed", "partial_error", "cancelled"])
                )
            docs = query.all()
            targets: list[tuple[int, list[int] | None]] = []
            for doc in docs:
                failed_pages = [
                    p.page_number
                    for p in session.query(PdfPage)
                    .filter(PdfPage.pdf_id == doc.id, PdfPage.processing_status != "indexed")
                    .order_by(PdfPage.page_number.asc())
                    .all()
                ]
                if failed_pages:
                    targets.append((doc.id, failed_pages))
                else:
                    targets.append((doc.id, None))

        for pid, pages in targets:
            if self.enqueue_pdf(pid, specific_pages=pages, force=True):
                requeued += 1
        return requeued

    def get_status(self) -> QueueStatusSchema:
        with self._lock:
            current = self._current_job.model_copy(deep=True) if self._current_job else None
            queued_ids = list(self._queued_pdf_ids)
            recent = [j.model_copy(deep=True) for j in self._recent_jobs[:12]]
            cancel_req = self._cancel_event.is_set()

        queued_jobs: list[QueueJobInfoSchema] = []
        if queued_ids:
            with self.db.session_scope() as session:
                for pid in queued_ids:
                    if current and current.pdf_id == pid:
                        continue
                    doc = session.get(PdfDocument, pid)
                    if doc:
                        queued_jobs.append(
                            QueueJobInfoSchema(
                                pdf_id=doc.id,
                                filename=doc.filename,
                                status=doc.processing_status,
                                total_pages=doc.total_pages,
                                processed_pages=doc.processed_pages,
                                failed_pages=0,
                                extracted_designs=0,
                                progress_percent=0.0,
                            )
                        )

        return QueueStatusSchema(
            is_running=current is not None or len(queued_jobs) > 0,
            cancel_requested=cancel_req,
            current_job=current,
            queued_jobs=queued_jobs,
            recent_jobs=recent,
        )

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                pdf_id, specific_pages = self._job_queue.get(timeout=0.5)
            except queue.Empty:
                continue

            if pdf_id <= 0:
                self._job_queue.task_done()
                continue

            try:
                with self._lock:
                    if pdf_id in self._queued_pdf_ids:
                        self._queued_pdf_ids.remove(pdf_id)
                    self._current_job = QueueJobInfoSchema(
                        pdf_id=pdf_id,
                        filename=f"PDF #{pdf_id}",
                        status="processing",
                        total_pages=0,
                        processed_pages=0,
                        failed_pages=0,
                        extracted_designs=0,
                        progress_percent=0.0,
                    )
                self._process_pdf_job(pdf_id, specific_pages)
            except Exception:
                logger.exception("Unhandled error in processing queue for pdf_id=%s", pdf_id)
                with self._lock:
                    self._current_job = None
            finally:
                self._job_queue.task_done()

    def _process_pdf_job(self, pdf_id: int, specific_pages: list[int] | None) -> None:
        with self.db.session_scope() as session:
            doc = session.get(PdfDocument, pdf_id)
            if not doc:
                with self._lock:
                    self._current_job = None
                return
            stored_path = Path(doc.stored_path)
            filename = doc.filename
            total_pages = doc.total_pages
            doc.processing_status = "processing"
            doc.error_message = None

            if specific_pages:
                pages_to_run = sorted(set(specific_pages))
                existing_done = (
                    session.query(PdfPage)
                    .filter(
                        PdfPage.pdf_id == pdf_id,
                        PdfPage.processing_status == "indexed",
                        ~PdfPage.page_number.in_(pages_to_run),
                    )
                    .count()
                )
                existing_designs = (
                    session.query(Design)
                    .filter(Design.pdf_id == pdf_id)
                    .count()
                )
            else:
                pages_to_run = list(range(1, total_pages + 1))
                existing_done = 0
                existing_designs = 0

        settings = self.settings_service.get_settings()
        dpi = settings.pdf_render_dpi
        concurrency = max(1, min(8, settings.processing_concurrency))

        job_info = QueueJobInfoSchema(
            pdf_id=pdf_id,
            filename=filename,
            status="processing",
            total_pages=total_pages,
            processed_pages=existing_done,
            failed_pages=0,
            extracted_designs=existing_designs,
            progress_percent=(existing_done / max(total_pages, 1)) * 100.0,
        )
        with self._lock:
            self._current_job = job_info

        failed_pages_list: list[int] = []
        done_count = existing_done
        total_designs = existing_designs

        def process_one(page_num: int) -> int:
            if self._cancel_event.is_set() or self._stop_event.is_set():
                raise RuntimeError("Cancelled")
            return self.page_processor(pdf_id, page_num, stored_path, dpi)

        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            futures = {pool.submit(process_one, p): p for p in pages_to_run}
            for future in as_completed(futures):
                p_num = futures[future]
                if self._cancel_event.is_set() or self._stop_event.is_set():
                    break
                try:
                    extracted_count = future.result()
                    done_count += 1
                    total_designs += extracted_count
                except Exception as exc:
                    if str(exc) != "Cancelled":
                        logger.warning(
                            "Failed processing pdf_id=%s page=%s: %s", pdf_id, p_num, exc
                        )
                        failed_pages_list.append(p_num)
                        with self.db.session_scope() as session:
                            page_row = (
                                session.query(PdfPage)
                                .filter(
                                    PdfPage.pdf_id == pdf_id,
                                    PdfPage.page_number == p_num,
                                )
                                .first()
                            )
                            if page_row:
                                page_row.processing_status = "failed"
                                page_row.error_message = str(exc)

                with self._lock:
                    if self._current_job:
                        completed_or_failed = done_count + len(failed_pages_list)
                        self._current_job.processed_pages = done_count
                        self._current_job.failed_pages = len(failed_pages_list)
                        self._current_job.failed_page_numbers = sorted(failed_pages_list)
                        self._current_job.extracted_designs = total_designs
                        self._current_job.progress_percent = round(
                            (completed_or_failed / max(total_pages, 1)) * 100.0, 1
                        )

                with self.db.session_scope() as session:
                    doc = session.get(PdfDocument, pdf_id)
                    if doc:
                        doc.processed_pages = done_count

        cancelled = self._cancel_event.is_set() or self._stop_event.is_set()
        final_status: str
        if cancelled:
            final_status = "cancelled"
        elif len(failed_pages_list) == len(pages_to_run) and len(pages_to_run) > 0:
            final_status = "failed"
        elif failed_pages_list:
            final_status = "partial_error"
        else:
            final_status = "indexed"

        with self.db.session_scope() as session:
            doc = session.get(PdfDocument, pdf_id)
            if doc:
                doc.processing_status = final_status
                doc.processed_pages = done_count
                if final_status == "indexed":
                    doc.indexed_at = datetime.now(timezone.utc)
                elif failed_pages_list:
                    doc.error_message = f"Failed pages: {', '.join(map(str, sorted(failed_pages_list)))}"

        with self._lock:
            finished = job_info.model_copy()
            finished.status = final_status
            finished.processed_pages = done_count
            finished.failed_pages = len(failed_pages_list)
            finished.failed_page_numbers = sorted(failed_pages_list)
            finished.extracted_designs = total_designs
            finished.progress_percent = (
                100.0
                if final_status == "indexed"
                else round(((done_count + len(failed_pages_list)) / max(total_pages, 1)) * 100.0, 1)
            )
            self._recent_jobs.insert(0, finished)
            self._recent_jobs = self._recent_jobs[:20]
            self._current_job = None
            if cancelled:
                self._cancel_event.clear()

    @staticmethod
    def _to_pdf_schema(doc: PdfDocument, design_count: int) -> PdfDocumentSchema:
        return PdfDocumentSchema(
            id=doc.id,
            filename=doc.filename,
            original_path=doc.original_path,
            stored_path=doc.stored_path,
            file_hash=doc.file_hash,
            total_pages=doc.total_pages,
            processed_pages=doc.processed_pages,
            extracted_designs_count=design_count,
            file_size=doc.file_size,
            processing_status=doc.processing_status,
            error_message=doc.error_message,
            imported_at=doc.imported_at,
            indexed_at=doc.indexed_at,
        )
