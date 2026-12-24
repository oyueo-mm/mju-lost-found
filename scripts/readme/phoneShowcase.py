"""README 상단의 휴대폰 쇼케이스 이미지를 만든다.

docs/assets의 화면 이미지를 휴대폰 틀에 담아 합성한다. 화면을 새로 촬영했으면 다시 실행한다.

    pip install pillow
    python scripts/readme/phoneShowcase.py

만드는 파일: docs/assets/showcase-light.webp, showcase-dark.webp (움직임), showcase-still.webp (정지)
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ASSETS = Path(__file__).resolve().parents[2] / "docs" / "assets"
WIDTH, HEIGHT = 1480, 960
STEP_MS = 110
FADE_FRAMES = 5

# 파일, 화면 폭, 중심 x, 위쪽 y, 떠다니는 위상. 뒤에 있는 것부터 그린다.
SIDES = [
    ("english.webp", 280, 170, 196, 0.00),
    ("dark.webp", 280, WIDTH - 170, 196, 0.50),
    ("search.webp", 340, 432, 118, 0.25),
    ("post.webp", 340, WIDTH - 432, 118, 0.75),
]
CENTER_WIDTH, CENTER_TOP = 408, 26

THEMES = {
    "light": {"from": (214, 232, 251), "to": (133, 182, 235), "shadow": (22, 60, 110, 95), "edge": None},
    "dark": {"from": (24, 42, 68), "to": (12, 22, 38), "shadow": (0, 0, 0, 150), "edge": (78, 98, 126, 255)},
}


def rounded_mask(size, radius):
    big = Image.new("L", (size[0] * 2, size[1] * 2), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, big.width - 1, big.height - 1), radius * 2, fill=255)
    return big.resize(size, Image.LANCZOS)


def phone(screen, width, edge):
    height, bezel = round(width * screen.height / screen.width), round(width * 0.03)
    size = (width + 2 * bezel, height + 2 * bezel)
    radius = round(width * 0.13)
    body = Image.new("RGBA", size, edge or (20, 32, 43, 255))
    inner = Image.new("RGBA", (size[0] - 4, size[1] - 4), (20, 32, 43, 255))
    body.paste(inner, (2, 2), rounded_mask(inner.size, radius - 2))
    body.paste(screen.resize((width, height), Image.LANCZOS), (bezel, bezel),
               rounded_mask((width, height), radius - bezel))
    body.putalpha(rounded_mask(size, radius))
    return body


def with_shadow(body, color):
    pad = 60
    layer = Image.new("RGBA", (body.width + 2 * pad, body.height + 2 * pad), color[:3] + (0,))
    shape = Image.new("L", layer.size, 0)
    shape.paste(body.getchannel("A").point(lambda a: a * color[3] // 255), (pad, pad + 18))
    layer.putalpha(shape.filter(ImageFilter.GaussianBlur(20)))
    layer.alpha_composite(body, (pad, pad))
    return layer, pad


def background(theme):
    ramp = Image.new("RGB", (64, 64))
    ramp.putdata([
        tuple(round(a + (b - a) * (x + y) / 126) for a, b in zip(theme["from"], theme["to"]))
        for y in range(64) for x in range(64)
    ])
    return ramp.resize((WIDTH, HEIGHT), Image.BICUBIC).convert("RGBA")


def walkthrough():
    """일정한 간격으로 다시 나눈 화면 흐름. 끝은 처음 화면으로 부드럽게 이어진다."""
    source, frames, ends, total = Image.open(ASSETS / "walkthrough.webp"), [], [], 0
    for i in range(source.n_frames):
        source.seek(i)
        source.load()
        total += source.info["duration"]
        frames.append(source.convert("RGB"))
        ends.append(total)
    steps = [frames[next(i for i, end in enumerate(ends) if ms < end)] for ms in range(0, total, STEP_MS)]
    fade = [Image.blend(steps[-1], steps[0], (i + 1) / (FADE_FRAMES + 1)) for i in range(FADE_FRAMES)]
    return steps + fade


def main():
    screens = walkthrough()
    corners = rounded_mask((WIDTH, HEIGHT), 36)
    for name, theme in THEMES.items():
        base = background(theme)
        sides = [
            (*with_shadow(phone(Image.open(ASSETS / file).convert("RGB"), width, theme["edge"]), theme["shadow"]),
             x, y, phase)
            for file, width, x, y, phase in SIDES
        ]
        cache, out = {}, []
        for i, screen in enumerate(screens):
            frame = base.copy()
            for layer, pad, x, y, phase in sides:
                lift = round(7 * math.sin(2 * math.pi * (2 * i / len(screens) + phase)))
                frame.alpha_composite(layer, (x - layer.width // 2, y + lift - pad))
            if id(screen) not in cache:
                cache[id(screen)] = with_shadow(phone(screen, CENTER_WIDTH, theme["edge"]), theme["shadow"])
            layer, pad = cache[id(screen)]
            top = CENTER_TOP - pad
            frame.alpha_composite(layer, ((WIDTH - layer.width) // 2, max(0, top)), (0, max(0, -top)))
            frame.putalpha(corners)
            out.append(frame)
        out[0].save(ASSETS / f"showcase-{name}.webp", save_all=True, append_images=out[1:],
                    duration=STEP_MS, loop=0, quality=36, method=4)
        if name == "light":
            out[0].save(ASSETS / "showcase-still.webp", quality=86)


if __name__ == "__main__":
    main()
