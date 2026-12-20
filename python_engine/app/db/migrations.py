from __future__ import annotations

import logging
from typing import Callable

from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from app.db.database import Base
from app.db.models import SchemaMigration

logger = logging.getLogger("designvault.migrations")


def _get_table_columns(conn, table_name: str) -> set[str]:
    rows = conn.execute(text(f"PRAGMA table_info({table_name})")).fetchall()
    return {row[1] for row in rows}


def _migration_001_initial_schema(engine: Engine) -> None:
    Base.metadata.create_all(bind=engine)


def _migration_002_ensure_extended_columns(engine: Engine) -> None:
    expected_columns: dict[str, list[tuple[str, str]]] = {
        "pdf_documents": [
            ("stored_path", "TEXT NOT NULL DEFAULT ''"),
            ("processed_pages", "INTEGER NOT NULL DEFAULT 0"),
            ("error_message", "TEXT"),
        ],
        "pdf_pages": [
            ("thumbnail_path", "TEXT NOT NULL DEFAULT ''"),
            ("error_message", "TEXT"),
        ],
        "designs": [
            ("is_manual", "BOOLEAN NOT NULL DEFAULT 0"),
        ],
    }
    with engine.begin() as conn:
        for table, cols in expected_columns.items():
            existing = _get_table_columns(conn, table)
            for col_name, col_def in cols:
                if col_name not in existing:
                    logger.info("Adding missing column %s.%s", table, col_name)
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_def}"))


def _migration_003_upgrade_default_thresholds(engine: Engine) -> None:
    import json

    with Session(engine) as session:
        row = session.execute(
            text("SELECT value FROM app_settings WHERE key = 'engine_settings'")
        ).fetchone()
        if row and row[0]:
            try:
                data = json.loads(row[0])
                changed = False
                if data.get("default_similarity_threshold") in (80, 80.0):
                    data["default_similarity_threshold"] = 90.0
                    changed = True
                if data.get("thumbnail_quality") == 85:
                    data["thumbnail_quality"] = 95
                    changed = True
                if changed:
                    session.execute(
                        text(
                            "UPDATE app_settings SET value = :val WHERE key = 'engine_settings'"
                        ),
                        {"val": json.dumps(data)},
                    )
                    session.commit()
            except Exception:
                pass


MIGRATIONS: list[tuple[int, str, Callable[[Engine], None]]] = [
    (1, "initial_schema", _migration_001_initial_schema),
    (2, "ensure_extended_columns", _migration_002_ensure_extended_columns),
    (3, "upgrade_default_thresholds_to_90_95", _migration_003_upgrade_default_thresholds),
]


def run_migrations(engine: Engine) -> int:
    """Apply all pending SQLite schema migrations idempotently."""
    SchemaMigration.__table__.create(bind=engine, checkfirst=True)

    with Session(engine) as session:
        applied = {row[0] for row in session.query(SchemaMigration.version).all()}

    applied_count = 0
    for version, name, migration_fn in MIGRATIONS:
        if version in applied:
            continue
        logger.info("Applying database migration v%d: %s", version, name)
        migration_fn(engine)
        with Session(engine) as session:
            session.add(SchemaMigration(version=version, name=name))
            session.commit()
        applied_count += 1

    return applied_count
