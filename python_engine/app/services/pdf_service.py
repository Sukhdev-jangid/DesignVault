from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
import pymupdf
from PIL import Image

logger = logging.getLogger("designvault.pdf")


@dataclass
class PdfMetadataInfo:
    page_count: int
    file_size: int
    title: str | None = None


@dataclass
class RenderedPageResult:
    page_number: int
    image_bgr: np.ndarray
    width: int
    height: int
    rendered_image_path: Path
    thumbnail_path: Path


class PdfService:
    """Offline PDF inspection and rendering using PyMuPDF (fitz)."""

    @staticmethod
    def inspect_pdf(pdf_path: Path) -> PdfMetadataInfo:
        if not pdf_path.exists() or not pdf_path.is_file():
            raise FileNotFoundError(f"PDF file not found: {pdf_path}")

        file_size = pdf_path.stat().st_size
        if file_size == 0:
            raise ValueError(f"PDF file is empty: {pdf_path.name}")

        with pymupdf.open(pdf_path) as doc:
            if doc.needs_pass:
                raise ValueError(f"PDF is password-protected: {pdf_path.name}")
            page_count = doc.page_count
            if page_count <= 0:
                raise ValueError(f"PDF contains zero pages: {pdf_path.name}")
            meta = doc.metadata or {}
            title = meta.get("title") or None
            return PdfMetadataInfo(page_count=page_count, file_size=file_size, title=title)

    @staticmethod
    def render_page_to_bgr(pdf_path: Path, page_number: int, dpi: int = 200) -> np.ndarray:
        """Render a 1-indexed PDF page into an OpenCV-compatible BGR ndarray."""
        if page_number < 1:
            raise ValueError(f"Invalid 1-indexed page_number: {page_number}")

        zoom = max(dpi, 72) / 72.0
        matrix = pymupdf.Matrix(zoom, zoom)

        with pymupdf.open(pdf_path) as doc:
            if page_number > doc.page_count:
                raise IndexError(
                    f"Page {page_number} out of range for {pdf_path.name} ({doc.page_count} pages)"
                )
            page = doc.load_page(page_number - 1)
            pix = page.get_pixmap(matrix=matrix, alpha=False, colorspace=pymupdf.csRGB)

            # Convert RGB bytes directly to OpenCV BGR ndarray
            img_rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(
                pix.height, pix.width, pix.n
            )
            if pix.n == 3:
                img_bgr = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2BGR)
            elif pix.n == 1:
                img_bgr = cv2.cvtColor(img_rgb, cv2.COLOR_GRAY2BGR)
            else:
                img_bgr = cv2.cvtColor(img_rgb[:, :, :3], cv2.COLOR_RGB2BGR)
            return img_bgr

    @staticmethod
    def save_rendered_page_and_thumbnail(
        image_bgr: np.ndarray,
        rendered_image_path: Path,
        thumbnail_path: Path,
        thumbnail_quality: int = 95,
        thumb_max_width: int = 420,
    ) -> tuple[int, int]:
        rendered_image_path.parent.mkdir(parents=True, exist_ok=True)
        thumbnail_path.parent.mkdir(parents=True, exist_ok=True)

        height, width = image_bgr.shape[:2]
        # Save full rendered page as lossless PNG for accurate cropping/inspection
        ok, buf = cv2.imencode(".png", image_bgr)
        if not ok:
            raise RuntimeError(f"Failed to encode PNG page image: {rendered_image_path}")
        rendered_image_path.write_bytes(buf.tobytes())

        # Save compact page thumbnail using Pillow WebP
        img_rgb = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(img_rgb)
        if width > thumb_max_width:
            ratio = thumb_max_width / float(width)
            new_h = max(1, int(height * ratio))
            pil_img = pil_img.resize((thumb_max_width, new_h), Image.Resampling.LANCZOS)
        pil_img.save(thumbnail_path, format="WEBP", quality=thumbnail_quality, method=4)

        return width, height
