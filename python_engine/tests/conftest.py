from __future__ import annotations

import math
from pathlib import Path

import cv2
import numpy as np
import pymupdf
import pytest

from app.config import StoragePaths
from app.db.database import DatabaseManager
from app.db.migrations import run_migrations
from app.services.settings_service import SettingsService
from app.services.storage_service import StorageService


def draw_jali_lattice(canvas: np.ndarray, cx: int, cy: int, w: int, h: int, seed: int) -> None:
    """Draw a unique intricate geometric jali lattice pattern."""
    x0, y0 = cx - w // 2, cy - h // 2
    step = max(16, min(w, h) // (4 + (seed % 4)))
    thickness = 2 + (seed % 2)
    style = seed % 5
    rng = np.random.default_rng(seed + 1000)

    # Outer arch or frame variant
    if style in (1, 3):
        cv2.rectangle(canvas, (x0 + 4, y0 + 4), (x0 + w - 4, y0 + h - 4), (20, 20, 20), thickness)
    if style in (2, 4):
        cv2.circle(canvas, (cx, cy), min(w, h) // 3, (20, 20, 20), thickness + 1)

    for r_i, gy in enumerate(range(y0 + 10, y0 + h - 10, step)):
        for c_i, gx in enumerate(range(x0 + 10, x0 + w - 10, step)):
            mx, my = gx + step // 2, gy + step // 2
            if (r_i + c_i + seed) % 3 == 0 or rng.random() > 0.35:
                pts = np.array(
                    [
                        [mx, gy + 2],
                        [gx + step - 2, my],
                        [mx, gy + step - 2],
                        [gx + 2, my],
                    ],
                    dtype=np.int32,
                )
                cv2.polylines(canvas, [pts], True, (20, 20, 20), thickness)
            else:
                cv2.rectangle(canvas, (gx + 3, gy + 3), (gx + step - 3, gy + step - 3), (20, 20, 20), thickness)
            if (seed + r_i * 3 + c_i) % 2 == 0:
                cv2.circle(canvas, (mx, my), max(2, step // 6), (20, 20, 20), -1)


def draw_floral_rosette(canvas: np.ndarray, cx: int, cy: int, radius: int, petals: int, seed: int) -> None:
    """Draw a unique decorative floral/mandala motif with inner petals and detached accents."""
    petals = 5 + (seed % 7)
    ring_count = 1 + (seed % 2)
    for ring in range(ring_count):
        r_scale = 0.55 if ring == 0 else 0.32
        for i in range(petals):
            angle = (2 * math.pi * i) / petals + (seed * 0.23) + ring * 0.25
            px = int(cx + math.cos(angle) * radius * r_scale)
            py = int(cy + math.sin(angle) * radius * r_scale)
            axes = (max(6, int(radius * (0.34 - ring * 0.08))), max(4, int(radius * (0.14 + (seed % 3) * 0.03))))
            deg = math.degrees(angle)
            cv2.ellipse(canvas, (px, py), axes, deg, 0, 360, (15, 15, 15), 2)
            if ring == 0:
                tx = int(cx + math.cos(angle) * radius * 0.94)
                ty = int(cy + math.sin(angle) * radius * 0.94)
                cv2.circle(canvas, (tx, ty), 3 + (seed % 3), (15, 15, 15), -1)

    if seed % 3 == 0:
        cv2.circle(canvas, (cx, cy), max(8, int(radius * 0.85)), (15, 15, 15), 2)
    cv2.circle(canvas, (cx, cy), max(6, int(radius * 0.2)), (15, 15, 15), 2)
    cv2.circle(canvas, (cx, cy), max(3, int(radius * 0.09)), (15, 15, 15), -1)


def draw_peacock_fan(canvas: np.ndarray, cx: int, cy: int, radius: int, seed: int) -> None:
    """Draw a unique asymmetric peacock tail fan + curved neck silhouette."""
    rng = np.random.default_rng(seed + 5000)
    feathers = 5 + int(rng.integers(0, 7))
    flip = -1 if seed % 2 == 0 else 1
    arc_span = float(rng.uniform(0.62, 0.92))
    tilt_bias = float(rng.uniform(-0.18, 0.18))
    for i in range(feathers):
        angle = -math.pi * (0.5 + arc_span * 0.5) + tilt_bias + (math.pi * arc_span * i) / max(feathers - 1, 1)
        f_len = float(rng.uniform(0.68, 0.95))
        ex = int(cx + math.cos(angle) * radius * f_len)
        ey = int(cy + radius * 0.25 + math.sin(angle) * radius * f_len)
        cv2.line(canvas, (cx, cy + int(radius * 0.25)), (ex, ey), (15, 15, 15), 2)
        eye_r = max(5, int(radius * float(rng.uniform(0.08, 0.14))))
        cv2.circle(canvas, (ex, ey), eye_r, (15, 15, 15), 2)
        cv2.circle(canvas, (ex, ey), max(2, eye_r // 2), (15, 15, 15), -1)

    body_tilt = flip * int(rng.integers(8, 35))
    cv2.ellipse(
        canvas,
        (cx + flip * int(rng.integers(0, max(2, radius // 8))), cy + int(radius * 0.35)),
        (max(8, int(radius * float(rng.uniform(0.14, 0.22)))), max(14, int(radius * float(rng.uniform(0.28, 0.40))))),
        body_tilt,
        0,
        360,
        (15, 15, 15),
        -1,
    )
    head_x = cx + flip * int(radius * float(rng.uniform(0.12, 0.28)))
    head_y = cy - int(radius * float(rng.uniform(0.02, 0.22)))
    cv2.circle(canvas, (head_x, head_y), max(4, radius // 11), (15, 15, 15), -1)
    if rng.random() > 0.45:
        cv2.ellipse(canvas, (cx, cy + radius // 4), (int(radius * 0.90), int(radius * 0.90)), 0, 195, 345, (15, 15, 15), 2)


def draw_geometric_lasercut(canvas: np.ndarray, cx: int, cy: int, w: int, h: int, seed: int) -> None:
    """Draw unique interlocking geometric laser-cut bars and concentric frames."""
    rng = np.random.default_rng(seed + 9000)
    x0, y0 = cx - w // 2, cy - h // 2
    rings = int(rng.integers(2, 5))
    for r in range(rings):
        inset = r * max(11, min(w, h) // (rings * 2 + int(rng.integers(1, 5))))
        if inset * 2 >= min(w, h) - 10:
            break
        cv2.rectangle(
            canvas,
            (x0 + inset, y0 + inset),
            (x0 + w - inset, y0 + h - inset),
            (18, 18, 18),
            2 + int(rng.integers(0, 2)),
        )
    if rng.random() > 0.3:
        cv2.line(canvas, (x0 + 6, y0 + 6), (x0 + w - 6, y0 + h - 6), (18, 18, 18), 2)
        cv2.line(canvas, (x0 + w - 6, y0 + 6), (x0 + 6, y0 + h - 6), (18, 18, 18), 2)
    if rng.random() > 0.35:
        cv2.line(canvas, (cx, y0 + 6), (cx, y0 + h - 6), (18, 18, 18), 2)
        cv2.line(canvas, (x0 + 6, cy), (x0 + w - 6, cy), (18, 18, 18), 2)
    poly_sides = int(rng.integers(3, 9))
    rad = max(12, int(min(w, h) * float(rng.uniform(0.18, 0.35))))
    rot = float(rng.uniform(0.0, math.pi))
    pts = np.array(
        [
            [
                int(cx + math.cos(2 * math.pi * k / poly_sides + rot) * rad),
                int(cy + math.sin(2 * math.pi * k / poly_sides + rot) * rad),
            ]
            for k in range(poly_sides)
        ],
        dtype=np.int32,
    )
    cv2.polylines(canvas, [pts], True, (18, 18, 18), 2)


def generate_synthetic_catalog_pdf(
    output_pdf: Path,
    pages: int = 3,
    designs_per_page: int = 12,
    include_borders: bool = False,
) -> tuple[Path, list[list[tuple[int, int, int, int, str]]]]:
    """
    Create a realistic A4 catalog PDF with 10-14 varied designs per page.
    Returns (pdf_path, ground_truth_boxes_per_page) where boxes are in 1240x1754 design coordinates.
    """
    page_w, page_h = 1240, 1754  # A4 at ~150 DPI
    doc = pymupdf.open()
    ground_truth: list[list[tuple[int, int, int, int, str]]] = []

    cols = 3
    rows = math.ceil(designs_per_page / cols)
    margin_x, margin_y = 90, 130
    cell_w = (page_w - 2 * margin_x) // cols
    cell_h = (page_h - 2 * margin_y) // rows

    for p_idx in range(pages):
        canvas = np.full((page_h, page_w, 3), 255, dtype=np.uint8)
        # Optional catalog header text
        cv2.putText(
            canvas,
            f"DESIGN CATALOG VOL {p_idx + 1} - PAGE {p_idx + 1}",
            (margin_x, 65),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.75,
            (80, 80, 80),
            2,
            cv2.LINE_AA,
        )

        page_boxes: list[tuple[int, int, int, int, str]] = []
        for d_idx in range(designs_per_page):
            r = d_idx // cols
            c = d_idx % cols
            seed = p_idx * 31 + d_idx * 7 + 3
            # Slight irregular spacing jitter
            jx = ((seed * 13) % 19) - 9
            jy = ((seed * 17) % 19) - 9

            box_w = int(cell_w * (0.64 + (seed % 3) * 0.04))
            box_h = int(cell_h * (0.64 + ((seed + 1) % 3) * 0.04))
            cx = margin_x + c * cell_w + cell_w // 2 + jx
            cy = margin_y + r * cell_h + cell_h // 2 + jy

            kind = (d_idx + p_idx) % 4
            if kind == 0:
                draw_jali_lattice(canvas, cx, cy, box_w, box_h, seed)
                label = "jali"
            elif kind == 1:
                draw_floral_rosette(canvas, cx, cy, min(box_w, box_h) // 2, 6 + (seed % 5), seed)
                label = "floral"
            elif kind == 2:
                draw_peacock_fan(canvas, cx, cy, min(box_w, box_h) // 2, seed)
                label = "peacock"
            else:
                draw_geometric_lasercut(canvas, cx, cy, box_w, box_h, seed)
                label = "geometric"

            if include_borders:
                cv2.rectangle(
                    canvas,
                    (cx - box_w // 2 - 10, cy - box_h // 2 - 10),
                    (cx + box_w // 2 + 10, cy + box_h // 2 + 10),
                    (120, 120, 120),
                    1,
                )

            page_boxes.append(
                (cx - box_w // 2, cy - box_h // 2, box_w, box_h, f"{label}_{p_idx}_{d_idx}")
            )

        ground_truth.append(page_boxes)

        ok, png_bytes = cv2.imencode(".png", canvas)
        assert ok
        pdf_page = doc.new_page(width=595.28, height=841.89)  # A4 points
        pdf_page.insert_image(pdf_page.rect, stream=png_bytes.tobytes())

    output_pdf.parent.mkdir(parents=True, exist_ok=True)
    doc.save(output_pdf)
    doc.close()
    return output_pdf, ground_truth


@pytest.fixture
def temp_env(tmp_path: Path):
    paths = StoragePaths.from_root(tmp_path / "DesignVaultData")
    db = DatabaseManager(paths.database_file)
    run_migrations(db.engine)
    storage = StorageService(paths)
    settings = SettingsService(db, paths.root)
    yield paths, db, storage, settings
    db.dispose()
