from __future__ import annotations

import time
from pathlib import Path

import cv2
import numpy as np

from app.db.models import Design
from app.schemas.schemas import MatchingSettingsSchema
from app.services.feature_service import DesignFeatureBundle, FeatureService
from app.services.indexing_service import IndexingService
from app.services.matching_service import IndexedDesignRecord, MatchingService
from app.services.queue_service import ProcessingQueueService
from tests.conftest import generate_synthetic_catalog_pdf


def _make_perturbed_queries(crop_bgr: np.ndarray) -> dict[str, np.ndarray]:
    h, w = crop_bgr.shape[:2]
    queries: dict[str, np.ndarray] = {}

    # 1. Exact crop
    queries["exact"] = crop_bgr.copy()

    # 2. Downscaled 0.65x + JPEG Q65 compressed
    small = cv2.resize(crop_bgr, (max(40, int(w * 0.65)), max(40, int(h * 0.65))), interpolation=cv2.INTER_AREA)
    ok, jpg_bytes = cv2.imencode(".jpg", small, [int(cv2.IMWRITE_JPEG_QUALITY), 65])
    assert ok
    queries["jpeg_downscale"] = cv2.imdecode(jpg_bytes, cv2.IMREAD_COLOR)

    # 3. Smartphone lighting: darker & warmer tint + mild Gaussian noise
    dim = np.clip(crop_bgr.astype(np.float32) * 0.72 + 24.0, 0, 255).astype(np.uint8)
    rng = np.random.default_rng(42)
    noise = rng.normal(0, 4.0, dim.shape)
    queries["dim_photo"] = np.clip(dim.astype(np.float32) + noise, 0, 255).astype(np.uint8)

    # 4. Slight 3 degree tilt (pad white border first so rotation doesn't amputate motif frame)
    padded = cv2.copyMakeBorder(crop_bgr, 16, 16, 16, 16, cv2.BORDER_CONSTANT, value=(255, 255, 255))
    ph, pw = padded.shape[:2]
    mat = cv2.getRotationMatrix2D((pw / 2.0, ph / 2.0), 3.0, 1.0)
    queries["slight_tilt"] = cv2.warpAffine(padded, mat, (pw, ph), borderValue=(255, 255, 255))

    # 5. Inverted polarity (white pattern on dark metal background)
    queries["inverted_lasercut"] = 255 - crop_bgr

    # 6. 90 degree rotated query
    queries["rotated_90"] = cv2.rotate(crop_bgr, cv2.ROTATE_90_CLOCKWISE)

    return queries


def test_full_indexing_and_calibrated_matching_across_catalog(tmp_path: Path, temp_env) -> None:
    paths, db, storage, settings = temp_env
    pdf_path, _ = generate_synthetic_catalog_pdf(
        tmp_path / "catalog_5pages.pdf", pages=5, designs_per_page=12, include_borders=False
    )

    indexing = IndexingService(db, storage, settings)
    queue_svc = ProcessingQueueService(db, storage, settings, page_processor=indexing.process_page)
    queue_svc.start()
    try:
        queue_svc.import_pdfs([str(pdf_path)])
        deadline = time.time() + 30.0
        while time.time() < deadline:
            if not queue_svc.get_status().is_running:
                break
            time.sleep(0.1)
    finally:
        queue_svc.stop()

    with db.session_scope() as session:
        rows = session.query(Design).order_by(Design.id.asc()).all()
        assert len(rows) >= 55, f"Expected ~60 indexed designs, got {len(rows)}"

        candidates = [
            IndexedDesignRecord(
                design_id=r.id,
                bundle=DesignFeatureBundle.from_bytes(r.feature_data),
            )
            for r in rows
        ]
        # Test one representative of each motif type (jali, floral, peacock, geometric)
        targets = [rows[0], rows[1], rows[2], rows[3], rows[17], rows[34]]

    matcher = MatchingService()
    match_cfg = MatchingSettingsSchema()

    for target_row in targets:
        crop_bgr = cv2.imread(target_row.crop_image_path, cv2.IMREAD_COLOR)
        assert crop_bgr is not None
        variants = _make_perturbed_queries(crop_bgr)

        for variant_name, q_bgr in variants.items():
            results, elapsed_ms = matcher.search(
                q_bgr,
                candidates,
                match_cfg,
                threshold=90.0,
                max_results=10,
            )
            assert len(results) >= 1, (
                f"Expected at least 1 match >=90% for design #{target_row.id} ({variant_name}), got 0"
            )
            assert results[0].design_id == target_row.id, (
                f"Expected Rank #1 to be design #{target_row.id} for {variant_name}, "
                f"got #{results[0].design_id} (score={results[0].similarity_score}, "
                f"breakdown={results[0].breakdown})"
            )
            assert 90.0 <= results[0].similarity_score <= 100.0
            assert elapsed_ms < 2500.0

    # Negative test: completely unrelated motif must NOT pass 90% default threshold
    unrelated = np.full((260, 260, 3), 255, dtype=np.uint8)
    cv2.putText(unrelated, "XYZ", (25, 165), cv2.FONT_HERSHEY_SCRIPT_COMPLEX, 3.0, (10, 10, 10), 6)
    neg_results, _ = matcher.search(unrelated, candidates, match_cfg, threshold=90.0, max_results=10)
    assert len(neg_results) == 0, f"Unrelated query falsely matched above 90%: {neg_results}"


