from __future__ import annotations

import json
import logging
from pathlib import Path

import cv2

from app.db.database import DatabaseManager
from app.db.models import Design, PdfDocument, PdfPage
from app.schemas.schemas import (
    BoundingBoxSchema,
    DesignItemSchema,
    SegmentationSettingsSchema,
)
from app.services.feature_service import FeatureService
from app.services.pdf_service import PdfService
from app.services.segmentation_service import SegmentationService
from app.services.settings_service import SettingsService
from app.services.storage_service import StorageService

logger = logging.getLogger("designvault.indexing")


class IndexingService:
    """Coordinates PDF rendering, design segmentation, feature extraction, and manual crop overrides."""

    def __init__(
        self,
        db: DatabaseManager,
        storage: StorageService,
        settings_service: SettingsService,
    ) -> None:
        self.db = db
        self.storage = storage
        self.settings_service = settings_service

    def process_page(self, pdf_id: int, page_number: int, pdf_path: Path, dpi: int) -> int:
        settings = self.settings_service.get_settings()
        image_bgr = PdfService.render_page_to_bgr(pdf_path, page_number, dpi=dpi)

        page_img_path = self.storage.page_image_path(pdf_id, page_number)
        page_thumb_path = self.storage.page_thumbnail_path(pdf_id, page_number)
        width, height = PdfService.save_rendered_page_and_thumbnail(
            image_bgr,
            page_img_path,
            page_thumb_path,
            thumbnail_quality=settings.thumbnail_quality,
        )

        boxes = SegmentationService.detect_design_regions(image_bgr, settings.segmentation)
        crops = SegmentationService.extract_crops(image_bgr, boxes)

        self.storage.cleanup_page_designs(pdf_id, page_number)

        prepared_rows: list[dict] = []
        for crop in crops:
            crop_path = self.storage.design_crop_path(pdf_id, page_number, crop.design_number)
            thumb_path = self.storage.design_thumbnail_path(pdf_id, page_number, crop.design_number)
            SegmentationService.save_crop_and_thumbnail(
                crop.crop_bgr,
                crop_path,
                thumb_path,
                thumbnail_quality=settings.thumbnail_quality,
            )
            bundle = FeatureService.extract_features(
                crop.crop_bgr,
                orb_max_features=settings.matching.orb_max_features,
            )
            prepared_rows.append(
                {
                    "design_number": crop.design_number,
                    "crop_image_path": str(crop_path),
                    "thumbnail_path": str(thumb_path),
                    "bounding_box": crop.bounding_box.model_dump_json(),
                    "feature_data": bundle.to_bytes(),
                }
            )

        with self.db.session_scope() as session:
            page_row = (
                session.query(PdfPage)
                .filter(PdfPage.pdf_id == pdf_id, PdfPage.page_number == page_number)
                .first()
            )
            if not page_row:
                page_row = PdfPage(pdf_id=pdf_id, page_number=page_number)
                session.add(page_row)
                session.flush()

            session.query(Design).filter(Design.page_id == page_row.id).delete()

            page_row.rendered_image_path = str(page_img_path)
            page_row.thumbnail_path = str(page_thumb_path)
            page_row.page_width = width
            page_row.page_height = height
            page_row.processing_status = "indexed"
            page_row.error_message = None

            for item in prepared_rows:
                session.add(
                    Design(
                        pdf_id=pdf_id,
                        page_id=page_row.id,
                        design_number=item["design_number"],
                        crop_image_path=item["crop_image_path"],
                        thumbnail_path=item["thumbnail_path"],
                        bounding_box=item["bounding_box"],
                        feature_data=item["feature_data"],
                        is_manual=False,
                    )
                )

        return len(prepared_rows)

    def _load_page_bgr(self, page_row: PdfPage, doc_row: PdfDocument) -> tuple[any, int, int]:
        rendered = Path(page_row.rendered_image_path) if page_row.rendered_image_path else None
        if rendered and rendered.exists():
            img = cv2.imread(str(rendered), cv2.IMREAD_COLOR)
            if img is not None:
                return img, img.shape[1], img.shape[0]

        settings = self.settings_service.get_settings()
        img = PdfService.render_page_to_bgr(
            Path(doc_row.stored_path), page_row.page_number, dpi=settings.pdf_render_dpi
        )
        page_img_path = self.storage.page_image_path(doc_row.id, page_row.page_number)
        page_thumb_path = self.storage.page_thumbnail_path(doc_row.id, page_row.page_number)
        w, h = PdfService.save_rendered_page_and_thumbnail(
            img, page_img_path, page_thumb_path, thumbnail_quality=settings.thumbnail_quality
        )
        page_row.rendered_image_path = str(page_img_path)
        page_row.thumbnail_path = str(page_thumb_path)
        page_row.page_width = w
        page_row.page_height = h
        return img, w, h

    def create_manual_design(self, page_id: int, box: BoundingBoxSchema) -> DesignItemSchema:
        settings = self.settings_service.get_settings()
        with self.db.session_scope() as session:
            page_row = session.get(PdfPage, page_id)
            if not page_row:
                raise LookupError(f"Page {page_id} not found")
            doc_row = session.get(PdfDocument, page_row.pdf_id)
            if not doc_row:
                raise LookupError("Parent PDF not found")

            page_bgr, pw, ph = self._load_page_bgr(page_row, doc_row)
            existing_nums = [
                d.design_number
                for d in session.query(Design).filter(Design.page_id == page_id).all()
            ]
            next_num = (max(existing_nums) if existing_nums else 0) + 1

            crops = SegmentationService.extract_crops(page_bgr, [box])
            crop = crops[0]
            tag = f"m{next_num}"
            crop_path = self.storage.design_crop_path(doc_row.id, page_row.page_number, next_num, tag)
            thumb_path = self.storage.design_thumbnail_path(
                doc_row.id, page_row.page_number, next_num, tag
            )
            SegmentationService.save_crop_and_thumbnail(
                crop.crop_bgr, crop_path, thumb_path, thumbnail_quality=settings.thumbnail_quality
            )
            bundle = FeatureService.extract_features(
                crop.crop_bgr, orb_max_features=settings.matching.orb_max_features
            )

            norm_box = BoundingBoxSchema(
                x=crop.bounding_box.x,
                y=crop.bounding_box.y,
                w=crop.bounding_box.w,
                h=crop.bounding_box.h,
                page_width=pw,
                page_height=ph,
            )

            design = Design(
                pdf_id=doc_row.id,
                page_id=page_row.id,
                design_number=next_num,
                crop_image_path=str(crop_path),
                thumbnail_path=str(thumb_path),
                bounding_box=norm_box.model_dump_json(),
                feature_data=bundle.to_bytes(),
                is_manual=True,
            )
            session.add(design)
            session.flush()
            return self.to_design_schema(design, doc_row, page_row, is_favorite=False)

    def update_design_bounding_box(
        self, design_id: int, box: BoundingBoxSchema
    ) -> DesignItemSchema:
        settings = self.settings_service.get_settings()
        with self.db.session_scope() as session:
            design = session.get(Design, design_id)
            if not design:
                raise LookupError(f"Design {design_id} not found")
            page_row = session.get(PdfPage, design.page_id)
            doc_row = session.get(PdfDocument, design.pdf_id)
            if not page_row or not doc_row:
                raise LookupError("Parent page or PDF not found")

            page_bgr, pw, ph = self._load_page_bgr(page_row, doc_row)
            crop = SegmentationService.extract_crops(page_bgr, [box])[0]
            tag = f"edited_{design.id}"
            crop_path = self.storage.design_crop_path(
                doc_row.id, page_row.page_number, design.design_number, tag
            )
            thumb_path = self.storage.design_thumbnail_path(
                doc_row.id, page_row.page_number, design.design_number, tag
            )
            SegmentationService.save_crop_and_thumbnail(
                crop.crop_bgr, crop_path, thumb_path, thumbnail_quality=settings.thumbnail_quality
            )
            bundle = FeatureService.extract_features(
                crop.crop_bgr, orb_max_features=settings.matching.orb_max_features
            )

            self.storage.delete_file_if_in_storage(design.crop_image_path)
            self.storage.delete_file_if_in_storage(design.thumbnail_path)

            norm_box = BoundingBoxSchema(
                x=crop.bounding_box.x,
                y=crop.bounding_box.y,
                w=crop.bounding_box.w,
                h=crop.bounding_box.h,
                page_width=pw,
                page_height=ph,
            )
            design.crop_image_path = str(crop_path)
            design.thumbnail_path = str(thumb_path)
            design.bounding_box = norm_box.model_dump_json()
            design.feature_data = bundle.to_bytes()
            design.is_manual = True
            session.flush()
            return self.to_design_schema(
                design, doc_row, page_row, is_favorite=design.favorite is not None
            )

    def resegment_page(
        self, page_id: int, seg_override: SegmentationSettingsSchema | None = None
    ) -> list[DesignItemSchema]:
        settings = self.settings_service.get_settings()
        seg_cfg = seg_override or settings.segmentation

        with self.db.session_scope() as session:
            page_row = session.get(PdfPage, page_id)
            if not page_row:
                raise LookupError(f"Page {page_id} not found")
            doc_row = session.get(PdfDocument, page_row.pdf_id)
            if not doc_row:
                raise LookupError("Parent PDF not found")

            page_bgr, pw, ph = self._load_page_bgr(page_row, doc_row)
            boxes = SegmentationService.detect_design_regions(page_bgr, seg_cfg)
            crops = SegmentationService.extract_crops(page_bgr, boxes)

            self.storage.cleanup_page_designs(doc_row.id, page_row.page_number)
            session.query(Design).filter(Design.page_id == page_row.id).delete()

            created: list[DesignItemSchema] = []
            for crop in crops:
                crop_path = self.storage.design_crop_path(
                    doc_row.id, page_row.page_number, crop.design_number
                )
                thumb_path = self.storage.design_thumbnail_path(
                    doc_row.id, page_row.page_number, crop.design_number
                )
                SegmentationService.save_crop_and_thumbnail(
                    crop.crop_bgr,
                    crop_path,
                    thumb_path,
                    thumbnail_quality=settings.thumbnail_quality,
                )
                bundle = FeatureService.extract_features(
                    crop.crop_bgr, orb_max_features=settings.matching.orb_max_features
                )
                norm_box = BoundingBoxSchema(
                    x=crop.bounding_box.x,
                    y=crop.bounding_box.y,
                    w=crop.bounding_box.w,
                    h=crop.bounding_box.h,
                    page_width=pw,
                    page_height=ph,
                )
                design = Design(
                    pdf_id=doc_row.id,
                    page_id=page_row.id,
                    design_number=crop.design_number,
                    crop_image_path=str(crop_path),
                    thumbnail_path=str(thumb_path),
                    bounding_box=norm_box.model_dump_json(),
                    feature_data=bundle.to_bytes(),
                    is_manual=False,
                )
                session.add(design)
                session.flush()
                created.append(self.to_design_schema(design, doc_row, page_row, False))

            return created

    @staticmethod
    def to_design_schema(
        design: Design, doc: PdfDocument, page: PdfPage, is_favorite: bool
    ) -> DesignItemSchema:
        bbox_dict = json.loads(design.bounding_box)
        if "page_width" not in bbox_dict or bbox_dict["page_width"] is None:
            bbox_dict["page_width"] = page.page_width
        if "page_height" not in bbox_dict or bbox_dict["page_height"] is None:
            bbox_dict["page_height"] = page.page_height
        return DesignItemSchema(
            id=design.id,
            pdf_id=design.pdf_id,
            page_id=design.page_id,
            pdf_filename=doc.filename,
            original_pdf_path=doc.original_path,
            stored_pdf_path=doc.stored_path,
            page_number=page.page_number,
            design_number=design.design_number,
            crop_image_path=design.crop_image_path,
            thumbnail_path=design.thumbnail_path,
            bounding_box=BoundingBoxSchema.model_validate(bbox_dict),
            is_manual=design.is_manual,
            is_favorite=is_favorite,
            created_at=design.created_at,
        )
