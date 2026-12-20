from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship

from app.db.database import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class SchemaMigration(Base):
    __tablename__ = "schema_migrations"

    version = Column(Integer, primary_key=True)
    name = Column(String(255), nullable=False)
    applied_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)


class PdfDocument(Base):
    __tablename__ = "pdf_documents"

    id = Column(Integer, primary_key=True, autoincrement=True)
    filename = Column(String(512), nullable=False)
    original_path = Column(Text, nullable=False)
    stored_path = Column(Text, nullable=False)
    file_hash = Column(String(64), nullable=False, unique=True)
    total_pages = Column(Integer, nullable=False, default=0)
    processed_pages = Column(Integer, nullable=False, default=0)
    file_size = Column(Integer, nullable=False, default=0)
    processing_status = Column(String(64), nullable=False, default="pending")
    error_message = Column(Text, nullable=True)
    imported_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)
    indexed_at = Column(DateTime(timezone=True), nullable=True)

    pages = relationship(
        "PdfPage",
        back_populates="pdf",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )
    designs = relationship(
        "Design",
        back_populates="pdf",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )

    __table_args__ = (
        Index("ix_pdf_documents_filename", "filename"),
        Index("ix_pdf_documents_status", "processing_status"),
        Index("ix_pdf_documents_imported_at", "imported_at"),
    )


class PdfPage(Base):
    __tablename__ = "pdf_pages"

    id = Column(Integer, primary_key=True, autoincrement=True)
    pdf_id = Column(
        Integer,
        ForeignKey("pdf_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    page_number = Column(Integer, nullable=False)
    rendered_image_path = Column(Text, nullable=False, default="")
    thumbnail_path = Column(Text, nullable=False, default="")
    page_width = Column(Integer, nullable=False, default=0)
    page_height = Column(Integer, nullable=False, default=0)
    processing_status = Column(String(64), nullable=False, default="pending")
    error_message = Column(Text, nullable=True)

    pdf = relationship("PdfDocument", back_populates="pages")
    designs = relationship(
        "Design",
        back_populates="page",
        cascade="all, delete-orphan",
        passive_deletes=True,
    )

    __table_args__ = (
        UniqueConstraint("pdf_id", "page_number", name="uq_pdf_pages_pdf_page"),
        Index("ix_pdf_pages_pdf_id", "pdf_id"),
        Index("ix_pdf_pages_status", "processing_status"),
    )


class Design(Base):
    __tablename__ = "designs"

    id = Column(Integer, primary_key=True, autoincrement=True)
    pdf_id = Column(
        Integer,
        ForeignKey("pdf_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    page_id = Column(
        Integer,
        ForeignKey("pdf_pages.id", ondelete="CASCADE"),
        nullable=False,
    )
    design_number = Column(Integer, nullable=False)
    crop_image_path = Column(Text, nullable=False)
    thumbnail_path = Column(Text, nullable=False)
    bounding_box = Column(Text, nullable=False)
    feature_data = Column(LargeBinary, nullable=False)
    is_manual = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    pdf = relationship("PdfDocument", back_populates="designs")
    page = relationship("PdfPage", back_populates="designs")
    favorite = relationship(
        "Favorite",
        back_populates="design",
        uselist=False,
        cascade="all, delete-orphan",
        passive_deletes=True,
    )

    __table_args__ = (
        Index("ix_designs_pdf_id", "pdf_id"),
        Index("ix_designs_page_id", "page_id"),
        Index("ix_designs_created_at", "created_at"),
    )


class SearchHistory(Base):
    __tablename__ = "search_history"

    id = Column(Integer, primary_key=True, autoincrement=True)
    reference_image_path = Column(Text, nullable=False)
    search_threshold = Column(Float, nullable=False, default=90.0)
    results_count = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (Index("ix_search_history_created_at", "created_at"),)


class Favorite(Base):
    __tablename__ = "favorites"

    id = Column(Integer, primary_key=True, autoincrement=True)
    design_id = Column(
        Integer,
        ForeignKey("designs.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    created_at = Column(DateTime(timezone=True), default=utcnow, nullable=False)

    design = relationship("Design", back_populates="favorite")


class AppSetting(Base):
    __tablename__ = "app_settings"

    key = Column(String(128), primary_key=True)
    value = Column(Text, nullable=False)
    updated_at = Column(DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)
