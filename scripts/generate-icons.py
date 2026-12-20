"""Generate crisp multi-resolution DesignVault PNG and Windows ICO icons."""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw


def render_icon(size: int = 512) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Rounded square cobalt tile (#1D4ED8)
    pad = int(size * 0.06)
    radius = int(size * 0.22)
    draw.rounded_rectangle(
        [pad, pad, size - pad, size - pad],
        radius=radius,
        fill=(29, 78, 216, 255),
    )

    # Crisp 2x2 architectural motif grid + circular lens/focus in bottom-right
    stroke = max(2, int(size * 0.055))
    inner_margin = int(size * 0.23)
    gap = int(size * 0.07)
    cell = (size - 2 * inner_margin - gap) // 2
    r_cell = max(2, int(size * 0.04))

    white = (255, 255, 255, 255)
    soft_white = (219, 234, 254, 255)

    # Top-left square
    draw.rounded_rectangle(
        [inner_margin, inner_margin, inner_margin + cell, inner_margin + cell],
        radius=r_cell,
        outline=white,
        width=stroke,
    )
    # Top-right square
    x2 = inner_margin + cell + gap
    draw.rounded_rectangle(
        [x2, inner_margin, x2 + cell, inner_margin + cell],
        radius=r_cell,
        outline=white,
        width=stroke,
    )
    # Bottom-left square
    y2 = inner_margin + cell + gap
    draw.rounded_rectangle(
        [inner_margin, y2, inner_margin + cell, y2 + cell],
        radius=r_cell,
        outline=white,
        width=stroke,
    )
    # Bottom-right visual search lens
    cx = x2 + cell // 2
    cy = y2 + cell // 2
    rad = int(cell * 0.45)
    draw.ellipse(
        [cx - rad, cy - rad, cx + rad, cy + rad],
        outline=soft_white,
        width=stroke,
    )
    handle_len = int(cell * 0.18)
    hx1 = cx + int(rad * 0.72)
    hy1 = cy + int(rad * 0.72)
    draw.line([hx1, hy1, hx1 + handle_len, hy1 + handle_len], fill=soft_white, width=stroke)

    return img


def main() -> None:
    out_dir = Path(__file__).resolve().parent.parent / "resources"
    out_dir.mkdir(parents=True, exist_ok=True)

    master = render_icon(512)
    png_path = out_dir / "icon.png"
    ico_path = out_dir / "icon.ico"

    master.save(png_path, format="PNG")
    master.save(
        ico_path,
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )
    print(f"Generated {png_path} and {ico_path}")


if __name__ == "__main__":
    main()
