#!/usr/bin/env python3
"""미니게임 모음집(games/) PWA 아이콘 생성기.

`python3 games/icons/make_icons.py` 로 games/icons/ 안의
icon-192.png / icon-512.png / icon-maskable-512.png / apple-touch-icon.png 를 다시 만듭니다.
Pillow 만 있으면 됩니다. (4배 크게 그린 뒤 줄여 가장자리를 매끄럽게 만듭니다.)

무늬: 짙은 남색 바탕 위에 광택이 도는 색 블록 네 개(2×2) —
'블록을 맞추는 퍼즐 모음'을 한 표식으로 옮겼습니다.
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent

BG_TOP = (44, 61, 122)     # #2c3d7a
BG_BOTTOM = (20, 30, 68)   # #141e44
BG_FLAT = (26, 38, 82)     # maskable 바탕

# games/block-blast 팔레트와 같은 색 (b, l, d)
BLOCKS = [
    ((70, 195, 82), (126, 224, 106), (43, 143, 55)),    # green
    ((63, 142, 240), (116, 182, 255), (37, 99, 184)),   # blue
    ((154, 92, 240), (192, 140, 255), (109, 51, 192)),  # purple
    ((247, 154, 36), (255, 188, 92), (196, 108, 13)),   # orange
]

SS = 4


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


def glossy_block(size: int, colors) -> Image.Image:
    """size×size 광택 블록 한 칸 (모서리 둥글게, 위쪽 하이라이트, 아래쪽 그늘)."""
    b, l, d = colors
    S = size * SS
    tile = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    r = round(S * 0.24)

    # 세로 그라데이션 (l → b → d)
    grad = Image.new("RGB", (1, S))
    px = grad.load()
    for y in range(S):
        t = y / max(1, S - 1)
        if t < 0.52:
            k = t / 0.52
            col = tuple(round(l[i] + (b[i] - l[i]) * k) for i in range(3))
        else:
            k = (t - 0.52) / 0.48
            col = tuple(round(b[i] + (d[i] - b[i]) * k) for i in range(3))
        px[0, y] = col
    grad = grad.resize((S, S), Image.BILINEAR).convert("RGBA")
    tile.paste(grad, (0, 0), rounded_mask(S, r))

    # 위쪽 광택 띠
    gloss = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(gloss)
    gd.rounded_rectangle(
        (round(S * 0.12), round(S * 0.09), round(S * 0.88), round(S * 0.36)),
        radius=round(S * 0.12), fill=(255, 255, 255, 78),
    )
    gloss = gloss.filter(ImageFilter.GaussianBlur(S * 0.02))
    tile = Image.alpha_composite(tile, gloss)

    # 블록 그림자
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    sd.rounded_rectangle((0, round(S * 0.06), S - round(S * 0.04), S - 1), radius=r, fill=(0, 0, 0, 90))
    shadow = shadow.filter(ImageFilter.GaussianBlur(S * 0.05))
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out = Image.alpha_composite(out, shadow)
    out = Image.alpha_composite(out, tile)
    return out.resize((size, size), Image.LANCZOS)


def draw_mark(size: int, opaque_bg: bool, glyph_scale: float) -> Image.Image:
    S = size * SS
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))

    if opaque_bg:
        base.paste(Image.new("RGB", (S, S), BG_FLAT).convert("RGBA"), (0, 0))
    else:
        bg = linear_gradient(S, BG_TOP, BG_BOTTOM).convert("RGBA")
        base.paste(bg, (0, 0), rounded_mask(S, round(S * 0.2237)))

    # 2×2 블록 묶음
    gap = S * 0.035
    unit = (S * 0.66 * glyph_scale - gap) / 2
    total = unit * 2 + gap
    x0 = (S - total) / 2
    y0 = (S - total) / 2
    for idx, (dr, dc) in enumerate([(0, 0), (0, 1), (1, 0), (1, 1)]):
        bx = round(x0 + dc * (unit + gap))
        by = round(y0 + dr * (unit + gap))
        blk = glossy_block(round(unit), BLOCKS[idx])
        base.alpha_composite(blk, (bx, by))

    return base.resize((size, size), Image.LANCZOS)


def main():
    draw_mark(512, opaque_bg=False, glyph_scale=1.0).save(HERE / "icon-512.png")
    draw_mark(192, opaque_bg=False, glyph_scale=1.0).save(HERE / "icon-192.png")
    draw_mark(512, opaque_bg=True, glyph_scale=0.78).save(HERE / "icon-maskable-512.png")
    draw_mark(180, opaque_bg=False, glyph_scale=1.0).save(HERE / "apple-touch-icon.png")
    print("wrote icons to", HERE)


if __name__ == "__main__":
    main()
