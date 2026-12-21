from __future__ import annotations

import base64
import logging
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

import cv2
import ezdxf
from ezdxf import units as ezdxf_units
import numpy as np
import pymupdf

logger = logging.getLogger("designvault.dxf")


@dataclass
class DxfTraceOptions:
    """Parameters governing PDF vector extraction, raster tracing, and CNC DXF scaling."""

    threshold_mode: str = "auto"  # "auto" | "adaptive" | "manual"
    threshold_value: int = 128
    invert: bool = False
    smoothness: float = 0.35
    min_area_px: int = 24
    include_outer_frame: bool = True
    units: str = "mm"  # "mm" | "inch"
    target_width: float = 600.0
    force_raster_trace: bool = False
    despeckle: int = 1


@dataclass
class VectorPolyline:
    """Single 2D polyline path in top-left image space (0..src_w, 0..src_h)."""

    points: list[tuple[float, float]]
    closed: bool
    layer: str  # "OUTER_FRAME" | "INNER_CUTOUTS" | "OPEN_PATHS"


@dataclass
class DxfResultSummary:
    """Metadata describing the generated CAD DXF entities."""

    vector_source: str  # "pdf_native_vectors" | "opencv_contour_trace"
    path_count: int
    outer_count: int
    cutout_count: int
    open_count: int
    vertex_count: int
    width_units: float
    height_units: float
    units: str
    threshold_used: int
    preview_png_b64: str | None = None


def _dist_sq(a: tuple[float, float], b: tuple[float, float]) -> float:
    dx = a[0] - b[0]
    dy = a[1] - b[1]
    return dx * dx + dy * dy


def _sample_cubic_bezier(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    steps: int = 14,
) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(steps + 1):
        t = i / float(steps)
        mt = 1.0 - t
        mt2 = mt * mt
        t2 = t * t
        x = mt2 * mt * p0[0] + 3.0 * mt2 * t * p1[0] + 3.0 * mt * t2 * p2[0] + t2 * t * p3[0]
        y = mt2 * mt * p0[1] + 3.0 * mt2 * t * p1[1] + 3.0 * mt * t2 * p2[1] + t2 * t * p3[1]
        pts.append((float(x), float(y)))
    return pts


def _chaikin_smooth_closed(pts: list[tuple[float, float]], iterations: int = 1) -> list[tuple[float, float]]:
    if len(pts) < 4 or iterations <= 0:
        return pts
    current = list(pts)
    for _ in range(iterations):
        nxt: list[tuple[float, float]] = []
        n = len(current)
        for i in range(n):
            p0 = current[i]
            p1 = current[(i + 1) % n]
            q = (0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1])
            r = (0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1])
            nxt.append(q)
            nxt.append(r)
        current = nxt
    return current


def _is_sharp_polygon(pts: list[tuple[float, float]], max_vertices: int = 10) -> bool:
    """Keep crisp polygons (squares, diamonds, hexagons, stars) corner-exact without rounding them."""
    if len(pts) <= max_vertices:
        return True
    return False


def _prepare_grayscale(image_bgr: np.ndarray) -> np.ndarray:
    """Handle alpha-transparent PNGs and normalize BGR images into clean grayscale."""
    if image_bgr.ndim == 2:
        gray = image_bgr
    elif image_bgr.shape[2] == 4:
        alpha = image_bgr[:, :, 3].astype(np.float32) / 255.0
        rgb = image_bgr[:, :, :3].astype(np.float32)
        composited = rgb * alpha[..., None] + 255.0 * (1.0 - alpha[..., None])
        gray = cv2.cvtColor(np.clip(composited, 0, 255).astype(np.uint8), cv2.COLOR_BGR2GRAY)
    else:
        gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
    return gray


def _chain_pdf_subpaths(segments: list[list[tuple[float, float]]], tol: float = 0.35) -> list[tuple[list[tuple[float, float]], bool]]:
    """Merge connected line/curve subpaths into continuous chains for clean CAM toolpaths."""
    if not segments:
        return []
    tol_sq = tol * tol
    chains: list[list[tuple[float, float]]] = []
    current = list(segments[0])
    for seg in segments[1:]:
        if not seg:
            continue
        if _dist_sq(current[-1], seg[0]) <= tol_sq:
            current.extend(seg[1:])
        else:
            chains.append(current)
            current = list(seg)
    chains.append(current)

    result: list[tuple[list[tuple[float, float]], bool]] = []
    for ch in chains:
        dedup: list[tuple[float, float]] = []
        for p in ch:
            if not dedup or _dist_sq(dedup[-1], p) > 1e-6:
                dedup.append(p)
        if len(dedup) < 2:
            continue
        closed = False
        if len(dedup) >= 3 and _dist_sq(dedup[0], dedup[-1]) <= tol_sq:
            dedup = dedup[:-1]
            closed = True
        if len(dedup) >= (3 if closed else 2):
            result.append((dedup, closed))
    return result


