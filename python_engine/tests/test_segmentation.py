from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np

from app.schemas.schemas import SegmentationSettingsSchema
from app.services.pdf_service import PdfService
from app.services.segmentation_service import SegmentationService
from tests.conftest import (
    draw_floral_rosette,
    draw_geometric_lasercut,
    draw_jali_lattice,
    draw_peacock_fan,
    generate_synthetic_catalog_pdf,
)


def _iou(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> float:
    ax1, ay1, aw, ah = a
    bx1, by1, bw, bh = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax1 + aw, bx1 + bw), min(ay1 + ah, by1 + bh)
    if ix2 <= ix1 or iy2 <= iy1:
        return 0.0
    inter = (ix2 - ix1) * (iy2 - iy1)
    union = aw * ah + bw * bh - inter
    return inter / max(union, 1)


def test_segmentation_borderless_varied_counts_per_page(tmp_path: Path) -> None:
    # Page with 12 borderless designs (jali, floral, peacock, geometric)
    pdf12, _ = generate_synthetic_catalog_pdf(
        tmp_path / "catalog_12.pdf", pages=1, designs_per_page=12, include_borders=False
    )
    bgr12 = PdfService.render_page_to_bgr(pdf12, 1, dpi=180)
    boxes12 = SegmentationService.detect_design_regions(bgr12)
    assert 11 <= len(boxes12) <= 13, f"Expected ~12 designs, got {len(boxes12)}"

    # Page with 14 designs (different count, not hardcoded!)
    pdf14, _ = generate_synthetic_catalog_pdf(
        tmp_path / "catalog_14.pdf", pages=1, designs_per_page=14, include_borders=False
    )
    bgr14 = PdfService.render_page_to_bgr(pdf14, 1, dpi=180)
    boxes14 = SegmentationService.detect_design_regions(bgr14)
    assert 13 <= len(boxes14) <= 15, f"Expected ~14 designs, got {len(boxes14)}"


def test_segmentation_bordered_and_dark_background_lasercut(tmp_path: Path) -> None:
    # Bordered catalog with full-page decorative border frame
    pdf_bordered, _ = generate_synthetic_catalog_pdf(
        tmp_path / "catalog_bordered.pdf", pages=1, designs_per_page=10, include_borders=True
    )
    bgr = PdfService.render_page_to_bgr(pdf_bordered, 1, dpi=180)
    # Add full-page outer frame
    h, w = bgr.shape[:2]
    cv2.rectangle(bgr, (18, 18), (w - 18, h - 18), (20, 20, 20), 4)
    boxes = SegmentationService.detect_design_regions(bgr)
    assert 9 <= len(boxes) <= 11, f"Outer frame should not collapse designs; got {len(boxes)}"

    # Dark background laser-cut sheet (white motifs on dark charcoal background)
    dark_page = np.full((1754, 1240, 3), 25, dtype=np.uint8)
    light_tmp = np.full((1754, 1240, 3), 255, dtype=np.uint8)
    draw_jali_lattice(light_tmp, 320, 420, 240, 240, 1)
    draw_floral_rosette(light_tmp, 880, 420, 120, 8, 2)
    draw_peacock_fan(light_tmp, 320, 1100, 120, 3)
    draw_geometric_lasercut(light_tmp, 880, 1100, 240, 240, 4)
    # Invert ink onto dark sheet
    dark_page[light_tmp[:, :, 0] < 180] = (235, 235, 235)

    dark_boxes = SegmentationService.detect_design_regions(dark_page)
    assert len(dark_boxes) == 4, f"Expected 4 inverted designs, got {len(dark_boxes)}"


def test_segmentation_irregular_spacing_and_crop_export(tmp_path: Path) -> None:
    canvas = np.full((1600, 1200, 3), 255, dtype=np.uint8)
    centers = [(260, 300), (780, 240), (480, 790), (910, 1180), (240, 1220)]
    draw_jali_lattice(canvas, centers[0][0], centers[0][1], 220, 260, 1)
    draw_floral_rosette(canvas, centers[1][0], centers[1][1], 130, 9, 2)
    draw_peacock_fan(canvas, centers[2][0], centers[2][1], 145, 3)
    draw_geometric_lasercut(canvas, centers[3][0], centers[3][1], 230, 210, 4)
    draw_floral_rosette(canvas, centers[4][0], centers[4][1], 115, 7, 5)

    boxes = SegmentationService.detect_design_regions(canvas, SegmentationSettingsSchema())
    assert len(boxes) == 5

    crops = SegmentationService.extract_crops(canvas, boxes)
    assert len(crops) == 5
    for c in crops:
        crop_p = tmp_path / f"crop_{c.design_number}.png"
        thumb_p = tmp_path / f"thumb_{c.design_number}.webp"
        SegmentationService.save_crop_and_thumbnail(c.crop_bgr, crop_p, thumb_p)
        assert crop_p.exists() and crop_p.stat().st_size > 100
        assert thumb_p.exists() and thumb_p.stat().st_size > 50
