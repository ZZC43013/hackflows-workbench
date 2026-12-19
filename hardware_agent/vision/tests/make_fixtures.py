"""Generate synthetic PCB fixtures for offline and live visual-analysis tests.

Run: python vision/tests/make_fixtures.py
The images are deliberately simple but resemble camera views of a hardware
bench (green PCB, components, wiring).  The "burn" fixture adds a charred area,
discoloration and smoke-like wisps so the anomaly is visually obvious.
"""
from __future__ import annotations

import random
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent / "fixtures"
random.seed(7)


def rounded_board(draw, box, fill, outline):
    draw.rounded_rectangle(box, radius=26, fill=fill, outline=outline, width=4)


def draw_traces(draw, x0, y0, x1, y1):
    color = (26, 92, 54)
    for _ in range(30):
        x = random.randint(x0 + 30, x1 - 120)
        y = random.randint(y0 + 30, y1 - 40)
        w = random.randint(30, 150)
        h = random.choice([4, 6, 8])
        draw.line([(x, y), (x + w, y)], fill=color, width=h)
        draw.line([(x + w, y), (x + w, y + random.randint(20, 80))], fill=color, width=h)
        draw.ellipse([x - 5, y - 5, x + 5, y + 5], outline=(210, 178, 80), width=2)
    for _ in range(20):
        x = random.randint(x0 + 20, x1 - 20)
        y = random.randint(y0 + 20, y1 - 20)
        draw.ellipse([x - 3, y - 3, x + 3, y + 3], fill=(206, 180, 92))


def draw_chip(draw, box, label=""):
    x0, y0, x1, y1 = box
    draw.rounded_rectangle([x0 - 14, y0 - 7, x1 + 14, y1 + 7], radius=4, fill=(28, 30, 33), outline=(80, 84, 88), width=2)
    for x in range(x0 - 8, x1 + 8, 18):
        draw.rectangle([x, y0 - 13, x + 9, y0 - 2], fill=(205, 208, 210))
        draw.rectangle([x, y1 + 2, x + 9, y1 + 13], fill=(205, 208, 210))
    draw.rectangle(box, fill=(34, 36, 39), outline=(88, 92, 96), width=3)
    draw.ellipse([x0 + 10, y0 + 10, x0 + 22, y0 + 22], fill=(70, 74, 78))
    if label:
        draw.text((x0 + 30, y0 + 14), label, fill=(198, 202, 206))


