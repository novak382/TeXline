from io import BytesIO
from math import ceil, floor
from pathlib import Path
import struct
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SIZES = (16, 24, 32, 48, 64, 128, 256)
ICO = ROOT / "native" / "src" / "texline.ico"
SCRATCH = (
    Path.home()
    / ".gemini/antigravity/brain/72e1ccb7-f5d0-4c00-b11a-abccc05ec09e/scratch"
)
PAPER = ((255, 255, 255), (247, 249, 252), (232, 238, 246))
RIM_COLOR = "#d2dae6"
INK_T = "#0d0f12"
ACCENT_BAR = "#2563eb"


def left_edge(y: float) -> float:
    y = min(y, 256 - y)
    if y < 8:
        return 128.0
    if y >= 68:
        return 8.0
    lo, hi = 0.0, 1.0
    for _ in range(24):
        t = (lo + hi) / 2
        u = 1 - t
        if 8 + 36 * u * t**2 + 60 * t**3 < y:
            lo = t
        else:
            hi = t
    return 8 + 60 * u**3 + 36 * u**2 * t


def render(size: int) -> Image.Image:
    side = size * 4
    scale = side / 256
    image = Image.new("RGBA", (side, side))
    draw = ImageDraw.Draw(image)

    for row in range(side):
        y = (row + 0.5) / scale
        outer = left_edge(y)
        inner = 1.6 + 0.9875 * left_edge((y - 1.6) / 0.9875)
        g = max(0.0, min(1.0, (y - 9.5) / 237.0))
        i, t = (0, g / 0.52) if g < 0.52 else (1, (g - 0.52) / 0.48)
        face = tuple(round(a + (b - a) * t) for a, b in zip(PAPER[i], PAPER[i + 1]))
        for edge, color in ((outer, RIM_COLOR), (inner, face)):
            x = ceil(edge * scale - 0.5)
            if x < side // 2:
                draw.line((x, row, side - 1 - x, row), fill=color)

    def rect(left: int, top: int, right: int, bottom: int, color: str) -> None:
        x0, y0, x1, y1 = (
            4 * floor(v * size / 256 + 0.5) for v in (left, top, right, bottom)
        )
        draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=color)

    rect(48, 64, 176, 88, INK_T)
    rect(96, 88, 128, 176, INK_T)
    rect(144, 176, 208, 192, ACCENT_BAR)
    return image.resize((size, size), Image.Resampling.BOX)


def encode_dib_32(im: Image.Image) -> bytes:
    rgba = im.convert("RGBA")
    w, h = rgba.size
    px = rgba.tobytes()
    xor_rows = bytearray()
    for y in range(h - 1, -1, -1):
        row_start = y * w * 4
        for x in range(w):
            o = row_start + x * 4
            xor_rows.extend((px[o + 2], px[o + 1], px[o], px[o + 3]))
    and_stride = ((w + 31) // 32) * 4
    and_mask = bytearray(and_stride * h)
    for y in range(h):
        inv_y = h - 1 - y
        for x in range(w):
            a = px[(inv_y * w + x) * 4 + 3]
            if a == 0:
                and_mask[y * and_stride + (x // 8)] |= 0x80 >> (x % 8)
    hdr = struct.pack("<IIIHHIIIIII", 40, w, h * 2, 1, 32, 0, len(xor_rows) + len(and_mask), 0, 0, 0, 0)
    return hdr + bytes(xor_rows) + bytes(and_mask)


def save_windows_ico(layers: dict[int, Image.Image], dst: Path) -> None:
    blobs: list[tuple[int, bytes]] = []
    for n in SIZES:
        if n >= 256:
            buf = BytesIO()
            layers[n].save(buf, format="PNG")
            blobs.append((n, buf.getvalue()))
        else:
            blobs.append((n, encode_dib_32(layers[n])))
    out = bytearray(struct.pack("<HHH", 0, 1, len(blobs)))
    offset = 6 + 16 * len(blobs)
    for n, data in blobs:
        dim = 0 if n >= 256 else n
        out.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset))
        offset += len(data)
    for _, data in blobs:
        out.extend(data)
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(bytes(out))


def main() -> None:
    layers = {size: render(size) for size in SIZES}
    save_windows_ico(layers, ICO)
    with Image.open(ICO) as icon:
        assert icon.ico.sizes() == {(n, n) for n in SIZES}

    SCRATCH.mkdir(parents=True, exist_ok=True)
    layers[256].save(SCRATCH / "icon_256.png")
    sheet = Image.new("RGBA", (336, 368), "#f3f5f9")
    draw = ImageDraw.Draw(sheet)
    for n, cx, cy in [(256, 168, 132), (16, 51, 316), (24, 129, 316), (32, 207, 316), (48, 285, 316)]:
        sheet.alpha_composite(layers[n], (cx - n // 2, cy - n // 2))
        label = str(n)
        x = round(cx - draw.textlength(label) / 2)
        draw.text((x, 263 if n == 256 else 347), label, fill="#5b616e")
    sheet.save(SCRATCH / "icon_preview.png")
    print(f"Generated {ICO} ({ICO.stat().st_size:,} bytes) and preview sheet.")


if __name__ == "__main__":
    main()
