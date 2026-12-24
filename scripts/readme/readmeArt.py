"""README에 쓰는 움직이는 SVG를 만든다.

글자는 Pretendard 윤곽선으로 바꿔 넣고, 화면 조각은 docs/assets의 촬영 이미지에서 잘라 쓴다.

    npm pack pretendard simple-icons   # 저장소 밖 임시 폴더에서 받아 압축을 푼다
    pip install pillow fonttools
    python scripts/readme/readmeArt.py --fonts <Pretendard .ttf 폴더> --icons <simple-icons/icons 폴더>

움직임은 모두 CSS와 SMIL이다. 기본 상태가 완성된 장면이라 움직임이 꺼져도 내용이 보인다.
"""
import argparse
import base64
import io
import math
import random
import re
from pathlib import Path

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from PIL import Image

ASSETS = Path(__file__).resolve().parents[2] / "docs" / "assets"
OUT = ASSETS / "readme"
SYSTEM = "-apple-system,BlinkMacSystemFont,'Segoe UI','Apple SD Gothic Neo','Noto Sans CJK SC','Noto Sans',sans-serif"

THEMES = {
    "light": dict(card="#f4f8fc", line="#d5e3f1", text="#171717", muted="#5b6673", accent="#006ec7", soft="#dcecfa",
                  panel="#ffffff", warn="#b45309", ok="#15803d", dot="#a9c4dd"),
    "dark": dict(card="#121a26", line="#2a394d", text="#f1f2f4", muted="#9aa7b6", accent="#4c9be8", soft="#1b3148",
                 panel="#1a2433", warn="#f0b35a", ok="#4cc38a", dot="#3f5872"),
}
FONTS = {}


# ---------------------------------------------------------------- 공통 도구
def text(s, x, y, size, fill, weight="Medium", anchor="start"):
    font = FONTS[weight]
    glyphs, cmap = font.getGlyphSet(), font.getBestCmap()
    k = size / font["head"].unitsPerEm
    track = -0.01 * size
    width = sum(glyphs[cmap[ord(c)]].width * k + track for c in s)
    x -= {"start": 0, "middle": width / 2, "end": width}[anchor]
    pen = SVGPathPen(glyphs, ntos=lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
    for c in s:
        glyphs[cmap[ord(c)]].draw(TransformPen(pen, (k, 0, 0, -k, x, y)))
        x += glyphs[cmap[ord(c)]].width * k + track
    return f'<path d="{pen.getCommands()}" fill="{fill}"/>'


def measure(s, size, weight="Medium"):
    font = FONTS[weight]
    glyphs, cmap = font.getGlyphSet(), font.getBestCmap()
    return sum(glyphs[cmap[ord(c)]].width for c in s) * size / font["head"].unitsPerEm - 0.01 * size * len(s)


def data_uri(image, width, quality=80):
    image = image.resize((width, round(width * image.height / image.width)), Image.LANCZOS)
    buffer = io.BytesIO()
    image.save(buffer, "WEBP", quality=quality, method=6)
    return "data:image/webp;base64," + base64.b64encode(buffer.getvalue()).decode()


def screen(name, frame=0):
    image = Image.open(ASSETS / f"{name}.webp")
    if frame:
        image.seek(frame)
    return image.convert("RGB")


def items():
    """촬영 화면에 나온 물건 사진."""
    found, lost = screen("walkthrough", 12), screen("lost")
    boxes = {
        "wallet": (found, 65, 224), "bag": (found, 453, 220), "earbuds": (found, 90, 732),
        "card": (found, 458, 730), "tumbler": (found, 90, 1200), "umbrella": (found, 456, 1196),
        "student": (lost, 88, 822), "cap": (lost, 470, 822), "phone": (lost, 84, 1284), "keys": (lost, 462, 1284),
    }
    return {k: data_uri(im.crop((x, y, x + 240, y + 240)), 200) for k, (im, x, y) in boxes.items()}


def tile(uri, x, y, size, radius=14, extra=""):
    """둥근 모서리 사진."""
    k = f"t{abs(hash((uri[-40:], x, y, size))) % 10 ** 8}"
    return (f'<clipPath id="{k}"><rect x="{x}" y="{y}" width="{size}" height="{size}" rx="{radius}"/></clipPath>'
            f'<image href="{uri}" x="{x}" y="{y}" width="{size}" height="{size}" clip-path="url(#{k})" {extra}/>')


class Clip:
    """반복 장면. 시작 시점을 완성된 장면(settle)에 맞춰, 처음 보일 때부터 내용이 있다."""

    def __init__(self, seconds, settle=0.72):
        self.seconds, self.settle, self.css, self.count = seconds, settle, [], 0

    def anim(self, *frames, ease="cubic-bezier(.2,.8,.25,1)", origin=None):
        self.count += 1
        name = f"k{self.count}"
        body = "".join(f"{p}%{{{css}}}" for p, css in frames)
        extra = f"transform-box:fill-box;transform-origin:{origin};" if origin else ""
        self.css.append(f"@keyframes {name}{{{body}}}.{name}{{{extra}animation:{name} {self.seconds}s {ease} "
                        f"{-self.seconds * self.settle:.2f}s infinite}}")
        return name

    def enter(self, at, shift="translateY(16px)", out=95):
        return self.anim((0, f"opacity:0;transform:{shift}"), (at, f"opacity:0;transform:{shift}"),
                         (at + 6, "opacity:1;transform:none"), (out, "opacity:1;transform:none"),
                         (out + 3, "opacity:0;transform:none"), (100, "opacity:0;transform:none"))

    def style(self):
        return f"<style>{''.join(self.css)}@media(prefers-reduced-motion:reduce){{*{{animation:none!important}}}}</style>"


def save(name, width, height, body, title):
    OUT.mkdir(exist_ok=True)
    (OUT / f"{name}.svg").write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">'
        f"<title>{title}</title>{body}</svg>\n", encoding="utf-8")


def pin(x, y, size, fill, check="#fff"):
    k = size / 100
    return (f'<g transform="translate({x} {y}) scale({k})"><path d="M0 0C-26-30-36-45-36-62a36 36 0 0 1 72 0C36-45 26-30 0 0z" '
            f'fill="{fill}"/><path d="M-15-63l11 12 20-23" fill="none" stroke="{check}" stroke-width="10" '
            f'stroke-linecap="round" stroke-linejoin="round"/></g>')


