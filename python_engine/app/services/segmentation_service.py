from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from app.schemas.schemas import BoundingBoxSchema, SegmentationSettingsSchema

logger = logging.getLogger("designvault.segmentation")


@dataclass
class ExtractedDesignCrop:
    design_number: int
    bounding_box: BoundingBoxSchema
    crop_bgr: np.ndarray


class SegmentationService:
    """
    Adaptive classical OpenCV design segmentation engine.
    Supports borderless layouts, irregular spacing, grids, intricate jali lattices,
    floral motifs, peacock fans, laser-cut patterns, and geometric designs.
    """

    @staticmethod
    def build_foreground_mask(
        image_bgr: np.ndarray,
        cfg: SegmentationSettingsSchema,
    ) -> np.ndarray:
        gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
        h, w = gray.shape

        # Auto-detect dark background (e.g. laser-cut white-on-black catalogs)
        border_samples = np.concatenate(
            [gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]]
        )
        if float(np.median(border_samples)) < 110.0:
            gray = 255 - gray

        blurred = cv2.GaussianBlur(gray, (3, 3), 0)

        block_size = cfg.adaptive_block_size
        if block_size % 2 == 0:
            block_size += 1
        block_size = max(5, min(block_size, min(h, w) // 2 * 2 - 1))

        adaptive_mask = cv2.adaptiveThreshold(
            blurred,
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY_INV,
            block_size,
            cfg.adaptive_c,
        )

        # Combine with Otsu only where pixels are genuinely darker than paper background
        # so solid black laser-cut shapes don't become hollowed out.
        otsu_thresh, otsu_mask = cv2.threshold(
            blurred, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU
        )
        if float(np.std(blurred)) > 14.0 and otsu_thresh < 225.0:
            dark_pixels = (blurred < min(215, otsu_thresh + 10)).astype(np.uint8) * 255
            fg = cv2.bitwise_or(adaptive_mask, cv2.bitwise_and(otsu_mask, dark_pixels))
        else:
            fg = adaptive_mask

        # Clean 2px outer scan edge noise
        fg[:2, :] = 0
        fg[-2:, :] = 0
        fg[:, :2] = 0
        fg[:, -2:] = 0

        # Optionally strip full-page border frames covering >85% of width & height
        if cfg.ignore_outer_border:
            fg = SegmentationService._suppress_outer_page_frame(fg)

        return fg

    @staticmethod
    def _suppress_outer_page_frame(fg: np.ndarray) -> np.ndarray:
        h, w = fg.shape
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
        cleaned = fg.copy()
        for label_id in range(1, num_labels):
            cw = int(stats[label_id, cv2.CC_STAT_WIDTH])
            ch = int(stats[label_id, cv2.CC_STAT_HEIGHT])
            area = int(stats[label_id, cv2.CC_STAT_AREA])
            if cw > 0.85 * w and ch > 0.85 * h:
                # Only remove if it's a hollow frame/border (area < 30% of bounding box)
                if area < 0.30 * (cw * ch):
                    cleaned[labels == label_id] = 0
        return cleaned

    @staticmethod
    def _merge_boxes(
        boxes: list[tuple[int, int, int, int]],
        gap_px: int,
        max_box_area: float,
    ) -> list[tuple[int, int, int, int]]:
        """Merge overlapping or closely adjacent bounding boxes safely."""
        if len(boxes) <= 1:
            return boxes

        current = list(boxes)
        changed = True
        while changed:
            changed = False
            next_boxes: list[tuple[int, int, int, int]] = []
            used = [False] * len(current)

            for i in range(len(current)):
                if used[i]:
                    continue
                ax, ay, aw, ah = current[i]
                ax2, ay2 = ax + aw, ay + ah

                for j in range(i + 1, len(current)):
                    if used[j]:
                        continue
                    bx, by, bw, bh = current[j]
                    bx2, by2 = bx + bw, by + bh

                    # Compute horizontal & vertical gap (0 if overlapping)
                    h_gap = max(0, max(ax, bx) - min(ax2, bx2))
                    v_gap = max(0, max(ay, by) - min(ay2, by2))

                    ux = min(ax, bx)
                    uy = min(ay, by)
                    ux2 = max(ax2, bx2)
                    uy2 = max(ay2, by2)
                    union_area = (ux2 - ux) * (uy2 - uy)

                    contained_or_touching = h_gap == 0 and v_gap == 0
                    close_neighbor = h_gap <= gap_px and v_gap <= gap_px

                    if (contained_or_touching or close_neighbor) and union_area <= max_box_area:
                        ax, ay, ax2, ay2 = ux, uy, ux2, uy2
                        aw, ah = ax2 - ax, ay2 - ay
                        used[j] = True
                        changed = True

                used[i] = True
                next_boxes.append((ax, ay, aw, ah))
            current = next_boxes

        return current

    @staticmethod
    def _split_box_by_projection(
        fg_mask: np.ndarray,
        box: tuple[int, int, int, int],
        max_area: float,
        min_side: int,
        min_valley_width: int,
    ) -> list[tuple[int, int, int, int]]:
        """Recursively split oversized blobs along clear whitespace valleys."""
        x, y, w, h = box
        if w * h <= max_area or (w < min_side * 2 and h < min_side * 2):
            return [box]

        sub = fg_mask[y : y + h, x : x + w]
        # Prefer splitting along the longer axis first, or try both
        axes_to_try = ["v", "h"] if w >= h else ["h", "v"]
        for axis in axes_to_try:
            if axis == "v" and w >= min_side * 2:
                proj = np.mean(sub > 0, axis=0)
                margin = max(min_side // 2, int(w * 0.15))
                splits = SegmentationService._find_deep_valley_splits(
                    proj, margin, w - margin, min_valley_width
                )
                if splits:
                    split_x = splits[len(splits) // 2]
                    left = (x, y, split_x, h)
                    right = (x + split_x, y, w - split_x, h)
                    return (
                        SegmentationService._split_box_by_projection(
                            fg_mask, left, max_area, min_side, min_valley_width
                        )
                        + SegmentationService._split_box_by_projection(
                            fg_mask, right, max_area, min_side, min_valley_width
                        )
                    )
            elif axis == "h" and h >= min_side * 2:
                proj = np.mean(sub > 0, axis=1)
                margin = max(min_side // 2, int(h * 0.15))
                splits = SegmentationService._find_deep_valley_splits(
                    proj, margin, h - margin, min_valley_width
                )
                if splits:
                    split_y = splits[len(splits) // 2]
                    top = (x, y, w, split_y)
                    bottom = (x, y + split_y, w, h - split_y)
                    return (
                        SegmentationService._split_box_by_projection(
                            fg_mask, top, max_area, min_side, min_valley_width
                        )
                        + SegmentationService._split_box_by_projection(
                            fg_mask, bottom, max_area, min_side, min_valley_width
                        )
                    )
        return [box]

    @staticmethod
    def _find_deep_valley_splits(
        projection: np.ndarray, start: int, end: int, min_width: int
    ) -> list[int]:
        if end <= start + min_width:
            return []
        valleys: list[int] = []
        run_start: int | None = None
        for idx in range(start, end):
            if projection[idx] <= 0.015:
                if run_start is None:
                    run_start = idx
            else:
                if run_start is not None and (idx - run_start) >= min_width:
                    valleys.append((run_start + idx) // 2)
                run_start = None
        if run_start is not None and (end - run_start) >= min_width:
            valleys.append((run_start + end) // 2)
        return valleys

    @staticmethod
    def _refine_and_sort_boxes(
        fg_mask: np.ndarray,
        boxes: list[tuple[int, int, int, int]],
        page_w: int,
        page_h: int,
        min_area: float,
        min_side: int,
    ) -> list[tuple[int, int, int, int]]:
        refined: list[tuple[int, int, int, int]] = []
        pad = max(6, int(min(page_w, page_h) * 0.005))

        for x, y, w, h in boxes:
            sub = fg_mask[y : y + h, x : x + w]
            ys, xs = np.where(sub > 0)
            if len(xs) == 0 or len(ys) == 0:
                continue

            rx1 = max(0, x + int(xs.min()) - pad)
            ry1 = max(0, y + int(ys.min()) - pad)
            rx2 = min(page_w, x + int(xs.max()) + 1 + pad)
            ry2 = min(page_h, y + int(ys.max()) + 1 + pad)
            rw, rh = rx2 - rx1, ry2 - ry1

            if rw < min_side or rh < min_side or (rw * rh) < min_area:
                continue

            # Filter out header/footer text banners
            aspect = rw / max(rh, 1)
            in_header_or_footer = ry1 < 0.075 * page_h or ry2 > 0.935 * page_h
            if in_header_or_footer and rh < 0.048 * page_h and aspect > 4.2:
                continue

            # Ensure ink density is non-trivial
            ink_ratio = float(np.mean(fg_mask[ry1:ry2, rx1:rx2] > 0))
            if ink_ratio < 0.012:
                continue

            refined.append((rx1, ry1, rw, rh))

        if not refined:
            return []

        # Row-banded reading-order sort (top-to-bottom, left-to-right)
        heights = [b[3] for b in refined]
        row_tol = max(20.0, float(np.median(heights)) * 0.45)

        sorted_by_y = sorted(refined, key=lambda b: b[1] + b[3] * 0.5)
        rows: list[list[tuple[int, int, int, int]]] = []
        for box in sorted_by_y:
            cy = box[1] + box[3] * 0.5
            if not rows:
                rows.append([box])
                continue
            prev_row_cy = float(np.mean([b[1] + b[3] * 0.5 for b in rows[-1]]))
            if abs(cy - prev_row_cy) <= row_tol:
                rows[-1].append(box)
            else:
                rows.append([box])

        ordered: list[tuple[int, int, int, int]] = []
        for row in rows:
            row.sort(key=lambda b: b[0])
            ordered.extend(row)
        return ordered

    @classmethod
    def detect_design_regions(
        cls,
        image_bgr: np.ndarray,
        cfg: SegmentationSettingsSchema | None = None,
    ) -> list[BoundingBoxSchema]:
        config = cfg or SegmentationSettingsSchema()
        page_h, page_w = image_bgr.shape[:2]
        page_area = float(page_w * page_h)

        fg = cls.build_foreground_mask(image_bgr, config)

        # Morphological closing + light dilation to connect intricate lattice/floral subparts
        kx = max(5, int(round(page_w * config.morph_kernel_ratio)))
        ky = max(5, int(round(page_h * config.morph_kernel_ratio * 0.85)))
        if kx % 2 == 0:
            kx += 1
        if ky % 2 == 0:
            ky += 1

        close_kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (kx, ky))
        grouped = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, close_kernel)
        dilate_kernel = cv2.getStructuringElement(
            cv2.MORPH_ELLIPSE, (max(3, kx // 3 | 1), max(3, ky // 3 | 1))
        )
        grouped = cv2.dilate(grouped, dilate_kernel, iterations=1)

        num_labels, _labels, stats, _centroids = cv2.connectedComponentsWithStats(
            grouped, connectivity=8
        )

        min_area = page_area * config.min_area_ratio
        max_area = page_area * config.max_area_ratio
        min_side = max(32, int(min(page_w, page_h) * 0.03))

        raw_boxes: list[tuple[int, int, int, int]] = []
        for i in range(1, num_labels):
            x = int(stats[i, cv2.CC_STAT_LEFT])
            y = int(stats[i, cv2.CC_STAT_TOP])
            w = int(stats[i, cv2.CC_STAT_WIDTH])
            h = int(stats[i, cv2.CC_STAT_HEIGHT])
            box_area = w * h
            # Keep medium fragments so detached floral/peacock accents can merge
            if w < 14 or h < 14 or box_area < min_area * 0.15:
                continue
            raw_boxes.append((x, y, w, h))

        merge_gap_px = max(4, int(min(page_w, page_h) * config.merge_gap_ratio))
        merged = cls._merge_boxes(raw_boxes, gap_px=merge_gap_px, max_box_area=max_area)

        if config.split_oversized_blobs:
            split_boxes: list[tuple[int, int, int, int]] = []
            valley_min = max(6, int(min(page_w, page_h) * 0.008))
            for box in merged:
                split_boxes.extend(
                    cls._split_box_by_projection(
                        fg, box, max_area=max_area, min_side=min_side, min_valley_width=valley_min
                    )
                )
            merged = split_boxes

        final_boxes = cls._refine_and_sort_boxes(
            fg, merged, page_w, page_h, min_area=min_area, min_side=min_side
        )

        return [
            BoundingBoxSchema(
                x=x,
                y=y,
                w=w,
                h=h,
                page_width=page_w,
                page_height=page_h,
            )
            for (x, y, w, h) in final_boxes
        ]

    @classmethod
    def extract_crops(
        cls,
        image_bgr: np.ndarray,
        boxes: list[BoundingBoxSchema],
    ) -> list[ExtractedDesignCrop]:
        page_h, page_w = image_bgr.shape[:2]
        crops: list[ExtractedDesignCrop] = []

        for idx, box in enumerate(boxes, start=1):
            x1 = max(0, min(box.x, page_w - 1))
            y1 = max(0, min(box.y, page_h - 1))
            x2 = max(x1 + 1, min(box.x + box.w, page_w))
            y2 = max(y1 + 1, min(box.y + box.h, page_h))

            crop_bgr = image_bgr[y1:y2, x1:x2].copy()
            crops.append(
                ExtractedDesignCrop(
                    design_number=idx,
                    bounding_box=BoundingBoxSchema(
                        x=x1,
                        y=y1,
                        w=x2 - x1,
                        h=y2 - y1,
                        page_width=page_w,
                        page_height=page_h,
                    ),
                    crop_bgr=crop_bgr,
                )
            )
        return crops

    @staticmethod
    def save_crop_and_thumbnail(
        crop_bgr: np.ndarray,
        crop_path: Path,
        thumb_path: Path,
        thumbnail_quality: int = 95,
        thumb_max_dim: int = 360,
    ) -> None:
        crop_path.parent.mkdir(parents=True, exist_ok=True)
        thumb_path.parent.mkdir(parents=True, exist_ok=True)

        ok, buf = cv2.imencode(".png", crop_bgr)
        if not ok:
            raise RuntimeError(f"Failed to encode design crop PNG: {crop_path}")
        crop_path.write_bytes(buf.tobytes())

        h, w = crop_bgr.shape[:2]
        img_rgb = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2RGB)
        pil_img = Image.fromarray(img_rgb)
        if max(w, h) > thumb_max_dim:
            scale = thumb_max_dim / float(max(w, h))
            pil_img = pil_img.resize(
                (max(1, int(w * scale)), max(1, int(h * scale))),
                Image.Resampling.LANCZOS,
            )
        pil_img.save(thumb_path, format="WEBP", quality=thumbnail_quality, method=4)
