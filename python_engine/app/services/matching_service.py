from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass

import cv2
import numpy as np

from app.schemas.schemas import (
    AlgorithmBreakdownSchema,
    MatchingSettingsSchema,
    RelatedStyleBreakdownSchema,
    StyleSummarySchema,
)
from app.services.feature_service import DesignFeatureBundle, FeatureService

logger = logging.getLogger("designvault.matching")


@dataclass
class IndexedDesignRecord:
    design_id: int
    bundle: DesignFeatureBundle


@dataclass
class MatchCandidateResult:
    design_id: int
    similarity_score: float
    breakdown: AlgorithmBreakdownSchema


@dataclass
class RelatedCandidateResult:
    design_id: int
    related_score: float
    style_tags: list[str]
    match_reason: str
    breakdown: RelatedStyleBreakdownSchema


def _calibrate_orb_score(
    good_matches: int,
    inliers_count: int,
    q_kp: int,
    t_kp: int,
    avg_hamming: float,
    inlier_ratio: float,
) -> float:
    min_kp = max(1, min(q_kp, t_kp))
    if good_matches == 0 or q_kp == 0 or t_kp == 0:
        return 0.0

    # Use geometrically verified inlier matches when enough matches exist
    effective_matches = inliers_count if good_matches >= 8 else good_matches
    match_ratio = effective_matches / float(min_kp)
    # 45+ geometrically consistent ORB matches is decisive same-design proof
    ratio_conf = 1.0 - math.exp(-21.5 * match_ratio)
    dist_conf = float(np.clip((64.0 - avg_hamming) / 42.0, 0.0, 1.0))
    geom_conf = float(np.clip(inlier_ratio ** 0.55, 0.0, 1.0))

    raw = (0.50 * ratio_conf + 0.30 * dist_conf + 0.20 * geom_conf) * (
        min(1.0, effective_matches / 10.0) ** 0.25
    )
    return float(np.clip(raw * 100.0, 0.0, 100.0))


def _calibrate_ncc_score(ncc: float) -> float:
    """Calibrate raw NCC [-1, 1] so true matches land in 90-100% and false matches stay lower."""
    if ncc <= 0.0:
        return 0.0
    if ncc >= 0.81:
        scaled = 0.90 + 0.10 * ((ncc - 0.81) / 0.19) ** 0.72
    else:
        scaled = 0.90 * (ncc / 0.81) ** 1.65
    return float(np.clip(scaled * 100.0, 0.0, 100.0))


def _calibrate_structural_score(cosine_sim: float) -> float:
    c = float(np.clip(cosine_sim, 0.0, 1.0))
    if c >= 0.925:
        scaled = 0.90 + 0.10 * ((c - 0.925) / 0.075) ** 0.75
    else:
        scaled = 0.90 * (c / 0.925) ** 2.35
    return float(np.clip(scaled * 100.0, 0.0, 100.0))