def draw_capacitor(draw, cx, cy, w=58, h=110, vented=False):
    draw.rounded_rectangle([cx - w // 2, cy - h // 2, cx + w // 2, cy + h // 2], radius=12, fill=(30, 64, 120), outline=(150, 170, 200), width=2)
    draw.rectangle([cx - w // 2 + 4, cy - h // 2 + 2, cx - w // 2 + 18, cy + h // 2 - 2], fill=(220, 226, 236))
    draw.ellipse([cx - w // 2, cy - h // 2 - 6, cx + w // 2, cy - h // 2 + 12], fill=(198, 204, 212), outline=(120, 128, 136))
    draw.line([(cx - w // 2 + 8, cy - h // 2 + 2), (cx + w // 2 - 8, cy - h // 2 + 2)], fill=(150, 40, 36), width=3)
    if vented:
        draw.line([(cx - w // 2 + 12, cy - h // 2 + 8), (cx + 4, cy - h // 2 + 40)], fill=(18, 18, 18), width=5)
        draw.line([(cx + w // 2 - 12, cy - h // 2 + 8), (cx - 4, cy - h // 2 + 44)], fill=(18, 18, 18), width=5)
        draw.rectangle([cx - 25, cy - h // 2 + 4, cx + 25, cy + 8], fill=(42, 26, 14), outline=(88, 54, 24))


def draw_wire(draw, points, color, width=9, loose=False):
    draw.line(points, fill=color, width=width, joint="curve")
    if loose:
        x, y = points[-1]
        draw.ellipse([x - 8, y - 8, x + 8, y + 8], fill=(210, 174, 72), outline=(90, 70, 20), width=2)


def base_image(with_burn: bool) -> Image.Image:
    image = Image.new("RGB", (1024, 768), (39, 42, 45))
    draw = ImageDraw.Draw(image)
    # bench mat backdrop
    for y in range(768):
        shade = 36 + (y // 12)
        draw.line([(0, y), (1024, y)], fill=(shade + 2, shade + 4, shade + 6))
    draw.rectangle([0, 0, 1024, 18], fill=(25, 27, 29))
    # wooden table edge
    draw.rectangle([0, 722, 1024, 768], fill=(74, 52, 32))
    draw.line([(0, 722), (1024, 722)], fill=(104, 78, 48), width=3)

    rounded_board(draw, (80, 80, 928, 690), (18, 92, 52), (110, 180, 120))
    draw_traces(draw, 80, 80, 928, 690)

    # connectors / headers
    draw.rectangle([120, 540, 320, 600], fill=(28, 32, 40), outline=(130, 138, 150), width=3)
    for x in range(136, 316, 22):
        draw.rectangle([x, 548, x + 10, 592], fill=(210, 176, 70))
    draw.rectangle([720, 110, 880, 168], fill=(220, 224, 230), outline=(120, 126, 134), width=3)
    for x in range(732, 872, 18):
        draw.rectangle([x, 118, x + 9, 154], fill=(60, 64, 70))
    draw.rectangle([690, 520, 880, 620], fill=(25, 40, 70), outline=(86, 104, 138), width=3)
    for x in range(706, 872, 22):
        draw.ellipse([x, 544, x + 12, 556], fill=(196, 199, 203))
        draw.ellipse([x, 578, x + 12, 590], fill=(196, 199, 203))

    # main chips
    draw_chip(draw, (380, 240, 560, 400), "U1")
    draw_chip(draw, (610, 250, 700, 350), "U2")
    draw_chip(draw, (330, 470, 420, 530), "U3")
    for x in [605, 660, 715, 770]:
        draw_capacitor(draw, x, 440, 52, 96, vented=False)
    draw_capacitor(draw, 520, 470, 62, 106, vented=with_burn)

    # small passives
    for _ in range(40):
        x = random.randint(120, 880)
        y = random.choice([110, 130, 150, 620, 640])
        if 720 <= x <= 880 and y < 180:
            continue
        draw.rectangle([x, y, x + 26, y + 11], fill=(176, 148, 88), outline=(90, 74, 44))

    # wires leaving the board
    draw_wire(draw, [(330, 600), (360, 650), (430, 700), (540, 740)], (198, 40, 38), 9)
    draw_wire(draw, [(520, 600), (600, 660), (720, 700), (860, 730)], (28, 28, 30), 10)
    draw_wire(draw, [(700, 620), (760, 660), (800, 720)], (216, 176, 36), 8)

    if with_burn:
        # charred area and brown discoloration around the vented capacitor
        draw.ellipse([462, 466, 632, 600], fill=(63, 40, 22))
        draw.ellipse([488, 486, 606, 588], fill=(29, 19, 12))
        draw.ellipse([506, 500, 588, 574], fill=(9, 8, 8))
        draw.line([(538, 512), (576, 560)], fill=(122, 66, 28), width=6)
        draw.line([(580, 498), (548, 566)], fill=(96, 52, 24), width=5)
        # curling smoke-like wisps rising above the board
        for index in range(5):
            xs = 540 + index * 9
            pts = []
            for step in range(12):
                pts.append((xs + (10 if step % 2 else -10), 500 - step * 17))
            draw.line(pts, fill=(190 + index * 4, 194 + index * 4, 200 + index * 4), width=12)
        # another dark spot near U3
        draw.ellipse([360, 522, 398, 552], fill=(18, 12, 8))
        draw.ellipse([368, 528, 390, 546], fill=(90, 48, 20))

    # gentle photographic feel
    image = image.filter(ImageFilter.GaussianBlur(0.6))
    # add fine grain
    noise = Image.effect_noise((1024, 768), 12).convert("L")
    image = Image.blend(image, Image.merge("RGB", (noise, noise, noise)), 0.012)
    return image


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    base_image(False).save(OUT / "pcb_normal.jpg", quality=88)
    base_image(True).save(OUT / "pcb_burn.jpg", quality=88)
    print("wrote", OUT)


if __name__ == "__main__":
    main()