ICONS = {
    "plus": "M12 5v14M5 12h14",
    "search": "M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14M16 16l4.5 4.5",
    "chat": "M4 5h16v11H11l-5 4v-4H4z",
    "check": "M5 12.5l5 5L19.5 7",
    "bell": "M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5a2.2 2.2 0 0 0 4 0",
    "camera": "M4 8h4l1.5-2.5h5L16 8h4v11H4zM12 10a3.3 3.3 0 1 0 0 6.6a3.3 3.3 0 0 0 0-6.6",
    "text": "M5 6h14M5 11h14M5 16h9",
}


def icon(name, cx, cy, size, stroke, width=2):
    return (f'<path transform="translate({cx - size / 2} {cy - size / 2}) scale({size / 24})" d="{ICONS[name]}" fill="none" '
            f'stroke="{stroke}" stroke-width="{width}" stroke-linecap="round" stroke-linejoin="round"/>')


# ---------------------------------------------------------------- 제목, 버튼
HEADINGS = {"h-flow": "돌아가는 길", "h-features": "이렇게 찾아요", "h-ai": "뜻과 모습으로 찾는 AI 검색",
            "h-screens": "화면 둘러보기", "h-tech": "만든 방법", "h-safety": "개인정보와 안전"}


def headings():
    for name, label in HEADINGS.items():
        for theme, c in THEMES.items():
            for width, suffix in ((880, ""), (420, "-m")):
                x = 46 + measure(label, 28, "Bold") + 20
                route = f"M{x:.0f} 34" + "".join(f"q26 {-16 if i % 2 == 0 else 16} 52 0" for i in range(int((width - x) / 52) + 1))
                body = (
                    "<style>.p{animation:p 5s cubic-bezier(.3,1.5,.5,1) infinite}@keyframes p{0%,60%,100%{transform:none}"
                    "68%{transform:translateY(-9px)}76%{transform:none}}"
                    ".d{animation:d 1.6s linear infinite}@keyframes d{to{stroke-dashoffset:-28}}"
                    "@media(prefers-reduced-motion:reduce){*{animation:none!important}}</style>"
                    f'<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="{x:.0f}" x2="{width}"><stop stop-color="#fff"/>'
                    f'<stop offset="1" stop-color="#000"/></linearGradient><mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" '
                    f'width="{width}" height="56"><rect width="{width}" height="56" fill="url(#g)"/></mask></defs>'
                    f'<g class="p">{pin(19, 46, 36, c["accent"])}</g>{text(label, 46, 40, 28, c["text"], "Bold")}'
                    f'<g mask="url(#m)"><path class="d" d="{route}" fill="none" stroke="{c["accent"]}" stroke-width="3" '
                    f'stroke-linecap="round" stroke-dasharray="2 12"/></g>')
                save(f"{name}{suffix}-{theme}", width, 56, body, label)


def buttons():
    for theme, c in THEMES.items():
        label = "서비스 바로가기"
        width = round(measure(label, 19, "Bold") + 84)
        body = (
            "<style>.a{animation:a 1.6s ease-in-out infinite}@keyframes a{50%{transform:translateX(5px)}}"
            ".s{animation:s 4.5s ease-in-out infinite}@keyframes s{0%,60%{transform:translateX(-80px)}"
            f"100%{{transform:translateX({width + 80}px)}}}}@media(prefers-reduced-motion:reduce){{*{{animation:none!important}}}}</style>"
            f'<clipPath id="c"><rect width="{width}" height="54" rx="27"/></clipPath><g clip-path="url(#c)">'
            f'<rect width="{width}" height="54" fill="#006ec7"/><path class="s" d="M0 54L20 0H52L32 54z" fill="#fff" fill-opacity=".22"/></g>'
            f'{text(label, 28, 34, 19, "#fff", "Bold")}<path class="a" d="M{width - 45} 27h16m-6-6l6 6l-6 6" fill="none" stroke="#fff" '
            f'stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>')
        save(f"button-{theme}", width, 54, body, label)


# ---------------------------------------------------------------- 타이틀
def hero(pic):
    layouts = {
        "": dict(size=(880, 300), pin=(440, 112, 78), title=[("명지대학교 분실물 센터", 184, 50)], sub=(228, 20),
                 items=[("wallet", 70, 78, 84, -10), ("umbrella", 152, 226, 66, 8), ("earbuds", 208, 62, 58, 12), ("student", 48, 196, 60, 7),
                        ("cap", 810, 80, 84, 10), ("phone", 728, 226, 66, -8), ("keys", 672, 62, 58, -12), ("bag", 832, 196, 60, -7)]),
        "-m": dict(size=(420, 400), pin=(210, 150, 78), title=[("명지대학교", 206, 42), ("분실물 센터", 256, 42)], sub=(294, 17),
                   items=[("wallet", 66, 66, 72, -10), ("earbuds", 52, 172, 52, 9), ("student", 130, 352, 52, 6), ("umbrella", 50, 344, 60, -8),
                          ("cap", 354, 66, 72, 10), ("keys", 368, 172, 52, -9), ("bag", 290, 352, 52, -6), ("phone", 370, 344, 60, 8)]),
    }
    for theme, c in THEMES.items():
        for suffix, L in layouts.items():
            w, h = L["size"]
            px, py, ps = L["pin"]
            css = (".p{animation:p 5s infinite;transform-box:fill-box;transform-origin:50% 100%}@keyframes p{0%,62%,100%{transform:none}"
                   "68%{transform:translateY(-20px) scale(.97,1.04)}74%{transform:scale(1.08,.9)}79%{transform:translateY(-5px)}84%{transform:none}}"
                   ".r{animation:r 5s ease-out infinite;transform-box:fill-box;transform-origin:center}@keyframes r{0%,73%{transform:scale(.2);opacity:0}"
                   "75%{opacity:.7}100%{transform:none;opacity:0}}")
            body = ""
            for i, (key, x, y, size, tilt) in enumerate(L["items"]):
                css += (f".i{i}{{animation:i{i} {5 + i % 4 * .7:.1f}s ease-in-out {-i * .8:.1f}s infinite;transform-box:fill-box;transform-origin:center}}"
                        f"@keyframes i{i}{{0%,100%{{transform:rotate({tilt}deg)}}50%{{transform:translateY({-12 if i % 2 else 12}px) rotate({-tilt / 2}deg)}}}}")
                s = size / 2
                body += (f'<g class="i{i}" transform="rotate({tilt} {x} {y})"><rect x="{x - s - 4}" y="{y - s - 4}" width="{size + 8}" height="{size + 8}" '
                         f'rx="{size * .28:.0f}" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>{tile(pic[key], x - s, y - s, size, size * .23)}</g>')
            body += "".join(f'<ellipse class="r" cx="{px}" cy="{py}" rx="{70 - 28 * i}" ry="{15 - 6 * i}" fill="none" stroke="{c["accent"]}" '
                            f'stroke-width="2.5" opacity="0" style="animation-delay:{i * .15}s"/>' for i in range(2))
            body += f'<g class="p">{pin(px, py, ps, c["accent"])}</g>'
            body += "".join(text(s, w / 2, y, size, c["text"], "Bold", "middle") for s, y, size in L["title"])
            sy, size = L["sub"]
            body += text("교내 분실물과 습득물을 한곳에서 찾아보세요", w / 2, sy, size, c["muted"], "Medium", "middle")
            save(f"hero{suffix}-{theme}", w, h, f"<style>{css}@media(prefers-reduced-motion:reduce){{*{{animation:none!important}}}}</style>{body}",
                 "명지대학교 분실물 센터")


