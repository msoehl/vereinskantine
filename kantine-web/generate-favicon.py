"""Run once to regenerate kantine-web/public/favicon.ico from the brand colours."""
from PIL import Image, ImageDraw
import os

def make_frame(size):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    s = size / 64.0
    r = max(2, int(14 * s))
    draw.rounded_rectangle([0, 0, size - 1, size - 1], radius=r, fill=(59, 130, 246, 255))
    cx, cy = size / 2, size / 2
    pr = int(22 * s)
    lw = max(1, int(2 * s))
    draw.ellipse([cx - pr, cy - pr, cx + pr, cy + pr], outline=(255, 255, 255, 220), width=lw)
    fw = max(1, int(1.8 * s))
    fx = int(27 * s)
    draw.line([(fx, int(19 * s)), (fx, int(45 * s))], fill=(255, 255, 255, 230), width=fw)
    if size >= 24:
        tw = max(1, int(1.3 * s))
        draw.line([(int(24.5 * s), int(19 * s)), (int(24.5 * s), int(24 * s))], fill=(255, 255, 255, 200), width=tw)
        draw.line([(int(29.5 * s), int(19 * s)), (int(29.5 * s), int(24 * s))], fill=(255, 255, 255, 200), width=tw)
    kx = int(37 * s)
    draw.line([(kx, int(19 * s)), (kx, int(45 * s))], fill=(255, 255, 255, 230), width=fw)
    if size >= 24:
        draw.polygon([
            (kx,          int(19 * s)),
            (int(42 * s), int(22 * s)),
            (int(42 * s), int(28 * s)),
            (kx,          int(30 * s)),
        ], fill=(255, 255, 255, 220))
    return img

if __name__ == "__main__":
    frames = [make_frame(sz) for sz in (48, 32, 16)]
    out = os.path.join(os.path.dirname(__file__), "public", "favicon.ico")
    frames[0].save(out, format="ICO", sizes=[(48, 48), (32, 32), (16, 16)], append_images=frames[1:])
    print(f"favicon.ico generated ({os.path.getsize(out)} bytes): {out}")
