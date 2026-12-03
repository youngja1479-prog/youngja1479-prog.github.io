#!/usr/bin/env python3
"""독후감 앱 아이콘 생성기 (PWA).

`python3 study/books/icons/make_icons.py` 로 study/books/icons/ 안의
icon-192.png / icon-512.png / icon-maskable-512.png / apple-touch-icon.png 를 다시 만듭니다.
Pillow 만 있으면 됩니다. (4배 크게 그린 뒤 줄여서 가장자리를 매끄럽게 만듭니다.)

무늬: 먹색 바탕 위에 종이색 펼친 책 한 권. 가운데 책등을 사이에 두고 두 쪽이
바깥으로 살짝 벌어지고, 각 쪽에 흐린 활자 두 줄 — '읽은 책을 남기는 노트'를
한 표식으로 옮겼습니다.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent

INK_TOP = (36, 36, 41)      # #242429
INK_BOTTOM = (15, 15, 17)   # #0f0f11
INK_FLAT = (24, 24, 27)     # #18181b (사이트 --text)
PAPER = (250, 250, 250)     # #fafafa (사이트 --bg)
PAPER_DIM = (150, 150, 157) # #96969d

SS = 4  # supersampling


def linear_gradient(size: int, top, bottom) -> Image.Image:
    img = Image.new("RGB", (1, size))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        px[0, y] = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
    return img.resize((size, size), Image.BILINEAR)


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def draw_mark(size: int, opaque_bg: bool, glyph_scale: float) -> Image.Image:
    """size×size 아이콘을 그린다. glyph_scale 은 무늬가 차지하는 비율(1.0 = 기본)."""
    S = size * SS
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # 1) 배경
    if opaque_bg:
        bg = Image.new("RGB", (S, S), INK_FLAT).convert("RGBA")
        base.paste(bg, (0, 0))
    else:
        bg = linear_gradient(S, INK_TOP, INK_BOTTOM).convert("RGBA")
        base.paste(bg, (0, 0), rounded_mask(S, round(S * 0.2237)))

    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)

    cx = cy = 0.5

    def X(v): return (cx + (v - cx) * glyph_scale) * S
    def Y(v): return (cy + (v - cy) * glyph_scale) * S
    def U(v): return v * glyph_scale * S

    # 2) 펼친 책 — 가운데 책등을 두고 바깥으로 살짝 벌어진 두 쪽
    gap = 0.024
    left_page = [
        (0.5 - gap, 0.360), (0.5 - gap, 0.664),
        (0.214, 0.700), (0.214, 0.318),
    ]
    right_page = [
        (0.5 + gap, 0.360), (0.5 + gap, 0.664),
        (0.786, 0.700), (0.786, 0.318),
    ]
    for page in (left_page, right_page):
        draw.polygon([(X(x), Y(y)) for x, y in page], fill=PAPER + (250,))

    # 3) 책등 — 두 쪽 사이의 가는 먹선
    spine_w = U(0.016)
    draw.rounded_rectangle(
        (X(0.5) - spine_w / 2, Y(0.352), X(0.5) + spine_w / 2, Y(0.672)),
        radius=spine_w / 2, fill=INK_FLAT + (255,),
    )

    # 4) 활자 — 각 쪽에 흐린 두 줄
    line_h = U(0.019)
    rows = ((0.472, 0.300, 0.436), (0.552, 0.300, 0.396))
    for y, x0, x1 in rows:
        draw.rounded_rectangle(
            (X(x0), Y(y), X(x1), Y(y) + line_h),
            radius=line_h / 2, fill=PAPER_DIM + (185,),
        )
        draw.rounded_rectangle(
            (X(1 - x1), Y(y), X(1 - x0), Y(y) + line_h),
            radius=line_h / 2, fill=PAPER_DIM + (185,),
        )

    layer = layer.filter(ImageFilter.GaussianBlur(S * 0.0012))
    base.alpha_composite(layer)
    return base.resize((size, size), Image.LANCZOS)


def save(img: Image.Image, name: str):
    path = HERE / name
    img.save(path, "PNG", optimize=True)
    print(f"{path.name}: {img.size[0]}×{img.size[1]}, {path.stat().st_size} bytes")


def main():
    HERE.mkdir(parents=True, exist_ok=True)

    any_icon = draw_mark(512, opaque_bg=False, glyph_scale=1.0)
    save(any_icon.resize((192, 192), Image.LANCZOS), "icon-192.png")
    save(any_icon, "icon-512.png")

    save(draw_mark(512, opaque_bg=True, glyph_scale=0.72), "icon-maskable-512.png")
    save(draw_mark(180, opaque_bg=True, glyph_scale=0.80), "apple-touch-icon.png")

    sheet = Image.new("RGB", (820, 560), (250, 250, 250))
    x = 40
    for name, size in (("icon-192.png", 192), ("icon-512.png", 200)):
        im = Image.open(HERE / name).convert("RGBA").resize((size, size), Image.LANCZOS)
        sheet.paste(im, (x, 60), im)
        x += size + 40
    mk = Image.open(HERE / "icon-maskable-512.png").convert("RGBA").resize((200, 200), Image.LANCZOS)
    sheet.paste(mk, (x, 60), mk)
    at = Image.open(HERE / "apple-touch-icon.png").convert("RGBA")
    sheet.paste(at, (40, 330), at)
    sheet.save(HERE / "preview-icons.png")
    print("preview-icons.png saved")


if __name__ == "__main__":
    main()
