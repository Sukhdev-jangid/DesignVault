from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy.orm import Session

from app.db.database import DatabaseManager
from app.db.models import AppSetting
from app.schemas.schemas import (
    AppSettingsSchema,
    AppSettingsUpdateSchema,
    MatchingSettingsSchema,
    SegmentationSettingsSchema,
)

SETTINGS_KEY = "engine_settings"


class SettingsService:
    def __init__(self, db: DatabaseManager, storage_dir: Path) -> None:
        self.db = db
        self.storage_dir = storage_dir

    def _default_settings(self) -> AppSettingsSchema:
        return AppSettingsSchema(
            storage_dir=str(self.storage_dir),
            default_similarity_threshold=90.0,
            pdf_render_dpi=200,
            max_search_results=40,
            processing_concurrency=2,
            thumbnail_quality=95,
            segmentation=SegmentationSettingsSchema(),
            matching=MatchingSettingsSchema(),
        )

    def get_settings(self) -> AppSettingsSchema:
        with self.db.session_scope() as session:
            row = session.get(AppSetting, SETTINGS_KEY)
            if not row:
                defaults = self._default_settings()
                self._save_row(session, defaults)
                return defaults
            try:
                raw = json.loads(row.value)
                raw["storage_dir"] = str(self.storage_dir)
                return AppSettingsSchema.model_validate(raw)
            except Exception:
                defaults = self._default_settings()
                self._save_row(session, defaults)
                return defaults

    def update_settings(self, patch: AppSettingsUpdateSchema) -> AppSettingsSchema:
        current = self.get_settings()
        merged_data = current.model_dump()

        patch_dict = patch.model_dump(exclude_none=True)
        for k, v in patch_dict.items():
            if k in {"segmentation", "matching"} and isinstance(v, dict):
                merged_data[k] = {**merged_data[k], **v}
            else:
                merged_data[k] = v

        merged_data["storage_dir"] = str(self.storage_dir)
        updated = AppSettingsSchema.model_validate(merged_data)

        with self.db.session_scope() as session:
            self._save_row(session, updated)
        return updated

    @staticmethod
    def _save_row(session: Session, settings: AppSettingsSchema) -> None:
        payload = settings.model_dump()
        row = session.get(AppSetting, SETTINGS_KEY)
        serialized = json.dumps(payload)
        if row:
            row.value = serialized
        else:
            session.add(AppSetting(key=SETTINGS_KEY, value=serialized))