class MatchingService:
    """
    Multi-algorithm offline OpenCV image matching engine.
    Combines:
      1. ORB keypoints + BFMatcher(NORM_HAMMING) + Lowe ratio test + RANSAC geometric check
      2. Template matching (cv2.matchTemplate TM_CCOEFF_NORMED on gray & smoothed edge field)
      3. Contour comparison (cv2.matchShapes) + Hu Moments + aspect/solidity shape similarity
      4. Structural spatial+gradient descriptor cosine similarity
    """

    def __init__(self) -> None:
        self._bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)

    def _build_query_variants(
        self,
        query_bgr: np.ndarray,
        settings: MatchingSettingsSchema,
    ) -> list[tuple[str, DesignFeatureBundle]]:
        variants: list[tuple[str, DesignFeatureBundle]] = []

        gray = cv2.cvtColor(query_bgr, cv2.COLOR_BGR2GRAY) if query_bgr.ndim == 3 else query_bgr
        border = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
        border_med = float(np.median(border))

        # Only test explicit flipped polarity when background isn't clearly bright white paper,
        # otherwise inverting white paper turns the entire empty sheet into foreground ink.
        polarities: list[tuple[str, bool | None]] = [("auto", None)]
        if settings.check_inverted_polarity and 75.0 <= border_med <= 185.0:
            auto_inv = border_med < 115.0
            polarities.append(("inverted" if not auto_inv else "normal", not auto_inv))

        angles = [0, 90, 180, 270] if settings.check_rotations else [0]
        for pol_label, pol_flag in polarities:
            for angle in angles:
                img = query_bgr
                if angle == 90:
                    img = cv2.rotate(query_bgr, cv2.ROTATE_90_CLOCKWISE)
                elif angle == 180:
                    img = cv2.rotate(query_bgr, cv2.ROTATE_180)
                elif angle == 270:
                    img = cv2.rotate(query_bgr, cv2.ROTATE_90_COUNTERCLOCKWISE)
                bundle = FeatureService.extract_features(
                    img,
                    orb_max_features=settings.orb_max_features,
                    force_invert=pol_flag,
                )
                # Guard against inverted-background artifacts where >70% of canvas becomes ink
                if pol_flag is not None and bundle.ink_density > 0.70:
                    continue
                variants.append((f"{pol_label}@{angle}deg", bundle))
        return variants

    def _score_orb(
        self, q: DesignFeatureBundle, t: DesignFeatureBundle
    ) -> tuple[float, int, float, np.ndarray | None]:
        q_cnt = len(q.orb_des)
        t_cnt = len(t.orb_des)
        if q_cnt < 2 or t_cnt < 2:
            return 0.0, 0, 256.0, None

        knn_matches = self._bf.knnMatch(q.orb_des, t.orb_des, k=2)
        good_matches = []
        for pair in knn_matches:
            if len(pair) < 2:
                continue
            m, n = pair[0], pair[1]
            if m.distance < 0.78 * n.distance and m.distance <= 60.0:
                good_matches.append(m)

        if not good_matches:
            return 0.0, 0, 256.0, None

        avg_hamming = float(np.mean([m.distance for m in good_matches]))

        inlier_ratio = 0.5
        inliers_count = len(good_matches)
        affine_mat: np.ndarray | None = None
        if len(good_matches) >= 6 and len(q.orb_kpts_xy) > 0 and len(t.orb_kpts_xy) > 0:
            src_pts = np.float32([q.orb_kpts_xy[m.queryIdx] for m in good_matches]).reshape(-1, 1, 2)
            dst_pts = np.float32([t.orb_kpts_xy[m.trainIdx] for m in good_matches]).reshape(-1, 1, 2)
            mat, inliers = cv2.estimateAffinePartial2D(
                src_pts, dst_pts, method=cv2.RANSAC, ransacReprojThreshold=0.10
            )
            if inliers is not None:
                inliers_count = int(np.sum(inliers))
                inlier_ratio = float(inliers_count) / float(len(good_matches))
                if inliers_count >= 24 and inlier_ratio >= 0.35 and mat is not None:
                    # Only keep plausible near-rigid similarity transform (scale 0.75..1.35)
                    scale_est = math.hypot(float(mat[0, 0]), float(mat[0, 1]))
                    if 0.75 <= scale_est <= 1.35:
                        affine_mat = mat
                if inliers_count > 0:
                    inlier_dists = [
                        good_matches[i].distance
                        for i in range(len(good_matches))
                        if inliers[i][0] > 0
                    ]
                    if inlier_dists:
                        avg_hamming = float(np.mean(inlier_dists))

        score = _calibrate_orb_score(
            len(good_matches), inliers_count, q_cnt, t_cnt, avg_hamming, inlier_ratio
        )
        return score, inliers_count, avg_hamming, affine_mat

    @staticmethod
    def _score_template(
        q: DesignFeatureBundle,
        t: DesignFeatureBundle,
        orb_affine_norm: np.ndarray | None = None,
    ) -> float:
        pad = 4
        t_gray_pad = cv2.copyMakeBorder(
            t.tpl_gray, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=255
        )
        t_edge_pad = cv2.copyMakeBorder(
            t.tpl_edge, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=0
        )

        valid_g = float(np.std(q.tpl_gray)) >= 1.0 and float(np.std(t.tpl_gray)) >= 1.0
        valid_e = float(np.std(q.tpl_edge)) >= 1.0 and float(np.std(t.tpl_edge)) >= 1.0

        def ncc_for(q_g: np.ndarray, q_e: np.ndarray) -> float:
            ng = float(np.max(cv2.matchTemplate(t_gray_pad, q_g, cv2.TM_CCOEFF_NORMED))) if valid_g else 0.0
            ne = float(np.max(cv2.matchTemplate(t_edge_pad, q_e, cv2.TM_CCOEFF_NORMED))) if valid_e else 0.0
            return max(0.0, 0.35 * max(0.0, ng) + 0.65 * max(0.0, ne))

        best_ncc = ncc_for(q.tpl_gray, q.tpl_edge)

        # If ORB RANSAC estimated an exact similarity transform, evaluate aligned template
        if orb_affine_norm is not None and best_ncc < 0.94:
            h, w = q.tpl_gray.shape
            m_tpl = orb_affine_norm.copy().astype(np.float32)
            m_tpl[0, 2] *= float(w)
            m_tpl[1, 2] *= float(h)
            wg = cv2.warpAffine(q.tpl_gray, m_tpl, (w, h), borderValue=255)
            we = cv2.warpAffine(q.tpl_edge, m_tpl, (w, h), borderValue=0)
            cand_ncc = ncc_for(wg, we)
            if cand_ncc > best_ncc:
                best_ncc = cand_ncc

        # Micro-tilt + slight scale compensation for handheld smartphone photo queries
        if 0.34 <= best_ncc < 0.90:
            h, w = q.tpl_gray.shape
            center = (w / 2.0, h / 2.0)
            for delta_deg in (-3.5, 3.5):
                for sc in (1.0, 1.05):
                    mat = cv2.getRotationMatrix2D(center, delta_deg, sc)
                    rg = cv2.warpAffine(q.tpl_gray, mat, (w, h), borderValue=255)
                    re = cv2.warpAffine(q.tpl_edge, mat, (w, h), borderValue=0)
                    cand_ncc = ncc_for(rg, re)
                    if cand_ncc > best_ncc:
                        best_ncc = cand_ncc

        return _calibrate_ncc_score(best_ncc)

    @staticmethod
    def _score_contour_and_shape(q: DesignFeatureBundle, t: DesignFeatureBundle) -> float:
        if len(q.contour) >= 3 and len(t.contour) >= 3:
            shape_dist = float(cv2.matchShapes(q.contour, t.contour, cv2.CONTOURS_MATCH_I1, 0.0))
            contour_sim = math.exp(-1.55 * min(shape_dist, 5.0))
        else:
            contour_sim = 0.4

        hu_l1 = float(np.mean(np.abs(q.hu_moments - t.hu_moments)))
        hu_sim = math.exp(-0.42 * min(hu_l1, 10.0))

        ar_sim = min(q.aspect_ratio, t.aspect_ratio) / max(q.aspect_ratio, t.aspect_ratio, 1e-4)
        sol_sim = 1.0 - min(1.0, abs(q.solidity - t.solidity) * 0.9)
        ink_sim = 1.0 - min(1.0, abs(q.ink_density - t.ink_density) * 1.5)

        raw = 0.35 * contour_sim + 0.25 * hu_sim + 0.18 * ar_sim + 0.11 * sol_sim + 0.11 * ink_sim
        return float(np.clip((raw ** 0.85) * 100.0, 0.0, 100.0))

    @staticmethod
    def _score_structural(q: DesignFeatureBundle, t: DesignFeatureBundle) -> float:
        cos = float(np.dot(q.struct_vec, t.struct_vec))
        return _calibrate_structural_score(cos)

    def _score_pair(
        self,
        q: DesignFeatureBundle,
        t: DesignFeatureBundle,
        settings: MatchingSettingsSchema,
        variant_label: str,
    ) -> tuple[float, AlgorithmBreakdownSchema]:
        orb_score, good_matches, avg_hamming, affine_mat = self._score_orb(q, t)
        template_score = self._score_template(q, t, orb_affine_norm=affine_mat)
        contour_score = self._score_contour_and_shape(q, t)
        structural_score = self._score_structural(q, t)

        w_orb = settings.orb_weight
        w_tpl = settings.template_weight
        w_cnt = settings.contour_weight
        w_str = settings.structural_weight

        # Adaptive fallback when simple geometric designs have very sparse ORB keypoints
        min_kp = min(len(q.orb_des), len(t.orb_des))
        if min_kp < 20:
            sparse_factor = min_kp / 20.0
            transferred = w_orb * (1.0 - sparse_factor)
            w_orb *= sparse_factor
            w_tpl += transferred * 0.55
            w_str += transferred * 0.30
            w_cnt += transferred * 0.15

        w_sum = max(w_orb + w_tpl + w_cnt + w_str, 1e-6)
        combined = (
            w_orb * orb_score
            + w_tpl * template_score
            + w_cnt * contour_score
            + w_str * structural_score
        ) / w_sum

        breakdown = AlgorithmBreakdownSchema(
            orb_score=round(orb_score, 2),
            template_score=round(template_score, 2),
            contour_score=round(contour_score, 2),
            structural_score=round(structural_score, 2),
            orb_good_matches=good_matches,
            orb_query_keypoints=len(q.orb_des),
            orb_target_keypoints=len(t.orb_des),
            avg_hamming_distance=round(avg_hamming, 2),
            polarities_tested=variant_label,
        )
        return round(float(np.clip(combined, 0.0, 100.0)), 2), breakdown

    def search(
        self,
        query_bgr: np.ndarray,
        candidates: list[IndexedDesignRecord],
        settings: MatchingSettingsSchema,
        threshold: float = 90.0,
        max_results: int = 40,
    ) -> tuple[list[MatchCandidateResult], float]:
        t0 = time.perf_counter()
        if not candidates:
            return [], 0.0

        query_variants = self._build_query_variants(query_bgr, settings)

        # Stage 1: Fast vectorized structural prefilter when library exceeds 120 designs
        if len(candidates) > 120:
            target_matrix = np.vstack([c.bundle.struct_vec for c in candidates])
            best_pre_scores = np.zeros(len(candidates), dtype=np.float32)
            for _label, q_bundle in query_variants:
                sims = target_matrix @ q_bundle.struct_vec
                best_pre_scores = np.maximum(best_pre_scores, sims)
            top_count = min(len(candidates), max(120, max_results * 5))
            top_indices = np.argpartition(best_pre_scores, -top_count)[-top_count:]
            shortlist = [candidates[int(i)] for i in top_indices]
        else:
            shortlist = candidates

        # Stage 2: Multi-algorithm hybrid scoring over shortlist
        matches: list[MatchCandidateResult] = []
        for cand in shortlist:
            best_score = -1.0
            best_breakdown: AlgorithmBreakdownSchema | None = None

            # Pick the best query variant (0deg vs 90/180/270 or polarity) using fast structural + template check first
            # or evaluate all if <= 4 variants
            if len(query_variants) > 2:
                scored_variants = sorted(
                    query_variants,
                    key=lambda item: float(np.dot(item[1].struct_vec, cand.bundle.struct_vec)),
                    reverse=True,
                )[:2]
            else:
                scored_variants = query_variants

            for v_label, q_bundle in scored_variants:
                score, breakdown = self._score_pair(q_bundle, cand.bundle, settings, v_label)
                if score > best_score:
                    best_score = score
                    best_breakdown = breakdown

            if best_breakdown is not None and best_score >= threshold:
                matches.append(
                    MatchCandidateResult(
                        design_id=cand.design_id,
                        similarity_score=best_score,
                        breakdown=best_breakdown,
                    )
                )

        matches.sort(key=lambda m: m.similarity_score, reverse=True)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return matches[:max_results], round(elapsed_ms, 2)

    @staticmethod
    def _score_related_pair(
        q: DesignFeatureBundle,
        t: DesignFeatureBundle,
    ) -> tuple[float, list[str], str, RelatedStyleBreakdownSchema]:
        qt = q.style_traits
        tt = t.style_traits

        # 1. Inner cutout & sub-motif geometry across 6 CNC families
        #    [square, rounded, diamond, hexagon, linear_wave, organic]
        q_shapes = qt[:6]
        t_shapes = tt[:6]
        q_norm = float(np.linalg.norm(q_shapes)) + 1e-6
        t_norm = float(np.linalg.norm(t_shapes)) + 1e-6
        shape_cos = float(np.dot(q_shapes, t_shapes) / (q_norm * t_norm))
        shape_l1 = 1.0 - 0.5 * float(np.sum(np.abs(q_shapes - t_shapes)))
        count_sim = 1.0 - min(1.0, abs(float(qt[14]) - float(tt[14])))
        var_sim = 1.0 - min(1.0, abs(float(qt[12]) - float(tt[12])))
        inner_raw = 0.50 * shape_cos + 0.25 * shape_l1 + 0.15 * count_sim + 0.10 * var_sim

        # Dominant pattern family reinforcement & cross-family separation
        q_dom_idx = int(np.argmax(q_shapes))
        t_dom_idx = int(np.argmax(t_shapes))
        if q_shapes[q_dom_idx] >= 0.34:
            if q_dom_idx == t_dom_idx:
                inner_raw = min(1.0, inner_raw + 0.09)
            elif t_shapes[q_dom_idx] < 0.20:
                inner_raw *= 0.60

        # 2. Layout-invariant 12-bin edge orientation & 4-bin cutout scale (indices 6:22 of style_vec)
        q_ori_scale = q.style_vec[6:22]
        t_ori_scale = t.style_vec[6:22]
        os_cos = float(
            np.dot(q_ori_scale, t_ori_scale)
            / ((float(np.linalg.norm(q_ori_scale)) + 1e-6) * (float(np.linalg.norm(t_ori_scale)) + 1e-6))
        )
        # Allow 90-deg shifted orientation equivalence for 12-bin orientation slice (6:18)
        q_ori12 = q.style_vec[6:18]
        t_ori12_rot90 = np.roll(t.style_vec[6:18], 6)
        ori_rot_cos = float(
            np.dot(q_ori12, t_ori12_rot90)
            / ((float(np.linalg.norm(q_ori12)) + 1e-6) * (float(np.linalg.norm(t_ori12_rot90)) + 1e-6))
        )
        ori_raw = max(os_cos, 0.94 * ori_rot_cos)

        # 3. Symmetry (bilateral & radial), framing vs all-over, CNC open-area & layout affinity
        bilateral_sim = 1.0 - abs(float(qt[9]) - float(tt[9]))
        radial_sim = 1.0 - abs(float(qt[10]) - float(tt[10]))
        framing_sim = 1.0 - abs(float(qt[11]) - float(tt[11]))
        open_area_sim = 1.0 - abs(float(qt[13]) - float(tt[13]))
        ar_sim = min(q.aspect_ratio, t.aspect_ratio) / max(q.aspect_ratio, t.aspect_ratio, 1e-4)
        struct_cos = max(0.0, float(np.dot(q.struct_vec, t.struct_vec)))
        sym_layout_raw = (
            0.25 * bilateral_sim
            + 0.25 * radial_sim
            + 0.15 * framing_sim
            + 0.15 * open_area_sim
            + 0.10 * ar_sim
            + 0.10 * struct_cos
        )

        combined = 0.50 * inner_raw + 0.30 * ori_raw + 0.20 * sym_layout_raw
        related_score = round(float(np.clip((combined ** 0.85) * 100.0, 0.0, 100.0)), 2)

        t_summary = FeatureService.summarize_style_traits(tt)
        q_summary = FeatureService.summarize_style_traits(qt)
        reason_parts: list[str] = []
        if q_dom_idx == t_dom_idx or t_shapes[q_dom_idx] >= 0.28:
            shape_names = [
                "square/brick grid cutouts",
                "rounded/bubble motifs",
                "diamond/chevron lattice cuts",
                "hexagonal/honeycomb cells",
                "linear/wave louver slots",
                "floral/organic curve motifs",
            ]
            reason_parts.append(f"Shares {shape_names[q_dom_idx]}")
        if float(qt[10]) >= 0.68 and float(tt[10]) >= 0.65:
            reason_parts.append("radial mandala symmetry")
        elif float(qt[6]) >= 0.52 and float(tt[6]) >= 0.45:
            reason_parts.append("0°/90° grid alignment")
        elif float(qt[7]) >= 0.40 and float(tt[7]) >= 0.35:
            reason_parts.append("diagonal lattice angles")
        if q_summary.privacy_level == t_summary.privacy_level:
            reason_parts.append(f"{t_summary.privacy_level.lower()} CNC density")

        match_reason = (
            " · ".join(reason_parts)
            if reason_parts
            else f"Similar {t_summary.dominant_pattern.lower()} & {t_summary.privacy_level.lower()} density"
        )

        breakdown = RelatedStyleBreakdownSchema(
            inner_shape_score=round(float(np.clip(inner_raw * 100.0, 0.0, 100.0)), 1),
            orientation_score=round(float(np.clip(ori_raw * 100.0, 0.0, 100.0)), 1),
            symmetry_layout_score=round(float(np.clip(sym_layout_raw * 100.0, 0.0, 100.0)), 1),
        )
        return related_score, t_summary.tags, match_reason, breakdown

    def search_dual(
        self,
        query_bgr: np.ndarray,
        candidates: list[IndexedDesignRecord],
        settings: MatchingSettingsSchema,
        threshold: float = 90.0,
        max_results: int = 40,
        search_mode: str = "both",
        related_threshold: float = 65.0,
        max_related: int = 24,
    ) -> tuple[
        list[MatchCandidateResult],
        list[RelatedCandidateResult],
        StyleSummarySchema,
        float,
    ]:
        t0 = time.perf_counter()
        base_q_bundle = FeatureService.extract_features(
            query_bgr, orb_max_features=settings.orb_max_features
        )
        query_summary = FeatureService.summarize_style_traits(base_q_bundle.style_traits)

        if not candidates:
            return [], [], query_summary, 0.0

        exact_matches: list[MatchCandidateResult] = []
        if search_mode in ("both", "exact"):
            exact_matches, _ = self.search(
                query_bgr,
                candidates,
                settings,
                threshold=threshold,
                max_results=max_results,
            )

        exact_ids = {m.design_id for m in exact_matches}
        related_matches: list[RelatedCandidateResult] = []

        if search_mode in ("both", "related"):
            # Fast cosine prefilter on style_vec for very large catalogs
            if len(candidates) > 500:
                style_mat = np.vstack([c.bundle.style_vec for c in candidates])
                sims = style_mat @ base_q_bundle.style_vec
                top_n = min(len(candidates), max(250, max_related * 8))
                top_idx = np.argpartition(sims, -top_n)[-top_n:]
                pool = [candidates[int(i)] for i in top_idx]
            else:
                pool = candidates

            for cand in pool:
                if cand.design_id in exact_ids:
                    continue
                score, tags, reason, breakdown = self._score_related_pair(
                    base_q_bundle, cand.bundle
                )
                if score >= related_threshold:
                    related_matches.append(
                        RelatedCandidateResult(
                            design_id=cand.design_id,
                            related_score=score,
                            style_tags=tags,
                            match_reason=reason,
                            breakdown=breakdown,
                        )
                    )

            related_matches.sort(key=lambda r: r.related_score, reverse=True)
            related_matches = related_matches[:max_related]

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return exact_matches, related_matches, query_summary, elapsed_ms
