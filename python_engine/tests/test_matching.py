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
    assert np.allclose(restored.hu_moments, bundle.hu_moments)