def test_feature_serialization_roundtrip() -> None:
    canvas = np.full((240, 240, 3), 255, dtype=np.uint8)
    cv2.circle(canvas, (120, 120), 75, (20, 20, 20), 4)
    cv2.rectangle(canvas, (65, 65), (175, 175), (20, 20, 20), 3)
    bundle = FeatureService.extract_features(canvas)
    raw = bundle.to_bytes()
    restored = DesignFeatureBundle.from_bytes(raw)
    assert restored.tpl_gray.shape == (64, 64)
    assert restored.tpl_edge.shape == (64, 64)
    assert restored.struct_vec.shape == bundle.struct_vec.shape
    assert restored.style_vec.shape == bundle.style_vec.shape
    assert restored.style_traits.shape == bundle.style_traits.shape
    assert np.allclose(restored.hu_moments, bundle.hu_moments)


def _draw_square_cnc_panel(rows: int, cols: int, frame: bool = True) -> np.ndarray:
    img = np.full((280, 280, 3), 255, dtype=np.uint8)
    if frame:
        cv2.rectangle(img, (16, 16), (264, 264), (20, 20, 20), 6)
    margin = 28
    cw = (280 - 2 * margin) // cols
    ch = (280 - 2 * margin) // rows
    for r in range(rows):
        for c in range(cols):
            x1 = margin + c * cw + 6
            y1 = margin + r * ch + 6
            x2 = margin + (c + 1) * cw - 6
            y2 = margin + (r + 1) * ch - 6
            cv2.rectangle(img, (x1, y1), (x2, y2), (20, 20, 20), 4)
    return img


