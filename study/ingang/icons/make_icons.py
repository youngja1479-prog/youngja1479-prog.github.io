#!/usr/bin/env python3
"""인강 런처 앱 아이콘 생성기 (PWA).

`python3 study/ingang/icons/make_icons.py` 로 study/ingang/icons/ 안의
icon-192.png / icon-512.png / icon-maskable-512.png / apple-touch-icon.png 를 다시 만듭니다.
Pillow 만 있으면 됩니다. (4배 크게 그린 뒤 줄여서 가장자리를 매끄럽게 만듭니다.)

무늬: 먹색 바탕 위에 종이색 바로가기 타일 2×2 — 오른쪽 위 타일은 바깥으로 향하는
화살표(↗)로 비워 두어 '네 곳으로 바로 나가는 런처'를 한 표식으로 옮겼습니다.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent

INK_TOP = (39, 39, 45)      # #27272d
INK_BOTTOM = (13, 13, 15)   # #0d0d0f (사이트 --bg)
INK_FLAT = (22, 22, 25)     # #161619 (사이트 --paper)
PAPER = (237, 237, 240)     # #ededf0 (사이트 --text)
PAPER_DIM = (150, 150, 160)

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

    # 2) 바로가기 타일 2×2 (왼쪽 위·아래 둘 + 오른쪽 아래는 채움, 오른쪽 위는 화살표)
    gap = 0.052
    tile = 0.172
    x0, y0 = 0.265, 0.265
    xs = (x0, x0 + tile + gap)
    ys = (y0, y0 + tile + gap)
    r = U(tile) * 0.26

    for col in (0, 1):
        for row in (0, 1):
            if col == 1 and row == 0:
                continue  # 오른쪽 위는 화살표 자리
            draw.rounded_rectangle(
                (X(xs[col]), Y(ys[row]), X(xs[col]) + U(tile), Y(ys[row]) + U(tile)),
                radius=r, fill=PAPER + (250,),
            )

    # 3) 오른쪽 위 — ↗ 화살표 (대각선 + 머리)
    ax0, ay0 = xs[1] + 0.030, ys[0] + tile - 0.030   # 왼쪽 아래 시작점
    ax1, ay1 = xs[1] + tile - 0.018, ys[0] + 0.018   # 오른쪽 위 끝점
    stroke = U(0.040)
    draw.line((X(ax0), Y(ay0), X(ax1), Y(ay1)), fill=PAPER + (250,), width=round(stroke))
    # 둥근 끝
    for px, py in ((ax0, ay0), (ax1, ay1)):
        rr = stroke / 2
        draw.ellipse((X(px) - rr, Y(py) - rr, X(px) + rr, Y(py) + rr), fill=PAPER + (250,))
    # 머리 (위쪽 가로줄 + 오른쪽 세로줄)
    head = 0.108
    draw.line((X(ax1 - head), Y(ay1), X(ax1) + stroke * 0.35, Y(ay1)), fill=PAPER + (250,), width=round(stroke))
    draw.line((X(ax1), Y(ay1), X(ax1), Y(ay1 + head)), fill=PAPER + (250,), width=round(stroke))
    for px, py in ((ax1 - head, ay1), (ax1, ay1 + head)):
        rr = stroke / 2
        draw.ellipse((X(px) - rr, Y(py) - rr, X(px) + rr, Y(py) + rr), fill=PAPER + (250,))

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
