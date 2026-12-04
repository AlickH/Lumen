#!/usr/bin/env python3
"""Generate the Lumen application icons."""
from PIL import Image, ImageDraw

SIZE = 1024


def render(size: int) -> Image.Image:
    scale = size / SIZE
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    radius = int(230 * scale)
    for y in range(size):
        t = y / max(1, size - 1)
        r = int(125 + (15 - 125) * t)
        g = int(224 + (159 - 224) * t)
        b = int(200 + (131 - 200) * t)
        draw.line([(0, y), (size, y)], fill=(r, g, b, 255))

    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    img.putalpha(mask)

    line = max(2, int(46 * scale))
    x0, y0 = int(285 * scale), int(300 * scale)
    x1, y1 = int(445 * scale), int(730 * scale)
    x2, y2 = int(760 * scale), int(730 * scale)
    draw.line([(x0, y0), (x0, y1), (x2, y1)], fill=(247, 255, 252, 255), width=line, joint="curve")

    points = [
        (int(390 * scale), int(600 * scale)),
        (int(520 * scale), int(450 * scale)),
        (int(615 * scale), int(548 * scale)),
        (int(770 * scale), int(355 * scale)),
    ]
    draw.line(points, fill=(247, 255, 252, 255), width=int(line * 0.82), joint="curve")

    dot = int(52 * scale)
    cx, cy = int(770 * scale), int(355 * scale)
    draw.ellipse([cx - dot, cy - dot, cx + dot, cy + dot], fill=(255, 255, 255, 245))
    return img


def main() -> None:
    for size, target in [
        (256, "packaging/app/ui/images/icon_256.png"),
        (64, "packaging/app/ui/images/icon_64.png"),
        (256, "packaging/ICON_256.PNG"),
        (256, "frontend/public/icon-256.png"),
        (64, "frontend/public/favicon.png"),
    ]:
        render(size).save(target)
        print(f"wrote {target}")
    render(256).save("packaging/ICON.PNG")


if __name__ == "__main__":
    main()