def _draw_rounded_cnc_panel(rows: int, cols: int, concentric: bool = False) -> np.ndarray:
    img = np.full((280, 280, 3), 255, dtype=np.uint8)
    if concentric:
        cv2.circle(img, (140, 140), 120, (20, 20, 20), 5)
        cv2.circle(img, (140, 140), 86, (20, 20, 20), 4)
        cv2.circle(img, (140, 140), 52, (20, 20, 20), 4)
        cv2.circle(img, (140, 140), 22, (20, 20, 20), -1)
        return img
    margin = 28
    cw = (280 - 2 * margin) // cols
    ch = (280 - 2 * margin) // rows
    rad = max(10, min(cw, ch) // 2 - 6)
    for r in range(rows):
        for c in range(cols):
            cx = margin + c * cw + cw // 2
            cy = margin + r * ch + ch // 2
            cv2.circle(img, (cx, cy), rad, (20, 20, 20), 4)
    return img


def test_related_suggestions_separate_square_and_rounded_patterns() -> None:
    sq_a = _draw_square_cnc_panel(3, 3, frame=True)
    sq_b = _draw_square_cnc_panel(4, 4, frame=True)
    sq_c = _draw_square_cnc_panel(2, 5, frame=False)
    rnd_a = _draw_rounded_cnc_panel(3, 3, concentric=False)
    rnd_b = _draw_rounded_cnc_panel(4, 4, concentric=False)
    rnd_c = _draw_rounded_cnc_panel(1, 1, concentric=True)

    catalog_imgs = [
        (1, sq_a),
        (2, sq_b),
        (3, sq_c),
        (4, rnd_a),
        (5, rnd_b),
        (6, rnd_c),
    ]
    candidates = [
        IndexedDesignRecord(design_id=did, bundle=FeatureService.extract_features(img))
        for did, img in catalog_imgs
    ]

    matcher = MatchingService()
    cfg = MatchingSettingsSchema()

    # Query with Square CNC panel sq_a:
    # Exact match -> #1 (sq_a); Related suggestions -> #2 (sq_b) & #3 (sq_c) beat rounded #4/#5/#6
    exact_sq, rel_sq, summary_sq, _ms = matcher.search_dual(
        sq_a,
        candidates,
        cfg,
        threshold=90.0,
        search_mode="both",
        related_threshold=50.0,
    )
    assert len(exact_sq) == 1 and exact_sq[0].design_id == 1
    assert "Square" in summary_sq.dominant_pattern
    assert len(rel_sq) >= 2
    top_related_ids_sq = [r.design_id for r in rel_sq[:2]]
    assert set(top_related_ids_sq) == {2, 3}, f"Expected square designs {2, 3}, got {rel_sq}"

    # Query with Rounded CNC panel rnd_a:
    # Exact match -> #4 (rnd_a); Related suggestions -> #5 (rnd_b) / #6 (rnd_c) top the related list
    exact_rnd, rel_rnd, summary_rnd, _ms = matcher.search_dual(
        rnd_a,
        candidates,
        cfg,
        threshold=90.0,
        search_mode="both",
        related_threshold=50.0,
    )
    assert len(exact_rnd) == 1 and exact_rnd[0].design_id == 4
    assert "Rounded" in summary_rnd.dominant_pattern
    assert len(rel_rnd) >= 2
    assert rel_rnd[0].design_id in {5, 6}, f"Expected rounded suggestion first, got {rel_rnd}"

    # Mode 'related' only skips exact match list cleanly
    exact_only_none, rel_only, _s, _ms = matcher.search_dual(
        sq_a, candidates, cfg, search_mode="related", related_threshold=50.0
    )
    assert exact_only_none == []
    assert len(rel_only) >= 2


def _draw_louver_cnc_panel(num_slats: int, horizontal: bool = True) -> np.ndarray:
    img = np.full((280, 280, 3), 255, dtype=np.uint8)
    cv2.rectangle(img, (16, 16), (264, 264), (20, 20, 20), 6)
    span = 220 // num_slats
    for i in range(num_slats):
        pos = 30 + i * span
        if horizontal:
            cv2.rectangle(img, (32, pos), (248, pos + max(8, span // 2)), (20, 20, 20), 3)
        else:
            cv2.rectangle(img, (pos, 32), (pos + max(8, span // 2), 248), (20, 20, 20), 3)
    return img


def _draw_hexagon_cnc_panel(rows: int, cols: int) -> np.ndarray:
    import math as _m

    img = np.full((280, 280, 3), 255, dtype=np.uint8)
    cv2.rectangle(img, (14, 14), (266, 266), (20, 20, 20), 5)
    dx = 210 / max(cols, 1)
    dy = 210 / max(rows, 1)
    rad = max(12, int(min(dx, dy) * 0.42))
    for r in range(rows):
        for c in range(cols):
            cx = int(45 + c * dx + (dx * 0.25 if r % 2 else 0))
            cy = int(45 + r * dy)
            pts = np.array(
                [
                    [int(cx + rad * _m.cos(_m.radians(60 * k + 30))), int(cy + rad * _m.sin(_m.radians(60 * k + 30)))]
                    for k in range(6)
                ],
                dtype=np.int32,
            )
            cv2.polylines(img, [pts], True, (20, 20, 20), 3)
    return img


def test_interior_cnc_louver_and_hexagon_families() -> None:
    sq = _draw_square_cnc_panel(3, 3, frame=True)
    rnd = _draw_rounded_cnc_panel(3, 3, concentric=False)
    louver_a = _draw_louver_cnc_panel(6, horizontal=True)
    louver_b = _draw_louver_cnc_panel(8, horizontal=True)
    hex_a = _draw_hexagon_cnc_panel(3, 3)
    hex_b = _draw_hexagon_cnc_panel(4, 4)

    candidates = [
        IndexedDesignRecord(1, FeatureService.extract_features(sq)),
        IndexedDesignRecord(2, FeatureService.extract_features(rnd)),
        IndexedDesignRecord(3, FeatureService.extract_features(louver_a)),
        IndexedDesignRecord(4, FeatureService.extract_features(louver_b)),
        IndexedDesignRecord(5, FeatureService.extract_features(hex_a)),
        IndexedDesignRecord(6, FeatureService.extract_features(hex_b)),
    ]

    matcher = MatchingService()
    cfg = MatchingSettingsSchema()

    _, rel_louver, sum_louver, _ = matcher.search_dual(
        louver_a, candidates, cfg, threshold=90.0, search_mode="both", related_threshold=45.0
    )
    assert "Linear" in sum_louver.dominant_pattern
    assert rel_louver[0].design_id == 4, f"Expected louver_b (#4) first, got {rel_louver}"

    _, rel_hex, sum_hex, _ = matcher.search_dual(
        hex_a, candidates, cfg, threshold=90.0, search_mode="both", related_threshold=45.0
    )
    assert "Hexagon" in sum_hex.dominant_pattern
    assert rel_hex[0].design_id == 6, f"Expected hex_b (#6) first, got {rel_hex}"
    assert 0.0 < sum_hex.open_area_percent < 100.0
    assert sum_hex.privacy_level in {"Open / Airy", "Semi-Private", "Heavy / Privacy"}

