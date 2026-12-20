"""Generate realistic offline sample A4 PDF catalogs and reference query photos for manual or automated verification."""
from __future__ import annotations

import sys
from pathlib import Path

import cv2

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "python_engine"))

from app.services.pdf_service import PdfService
from app.services.segmentation_service import SegmentationService
from tests.conftest import generate_synthetic_catalog_pdf


def main() -> None:
    out_dir = ROOT / "samples"
    out_dir.mkdir(parents=True, exist_ok=True)

    pdf_path, _ = generate_synthetic_catalog_pdf(
        out_dir / "Sample_Jali_Floral_Catalog_24pages.pdf",
        pages=24,
        designs_per_page=12,
        include_borders=False,
    )
    print(f"Created sample catalog: {pdf_path}")

    # Extract 3 reference query photos from page 7, page 14, and page 21 with realistic JPEG compression
    for pg in (7, 14, 21):
        bgr = PdfService.render_page_to_bgr(pdf_path, pg, dpi=180)
        boxes = SegmentationService.detect_design_regions(bgr)
        crops = SegmentationService.extract_crops(bgr, boxes)
        if crops:
            target = crops[min(len(crops) - 1, pg % len(crops))]
            ref_path = out_dir / f"Reference_Query_Page{pg}_Design{target.design_number}.jpg"
            cv2.imwrite(str(ref_path), target.crop_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
            print(f"Created sample reference image: {ref_path}")


if __name__ == "__main__":
    main()
