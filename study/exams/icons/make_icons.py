#!/usr/bin/env python3
"""모의고사 성적 앱 아이콘 생성기 (PWA).

`python3 study/exams/icons/make_icons.py` 로 study/exams/icons/ 안의
icon-192.png / icon-512.png / icon-maskable-512.png / apple-touch-icon.png 를 다시 만듭니다.
Pillow 만 있으면 됩니다. (4배 크게 그린 뒤 줄여서 가장자리를 매끄럽게 만듭니다.)

무늬: 먹색 바탕 위에 종이색 막대 세 개가 오른쪽으로 올라서고, 그 아래 가는 기준선 —
'시험마다 남기는 점수'를 한 표식으로 옮겼습니다.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent

INK_TOP = (36, 36, 41)      # #242429
INK_BOTTOM = (15, 15, 17)   # #0f0f11
INK_FLAT = (24, 24, 27)     # #18181b (사이트 --text)
PAPER = (250, 250, 250)     # #fafafa (사이트 --bg)
PAPER_DIM = (168, 168, 175) # #a8a8af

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

    # 2) 막대 세 개 — 오른쪽으로 갈수록 높아진다 (시험마다 쌓이는 점수)
    base_y = 0.700
    bar_w = 0.116
    bars = (
        (0.276, 0.512),   # x, top
        (0.442, 0.418),
        (0.608, 0.318),
    )
    r = U(bar_w) * 0.28
    for x, top in bars:
        draw.rounded_rectangle(
            (X(x), Y(top), X(x) + U(bar_w), Y(base_y)),
            radius=r, fill=PAPER + (250,),
        )

    # 3) 기준선 — 막대 아래 가는 먹선과 종이색 눈금선
    line_y = base_y + 0.052
    draw.rounded_rectangle(
        (X(0.276), Y(line_y), X(0.724), Y(line_y) + U(0.014)),
        radius=U(0.007), fill=PAPER_DIM + (200,),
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

    sheet = Image.new("RGB", (620, 280), (250, 250, 250))
    x = 30
    for name, size in (("icon-192.png", 192), ("icon-512.png", 192)):
        im = Image.open(HERE / name).convert("RGBA").resize((size, size), Image.LANCZOS)
        sheet.paste(im, (x, 40), im)
        x += size + 30
    mk = Image.open(HERE / "icon-maskable-512.png").convert("RGBA").resize((192, 192), Image.LANCZOS)
    sheet.paste(mk, (x, 40), mk)
    sheet.save(HERE / "preview-icons.png")
    print("preview-icons.png saved")


if __name__ == "__main__":
    main()
