from __future__ import annotations

import io
import zlib
from dataclasses import dataclass

import cv2
import numpy as np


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
        )
        return zlib.compress(buf.getvalue(), level=3)

    @classmethod
    def from_bytes(cls, data: bytes) -> "DesignFeatureBundle":
        raw = zlib.decompress(data)
        with np.load(io.BytesIO(raw), allow_pickle=False) as zf:
            meta = zf["meta"]
            return cls(
                orb_des=zf["orb_des"],
                orb_kpts_xy=zf["orb_kpts_xy"],
                tpl_gray=zf["tpl_gray"],
                tpl_edge=zf["tpl_edge"],
                struct_vec=zf["struct_vec"],
                hu_moments=zf["hu_moments"],
                contour=zf["contour"],
                aspect_ratio=float(meta[0]),
                ink_density=float(meta[1]),
                solidity=float(meta[2]),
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
            # Keep tiny 3% margin around tight motif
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

        # Preserve aspect ratio onto centered white canvas with 6% border margin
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
        """
        Combine 16x16 foreground occupancy density + 4x4 spatial 8-bin gradient orientation histogram
        (classical HOG-style structural signature, 256 + 128 = 384 floats, L2-normalized).
        """
        # 16x16 spatial occupancy (4x4 pixel blocks)
        occ = fg_64.astype(np.float32) / 255.0
        occ_16 = occ.reshape(16, 4, 16, 4).mean(axis=(1, 3)).ravel()

        # 4x4 grid of 8-bin Sobel edge orientation histograms (unsigned 0..180 deg)
        # with circular linear interpolation between adjacent bins so minor tilt doesn't jump bins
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
        cell = 16  # 64 / 4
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

        # Normalize each block separately before weighting so intensity & edge balance stays stable
        occ_norm = occ_16 / (np.linalg.norm(occ_16) + 1e-6)
        hog_norm = hog_vec / (np.linalg.norm(hog_vec) + 1e-6)
        combined = np.concatenate([occ_norm * 0.65, hog_norm * 0.76]).astype(np.float32)
        combined /= np.linalg.norm(combined) + 1e-6
        return combined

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

        # CLAHE stabilizes lighting before ORB keypoint detection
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

        # 64x64 normalized template & smoothed foreground edge field
        tpl_gray = cv2.resize(
            canon_g, (cls.TEMPLATE_SIZE, cls.TEMPLATE_SIZE), interpolation=cv2.INTER_AREA
        )
        fg_64 = cv2.resize(
            canon_fg, (cls.TEMPLATE_SIZE, cls.TEMPLATE_SIZE), interpolation=cv2.INTER_AREA
        )
        tpl_edge = cv2.GaussianBlur(fg_64, (5, 5), 1.1)

        struct_vec = cls._compute_structural_descriptor(tpl_gray, fg_64)

        # Contour & Hu moments on closed canonical mask (connects lattice for outer envelope)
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
        )