# ---------------------------------------------------------------- 돌아가는 길
def flow(pic):
    steps = [("plus", "등록", "잃어버렸거나 주웠을 때"), ("search", "검색 · AI 추천", "문장과 사진으로 찾기"),
             ("chat", "댓글 · 채팅", "주인인지 확인하기"), ("check", "반환", "주인에게 돌려주기")]
    layouts = {
        "": (880, 250, [(120, 118), (333, 86), (547, 118), (760, 86)],
             "M120 118C190 118 262 86 333 86S476 118 547 118S690 86 760 86"),
        "-m": (420, 430, [(110, 90), (310, 90), (310, 300), (110, 300)],
               "M110 90C170 60 250 60 310 90C430 110 430 280 310 300C250 330 170 330 110 300"),
    }
    seconds = 9
    for theme, c in THEMES.items():
        for suffix, (w, h, points, path) in layouts.items():
            body = (f'<rect x="1" y="1" width="{w - 2}" height="{h - 2}" rx="24" fill="{c["card"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                    f'<path d="{path}" fill="none" stroke="{c["dot"]}" stroke-width="4" stroke-linecap="round" stroke-dasharray="1 12"/>')
            css = "@media(prefers-reduced-motion:reduce){*{animation:none!important}}"
            for i, ((name, label, sub), (x, y)) in enumerate(zip(steps, points)):
                last = i == 3
                color = c["ok"] if last else c["accent"]
                at = [0, 28, 56, 84][i]
                css = (f"@keyframes r{i}{{0%,{at}%{{transform:scale(1);opacity:.55}}{min(at + 12, 99)}%,100%{{transform:scale(1.75);opacity:0}}}}"
                       f".r{i}{{transform-box:fill-box;transform-origin:center;animation:r{i} {seconds}s ease-out infinite}}") + css
                body += (f'<circle class="r{i}" cx="{x}" cy="{y}" r="36" fill="{color}" opacity="0"/>'
                         f'<circle cx="{x}" cy="{y}" r="36" fill="{c["panel"]}" stroke="{color}" stroke-width="3"/>'
                         f'{icon(name, x, y, 32, color, 2.2)}'
                         f'{text(label, x, y + 72, 20, c["text"], "Bold", "middle")}{text(sub, x, y + 98, 15, c["muted"], "Medium", "middle")}')
            token = (f'<g><rect x="-31" y="-31" width="62" height="62" rx="18" fill="{c["panel"]}" stroke="{c["accent"]}" stroke-width="2"/>'
                     f'{tile(pic["wallet"], -27, -27, 54, 14)}'
                     f'<animateMotion dur="{seconds}s" repeatCount="indefinite" calcMode="spline" path="{path}" '
                     'keyPoints="0;0;.333;.333;.667;.667;1;1" keyTimes="0;.08;.28;.36;.56;.64;.84;1" '
                     'keySplines=".4 0 .2 1;.4 0 .2 1;.4 0 .2 1;.4 0 .2 1;.4 0 .2 1;.4 0 .2 1;.4 0 .2 1"/></g>')
            burst = ""
            x, y = points[3]
            for j in range(10):
                a = 2 * math.pi * j / 10
                css = (f"@keyframes b{j}{{0%,84%{{transform:none;opacity:0}}85%{{opacity:1}}96%,100%{{transform:translate("
                       f"{66 * math.cos(a):.0f}px,{66 * math.sin(a):.0f}px);opacity:0}}}}.b{j}{{animation:b{j} {seconds}s ease-out infinite}}") + css
                burst += f'<circle class="b{j}" cx="{x}" cy="{y}" r="5" fill="{[c["ok"], c["accent"], "#f5b83d"][j % 3]}" opacity="0"/>'
            save(f"flow{suffix}-{theme}", w, h, f"<style>{css}</style>{body}{burst}{token}",
                 "등록, 검색과 AI 추천, 댓글과 채팅, 반환으로 이어지는 길")


# ---------------------------------------------------------------- 기능 카드
CW, CH = 432, 350


def card(name, theme, title, sub, clip, body):
    c = THEMES[theme]
    save(f"card-{name}-{theme}", CW, CH,
         f'{clip.style()}<clipPath id="card"><rect width="{CW}" height="{CH}" rx="24"/></clipPath><g clip-path="url(#card)">'
         f'<rect width="{CW}" height="{CH}" fill="{c["card"]}"/>{body}</g>'
         f'<rect x="1" y="1" width="{CW - 2}" height="{CH - 2}" rx="23" fill="none" stroke="{c["line"]}" stroke-width="1.5"/>'
         f'{text(title, 26, 46, 23, c["text"], "Bold")}{text(sub, 26, 74, 16, c["muted"])}', f"{title}: {sub}")


def cards(pic):
    light_board, dark_board = screen("walkthrough", 1).crop((0, 150, 780, 700)), screen("dark").crop((0, 150, 780, 700))
    boards = data_uri(light_board, 760, 82), data_uri(dark_board, 760, 82)
    for theme, c in THEMES.items():
        # 문장으로 검색
        clip = Clip(8)
        query = "카드가 꽂힌 검은색 지갑"
        qw = measure(query, 18) + 4
        typing = clip.anim((0, "transform:translateX(0)"), (6, "transform:translateX(0)"), (34, f"transform:translateX({qw:.0f}px)"),
                           (96, f"transform:translateX({qw:.0f}px)"), (97, "transform:translateX(0)"), (100, "transform:translateX(0)"),
                           ease="steps(13)")
        press = clip.anim((0, "transform:none"), (36, "transform:none"), (39, "transform:scale(.84)"), (43, "transform:none"),
                          (100, "transform:none"), origin="center")
        body = (f'<rect x="26" y="98" width="380" height="54" rx="27" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                f'<clipPath id="q"><rect x="48" y="104" width="{qw:.0f}" height="42"/></clipPath><g clip-path="url(#q)">'
                f'{text(query, 48, 131, 18, c["text"])}<rect class="{typing}" x="{48 + qw:.0f}" y="104" width="{qw:.0f}" height="42" fill="{c["panel"]}" '
                f'style="translate:-{qw:.0f}px 0"/></g>'
                f'<g class="{press}"><circle cx="378" cy="125" r="21" fill="{c["accent"]}"/>{icon("search", 378, 125, 20, "#fff", 2.4)}</g>')
        body = body.replace(f'style="translate:-{qw:.0f}px 0"', "")
        for i, (key, title, place) in enumerate([("wallet", "검정색 카드지갑 주웠어요", "학생회관 1층"), ("card", "노란색 카드 주웠어요", "학생식당")]):
            y = 168 + i * 84
            body += (f'<g class="{clip.enter(44 + i * 6)}"><rect x="26" y="{y}" width="380" height="74" rx="16" fill="{c["panel"]}" '
                     f'stroke="{c["accent"] if i == 0 else c["line"]}" stroke-width="{2 if i == 0 else 1.5}"/>{tile(pic[key], 35, y + 9, 56, 11)}'
                     f'{text(title, 106, y + 33, 18, c["text"], "SemiBold")}{text(place, 106, y + 57, 15, c["muted"])}</g>')
        card("text", theme, "문장으로 검색", "단어가 달라도 뜻이 비슷하면 찾아요", clip, body)

        # 사진으로 검색
        clip = Clip(7)
        scan = clip.anim((0, "transform:none;opacity:0"), (4, "transform:none;opacity:1"), (20, "transform:translateY(196px)"),
                         (36, "transform:none;opacity:1"), (40, "transform:none;opacity:0"), (100, "transform:none;opacity:0"), ease="ease-in-out")
        body = (f'{tile(pic["wallet"], 26, 104, 204, 20)}'
                f'<path d="M38 142v-20a8 8 0 0 1 8-8h20M190 114h20a8 8 0 0 1 8 8v20M218 270v20a8 8 0 0 1-8 8h-20M66 298H46a8 8 0 0 1-8-8v-20" '
                'fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round"/>'
                f'<g class="{scan}" opacity="0"><rect x="30" y="96" width="196" height="16" fill="{c["accent"]}" fill-opacity=".35"/>'
                f'<rect x="30" y="106" width="196" height="3" rx="1.5" fill="#fff"/></g>')
        dim = clip.anim((0, "opacity:1"), (40, "opacity:1"), (48, "opacity:.3"), (94, "opacity:.3"), (98, "opacity:1"), (100, "opacity:1"))
        ring = clip.anim((0, "opacity:0;transform:scale(1.25)"), (42, "opacity:0;transform:scale(1.25)"), (50, "opacity:1;transform:none"),
                         (94, "opacity:1;transform:none"), (98, "opacity:0"), (100, "opacity:0"), origin="center")
        for i, key in enumerate(["bag", "earbuds", "umbrella", "wallet"]):
            x, y = 252 + i % 2 * 80, 118 + i // 2 * 96
            body += (tile(pic[key], x, y, 72, 14) if key == "wallet"
                     else f'<g class="{dim}" opacity=".3">{tile(pic[key], x, y, 72, 14)}</g>')
        body += (f'<g class="{ring}"><rect x="329" y="211" width="78" height="78" rx="17" fill="none" stroke="{c["accent"]}" stroke-width="4"/>'
                 f'<circle cx="404" cy="214" r="13" fill="{c["accent"]}"/>{icon("check", 404, 214, 16, "#fff", 3.4)}</g>')
        card("photo", theme, "사진으로 검색", "비슷하게 생긴 물건을 골라 줘요", clip, body)

        # 채팅
        clip = Clip(9)
        bubbles = [("right", ["안녕하세요! 카드지갑 글 보고", "연락드려요."], 4, 98), ("left", ["맞는 것 같아요. 오늘 오후에", "학생회관에서 드릴까요?"], 34, 178),
                   ("right", ["네, 3시에 1층 로비에서 봬요!"], 58, 258)]
        body = ""
        for side, lines, at, y in bubbles:
            w = max(measure(s, 17) for s in lines) + 36
            h = 24 * len(lines) + 22
            x = CW - 26 - w if side == "right" else 26
            fill, ink = (c["accent"], "#fff") if side == "right" else (c["panel"], c["text"])
            stroke = "" if side == "right" else f' stroke="{c["line"]}" stroke-width="1.5"'
            grow = clip.anim((0, "opacity:0;transform:scale(.6)"), (at, "opacity:0;transform:scale(.6)"), (at + 6, "opacity:1;transform:none"),
                             (95, "opacity:1;transform:none"), (98, "opacity:0"), (100, "opacity:0"),
                             origin="right bottom" if side == "right" else "left bottom", ease="cubic-bezier(.3,1.4,.5,1)")
            body += (f'<g class="{grow}"><rect x="{x:.0f}" y="{y}" width="{w:.0f}" height="{h}" rx="20" fill="{fill}"{stroke}/>'
                     + "".join(text(s, x + 18, y + 30 + 24 * i, 17, ink) for i, s in enumerate(lines)) + "</g>")
        wait = clip.anim((0, "opacity:0"), (17, "opacity:0"), (19, "opacity:1"), (32, "opacity:1"), (34, "opacity:0"), (100, "opacity:0"))
        body += (f'<g class="{wait}" opacity="0"><rect x="26" y="178" width="74" height="42" rx="20" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                 + "".join(f'<circle cx="{47 + i * 16}" cy="199" r="4.5" fill="{c["muted"]}"><animate attributeName="cy" dur=".9s" begin="{i * .15}s" '
                           'values="199;193;199;199" repeatCount="indefinite"/></circle>' for i in range(3)) + "</g>")
        card("chat", theme, "1:1 채팅", "연락처를 주고받지 않아도 돼요", clip, body)

        # 키워드 알림
        clip = Clip(7)
        x, body = 26, ""
        pick = clip.anim((0, "opacity:0"), (12, "opacity:0"), (16, "opacity:1"), (95, "opacity:1"), (98, "opacity:0"), (100, "opacity:0"))
        for label in ("에어팟", "지갑", "학생증", "우산"):
            w = measure(label, 18, "SemiBold") + 40
            body += (f'<rect x="{x:.0f}" y="102" width="{w:.0f}" height="46" rx="23" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                     f'{text(label, x + 20, 131, 18, c["text"], "SemiBold")}')
            if label == "지갑":
                body += (f'<g class="{pick}"><rect x="{x:.0f}" y="102" width="{w:.0f}" height="46" rx="23" fill="{c["accent"]}"/>'
                         f'{text(label, x + 20, 131, 18, "#fff", "SemiBold")}</g>')
            x += w + 10
        drop = clip.anim((0, "opacity:0;transform:translateY(-34px)"), (34, "opacity:0;transform:translateY(-34px)"), (42, "opacity:1;transform:none"),
                         (95, "opacity:1;transform:none"), (98, "opacity:0"), (100, "opacity:0"), ease="cubic-bezier(.3,1.5,.5,1)")
        ring = clip.anim(*[(p, f"transform:rotate({d}deg)") for p, d in
                           [(0, 0), (43, 0), (45, 18), (48, -16), (51, 12), (54, -8), (57, 0), (100, 0)]], origin="50% 10%", ease="ease-in-out")
        body += (f'<g class="{drop}"><rect x="26" y="178" width="380" height="128" rx="22" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                 f'<circle cx="66" cy="220" r="24" fill="{c["soft"]}"/><g class="{ring}">{icon("bell", 66, 220, 27, c["accent"], 2.2)}</g>'
                 f'<circle cx="84" cy="202" r="7" fill="#dc2626"/>{text("키워드 알림", 104, 216, 18, c["text"], "Bold")}'
                 f'{text("‘지갑’ 키워드와 맞는", 104, 244, 16, c["muted"])}{text("습득물이 등록됐어요.", 104, 268, 16, c["muted"])}'
                 f'{tile(pic["wallet"], 318, 206, 72, 14)}</g>')
        card("alert", theme, "키워드 알림", "기다리던 물건이 올라오면 알려 줘요", clip, body)

        # 다크 모드
        clip = Clip(8, .5)
        wipe = [(0, 0), (12, 0), (42, 380), (58, 380), (88, 0), (100, 0)]
        reveal = clip.anim(*[(p, f"transform:translateX({d}px)") for p, d in wipe], ease="ease-in-out")
        y, h = 98, 380 * 550 / 780
        body = (f'<clipPath id="b"><rect x="26" y="{y}" width="380" height="{h:.0f}" rx="18"/></clipPath><g clip-path="url(#b)">'
                f'<image href="{boards[1]}" x="26" y="{y}" width="380"/>'
                f'<clipPath id="w"><rect class="{reveal}" x="26" y="{y}" width="380" height="{h:.0f}"/></clipPath>'
                f'<g clip-path="url(#w)"><image href="{boards[0]}" x="26" y="{y}" width="380"/></g>'
                f'<g class="{reveal}"><rect x="24.5" y="{y}" width="3" height="{h:.0f}" fill="{c["accent"]}"/>'
                f'<circle cx="26" cy="{y + 120}" r="15" fill="{c["accent"]}"/><path d="M22 {y + 114}l-5 6l5 6M30 {y + 114}l5 6l-5 6" fill="none" '
                'stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></g></g>'
                f'<rect x="26" y="{y}" width="380" height="{h:.0f}" rx="18" fill="none" stroke="{c["line"]}" stroke-width="1.5"/>')
        card("dark", theme, "다크 모드", "시스템 설정에 맞춰 바뀌어요", clip, body)

        # 7개 언어. 단어는 서비스 번역 문구이고, 여러 문자를 쓰므로 보는 기기의 글꼴로 그린다.
        words = [("한국어", "분실물"), ("English", "Lost"), ("中文", "失物"), ("Tiếng Việt", "Đồ thất lạc"),
                 ("Монгол", "Гээгдсэн"), ("日本語", "落とし物"), ("Français", "Objets perdus")]
        clip = Clip(14, 0)
        body = f'<g font-family="{SYSTEM}" text-anchor="middle">'
        rows, n = [[0, 1, 2, 3], [4, 5, 6]], len(words)
        for i, (_, word) in enumerate(words):
            a, b = 100 * i / n, 100 * (i + 1) / n
            frames = [(0, "opacity:1;transform:none"), (b - 2, "opacity:1;transform:none"), (b, "opacity:0;transform:translateY(-22px)"),
                      (97.9, "opacity:0;transform:translateY(22px)"), (100, "opacity:1;transform:none")] if i == 0 else [
                (0, "opacity:0;transform:translateY(22px)"), (a - .1, "opacity:0;transform:translateY(22px)"), (a + 2, "opacity:1;transform:none"),
                (b - 2, "opacity:1;transform:none"), (b, "opacity:0;transform:translateY(-22px)"), (100, "opacity:0;transform:translateY(-22px)")]
            if i == n - 1:
                frames = frames[:-2] + [(100, "opacity:0;transform:translateY(-22px)")]
            body += (f'<text class="{clip.anim(*frames)}" x="{CW / 2}" y="172" font-size="46" font-weight="700" fill="{c["accent"]}"'
                     f'{"" if i == 0 else " opacity=" + chr(34) + "0" + chr(34)}>{word}</text>')
        for r, row in enumerate(rows):
            widths = [len(words[i][0]) * (11 if words[i][0].isascii() or i in (3, 4, 6) else 19) + 18 for i in row]
            x = (CW - sum(widths) - 8 * (len(row) - 1)) / 2
            for i, w in zip(row, widths):
                a, b = 100 * i / n, 100 * (i + 1) / n
                on = clip.anim(*([(0, "opacity:1"), (b - 1, "opacity:1"), (b, "opacity:0"), (99, "opacity:0"), (100, "opacity:1")] if i == 0 else
                                 [(0, "opacity:0"), (a, "opacity:0"), (a + 1, "opacity:1"), (b - 1, "opacity:1"), (min(b, 99.9), "opacity:0"), (100, "opacity:0")]))
                y = 214 + r * 54
                label = f'<text x="{x + w / 2:.0f}" y="{y + 27}" font-size="16" font-weight="600"'
                body += (f'<rect x="{x:.0f}" y="{y}" width="{w}" height="42" rx="21" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                         f'{label} fill="{c["text"]}">{words[i][0]}</text><g class="{on}" opacity="{1 if i == 0 else 0}">'
                         f'<rect x="{x:.0f}" y="{y}" width="{w}" height="42" rx="21" fill="{c["accent"]}"/>{label} fill="#fff">{words[i][0]}</text></g>')
                x += w + 8
        card("lang", theme, "7개 언어", "유학생도 자기 언어로 찾을 수 있어요", clip, body + "</g>")


# ---------------------------------------------------------------- AI 검색 원리
def ai(pic):
    layouts = {
        "": dict(size=(880, 380), q=[(24, 84), (24, 226)], model=[(286, 104), (286, 246)], space=(452, 34, 236, 300), out=(716, 60, 0, 92)),
        "-m": dict(size=(420, 700), q=[(24, 34), (24, 142)], model=[(262, 54), (262, 162)], space=(24, 272, 372, 250), out=(52, 572, 112, 0)),
    }
    rnd = random.Random(11)
    cloud = [(rnd.random(), rnd.random()) for _ in range(46)]
    near = [(.60, .36), (.72, .52), (.50, .55)]
    cloud = [p for p in cloud if math.dist(p, (.61, .47)) > .24 and all(.07 < v < .93 for v in p)]
    for theme, c in THEMES.items():
        for suffix, L in layouts.items():
            clip = Clip(8, .7)
            w, h = L["size"]
            sx, sy, sw, sh = L["space"]
            at = lambda p: (sx + p[0] * sw, sy + p[1] * sh)
            target = at((.61, .47))
            body = f'<rect x="1" y="1" width="{w - 2}" height="{h - 2}" rx="24" fill="{c["card"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
            flows = ""
            for i, ((x, y), (mx, my)) in enumerate(zip(L["q"], L["model"])):
                name, dim = [("ko-sroberta", "문장"), ("SigLIP", "사진")][i]
                body += f'<rect x="{x}" y="{y}" width="208" height="92" rx="18" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                if i == 0:
                    body += (icon("text", x + 34, y + 32, 24, c["accent"]) + text("검색 문장", x + 56, y + 38, 16, c["muted"], "SemiBold")
                             + text("카드가 꽂힌 검은색 지갑", x + 20, y + 70, 16, c["text"], "SemiBold"))
                else:
                    body += (tile(pic["wallet"], x + 12, y + 12, 68, 12) + icon("camera", x + 106, y + 46, 24, c["accent"])
                             + text("검색 사진", x + 126, y + 52, 16, c["muted"], "SemiBold"))
                body += (f'<rect x="{mx}" y="{my}" width="134" height="52" rx="26" fill="{c["soft"]}"/>'
                         f'{text(name, mx + 67, my + 33, 17, c["accent"], "Bold", "middle")}')
                link = f"M{x + 208} {y + 46}L{mx} {my + 26}"
                enter = (f"M{mx + 134} {my + 26}C{mx + 170} {my + 26} {target[0] - 60:.0f} {target[1]:.0f} {target[0]:.0f} {target[1]:.0f}" if not suffix
                         else f"M{mx + 134} {my + 26}C{mx + 152} {my + 26} {mx + 146} {my + 90} {mx + 146} {my + 150}"
                              f"S{target[0] + 90:.0f} {target[1]:.0f} {target[0]:.0f} {target[1]:.0f}" if i == 0
                         else f"M{mx + 67} {my + 52}C{mx + 67} {my + 130} {target[0]:.0f} {target[1] - 80:.0f} {target[0]:.0f} {target[1]:.0f}")
                for d in (link, enter):
                    flows += (f'<path d="{d}" fill="none" stroke="{c["accent"]}" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="2 9">'
                              '<animate attributeName="stroke-dashoffset" from="0" to="-22" dur="1s" repeatCount="indefinite"/></path>')
            body += (f'<rect x="{sx}" y="{sy}" width="{sw}" height="{sh}" rx="20" fill="{c["panel"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                     f'<path d="' + "".join(f"M{sx + sw * k / 6:.0f} {sy + 14}v{sh - 28}" for k in range(1, 6))
                     + "".join(f"M{sx + 14} {sy + sh * k / 6:.0f}h{sw - 28}" for k in range(1, 6)) + f'" stroke="{c["line"]}" stroke-opacity=".55"/>')
            body += "".join(f'<circle cx="{at(p)[0]:.0f}" cy="{at(p)[1]:.0f}" r="4.5" fill="{c["dot"]}"/>' for p in cloud)
            body += flows
            ripple = clip.anim((0, "transform:scale(.1);opacity:0"), (22, "transform:scale(.1);opacity:0"), (25, "opacity:.9"),
                               (42, "transform:none;opacity:1"), (95, "transform:none;opacity:1"), (98, "opacity:0"), (100, "opacity:0"), origin="center")
            radius = .2 * min(sw, sh) * 1.25
            body += (f'<circle class="{ripple}" cx="{target[0]:.0f}" cy="{target[1]:.0f}" r="{radius:.0f}" fill="{c["accent"]}" fill-opacity=".14" '
                     f'stroke="{c["accent"]}" stroke-width="2"/>')
            for i, p in enumerate(near):
                x, y = at(p)
                lit = clip.enter(40 + i * 5, "scale(1)")
                body += (f'<circle cx="{x:.0f}" cy="{y:.0f}" r="5" fill="{c["dot"]}"/><g class="{lit}"><path d="M{target[0]:.0f} {target[1]:.0f}L{x:.0f} {y:.0f}" '
                         f'stroke="{c["accent"]}" stroke-width="2"/><circle cx="{x:.0f}" cy="{y:.0f}" r="7.5" fill="{c["accent"]}"/></g>')
            body += (f'<circle cx="{target[0]:.0f}" cy="{target[1]:.0f}" r="9" fill="#f5b83d" stroke="{c["panel"]}" stroke-width="3"/>'
                     f'{text("pgvector", sx + 18, sy + sh - 16, 15, c["muted"], "SemiBold")}')
            ox, oy, dx, dy = L["out"]
            for i, key in enumerate(["wallet", "card", "student"]):
                x, y = ox + dx * i, oy + dy * i
                body += (f'<g class="{clip.enter(54 + i * 6, "translateX(-22px)" if not suffix else "translateY(-18px)")}">'
                         f'<rect x="{x - 4}" y="{y - 4}" width="88" height="88" rx="19" fill="{c["panel"]}" stroke="{c["accent"] if i == 0 else c["line"]}" '
                         f'stroke-width="{3 if i == 0 else 1.5}"/>{tile(pic[key], x, y, 80, 15)}</g>')
                if not suffix:
                    body += f'<g class="{clip.enter(54 + i * 6)}">{text(f"{i + 1}", x + 112, y + 48, 22, c["accent"] if i == 0 else c["muted"], "Bold", "middle")}</g>'
            save(f"ai{suffix}-{theme}", w, h, clip.style() + body,
                 "문장은 ko-sroberta, 사진은 SigLIP으로 벡터로 바꾸고 pgvector에서 가까운 게시글을 찾는 과정")


# ---------------------------------------------------------------- 화면 둘러보기
def gallery():
    names = ["home", "lost", "search", "write", "post", "chats", "notifications", "keywords", "me", "dark", "english", "chinese", "japanese", "vietnamese"]
    captions = ["홈", "게시판", "통합 검색", "등록", "게시글", "채팅", "알림", "키워드 알림", "내 정보", "다크 모드",
                "영어", "중국어", "일본어", "베트남어"]
    pw, ph, step = 212, 459, 240
    shots = [data_uri(screen(n), 424, 72) for n in names]
    for theme, c in THEMES.items():
        for width, suffix in ((880, ""), (420, "-m")):
            row = ""
            for i, (uri, label) in enumerate(zip(shots, captions)):
                x = i * step + 10
                row += (f'<g class="f" style="animation-delay:{-i * .9:.1f}s"><rect x="{x - 6}" y="14" width="{pw + 12}" height="{ph + 12}" rx="32" fill="#14202b" '
                        f'stroke="{c["line"]}" stroke-width="1.5"/><clipPath id="s{i}"><rect x="{x}" y="20" width="{pw}" height="{ph}" rx="26"/></clipPath>'
                        f'<image href="{uri}" x="{x}" y="20" width="{pw}" height="{ph}" clip-path="url(#s{i})"/></g>'
                        f'{text(label, x + pw / 2, ph + 66, 18, c["text"], "SemiBold", "middle")}')
            total = step * len(names)
            save(f"gallery{suffix}-{theme}", width, 550,
                 f"<style>.m{{animation:m 70s linear infinite}}@keyframes m{{to{{transform:translateX(-{total}px)}}}}"
                 ".f{animation:f 6s ease-in-out infinite}@keyframes f{50%{transform:translateY(-8px)}}"
                 "@media(prefers-reduced-motion:reduce){*{animation:none!important}}</style>"
                 '<defs><linearGradient id="g"><stop stop-color="#000"/><stop offset=".06" stop-color="#fff"/><stop offset=".94" stop-color="#fff"/>'
                 f'<stop offset="1" stop-color="#000"/></linearGradient><mask id="k" maskUnits="userSpaceOnUse" x="0" y="0" width="{width}" height="550">'
                 f'<rect width="{width}" height="550" fill="url(#g)"/></mask></defs><g mask="url(#k)"><g class="m"><g id="r">{row}</g>'
                 f'<use href="#r" x="{total}"/></g></g>', "휴대폰 화면 14장이 옆으로 흐르는 모음")


def desktop():
    shots = [data_uri(screen(n), 1240, 78) for n in ("pc-home", "pc-lost", "pc-admin")]
    source = screen("pc-home")
    w = 880
    h = round((w - 4) * source.height / source.width)
    for theme, c in THEMES.items():
        css = "@media(prefers-reduced-motion:reduce){*{animation:none!important}}"
        body = ""
        for i, uri in enumerate(shots):
            a, b = 100 * i / 3, 100 * (i + 1) / 3
            keys = (f"0%,{b - 4:.1f}%{{opacity:1}}{b:.1f}%,96%{{opacity:0}}100%{{opacity:1}}" if i == 0 else
                    f"0%,{a - 4:.1f}%{{opacity:0}}{a:.1f}%,{b - 4:.1f}%{{opacity:1}}{min(b, 99.9):.1f}%,100%{{opacity:0}}")
            css = f".d{i}{{animation:d{i} 13s ease-in-out infinite}}@keyframes d{i}{{{keys}}}" + css
            body += f'<image class="d{i}" href="{uri}" x="2" y="42" width="{w - 4}" opacity="{1 if i == 0 else 0}"/>'
        save(f"desktop-{theme}", w, h + 44,
             f'<style>{css}</style><clipPath id="c"><rect x="2" y="2" width="{w - 4}" height="{h + 40}" rx="16"/></clipPath><g clip-path="url(#c)">'
             f'<rect width="{w}" height="{h + 44}" fill="#fff"/>{body}<rect width="{w}" height="42" fill="{c["card"]}"/></g>'
             + "".join(f'<circle cx="{26 + i * 20}" cy="22" r="6" fill="{f}"/>' for i, f in enumerate(("#ff5f57", "#febc2e", "#28c840")))
             + f'<rect x="{w / 2 - 150}" y="10" width="300" height="24" rx="12" fill="{c["panel"]}" stroke="{c["line"]}"/>'
             f'{text("mju-find.vercel.app", w / 2, 27, 14, c["muted"], "Medium", "middle")}'
             f'<rect x="1" y="1" width="{w - 2}" height="{h + 42}" rx="17" fill="none" stroke="{c["line"]}" stroke-width="2"/>',
             "PC 홈, 분실물 게시판, 관리자 운영 통계 화면")


# ---------------------------------------------------------------- 구조와 기술
def architecture():
    services = [("Auth.js", "Google 로그인"), ("PostgreSQL + pgvector", "Supabase에서 게시글과 벡터 검색"), ("Supabase Storage", "사진 보관"), ("Supabase Realtime", "실시간 채팅")]
    for theme, c in THEMES.items():
        for suffix, (w, h) in {"": (880, 340), "-m": (420, 610)}.items():
            wide = not suffix
            user = (26, 130, 190, 80) if wide else (110, 24, 200, 76)
            app = (300, 118, 210, 104) if wide else (90, 158, 240, 96)
            boxes = [(600, 22 + i * 77, 254, 65) if wide else (76, 312 + i * 72, 318, 60) for i in range(4)]
            paths = ([f"M{user[0] + user[2]} 170H{app[0]}"] + [f"M{app[0] + app[2]} 170C560 170 550 {y + 32} 600 {y + 32}" for _, y, _, _ in boxes]
                     if wide else [f"M210 {user[1] + user[3]}V{app[1]}"] + [f"M210 {app[1] + app[3]}V282H40V{y + 30}H76" for _, y, _, _ in boxes])
            body = f'<rect x="1" y="1" width="{w - 2}" height="{h - 2}" rx="24" fill="{c["card"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
            body += "".join(f'<path d="{p}" fill="none" stroke="{c["dot"]}" stroke-width="2.5" stroke-linejoin="round"/>' for p in paths)
            for i, p in enumerate(paths):
                dur = 1.8 if i == 0 else 2.6
                body += (f'<circle r="6" fill="{c["accent"]}"><animateMotion dur="{dur}s" begin="{-i * .6:.1f}s" repeatCount="indefinite" path="{p}"/></circle>'
                         f'<circle r="5" fill="#f5b83d"><animateMotion dur="{dur}s" begin="{-i * .6 - dur / 2:.1f}s" repeatCount="indefinite" '
                         f'keyPoints="1;0" keyTimes="0;1" calcMode="linear" path="{p}"/></circle>')
            for (x, y, bw, bh), title, sub, strong in ([(user, "브라우저", "설치형 웹앱(PWA)", False), (app, "Next.js", "Vercel에서 실행", True)]
                                                       + [(b, t, s, False) for b, (t, s) in zip(boxes, services)]):
                fill, ink, mute = ("#006ec7", "#fff", "#d6e9fa") if strong else (c["panel"], c["text"], c["muted"])
                body += (f'<rect x="{x}" y="{y}" width="{bw}" height="{bh}" rx="18" fill="{fill}" stroke="{"none" if strong else c["line"]}" stroke-width="1.5"/>'
                         f'{text(title, x + bw / 2, y + bh / 2 - 3, 24 if strong else 18, ink, "Bold", "middle")}'
                         f'{text(sub, x + bw / 2, y + bh / 2 + 20, 15, mute, "Medium", "middle")}')
            save(f"architecture{suffix}-{theme}", w, h, body, "브라우저, Vercel의 Next.js, Auth.js, Supabase의 PostgreSQL과 Storage와 Realtime 사이의 흐름")


def stack(icons):
    logos = [("nextdotjs", "Next.js 16", None), ("react", "React 19", "149eca"), ("typescript", "TypeScript", "3178c6"),
             ("tailwindcss", "Tailwind CSS 4", "06b6d4"), ("prisma", "Prisma 7", None), ("postgresql", "PostgreSQL", "4169e1"),
             ("supabase", "Supabase", "3fae7a"), ("huggingface", "transformers.js", "e0a800"), ("vercel", "Vercel", None), ("vitest", "Vitest", "7a9a1f")]
    for theme, c in THEMES.items():
        x, row = 0, ""
        for name, label, color in logos:
            shape = re.search(r' d="([^"]+)"', (icons / f"{name}.svg").read_text())[1]
            w = round(measure(label, 18, "SemiBold") + 78)
            row += (f'<rect x="{x}" y="1.5" width="{w}" height="56" rx="18" fill="{c["card"]}" stroke="{c["line"]}" stroke-width="1.5"/>'
                    f'<path transform="translate({x + 20} 17.5)" d="{shape}" fill="{"#" + color if color else c["text"]}"/>'
                    f'{text(label, x + 56, 36, 18, c["text"], "SemiBold")}')
            x += w + 12
        for width, suffix in ((880, ""), (420, "-m")):
            save(f"stack{suffix}-{theme}", width, 60,
                 f"<style>.m{{animation:m 40s linear infinite}}@keyframes m{{to{{transform:translateX(-{x}px)}}}}"
                 "@media(prefers-reduced-motion:reduce){*{animation:none!important}}</style>"
                 '<defs><linearGradient id="g"><stop stop-color="#000"/><stop offset=".07" stop-color="#fff"/><stop offset=".93" stop-color="#fff"/>'
                 f'<stop offset="1" stop-color="#000"/></linearGradient><mask id="k" maskUnits="userSpaceOnUse" x="0" y="0" width="{width}" height="60">'
                 f'<rect width="{width}" height="60" fill="url(#g)"/></mask></defs><g mask="url(#k)"><g class="m"><g id="r">{row}</g><use href="#r" x="{x}"/></g></g>',
                 "기술 스택")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--fonts", type=Path, required=True)
    parser.add_argument("--icons", type=Path, required=True)
    args = parser.parse_args()
    for weight in ("Medium", "SemiBold", "Bold"):
        FONTS[weight] = TTFont(args.fonts / f"Pretendard-{weight}.ttf")
    pic = items()
    hero(pic)
    headings()
    buttons()
    flow(pic)
    cards(pic)
    ai(pic)
    gallery()
    desktop()
    architecture()
    stack(args.icons)


if __name__ == "__main__":
    main()
