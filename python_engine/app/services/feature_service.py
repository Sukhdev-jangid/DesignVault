from __future__ import annotations

import io
import math
import zlib
from dataclasses import dataclass

import cv2
import numpy as np

from app.schemas.schemas import StyleSummarySchema


@dataclass
class DesignFeatureBundle:
    orb_des: np.ndarray        # (K, 32) uint8
    orb_kpts_xy: np.ndarray    # (K, 2) float32 in [0, 1]
    tpl_gray: np.ndarray       # (64, 64) uint8
    tpl_edge: np.ndarray       # (64, 64) uint8
    struct_vec: np.ndarray     # (D,) float32 L2-normalized spatial+gradient descriptor
    hu_moments: np.ndarray     # (7,) float32 log-scaled Hu moments
    contour: np.ndarray        # (N, 1, 2) int32 simplified dominant contour
    aspect_ratio: float
    ink_density: float
    solidity: float
    style_vec: np.ndarray      # (S,) float32 L2-normalized layout-invariant style & inner-pattern vector
    style_traits: np.ndarray   # (10,) float32 [sq, rnd, dia, org, hv, diag, curve, sym, cutout_norm, hole_count]
    has_style_features: bool = True

    def to_bytes(self) -> bytes:
        buf = io.BytesIO()
        np.savez(
            buf,
            orb_des=self.orb_des,
            orb_kpts_xy=self.orb_kpts_xy,
            tpl_gray=self.tpl_gray,
            tpl_edge=self.tpl_edge,
            struct_vec=self.struct_vec,
            hu_moments=self.hu_moments,
            contour=self.contour,
            meta=np.array([self.aspect_ratio, self.ink_density, self.solidity], dtype=np.float32),
            style_vec=self.style_vec,
            style_traits=self.style_traits,
        )
        return zlib.compress(buf.getvalue(), level=3)

    @classmethod
    def from_bytes(cls, data: bytes) -> "DesignFeatureBundle":
        raw = zlib.decompress(data)
        with np.load(io.BytesIO(raw), allow_pickle=False) as zf:
            meta = zf["meta"]
            tpl_gray = zf["tpl_gray"]
            tpl_edge = zf["tpl_edge"]
            aspect_ratio = float(meta[0])
            ink_density = float(meta[1])
            solidity = float(meta[2])

            if "style_vec" in zf.files and "style_traits" in zf.files:
                style_vec = zf["style_vec"]
                style_traits = zf["style_traits"]
                has_style = True
            else:
                # Backward-compatible fallback for older indexed rows without style_vec
                style_vec, style_traits = FeatureService.compute_style_signature_from_patch(
                    tpl_gray, tpl_edge, aspect_ratio, ink_density
                )
                has_style = False

            return cls(
                orb_des=zf["orb_des"],
                orb_kpts_xy=zf["orb_kpts_xy"],
                tpl_gray=tpl_gray,
                tpl_edge=tpl_edge,
                struct_vec=zf["struct_vec"],
                hu_moments=zf["hu_moments"],
                contour=zf["contour"],
                aspect_ratio=aspect_ratio,
                ink_density=ink_density,
                solidity=solidity,
                style_vec=style_vec,
                style_traits=style_traits,
                has_style_features=has_style,
            )


