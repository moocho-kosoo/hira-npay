#!/usr/bin/env python3
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import os, textwrap

OUT = os.path.expanduser("~/workspace/hira-npay/play-store/assets")
os.makedirs(OUT, exist_ok=True)
REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
KR = 1  # Noto Sans CJK KR face inside the TTC

BRAND = (26, 86, 168)
BRAND_D = (15, 55, 115)
BRAND_L = (47, 120, 210)
TEAL = (15, 118, 110)
RED = (211, 47, 47)
INK = (34, 34, 34)
GRAY = (102, 112, 122)
LINE = (215, 222, 232)
BG = (244, 246, 248)
WHITE = (255, 255, 255)
CHIP = (227, 237, 251)

def F(size, bold=False):
    return ImageFont.truetype(BOLD if bold else REG, size, index=KR)

def gradient(w, h, c1, c2, diag=True):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        for x in range(0, w, 4):
            t = (x / w * 0.55 + y / h * 0.45) if diag else y / h
            c = tuple(int(c1[i] + (c2[i] - c1[i]) * t) for i in range(3))
            for dx in range(4):
                if x + dx < w:
                    px[x + dx, y] = c
    return img

def rr(d, box, r, **kw):
    d.rounded_rectangle(box, radius=r, **kw)

def text(d, xy, s, size, color=INK, bold=False, anchor="la"):
    d.text(xy, s, font=F(size, bold), fill=color, anchor=anchor)

def tw(d, s, size, bold=False):
    return d.textlength(s, font=F(size, bold))

def wrap(d, s, size, maxw, bold=False):
    lines, cur = [], ""
    for word in s.split():
        trial = (cur + " " + word).strip()
        if tw(d, trial, size, bold) <= maxw or not cur:
            cur = trial
        else:
            lines.append(cur); cur = word
    if cur:
        lines.append(cur)
    return lines

def para(d, x, y, s, size, maxw, color=INK, bold=False, lh=1.45):
    for line in wrap(d, s, size, maxw, bold):
        text(d, (x, y), line, size, color, bold)
        y += int(size * lh)
    return y

def shadow_card(img, box, r=28, fill=WHITE, outline=LINE, width=2):
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle([box[0], box[1] + 8, box[2], box[3] + 8], radius=r, fill=(20, 40, 70, 36))
    img.paste(Image.alpha_composite(img.convert("RGBA"), sh.filter(ImageFilter.GaussianBlur(10))).convert("RGB"), (0, 0))
    d = ImageDraw.Draw(img)
    rr(d, box, r, fill=fill, outline=outline, width=width)
    return d