class DxfService:
    """Offline AI-free DXF generator supporting native PDF vector paths and OpenCV contour tracing."""

    @staticmethod
    def extract_from_image(
        image_bgr: np.ndarray,
        opts: DxfTraceOptions,
    ) -> tuple[list[VectorPolyline], int, int, int]:
        if image_bgr is None or image_bgr.size == 0:
            raise ValueError("Input image is empty or unreadable")

        orig_h, orig_w = image_bgr.shape[:2]
        gray = _prepare_grayscale(image_bgr)

        # Upscale small images so thin jali struts and diagonal corners trace accurately
        work_scale = 1.0
        max_dim = max(orig_w, orig_h)
        if max_dim < 960:
            work_scale = min(3.0, 960.0 / float(max(max_dim, 1)))
            gray_work = cv2.resize(
                gray,
                (max(16, int(round(orig_w * work_scale))), max(16, int(round(orig_h * work_scale)))),
                interpolation=cv2.INTER_CUBIC,
            )
        else:
            gray_work = gray

        work_h, work_w = gray_work.shape[:2]
        smooth_k = 3 if opts.smoothness >= 0.15 else 1
        if smooth_k >= 3:
            blurred = cv2.GaussianBlur(gray_work, (smooth_k, smooth_k), 0)
        else:
            blurred = gray_work

        mode = (opts.threshold_mode or "auto").lower()
        thresh_used = int(max(1, min(254, opts.threshold_value)))

        # Decide polarity: dark foreground on light canvas vs light cutouts in dark panel
        border_strip = np.concatenate(
            [blurred[0, :], blurred[-1, :], blurred[:, 0], blurred[:, -1]]
        )
        border_median = float(np.median(border_strip))
        light_background = border_median >= 127.0

        if mode == "manual":
            _, binary = cv2.threshold(blurred, thresh_used, 255, cv2.THRESH_BINARY)
            if light_background:
                fg = cv2.bitwise_not(binary)
            else:
                fg = binary
        elif mode == "adaptive":
            block = max(21, int(round(min(work_w, work_h) * 0.08)) | 1)
            block = min(151, block)
            fg = cv2.adaptiveThreshold(
                blurred,
                255,
                cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                cv2.THRESH_BINARY_INV if light_background else cv2.THRESH_BINARY,
                block,
                8,
            )
            thresh_used = int(border_median)
        else:
            # Auto Otsu threshold
            flag = cv2.THRESH_BINARY_INV if light_background else cv2.THRESH_BINARY
            otsu_t, fg = cv2.threshold(blurred, 0, 255, flag | cv2.THRESH_OTSU)
            thresh_used = int(round(otsu_t))

        if opts.invert:
            fg = cv2.bitwise_not(fg)

        if opts.despeckle > 0:
            k_size = 3 if opts.despeckle == 1 else (5 if opts.despeckle == 2 else 7)
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_size, k_size))
            fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, kernel, iterations=1)
            if opts.despeckle >= 2:
                fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, kernel, iterations=1)

        contours, hierarchy = cv2.findContours(fg, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        if not contours or hierarchy is None:
            return [], orig_w, orig_h, thresh_used

        hier = hierarchy[0]
        canvas_area = float(work_w * work_h)
        min_area = max(8.0, float(opts.min_area_px) * (work_scale * work_scale))
        eps_factor = 0.0008 + float(max(0.0, min(1.0, opts.smoothness))) * 0.0052

        polylines: list[VectorPolyline] = []
        inv_scale = 1.0 / work_scale

        for idx, cnt in enumerate(contours):
            area = float(cv2.contourArea(cnt))
            if area < min_area:
                continue

            x, y, bw, bh = cv2.boundingRect(cnt)
            parent_idx = int(hier[idx][3])
            touches_all_edges = (
                x <= 2
                and y <= 2
                and (x + bw) >= (work_w - 3)
                and (y + bh) >= (work_h - 3)
            )
            is_canvas_border = touches_all_edges and area > 0.94 * canvas_area
            if is_canvas_border and not opts.include_outer_frame:
                continue

            # Determine CNC layer semantics
            has_children = int(hier[idx][2]) >= 0
            if is_canvas_border or (parent_idx < 0 and area > 0.55 * canvas_area and has_children):
                if not opts.include_outer_frame:
                    continue
                layer = "OUTER_FRAME"
            else:
                layer = "INNER_CUTOUTS"

            perim = float(cv2.arcLength(cnt, True))
            if perim <= 0:
                continue

            approx = cv2.approxPolyDP(cnt, eps_factor * perim, True)
            pts = [
                (float(p[0][0]) * inv_scale, float(p[0][1]) * inv_scale)
                for p in approx
            ]

            # Smooth organic curves only when requested and contour has >10 vertices
            if opts.smoothness >= 0.45 and not _is_sharp_polygon(pts, max_vertices=12):
                chaikin_iters = 1 if opts.smoothness < 0.78 else 2
                pts = _chaikin_smooth_closed(pts, iterations=chaikin_iters)

            # Re-clean collinear/duplicate adjacent vertices if too dense
            if len(pts) >= 3:
                polylines.append(VectorPolyline(points=pts, closed=True, layer=layer))

        # Sort OUTER_FRAME before INNER_CUTOUTS for predictable CAM layer order
        polylines.sort(key=lambda p: (0 if p.layer == "OUTER_FRAME" else 1, -len(p.points)))
        return polylines, orig_w, orig_h, thresh_used

    @staticmethod
    def extract_from_pdf_design(
        pdf_path: Path,
        page_number: int,
        bbox: dict,
        crop_image_bgr: np.ndarray,
        opts: DxfTraceOptions,
    ) -> tuple[list[VectorPolyline], int, int, str, int]:
        """Try exact native vector extraction from PDF page ROI; fall back to OpenCV raster tracing."""
        if not opts.force_raster_trace and pdf_path.exists():
            try:
                native_paths, nw, nh = DxfService._extract_pdf_vectors_in_bbox(
                    pdf_path, page_number, bbox, opts.include_outer_frame
                )
                inner_or_complex = [
                    p
                    for p in native_paths
                    if p.layer == "INNER_CUTOUTS" or len(p.points) > 8
                ]
                # Guard against cell border boxes around embedded raster artwork
                if len(native_paths) >= 2 and (len(inner_or_complex) >= 1 or len(native_paths) >= 4):
                    return native_paths, nw, nh, "pdf_native_vectors", 128
            except Exception as exc:
                logger.warning("Native PDF vector extraction fallback to OpenCV trace: %s", exc)

        polylines, w, h, thresh_used = DxfService.extract_from_image(crop_image_bgr, opts)
        return polylines, w, h, "opencv_contour_trace", thresh_used

    @staticmethod
    def _extract_pdf_vectors_in_bbox(
        pdf_path: Path,
        page_number: int,
        bbox: dict,
        include_outer_frame: bool,
    ) -> tuple[list[VectorPolyline], int, int]:
        src_w = max(1, int(bbox.get("w") or 1))
        src_h = max(1, int(bbox.get("h") or 1))
        src_x = float(bbox.get("x") or 0.0)
        src_y = float(bbox.get("y") or 0.0)
        page_px_w = float(bbox.get("page_width") or 0.0)
        page_px_h = float(bbox.get("page_height") or 0.0)

        with pymupdf.open(pdf_path) as doc:
            if page_number < 1 or page_number > doc.page_count:
                return [], src_w, src_h
            page = doc.load_page(page_number - 1)
            page_rect = page.rect
            if page_px_w <= 0 or page_px_h <= 0:
                page_px_w = page_rect.width * (200.0 / 72.0)
                page_px_h = page_rect.height * (200.0 / 72.0)

            scale_x = page_rect.width / page_px_w
            scale_y = page_rect.height / page_px_h
            roi_pt = pymupdf.Rect(
                page_rect.x0 + src_x * scale_x,
                page_rect.y0 + src_y * scale_y,
                page_rect.x0 + (src_x + src_w) * scale_x,
                page_rect.y0 + (src_y + src_h) * scale_y,
            )
            roi_expanded = pymupdf.Rect(roi_pt).irect
            roi_test = pymupdf.Rect(
                roi_pt.x0 - 2.0,
                roi_pt.y0 - 2.0,
                roi_pt.x1 + 2.0,
                roi_pt.y1 + 2.0,
            )

            drawings = page.get_drawings()
            if not drawings:
                return [], src_w, src_h

            inv_sx = 1.0 / max(scale_x, 1e-6)
            inv_sy = 1.0 / max(scale_y, 1e-6)
            roi_area = max(1.0, roi_pt.width * roi_pt.height)
            page_area = max(1.0, page_rect.width * page_rect.height)

            raw_polylines: list[VectorPolyline] = []
            for d in drawings:
                if d.get("color") is None and d.get("fill") is None:
                    continue
                d_rect = d.get("rect")
                if d_rect is None:
                    continue
                if d_rect.width * d_rect.height > 0.85 * page_area:
                    continue
                # Must mostly lie inside the design ROI
                inter = d_rect & roi_test
                if inter.is_empty:
                    continue
                d_area = max(1.0, d_rect.width * d_rect.height)
                if (inter.width * inter.height) / d_area < 0.35:
                    continue

                # Skip pure white background fill rectangles with no stroke
                fill_col = d.get("fill")
                stroke_col = d.get("color")
                if stroke_col is None and fill_col is not None and all(c > 0.97 for c in fill_col[:3]):
                    if d_area > 0.72 * roi_area:
                        continue

                segments: list[list[tuple[float, float]]] = []
                closed_items: list[tuple[list[tuple[float, float]], bool]] = []

                def to_local(pt_xy: tuple[float, float]) -> tuple[float, float]:
                    lx = (pt_xy[0] - roi_pt.x0) * inv_sx
                    ly = (pt_xy[1] - roi_pt.y0) * inv_sy
                    lx = max(0.0, min(float(src_w), lx))
                    ly = max(0.0, min(float(src_h), ly))
                    return (lx, ly)

                for item in d.get("items", []):
                    op = item[0]
                    if op == "l":
                        p1, p2 = item[1], item[2]
                        segments.append([to_local((p1.x, p1.y)), to_local((p2.x, p2.y))])
                    elif op == "c":
                        p0, p1, p2, p3 = item[1], item[2], item[3], item[4]
                        bez = _sample_cubic_bezier(
                            to_local((p0.x, p0.y)),
                            to_local((p1.x, p1.y)),
                            to_local((p2.x, p2.y)),
                            to_local((p3.x, p3.y)),
                            steps=14,
                        )
                        segments.append(bez)
                    elif op == "re":
                        r = item[1]
                        pts = [
                            to_local((r.x0, r.y0)),
                            to_local((r.x1, r.y0)),
                            to_local((r.x1, r.y1)),
                            to_local((r.x0, r.y1)),
                        ]
                        closed_items.append((pts, True))
                    elif op == "qu":
                        q = item[1]
                        pts = [
                            to_local((q.ul.x, q.ul.y)),
                            to_local((q.ur.x, q.ur.y)),
                            to_local((q.lr.x, q.lr.y)),
                            to_local((q.ll.x, q.ll.y)),
                        ]
                        closed_items.append((pts, True))

                chained = _chain_pdf_subpaths(segments)
                close_flag = bool(d.get("closePath"))
                for pts, is_closed in chained:
                    closed_items.append((pts, is_closed or close_flag))

                roi_local_area = float(max(1, src_w * src_h))
                for pts, is_closed in closed_items:
                    if not pts:
                        continue
                    xs = [p[0] for p in pts]
                    ys = [p[1] for p in pts]
                    pw = max(xs) - min(xs)
                    ph = max(ys) - min(ys)
                    poly_box_area = pw * ph
                    is_outer_poly = (
                        is_closed
                        and (poly_box_area / roi_local_area) > 0.72
                        and pw > 0.75 * float(src_w)
                    )
                    if is_outer_poly and not include_outer_frame:
                        continue

                    if not is_closed:
                        layer = "OPEN_PATHS"
                    elif is_outer_poly:
                        layer = "OUTER_FRAME"
                    else:
                        layer = "INNER_CUTOUTS"
                    raw_polylines.append(VectorPolyline(points=pts, closed=is_closed, layer=layer))

            _ = roi_expanded
            return raw_polylines, src_w, src_h

    @staticmethod
    def render_preview_png(
        polylines: Iterable[VectorPolyline],
        src_w: int,
        src_h: int,
        max_dim: int = 720,
    ) -> bytes:
        """Render a clean CAD-style raster blueprint preview of the traced DXF toolpaths."""
        polys = list(polylines)
        scale = min(1.8, float(max_dim) / float(max(src_w, src_h, 1)))
        pad = 20
        canvas_w = max(120, int(round(src_w * scale)) + 2 * pad)
        canvas_h = max(120, int(round(src_h * scale)) + 2 * pad)

        canvas = np.full((canvas_h, canvas_w, 3), (18, 24, 38), dtype=np.uint8)

        # Subtle CAD reference grid
        grid_step = 32
        for gx in range(pad, canvas_w - pad + 1, grid_step):
            cv2.line(canvas, (gx, pad), (gx, canvas_h - pad), (30, 41, 59), 1)
        for gy in range(pad, canvas_h - pad + 1, grid_step):
            cv2.line(canvas, (pad, gy), (canvas_w - pad, gy), (30, 41, 59), 1)

        # Design boundary guide
        cv2.rectangle(
            canvas,
            (pad, pad),
            (canvas_w - pad, canvas_h - pad),
            (51, 65, 85),
            1,
            cv2.LINE_AA,
        )

        color_map = {
            "OUTER_FRAME": (245, 165, 66),    # BGR blue/sky accent
            "INNER_CUTOUTS": (120, 230, 255), # BGR warm bright cyan/amber cut lines
            "OPEN_PATHS": (130, 230, 150),    # BGR soft emerald
        }

        for poly in polys:
            if len(poly.points) < 2:
                continue
            pts_px = np.array(
                [
                    [int(round(pad + x * scale)), int(round(pad + y * scale))]
                    for x, y in poly.points
                ],
                dtype=np.int32,
            ).reshape((-1, 1, 2))
            col = color_map.get(poly.layer, (240, 240, 240))
            thickness = 2 if poly.layer == "OUTER_FRAME" else 1
            cv2.polylines(canvas, [pts_px], poly.closed, col, thickness, lineType=cv2.LINE_AA)

        ok, buf = cv2.imencode(".png", canvas)
        if not ok:
            raise RuntimeError("Failed to encode vector preview PNG")
        return buf.tobytes()

    @staticmethod
    def build_dxf_document(
        polylines: list[VectorPolyline],
        src_w: int,
        src_h: int,
        opts: DxfTraceOptions,
        vector_source: str,
        threshold_used: int,
        include_preview: bool = False,
    ) -> tuple[ezdxf.document.Drawing, DxfResultSummary]:
        doc = ezdxf.new("R2010")
        is_inch = (opts.units or "mm").lower() in ("in", "inch", "inches")
        unit_label = "inch" if is_inch else "mm"
        doc.units = ezdxf_units.IN if is_inch else ezdxf_units.MM
        doc.header["$INSUNITS"] = 1 if is_inch else 4

        for layer_name, color in (
            ("OUTER_FRAME", 5),
            ("INNER_CUTOUTS", 1),
            ("OPEN_PATHS", 3),
        ):
            if layer_name not in doc.layers:
                doc.layers.add(layer_name, color=color)

        safe_w = max(1.0, float(opts.target_width or (24.0 if is_inch else 600.0)))
        scale = safe_w / float(max(src_w, 1))
        height_units = float(src_h) * scale

        msp = doc.modelspace()
        outer_count = 0
        cutout_count = 0
        open_count = 0
        vertex_count = 0

        for poly in polylines:
            if len(poly.points) < (3 if poly.closed else 2):
                continue
            transformed = [
                (round(x * scale, 4), round((float(src_h) - y) * scale, 4))
                for x, y in poly.points
            ]
            msp.add_lwpolyline(
                transformed,
                close=poly.closed,
                dxfattribs={"layer": poly.layer},
            )
            vertex_count += len(transformed)
            if poly.layer == "OUTER_FRAME":
                outer_count += 1
            elif poly.layer == "INNER_CUTOUTS":
                cutout_count += 1
            else:
                open_count += 1

        preview_b64: str | None = None
        if include_preview:
            png_bytes = DxfService.render_preview_png(polylines, src_w, src_h)
            preview_b64 = base64.b64encode(png_bytes).decode("ascii")

        summary = DxfResultSummary(
            vector_source=vector_source,
            path_count=outer_count + cutout_count + open_count,
            outer_count=outer_count,
            cutout_count=cutout_count,
            open_count=open_count,
            vertex_count=vertex_count,
            width_units=round(safe_w, 2),
            height_units=round(height_units, 2),
            units=unit_label,
            threshold_used=threshold_used,
            preview_png_b64=preview_b64,
        )
        return doc, summary
