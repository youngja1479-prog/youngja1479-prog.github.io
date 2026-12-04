#!/usr/bin/env python3
"""강윤구 수학 2028 앱 아이콘 생성기 (PWA).

`python3 study/kangyungu/icons/make_icons.py` 로 study/kangyungu/icons/ 안의
icon-192.png / icon-512.png / icon-maskable-512.png / apple-touch-icon.png 를 다시 만듭니다.
Pillow 만 있으면 됩니다. (4배 크게 그린 뒤 줄여서 가장자리를 매끄럽게 만듭니다.)

무늬: 먹색 바탕 위에 종이색 좌표축 하나와, 원점에서 오른쪽 위로 뻗는 곡선 하나 —
'수학 2028 커리큘럼'을 한 표식으로 옮겼습니다. 학습 허브의 다른 도구 아이콘과
같은 먹·종이 두 색만 씁니다.
"""

from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent

INK_TOP = (36, 36, 41)      # #242429
INK_BOTTOM = (15, 15, 17)   # #0f0f11
INK_FLAT = (24, 24, 27)     # #18181b (사이트 --text)
PAPER = (250, 250, 250)     # #fafafa (사이트 --bg)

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


def thick_line(draw, pts, width, fill):
    """둥근 끝·둥근 이음매로 선을 긋는다 (PIL line 은 끝이 각지다)."""
    draw.line(pts, fill=fill, width=int(round(width)), joint="curve")
    r = width / 2.0
    for x, y in (pts[0], pts[-1]):
        draw.ellipse((x - r, y - r, x + r, y + r), fill=fill)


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

    def X(v): return (0.5 + (v - 0.5) * glyph_scale) * S
    def Y(v): return (0.5 + (v - 0.5) * glyph_scale) * S
    def U(v): return v * glyph_scale * S

    stroke = U(0.026)
    paper = PAPER + (252,)

    # 2) 좌표축 — 왼쪽 아래에서 만나는 두 선
    thick_line(draw, [(X(0.255), Y(0.745)), (X(0.785), Y(0.745))], stroke, paper)
    thick_line(draw, [(X(0.255), Y(0.745)), (X(0.255), Y(0.245))], stroke, paper)

    # 3) 원점에서 오른쪽 위로 뻗는 곡선 — y = x² 꼴
    pts = []
    steps = 60
    for i in range(steps + 1):
        t = i / steps
        x = 0.300 + 0.450 * t
        y = 0.715 - 0.375 * (t ** 2)
        pts.append((X(x), Y(y)))
    thick_line(draw, pts, stroke * 1.05, paper)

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

    save(draw_mark(512, opaque_bg=True, glyph_scale=0.70), "icon-maskable-512.png")
    save(draw_mark(180, opaque_bg=True, glyph_scale=0.78), "apple-touch-icon.png")


if __name__ == "__main__":
    main()