def cross(d, cx, cy, arm, thick, color):
    rr(d, [cx - thick // 2, cy - arm, cx + thick // 2, cy + arm], thick // 3, fill=color)
    rr(d, [cx - arm, cy - thick // 2, cx + arm, cy + thick // 2], thick // 3, fill=color)

def magnifier(d, cx, cy, r, color, width, handle=70):
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=color, width=width)
    import math
    x1 = cx + int(r * 0.72); y1 = cy + int(r * 0.72)
    d.line([x1, y1, x1 + handle, y1 + handle], fill=color, width=width + 6)
    d.ellipse([x1 + handle - (width + 6) // 2, y1 + handle - (width + 6) // 2,
               x1 + handle + (width + 6) // 2, y1 + handle + (width + 6) // 2], fill=color)

# ---------------- 1. App icon 512x512 ----------------
S = 4
img = gradient(512 * S, 512 * S, BRAND_L, BRAND_D).convert("RGBA")
# subtle circles (composite so alpha blends instead of punching holes)
ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
od = ImageDraw.Draw(ov)
for (cx, cy, r, a) in [(430, 60, 190, 28), (60, 470, 150, 22), (470, 450, 90, 18)]:
    od.ellipse([(cx - r) * S, (cy - r) * S, (cx + r) * S, (cy + r) * S], fill=(255, 255, 255, a))
img = Image.alpha_composite(img, ov)
d = ImageDraw.Draw(img)
# white disc
d.ellipse([96 * S, 76 * S, 416 * S, 396 * S], fill=WHITE)
cross(d, 238 * S, 222 * S, 88 * S, 62 * S, BRAND)
# price tag bottom-left of disc
tag = [(150 * S, 330 * S), (268 * S, 330 * S), (316 * S, 378 * S), (268 * S, 426 * S), (150 * S, 426 * S)]
d.polygon(tag, fill=TEAL)
d.ellipse([168 * S, 366 * S, 192 * S, 390 * S], fill=WHITE)
text(d, (242 * S, 378 * S), "원", 46 * S, WHITE, True, anchor="mm")
# magnifier overlapping bottom right
magnifier(d, 368 * S, 360 * S, 62 * S, (13, 60, 110), 26 * S, handle=58 * S)
img = img.resize((512, 512), Image.LANCZOS)
img.save(os.path.join(OUT, "app-icon-512.png"))

# ---------------- 2. Feature graphic 1024x500 ----------------
S = 2
W, H = 1024 * S, 500 * S
img = gradient(W, H, BRAND_L, BRAND_D)
d = ImageDraw.Draw(img, "RGBA")
for (cx, cy, r, a) in [(930, 30, 230, 26), (60, 490, 170, 20), (1024, 500, 200, 18)]:
    d.ellipse([(cx - r) * S, (cy - r) * S, (cx + r) * S, (cy + r) * S], fill=(255, 255, 255, a))

text(d, (64 * S, 78 * S), "비급여 진료비 조회", 62 * S, WHITE, True)
text(d, (66 * S, 168 * S), "병원별 가격 비교", 40 * S, (205, 226, 252), True)
d.line([66 * S, 238 * S, 150 * S, 238 * S], fill=(94, 234, 212), width=6 * S)
para(d, 66 * S, 262 * S, "건강보험심사평가원 공시 가격을 항목과 지역으로 찾아 비교합니다.", 24 * S, 500 * S, (225, 238, 253), lh=1.5)
# chips
x = 66 * S
for label in ["임플란트", "MRI", "도수치료"]:
    w = tw(d, label, 22 * S, True) + 36 * S
    rr(d, [x, 372 * S, x + w, 420 * S], 24 * S, fill=(255, 255, 255, 38), outline=(255, 255, 255, 110), width=2 * S)
    text(d, (x + w / 2, 396 * S), label, 22 * S, WHITE, True, anchor="mm")
    x += w + 14 * S

# right price-comparison card
box = [640 * S, 62 * S, 962 * S, 438 * S]
sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
ImageDraw.Draw(sh).rounded_rectangle([box[0], box[1] + 10 * S, box[2], box[3] + 10 * S], radius=28 * S, fill=(0, 0, 0, 70))
img.paste(Image.alpha_composite(img.convert("RGBA"), sh.filter(ImageFilter.GaussianBlur(12 * S))).convert("RGB"), (0, 0))
d = ImageDraw.Draw(img, "RGBA")
rr(d, box, 28 * S, fill=WHITE)
d.ellipse([672 * S, 92 * S, 732 * S, 152 * S], fill=CHIP)
cross(d, 702 * S, 122 * S, 17 * S, 13 * S, BRAND)
text(d, (748 * S, 94 * S), "치과임플란트(1치당)", 23 * S, INK, True)
text(d, (748 * S, 128 * S), "서울특별시 강남구", 20 * S, GRAY)
rows = [("한빛치과", "890,000원", 0.42, TEAL), ("서울미소치과", "1,100,000원", 0.62, BRAND), ("강남연세치과", "1,450,000원", 0.88, (148, 170, 196))]
y = 186 * S
for name, price, frac, col in rows:
    text(d, (676 * S, y), name, 21 * S, INK, True)
    text(d, (926 * S, y), price, 21 * S, RED if col == TEAL else INK, True, anchor="ra")
    rr(d, [676 * S, y + 36 * S, 926 * S, y + 50 * S], 7 * S, fill=(232, 238, 245))
    rr(d, [676 * S, y + 36 * S, 676 * S + 250 * S * frac, y + 50 * S], 7 * S, fill=col)
    y += 76 * S
text(d, (676 * S, 404 * S), "최저가부터 정렬해 한눈에 비교", 19 * S, GRAY)
img = img.resize((1024, 500), Image.LANCZOS)
img.save(os.path.join(OUT, "feature-graphic-1024x500.png"))

# ---------------- 3. Phone screenshots 1080x1920 ----------------
W, H = 1080, 1920

def base(active, title="비급여 진료비 조회", subtitle="건강보험심사평가원 공시 가격을 병원별로 비교합니다."):
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    # status bar + header
    d.rectangle([0, 0, W, 300], fill=BRAND)
    text(d, (48, 34), "9:41", 34, WHITE, True)
    # signal / battery marks
    for i in range(4):
        d.rectangle([880 + i * 22, 66 - i * 10, 894 + i * 22, 72], fill=WHITE)
    rr(d, [986, 40, 1044, 72], 8, outline=WHITE, width=3)
    d.rectangle([992, 46, 1028, 66], fill=WHITE)
    text(d, (W // 2, 118), title, 54, WHITE, True, anchor="ma")
    text(d, (W // 2, 196), subtitle, 31, (205, 226, 252), False, anchor="ma")
    # bottom nav
    d.rectangle([0, H - 150, W, H], fill=WHITE)
    d.line([0, H - 150, W, H - 150], fill=LINE, width=2)
    labels = ["조회", "결과", "즐겨찾기", "안내"]
    icons = ["search", "list", "star", "info"]
    for i, (lab, ic) in enumerate(zip(labels, icons)):
        cx = int(W * (i + 0.5) / 4)
        col = BRAND if i == active else (150, 160, 172)
        cy = H - 104
        if ic == "search":
            magnifier(d, cx - 6, cy - 6, 20, col, 7, handle=16)
        elif ic == "list":
            for j in range(3):
                d.line([cx - 26, cy - 20 + j * 20, cx + 26, cy - 20 + j * 20], fill=col, width=7)
        elif ic == "star":
            star(d, cx, cy, 28, col)
        else:
            d.ellipse([cx - 24, cy - 24, cx + 24, cy + 24], outline=col, width=6)
            text(d, (cx, cy), "i", 34, col, True, anchor="mm")
        text(d, (cx, H - 52), lab, 30, col, i == active, anchor="ma")
    return img, d

def star(d, cx, cy, r, color):
    import math
    pts = []
    for i in range(10):
        ang = -math.pi / 2 + i * math.pi / 5
        rad = r if i % 2 == 0 else r * 0.45
        pts.append((cx + rad * math.cos(ang), cy + rad * math.sin(ang)))
    d.polygon(pts, fill=color)

def card_title(d, x, y, s):
    text(d, (x, y), s, 40, INK, True)

def field(d, box, value, placeholder=False, chevron=False):
    rr(d, box, 16, fill=WHITE, outline=(200, 207, 214), width=2)
    text(d, (box[0] + 26, (box[1] + box[3]) // 2), value, 36, GRAY if placeholder else INK, False, anchor="lm")
    if chevron:
        cx, cy = box[2] - 42, (box[1] + box[3]) // 2
        d.line([cx - 14, cy - 8, cx, cy + 8, cx + 14, cy - 8], fill=GRAY, width=5)

def checkbox(d, x, y, checked):
    rr(d, [x, y, x + 44, y + 44], 10, fill=TEAL if checked else WHITE, outline=TEAL if checked else (190, 200, 212), width=3)
    if checked:
        d.line([x + 10, y + 23, x + 19, y + 33, x + 35, y + 12], fill=WHITE, width=6)

def badge(d, x, y, s, bg=CHIP, fg=BRAND):
    w = tw(d, s, 27, True) + 32
    rr(d, [x, y, x + w, y + 46], 23, fill=bg)
    text(d, (x + w / 2, y + 23), s, 27, fg, True, anchor="mm")
    return x + w

def example_note(d):
    text(d, (W // 2, H - 196), "화면의 병원명과 가격은 예시입니다.", 27, (140, 150, 162), False, anchor="ma")

# --- Screenshot 1: search + region ---
img, d = base(0)
d = shadow_card(img, [40, 340, 1040, 1010])
card_title(d, 76, 378, "1. 항목 찾기")
field(d, [76, 452, 800, 548], "임플란트")
rr(d, [824, 452, 1004, 548], 16, fill=BRAND)
text(d, (914, 500), "검색", 38, WHITE, True, anchor="mm")
items = [("치과임플란트(1치당)", "세부 항목 7개 전체 조회", True),
         ("치과임플란트 - Zirconia", "세부 항목", True),
         ("치과임플란트 - PFM", "세부 항목", False)]
y = 592
for name, sub, chk in items:
    rr(d, [76, y, 1004, y + 112], 20, fill=(219, 234, 254) if chk else WHITE, outline=BRAND if chk else LINE, width=2)
    checkbox(d, 108, y + 34, chk)
    text(d, (182, y + 18), name, 37, INK, True)
    text(d, (182, y + 66), sub, 29, GRAY)
    y += 132
d = shadow_card(img, [40, 1050, 1040, 1406])
card_title(d, 76, 1088, "2. 지역 선택")
text(d, (76, 1162), "시도", 32, GRAY)
text(d, (560, 1162), "시군구", 32, GRAY)
field(d, [76, 1212, 520, 1312], "서울특별시", chevron=True)
field(d, [560, 1212, 1004, 1312], "강남구", chevron=True)
rr(d, [40, 1450, 1040, 1570], 22, fill=RED)
text(d, (W // 2, 1510), "병원별 가격 조회", 44, WHITE, True, anchor="mm")
text(d, (W // 2, 1624), "항목과 지역을 고르면 공시 가격을 비교합니다.", 32, GRAY, False, anchor="ma")
example_note(d)
img.save(os.path.join(OUT, "screenshot-1-search-region.png"))

# --- Screenshot 2: results ---
img, d = base(1)
d = shadow_card(img, [40, 340, 1040, 560])
card_title(d, 76, 374, "조회 결과")
text(d, (76, 440), "치과임플란트(1치당) · 서울특별시 강남구", 33, GRAY)
text(d, (76, 492), "병원 42곳 · 공시 기준 2026년", 33, GRAY)
badge(d, 796, 380, "최저가 낮은 순")
hospitals = [
    ("한빛치과의원", "치과의원", "890,000원", "1,050,000원", "강남구 역삼동", True),
    ("서울미소치과의원", "치과의원", "1,100,000원", "1,300,000원", "강남구 삼성동", False),
    ("강남연세치과의원", "치과의원", "1,450,000원", "1,700,000원", "강남구 대치동", False),
    ("청담바른치과병원", "치과병원", "1,800,000원", "2,200,000원", "강남구 청담동", False),
]
y = 600
for name, kind, lo, hi, addr, lowest in hospitals:
    d = shadow_card(img, [40, y, 1040, y + 238])
    text(d, (76, y + 30), name, 42, INK, True)
    if lowest:
        badge(d, 76 + tw(d, name, 42, True) + 22, y + 32, "최저가", bg=(254, 226, 226), fg=RED)
    star(d, 972, y + 56, 30, (245, 176, 65) if lowest else (205, 213, 222))
    text(d, (76, y + 96), f"{kind} · {addr}", 32, GRAY)
    text(d, (76, y + 158), "최저", 31, GRAY)
    text(d, (156, y + 148), lo, 42, RED, True)
    text(d, (560, y + 158), "최고", 31, GRAY)
    text(d, (640, y + 148), hi, 42, INK, True)
    y += 266
example_note(d)
img.save(os.path.join(OUT, "screenshot-2-price-results.png"))

# --- Screenshot 3: favorites ---
img, d = base(2)
d = shadow_card(img, [40, 340, 1040, 520])
card_title(d, 76, 378, "즐겨찾기")
text(d, (76, 444), "자주 보는 병원과 항목을 모아 둡니다.", 33, GRAY)
favs = [
    ("한빛치과의원", "치과임플란트(1치당)", "890,000원부터", "강남구 역삼동"),
    ("서울튼튼정형외과의원", "도수치료", "70,000원부터", "서초구 서초동"),
    ("한빛영상의학과의원", "MRI - 뇌", "350,000원부터", "강남구 역삼동"),
]
y = 560
for name, item, price, addr in favs:
    d = shadow_card(img, [40, y, 1040, y + 300])
    star(d, 112, y + 66, 32, (245, 176, 65))
    text(d, (172, y + 36), name, 42, INK, True)
    text(d, (172, y + 100), item, 34, BRAND, True)
    text(d, (172, y + 152), addr, 32, GRAY)
    text(d, (1004, y + 196), price, 44, RED, True, anchor="ra")
    rr(d, [76, y + 216, 430, y + 282], 16, fill=CHIP)
    text(d, (253, y + 249), "가격 다시 조회", 32, BRAND, True, anchor="mm")
    y += 332
d = shadow_card(img, [40, y + 8, 1040, y + 138], fill=(255, 248, 230), outline=(240, 220, 170))
para(d, 76, y + 52, "가격은 공시 금액입니다. 진료 전에 병원에 전화로 다시 확인하세요.", 33, 920, (120, 90, 20), lh=1.45)
example_note(d)
img.save(os.path.join(OUT, "screenshot-3-favorites.png"))

# --- Screenshot 4: guide / source ---
img, d = base(3)
d = shadow_card(img, [40, 340, 1040, 900])
card_title(d, 76, 378, "꼭 확인하세요")
notes = [
    "이 가격은 건강보험심사평가원에 의료기관이 공시한 금액입니다.",
    "실제 진료비는 상태와 치료 범위에 따라 달라질 수 있습니다.",
    "진료 전에 병원에 전화로 꼭 다시 확인하세요.",
]
y = 456
for n in notes:
    d.ellipse([84, y + 16, 100, y + 32], fill=BRAND)
    y = para(d, 126, y, n, 36, 850, INK, lh=1.45) + 26
d = shadow_card(img, [40, 940, 1040, 1300])
card_title(d, 76, 978, "자료 출처")
para(d, 76, 1052, "건강보험심사평가원 비급여 진료비용 정보", 37, 920, INK, True, lh=1.45)
para(d, 76, 1140, "공시 기준년월은 조회 결과 화면에 표시됩니다. 이 도구는 개인 가격 비교용입니다.", 34, 920, GRAY, lh=1.5)
d = shadow_card(img, [40, 1340, 1040, 1690])
card_title(d, 76, 1378, "이렇게 씁니다")
steps = ["항목명을 검색해 고릅니다.", "시도와 시군구를 선택합니다.", "병원별 최저가와 최고가를 비교합니다."]
y = 1456
for i, s in enumerate(steps, 1):
    d.ellipse([76, y, 128, y + 52], fill=BRAND)
    text(d, (102, y + 26), str(i), 32, WHITE, True, anchor="mm")
    text(d, (156, y + 4), s, 36, INK)
    y += 72
example_note(d)
img.save(os.path.join(OUT, "screenshot-4-guide-source.png"))

for f in sorted(os.listdir(OUT)):
    p = os.path.join(OUT, f)
    im = Image.open(p)
    print(f, im.size, im.mode, os.path.getsize(p))
