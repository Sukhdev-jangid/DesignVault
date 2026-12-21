from __future__ import annotations

import base64
import math
from pathlib import Path

import cv2
import ezdxf
import numpy as np
import pymupdf

from app.services.dxf_service import DxfService, DxfTraceOptions


def _make_jali_image(width: int = 400, height: int = 800) -> np.ndarray:
    canvas = np.full((height, width, 3), 255, dtype=np.uint8)
    # Dark outer solid sheet with white inner cutouts
    cv2.rectangle(canvas, (16, 16), (width - 16, height - 16), (18, 18, 18), -1)
    # Grid of square cutouts
    for r in range(2):
        for c in range(2):
            x0 = 60 + c * 155
            y0 = 60 + r * 155
            cv2.rectangle(canvas, (x0, y0), (x0 + 115, y0 + 115), (255, 255, 255), -1)
    # Bottom circular + diamond cutouts
    cv2.circle(canvas, (125, 520), 60, (255, 255, 255), -1)
    cv2.circle(canvas, (275, 520), 60, (255, 255, 255), -1)
    pts = np.array([[200, 620], [285, 690], [200, 760], [115, 690]], dtype=np.int32)
    cv2.fillPoly(canvas, [pts], (255, 255, 255))
    return canvas


def test_raster_image_to_dxf_layers_and_scaling(tmp_path: Path) -> None:
    img = _make_jali_image(400, 800)
    opts = DxfTraceOptions(
        threshold_mode="auto",
        smoothness=0.25,
        min_area_px=30,
        include_outer_frame=True,
        units="mm",
        target_width=1220.0,
    )
    polylines, sw, sh, thresh = DxfService.extract_from_image(img, opts)
    assert sw == 400 and sh == 800
    assert thresh > 0
    assert len(polylines) >= 7  # 1 outer frame + 7 cutouts

    doc, summary = DxfService.build_dxf_document(
        polylines,
        sw,
        sh,
        opts,
        vector_source="opencv_contour_trace",
        threshold_used=thresh,
        include_preview=True,
    )

    assert summary.vector_source == "opencv_contour_trace"
    assert summary.outer_count >= 1
    assert summary.cutout_count >= 7
    assert summary.units == "mm"
    assert math.isclose(summary.width_units, 1220.0, rel_tol=1e-2)
    assert math.isclose(summary.height_units, 2440.0, rel_tol=1e-2)
    assert summary.preview_png_b64 is not None
    assert base64.b64decode(summary.preview_png_b64).startswith(b"\x89PNG")

    out_dxf = tmp_path / "jali_4x8.dxf"
    doc.saveas(str(out_dxf))
    loaded = ezdxf.readfile(str(out_dxf))
    assert loaded.header["$INSUNITS"] == 4  # mm
    entities = list(loaded.modelspace().query("LWPOLYLINE"))
    assert len(entities) == summary.path_count
    assert all(e.closed for e in entities)
    layers = {e.dxf.layer for e in entities}
    assert "OUTER_FRAME" in layers
    assert "INNER_CUTOUTS" in layers


def test_raster_dxf_inches_adaptive_and_invert_options(tmp_path: Path) -> None:
    img = _make_jali_image(400, 800)
    # Test without outer frame and in inches with adaptive threshold
    opts = DxfTraceOptions(
        threshold_mode="adaptive",
        invert=False,
        include_outer_frame=False,
        units="inch",
        target_width=48.0,
    )
    polylines, sw, sh, t_used = DxfService.extract_from_image(img, opts)
    doc, summary = DxfService.build_dxf_document(
        polylines, sw, sh, opts, "opencv_contour_trace", t_used
    )
    assert summary.units == "inch"
    assert math.isclose(summary.width_units, 48.0, rel_tol=1e-2)
    assert math.isclose(summary.height_units, 96.0, rel_tol=1e-2)
    assert summary.outer_count == 0
    assert summary.cutout_count >= 7

    out_dxf = tmp_path / "jali_inch.dxf"
    doc.saveas(str(out_dxf))
    loaded = ezdxf.readfile(str(out_dxf))
    assert loaded.header["$INSUNITS"] == 1  # inches


def test_native_pdf_vector_extraction_to_dxf(tmp_path: Path) -> None:
    pdf_path = tmp_path / "vector_catalog.pdf"
    doc = pymupdf.open()
    page = doc.new_page(width=595, height=842)
    sh = page.new_shape()
    # Cell 1 outer rectangle + smooth vector circles + diamond polyline inside (50, 50, 250, 250)
    sh.draw_rect(pymupdf.Rect(50, 50, 250, 250))
    sh.draw_circle((110, 110), 25)
    sh.draw_circle((190, 110), 25)
    sh.draw_polyline([(150, 145), (200, 195), (150, 235), (100, 195), (150, 145)])
    sh.finish(color=(0, 0, 0), width=1.2)
    sh.commit()
    doc.save(str(pdf_path))
    doc.close()

    # Render crop image matching the vector cell at 200 DPI
    scale = 200.0 / 72.0
    bbox = {
        "x": int(round(50 * scale)),
        "y": int(round(50 * scale)),
        "w": int(round(200 * scale)),
        "h": int(round(200 * scale)),
        "page_width": int(round(595 * scale)),
        "page_height": int(round(842 * scale)),
    }
    crop_dummy = np.full((bbox["h"], bbox["w"], 3), 255, dtype=np.uint8)

    opts = DxfTraceOptions(units="mm", target_width=600.0, force_raster_trace=False)
    polylines, sw, sh_px, vsrc, tused = DxfService.extract_from_pdf_design(
        pdf_path, 1, bbox, crop_dummy, opts
    )
    assert vsrc == "pdf_native_vectors"
    assert len(polylines) >= 4
    dxf_doc, summary = DxfService.build_dxf_document(
        polylines, sw, sh_px, opts, vsrc, tused
    )
    assert summary.vector_source == "pdf_native_vectors"
    assert summary.cutout_count >= 3

    out_pdf_dxf = tmp_path / "vector_from_pdf.dxf"
    dxf_doc.saveas(str(out_pdf_dxf))
    loaded = ezdxf.readfile(str(out_pdf_dxf))
    assert len(list(loaded.modelspace().query("LWPOLYLINE"))) >= 4
