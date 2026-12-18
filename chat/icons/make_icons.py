#!/usr/bin/env python3
"""GKC 채팅방(chat/) PWA 아이콘 생성기.

`python3 chat/icons/make_icons.py` 로 chat/icons/ 안의
icon-192.png / icon-512.png / icon-maskable-512.png / apple-touch-icon.png 를 다시 만듭니다.
Pillow 만 있으면 됩니다. (4배 크게 그린 뒤 줄여 가장자리를 매끄럽게 만듭니다.)

무늬: 짙은 먹색(#0b0b0c) 바탕 위에 말풍선 두 개 — 앞쪽 흰 말풍선에는 입력 중 점 세 개(•••),
뒤쪽 밝은 회색 말풍선은 살짝 겹쳐 놓았습니다. '채팅방'을 한 표식으로 옮겼습니다.
"""

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent

BG_TOP = (23, 23, 26)      # #17171a (사이트 --bg-3)
BG_BOTTOM = (11, 11, 12)   # #0b0b0c (사이트 --bg, theme_color)
BG_FLAT = (11, 11, 12)     # maskable/apple 바탕
WHITE = (255, 255, 255)    # 앞쪽 말풍선 (사이트 --me)
GRAY = (168, 168, 176)     # #a8a8b0 뒤쪽 말풍선 (사이트 --fg-2)
INK = (11, 11, 12)         # 말풍선 속 점·겹침 여백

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


def bubble_shape(S: float, body, radius, tail, tip_r, glyph_scale: float):
    """말풍선(둥근 사각형 몸통 + 꼬리) 실루엣을 L 마스크로 그린다. 좌표는 0~1 정규화."""
    mask = Image.new("L", (int(S), int(S)), 0)
    d = ImageDraw.Draw(mask)

    def X(v): return (0.5 + (v - 0.5) * glyph_scale) * S
    def Y(v): return (0.5 + (v - 0.5) * glyph_scale) * S
    def U(v): return v * glyph_scale * S

    x0, y0, x1, y1 = body
    d.rounded_rectangle((X(x0), Y(y0), X(x1), Y(y1)), radius=U(radius), fill=255)

    a, b, c = tail  # a·c = 몸통에 붙는 두 점, b = 꼬리 끝
    d.polygon([(X(a[0]), Y(a[1])), (X(b[0]), Y(b[1])), (X(c[0]), Y(c[1]))], fill=255)
    # 꼬리 끝을 둥글게
    r = U(tip_r)
    d.ellipse((X(b[0]) - r, Y(b[1]) - r, X(b[0]) + r, Y(b[1]) + r), fill=255)
    return mask


# 앞쪽 흰 말풍선 (왼쪽 위, 꼬리 왼쪽 아래)
FRONT_BODY = (0.185, 0.170, 0.665, 0.530)
FRONT_RADIUS = 0.105
FRONT_TAIL = ((0.250, 0.498), (0.240, 0.646), (0.404, 0.512))
FRONT_TIP_R = 0.017
DOTS_Y = 0.350
DOTS_X = (0.315, 0.425, 0.535)
DOT_R = 0.036

# 뒤쪽 회색 말풍선 (오른쪽 아래, 꼬리 오른쪽 아래)
BACK_BODY = (0.400, 0.400, 0.815, 0.720)
BACK_RADIUS = 0.095
BACK_TAIL = ((0.770, 0.678), (0.776, 0.832), (0.582, 0.704))
BACK_TIP_R = 0.017

GAP = 0.022  # 흰 말풍선 둘레의 먹색 여백 (회색 말풍선과 겹치는 곳에만)


def draw_mark(size: int, opaque_bg: bool, glyph_scale: float) -> Image.Image:
    """size×size 아이콘을 그린다. glyph_scale 은 무늬가 차지하는 비율(1.0 = 기본)."""
    S = size * SS
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    # 1) 배경
    if opaque_bg:
        base.paste(Image.new("RGB", (S, S), BG_FLAT).convert("RGBA"), (0, 0))
    else:
        bg = linear_gradient(S, BG_TOP, BG_BOTTOM).convert("RGBA")
        base.paste(bg, (0, 0), rounded_mask(S, round(S * 0.2237)))

    # 2) 뒤쪽 회색 말풍선
    back_mask = bubble_shape(S, BACK_BODY, BACK_RADIUS, BACK_TAIL, BACK_TIP_R, glyph_scale)
    back_layer = Image.new("RGBA", (S, S), GRAY + (255,))
    back_layer.putalpha(back_mask.filter(ImageFilter.GaussianBlur(S * 0.0012)))
    base.alpha_composite(back_layer)

    # 3) 앞쪽 흰 말풍선 실루엣
    front_mask = bubble_shape(S, FRONT_BODY, FRONT_RADIUS, FRONT_TAIL, FRONT_TIP_R, glyph_scale)

    # 3a) 겹치는 회색 말풍선 위에 먹색 여백 — 흰 말풍선을 살짝 부풀린 마스크
    sigma = (GAP * glyph_scale * S) / 1.28
    dilated = front_mask.filter(ImageFilter.GaussianBlur(sigma)).point(lambda v: 255 if v > 26 else 0)
    gap_alpha = ImageChops.multiply(dilated, back_mask).filter(ImageFilter.GaussianBlur(S * 0.0015))
    gap_layer = Image.new("RGBA", (S, S), INK + (255,))
    gap_layer.putalpha(gap_alpha)
    base.alpha_composite(gap_layer)

    # 3b) 흰 말풍선 + 입력 중 점 세 개
    front_layer = Image.new("RGBA", (S, S), WHITE + (255,))
    fd = ImageDraw.Draw(front_layer)
    for cx in DOTS_X:
        x = (0.5 + (cx - 0.5) * glyph_scale) * S
        y = (0.5 + (DOTS_Y - 0.5) * glyph_scale) * S
        r = DOT_R * glyph_scale * S
        fd.ellipse((x - r, y - r, x + r, y + r), fill=INK + (255,))
    front_layer.putalpha(front_mask.filter(ImageFilter.GaussianBlur(S * 0.0012)))
    base.alpha_composite(front_layer)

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
    save(draw_mark(512, opaque_bg=True, glyph_scale=0.78), "icon-maskable-512.png")
    save(draw_mark(180, opaque_bg=True, glyph_scale=0.82), "apple-touch-icon.png")


if __name__ == "__main__":
    main()