class FeatureService:
    """Offline classical computer-vision feature extraction (zero AI/ML dependencies)."""

    CANONICAL_ORB_SIZE = 320
    TEMPLATE_SIZE = 64

    @staticmethod
    def _build_fg_and_normalized_gray(
        image_bgr: np.ndarray, force_invert: bool | None = None
    ) -> tuple[np.ndarray, np.ndarray]:
        if image_bgr.ndim == 2:
            gray = image_bgr.copy()
        else:
            gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)

        # Auto-detect background polarity from border perimeter unless overridden
        if force_invert is None:
            border = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
            invert = float(np.median(border)) < 115.0
        else:
            invert = force_invert

        if invert:
            gray = 255 - gray

        # Robust contrast stretch (2nd..98th percentile -> 0..255) to handle dim camera photos
        p2, p98 = np.percentile(gray, (2, 98))
        if p98 - p2 > 12.0:
            stretched = np.clip((gray.astype(np.float32) - p2) * (255.0 / (p98 - p2)), 0, 255).astype(
                np.uint8
            )
        else:
            stretched = gray

        blurred = cv2.GaussianBlur(stretched, (3, 3), 0)
        h, w = blurred.shape
        block_size = max(11, (min(h, w) // 8) | 1)
        block_size = min(block_size, 45)
        adaptive = cv2.adaptiveThreshold(
            blurred, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, block_size, 9
        )
        otsu_t, otsu = cv2.threshold(blurred, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
        if float(np.std(blurred)) > 12.0 and otsu_t < 225.0:
            fg = cv2.bitwise_or(adaptive, otsu)
        else:
            fg = adaptive

        return stretched, fg

    @staticmethod
    def _tight_trim_and_pad(
        gray: np.ndarray, fg: np.ndarray, target_size: int
    ) -> tuple[np.ndarray, np.ndarray, float]:
        ys, xs = np.where(fg > 0)
        h, w = gray.shape
        if len(xs) > 0 and len(ys) > 0:
            x1, x2 = int(xs.min()), int(xs.max()) + 1
            y1, y2 = int(ys.min()), int(ys.max()) + 1
            pad_x = max(2, int((x2 - x1) * 0.03))
            pad_y = max(2, int((y2 - y1) * 0.03))
            x1 = max(0, x1 - pad_x)
            y1 = max(0, y1 - pad_y)
            x2 = min(w, x2 + pad_x)
            y2 = min(h, y2 + pad_y)
            crop_g = gray[y1:y2, x1:x2]
            crop_fg = fg[y1:y2, x1:x2]
        else:
            crop_g = gray
            crop_fg = fg

        ch, cw = crop_g.shape
        aspect_ratio = cw / float(max(ch, 1))

        inner = int(target_size * 0.88)
        scale = min(inner / float(max(cw, 1)), inner / float(max(ch, 1)))
        nw = max(1, int(round(cw * scale)))
        nh = max(1, int(round(ch * scale)))

        interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
        resized_g = cv2.resize(crop_g, (nw, nh), interpolation=interp)
        resized_fg = cv2.resize(crop_fg, (nw, nh), interpolation=cv2.INTER_NEAREST)

        canvas_g = np.full((target_size, target_size), 255, dtype=np.uint8)
        canvas_fg = np.zeros((target_size, target_size), dtype=np.uint8)
        ox = (target_size - nw) // 2
        oy = (target_size - nh) // 2
        canvas_g[oy : oy + nh, ox : ox + nw] = resized_g
        canvas_fg[oy : oy + nh, ox : ox + nw] = resized_fg

        return canvas_g, canvas_fg, aspect_ratio

    @staticmethod
    def _compute_structural_descriptor(gray_64: np.ndarray, fg_64: np.ndarray) -> np.ndarray:
        occ = fg_64.astype(np.float32) / 255.0
        occ_16 = occ.reshape(16, 4, 16, 4).mean(axis=(1, 3)).ravel()

        gx = cv2.Sobel(gray_64, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray_64, cv2.CV_32F, 0, 1, ksize=3)
        mag, ang = cv2.cartToPolar(gx, gy, angleInDegrees=True)
        ang = np.mod(ang, 180.0)
        bin_pos = ang / 22.5
        b0 = np.floor(bin_pos).astype(np.int32) % 8
        b1 = (b0 + 1) % 8
        w1 = (bin_pos - np.floor(bin_pos)).astype(np.float32)
        w0 = 1.0 - w1

        hog_parts: list[np.ndarray] = []
        cell = 16
        for r in range(4):
            for c in range(4):
                m_cell = mag[r * cell : (r + 1) * cell, c * cell : (c + 1) * cell].ravel()
                b0_c = b0[r * cell : (r + 1) * cell, c * cell : (c + 1) * cell].ravel()
                b1_c = b1[r * cell : (r + 1) * cell, c * cell : (c + 1) * cell].ravel()
                w0_c = w0[r * cell : (r + 1) * cell, c * cell : (c + 1) * cell].ravel()
                w1_c = w1[r * cell : (r + 1) * cell, c * cell : (c + 1) * cell].ravel()
                hist = (
                    np.bincount(b0_c, weights=m_cell * w0_c, minlength=8)
                    + np.bincount(b1_c, weights=m_cell * w1_c, minlength=8)
                ).astype(np.float32)
                hog_parts.append(hist)
        hog_vec = np.concatenate(hog_parts)

        occ_norm = occ_16 / (np.linalg.norm(occ_16) + 1e-6)
        hog_norm = hog_vec / (np.linalg.norm(hog_vec) + 1e-6)
        combined = np.concatenate([occ_norm * 0.65, hog_norm * 0.76]).astype(np.float32)
        combined /= np.linalg.norm(combined) + 1e-6
        return combined

    @staticmethod
    def _compute_global_orientation_hist12(gray_img: np.ndarray) -> tuple[np.ndarray, float, float, float]:
        """12-bin layout-invariant gradient orientation histogram (0..180 deg, 15 deg/bin)."""
        gx = cv2.Sobel(gray_img, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(gray_img, cv2.CV_32F, 0, 1, ksize=3)
        mag, ang = cv2.cartToPolar(gx, gy, angleInDegrees=True)
        # Focus on genuine edges (suppress flat noise)
        thresh = max(10.0, float(np.percentile(mag, 65)))
        mask = mag > thresh
        if not np.any(mask):
            hist = np.full(12, 1.0 / 12.0, dtype=np.float32)
            return hist, 0.33, 0.33, 0.34

        m_vals = mag[mask]
        a_vals = np.mod(ang[mask], 180.0)
        bin_pos = a_vals / 15.0
        b0 = np.floor(bin_pos).astype(np.int32) % 12
        b1 = (b0 + 1) % 12
        w1 = (bin_pos - np.floor(bin_pos)).astype(np.float32)
        w0 = 1.0 - w1

        hist = (
            np.bincount(b0, weights=m_vals * w0, minlength=12)
            + np.bincount(b1, weights=m_vals * w1, minlength=12)
        ).astype(np.float32)
        total = float(np.sum(hist)) + 1e-6
        hist_prob = hist / total

        # Axis-aligned horizontal/vertical edges (bins 0, 6 and tight neighbors)
        hv_ratio = float(hist_prob[0] + hist_prob[6] + 0.35 * (hist_prob[1] + hist_prob[11] + hist_prob[5] + hist_prob[7]))
        # Diagonal edges (~45 deg & ~135 deg: bins 3, 9)
        diag_ratio = float(hist_prob[3] + hist_prob[9] + 0.35 * (hist_prob[2] + hist_prob[4] + hist_prob[8] + hist_prob[10]))
        # Curve smoothness (entropy/distribution across off-axis bins)
        curve_ratio = float(1.0 - min(1.0, abs(hist_prob[0] + hist_prob[6] - (1.0 / 6.0)) * 1.4))
        return hist_prob, float(np.clip(hv_ratio, 0.0, 1.0)), float(np.clip(diag_ratio, 0.0, 1.0)), curve_ratio

    @staticmethod
    def _compute_symmetry_score(tpl_edge: np.ndarray) -> float:
        e = tpl_edge.astype(np.float32)
        e_norm = e - float(np.mean(e))
        denom = float(np.linalg.norm(e_norm))
        if denom < 1e-5:
            return 0.5
        fh = cv2.flip(e_norm, 1)
        fv = cv2.flip(e_norm, 0)
        sim_h = max(0.0, float(np.sum(e_norm * fh) / (denom * float(np.linalg.norm(fh)) + 1e-6)))
        sim_v = max(0.0, float(np.sum(e_norm * fv) / (denom * float(np.linalg.norm(fv)) + 1e-6)))
        return float(np.clip(0.5 * (sim_h + sim_v), 0.0, 1.0))

    @staticmethod
    def _extract_inner_pattern_geometry(
        canon_fg: np.ndarray,
    ) -> tuple[float, float, float, float, np.ndarray, int]:
        """
        Inspect all inner cutouts (holes inside strokes/frames) and discrete sub-motifs
        to quantify Square/Rectangle, Rounded/Circular, Diamond/Diagonal, and Organic/Floral ratios.
        """
        h, w = canon_fg.shape
        canvas_area = float(h * w)
        contours, hierarchy = cv2.findContours(canon_fg, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)

        sq_w = 0.0
        rnd_w = 0.0
        dia_w = 0.0
        org_w = 0.0
        scale_hist = np.zeros(4, dtype=np.float32)
        sub_count = 0

        if contours and hierarchy is not None:
            hier = hierarchy[0]
            for idx, cnt in enumerate(contours):
                area = float(cv2.contourArea(cnt))
                if area < 24.0 or area > 0.72 * canvas_area:
                    continue
                peri = float(cv2.arcLength(cnt, True))
                if peri < 12.0:
                    continue

                _x, _y, bw, bh = cv2.boundingRect(cnt)
                if bw < 6 or bh < 6:
                    continue

                # Ignore full-canvas frame stroke unless it's a discrete sub-shape
                parent_idx = int(hier[idx][3])
                is_hole = parent_idx >= 0
                if not is_hole and bw > 0.85 * w and bh > 0.85 * h:
                    # Outer border of a framed panel; inner holes carry its pattern!
                    continue

                sub_count += 1
                weight = math.sqrt(area)
                circularity = min(1.0, (4.0 * math.pi * area) / max(peri * peri, 1e-6))

                rect = cv2.minAreaRect(cnt)
                rw, rh = rect[1]
                rect_area = max(rw * rh, 1.0)
                rect_fill = area / rect_area
                aa_fill = area / max(float(bw * bh), 1.0)

                approx = cv2.approxPolyDP(cnt, 0.042 * peri, True)
                verts = len(approx)

                # Scale bucket relative to canonical 320x320 canvas
                rel_area = area / canvas_area
                if rel_area < 0.0025:
                    scale_hist[0] += weight
                elif rel_area < 0.01:
                    scale_hist[1] += weight
                elif rel_area < 0.04:
                    scale_hist[2] += weight
                else:
                    scale_hist[3] += weight

                if verts == 4 and rect_fill >= 0.72 and aa_fill >= 0.66:
                    sq_w += weight
                elif verts in (3, 4) and rect_fill >= 0.68 and aa_fill < 0.66:
                    dia_w += weight
                elif circularity >= 0.70 or (verts >= 7 and circularity >= 0.48):
                    rnd_w += weight
                elif verts >= 5 and rect_fill >= 0.80 and circularity >= 0.64:
                    rnd_w += weight * 0.85
                    sq_w += weight * 0.15
                else:
                    org_w += weight

        total_w = sq_w + rnd_w + dia_w + org_w
        if total_w < 1e-5:
            # Fallback if design is pure open line-art without closed holes
            return 0.25, 0.25, 0.25, 0.25, np.full(4, 0.25, dtype=np.float32), sub_count

        scale_prob = scale_hist / (float(np.sum(scale_hist)) + 1e-6)
        return (
            float(sq_w / total_w),
            float(rnd_w / total_w),
            float(dia_w / total_w),
            float(org_w / total_w),
            scale_prob.astype(np.float32),
            sub_count,
        )

    @classmethod
    def compute_style_signature(
        cls,
        canon_g: np.ndarray,
        canon_fg: np.ndarray,
        tpl_edge: np.ndarray,
        aspect_ratio: float,
        ink_density: float,
    ) -> tuple[np.ndarray, np.ndarray]:
        ori_hist12, hv_ratio, diag_ratio, curve_ratio = cls._compute_global_orientation_hist12(canon_g)
        sym_score = cls._compute_symmetry_score(tpl_edge)
        sq_r, rnd_r, dia_r, org_r, scale_hist4, sub_count = cls._extract_inner_pattern_geometry(canon_fg)

        # Blend orientation cues gently when a pure open-line grid has fewer closed holes
        if sub_count < 3:
            if hv_ratio > 0.55:
                sq_r = min(1.0, sq_r * 0.5 + hv_ratio * 0.5)
            elif diag_ratio > 0.45:
                dia_r = min(1.0, dia_r * 0.5 + diag_ratio * 0.5)
            else:
                rnd_r = min(1.0, rnd_r * 0.5 + curve_ratio * 0.5)
            s_tot = sq_r + rnd_r + dia_r + org_r + 1e-6
            sq_r, rnd_r, dia_r, org_r = sq_r / s_tot, rnd_r / s_tot, dia_r / s_tot, org_r / s_tot

        count_norm = float(min(1.0, math.log1p(sub_count) / math.log1p(80.0)))
        traits = np.array(
            [
                sq_r,
                rnd_r,
                dia_r,
                org_r,
                hv_ratio,
                diag_ratio,
                curve_ratio,
                sym_score,
                count_norm,
                float(np.clip(aspect_ratio / 2.0, 0.1, 1.0)),
            ],
            dtype=np.float32,
        )

        # Build 26-dim L2-normalized style descriptor:
        # [4 shape ratios, 12 orientation bins, 4 cutout scale bins, 6 global cues]
        shape_block = np.array([sq_r, rnd_r, dia_r, org_r], dtype=np.float32)
        shape_block /= np.linalg.norm(shape_block) + 1e-6
        ori_block = ori_hist12 / (np.linalg.norm(ori_hist12) + 1e-6)
        scale_block = scale_hist4 / (np.linalg.norm(scale_hist4) + 1e-6)
        cue_block = np.array(
            [hv_ratio, diag_ratio, curve_ratio, sym_score, count_norm, float(np.clip(ink_density * 2.0, 0.0, 1.0))],
            dtype=np.float32,
        )
        cue_block /= np.linalg.norm(cue_block) + 1e-6

        style_vec = np.concatenate(
            [shape_block * 0.50, ori_block * 0.30, scale_block * 0.12, cue_block * 0.25]
        ).astype(np.float32)
        style_vec /= np.linalg.norm(style_vec) + 1e-6
        return style_vec, traits

    @classmethod
    def compute_style_signature_from_patch(
        cls,
        tpl_gray: np.ndarray,
        tpl_edge: np.ndarray,
        aspect_ratio: float,
        ink_density: float,
    ) -> tuple[np.ndarray, np.ndarray]:
        """Fallback style signature computed from stored 64x64 patches for older DB rows."""
        up_g = cv2.resize(tpl_gray, (cls.CANONICAL_ORB_SIZE, cls.CANONICAL_ORB_SIZE), interpolation=cv2.INTER_CUBIC)
        up_fg = (
            cv2.resize(tpl_edge, (cls.CANONICAL_ORB_SIZE, cls.CANONICAL_ORB_SIZE), interpolation=cv2.INTER_LINEAR)
            > 70
        ).astype(np.uint8) * 255
        return cls.compute_style_signature(up_g, up_fg, tpl_edge, aspect_ratio, ink_density)

    @staticmethod
    def summarize_style_traits(traits: np.ndarray) -> StyleSummarySchema:
        sq, rnd, dia, org, hv, diag, _curve, sym, count_norm, _ar = [float(x) for x in traits]
        sub_count = int(round(math.expm1(count_norm * math.log1p(80.0))))

        candidates = [
            ("Square / Rectangular Pattern", sq),
            ("Rounded / Circular Pattern", rnd),
            ("Diamond / Lattice Pattern", dia),
            ("Floral / Organic Motif", org),
        ]
        candidates.sort(key=lambda item: item[1], reverse=True)
        dominant = candidates[0][0]
        if candidates[0][1] < 0.32 and hv >= 0.52:
            dominant = "Square / Grid Pattern"

        tags: list[str] = [dominant]
        if hv >= 0.52:
            tags.append("Grid Lines (0°/90°)")
        if diag >= 0.42:
            tags.append("Diagonal Geometry")
        if sym >= 0.72:
            tags.append("Symmetrical")
        if sub_count >= 16:
            tags.append("Fine Multi-Cutout Jali")
        elif sub_count >= 4:
            tags.append("Multi-Motif Panel")

        return StyleSummarySchema(
            dominant_pattern=dominant,
            tags=tags[:4],
            square_ratio=round(sq, 3),
            rounded_ratio=round(rnd, 3),
            diamond_ratio=round(dia, 3),
            organic_ratio=round(org, 3),
            symmetry_score=round(sym, 3),
            inner_cutouts_count=sub_count,
        )

    @classmethod
    def extract_features(
        cls,
        image_bgr: np.ndarray,
        orb_max_features: int = 500,
        force_invert: bool | None = None,
    ) -> DesignFeatureBundle:
        stretched, fg = cls._build_fg_and_normalized_gray(image_bgr, force_invert=force_invert)
        canon_g, canon_fg, aspect_ratio = cls._tight_trim_and_pad(
            stretched, fg, cls.CANONICAL_ORB_SIZE
        )

        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        orb_input = clahe.apply(canon_g)

        orb = cv2.ORB_create(
            nfeatures=orb_max_features,
            scaleFactor=1.2,
            nlevels=8,
            edgeThreshold=15,
            patchSize=31,
            fastThreshold=8,
        )
        keypoints, descriptors = orb.detectAndCompute(orb_input, None)
        if descriptors is None or len(keypoints) == 0:
            orb_des = np.zeros((0, 32), dtype=np.uint8)
            orb_kpts_xy = np.zeros((0, 2), dtype=np.float32)
        else:
            orb_des = np.asarray(descriptors, dtype=np.uint8)
            orb_kpts_xy = np.array(
                [
                    [kp.pt[0] / cls.CANONICAL_ORB_SIZE, kp.pt[1] / cls.CANONICAL_ORB_SIZE]
                    for kp in keypoints
                ],
                dtype=np.float32,
            )

        tpl_gray = cv2.resize(
            canon_g, (cls.TEMPLATE_SIZE, cls.TEMPLATE_SIZE), interpolation=cv2.INTER_AREA
        )
        fg_64 = cv2.resize(
            canon_fg, (cls.TEMPLATE_SIZE, cls.TEMPLATE_SIZE), interpolation=cv2.INTER_AREA
        )
        tpl_edge = cv2.GaussianBlur(fg_64, (5, 5), 1.1)

        struct_vec = cls._compute_structural_descriptor(tpl_gray, fg_64)

        close_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        closed_fg = cv2.morphologyEx(canon_fg, cv2.MORPH_CLOSE, close_k)
        contours, _ = cv2.findContours(closed_fg, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

        if contours:
            largest = max(contours, key=cv2.contourArea)
            eps = 0.005 * cv2.arcLength(largest, True)
            simplified = cv2.approxPolyDP(largest, eps, True).astype(np.int32)
            c_area = float(cv2.contourArea(largest))
            hull = cv2.convexHull(largest)
            hull_area = float(cv2.contourArea(hull))
            solidity = c_area / max(hull_area, 1.0)
        else:
            simplified = np.zeros((0, 1, 2), dtype=np.int32)
            solidity = 0.0

        moments = cv2.moments(canon_fg)
        raw_hu = cv2.HuMoments(moments).flatten()
        hu_moments = np.zeros(7, dtype=np.float32)
        for i, val in enumerate(raw_hu):
            if val != 0.0:
                hu_moments[i] = float(-np.sign(val) * np.log10(abs(val)))

        ink_density = float(np.mean(canon_fg > 0))

        style_vec, style_traits = cls.compute_style_signature(
            canon_g, canon_fg, tpl_edge, float(aspect_ratio), ink_density
        )

        return DesignFeatureBundle(
            orb_des=orb_des,
            orb_kpts_xy=orb_kpts_xy,
            tpl_gray=tpl_gray,
            tpl_edge=tpl_edge,
            struct_vec=struct_vec,
            hu_moments=hu_moments,
            contour=simplified,
            aspect_ratio=float(aspect_ratio),
            ink_density=ink_density,
            solidity=float(solidity),
            style_vec=style_vec,
            style_traits=style_traits,
            has_style_features=True,
        )
