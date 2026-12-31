"""Makes the pictures for the street outside: python art/outside.py public/models/outside"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from textures import N, noise, normal, ramp, rgb, text_font

out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True); r = np.random.default_rng(31)
def write(a, name, size=N, quality=84): im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)); (im.resize((size, size), Image.LANCZOS) if size != im.width else im).save(out / name, quality=quality)

# grass: thousands of short blades over a mottled lawn, wrapped at the edges
im = Image.fromarray((ramp(.5 + noise(1.7) * .16, '#2f4a1f', '#4c6a2b', '#6d8a3a') * 255).astype(np.uint8)); d = ImageDraw.Draw(im); tones = ['#5d7d33', '#7d9a45', '#466427', '#93a94f', '#39551f', '#a3a75a']
for _ in range(52000):
    x, y = r.uniform(0, N, 2); a = r.uniform(0, 6.28); l = r.uniform(5, 15); c = tones[int(r.choice(6, p=[.28, .24, .22, .12, .1, .04]))]
    for ox in (0, N) if x < 16 else (0,):
        for oy in (0, N) if y < 16 else (0,): d.line([(x + ox, y + oy), (x + ox + np.cos(a) * l, y + oy + np.sin(a) * l)], fill=c, width=1 + int(r.random() < .3))
im.save(out / 'grass.jpg', quality=84)

# asphalt: grit, worn wheel paths and a few sealed cracks
grit = noise(.25); base = .30 + grit * .035 + noise(1.8) * .022; speck = np.clip(noise(.1) - 2.1, 0, 1) * .35; write(np.repeat((base + speck)[..., None], 3, 2) * rgb('#fbf7f0'), 'asphalt.jpg')

# paving: staggered slabs with joints
slab, height = np.zeros((N, N)), np.zeros((N, N)); rows, cols = 6, 4; h, w = N / rows, N / cols; y, x = np.indices((N, N)); row = (y / h).astype(int); shift = (row % 2) * w / 2; column = ((x + shift) / w).astype(int) % cols
tone = r.normal(0, .045, (rows, cols))[row, column]; fy, fx = y % h, (x + shift) % w; joint = np.minimum.reduce([fy, h - fy, fx, w - fx]) < 3.2
stone = np.clip(.64 + tone + noise(.7) * .03 + noise(1.8) * .02, 0, 1); stone[joint] *= .55; write(stone[..., None] * rgb('#fff6e6'), 'paving.jpg')

# hedge and tree crowns
def leafy(size, count, alpha, tones, scale):
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0) if alpha else (24, 38, 16, 255)); order = np.linspace(.45, 1.12, count)
    for i in range(count):
        a = r.uniform(0, 6.28); rad = np.sqrt(r.random()) * size * .36 if alpha else 0; cx, cy = (size / 2 + np.cos(a) * rad, size / 2 + np.sin(a) * rad) if alpha else r.uniform(0, size, 2); L = scale * r.uniform(.7, 1.25); W = L * .46; t = r.uniform(0, 6.28); c = np.clip(rgb(tones[int(r.integers(len(tones)))]) * order[i] * r.uniform(.85, 1.15), 0, 1)
        s = np.linspace(0, 1, 9); half = W / 2 * np.sin(np.pi * s ** .8); px = np.r_[s * L, s[::-1] * L] - L / 2; py = np.r_[half, -half[::-1]]
        for ox in (0,) if alpha else (-size, 0, size):
            for oy in (0,) if alpha else (-size, 0, size):
                q = np.stack([cx + ox + px * np.cos(t) - py * np.sin(t), cy + oy + px * np.sin(t) + py * np.cos(t)], 1)
                if q.max() < 0 or q.min() > size: continue
                d = ImageDraw.Draw(im); d.polygon([tuple(v) for v in q], fill=tuple(int(v * 255) for v in c) + (255,)); m = q[:9] * .5 + q[17:8:-1] * .5; d.line([tuple(m[0]), tuple(m[-1])], fill=tuple(int(min(1, v * 1.25) * 255) for v in c) + (255,), width=1)
    return im
leafy(512, 330, True, ['#4f7a2e', '#6b9440', '#3d6427', '#86a84c', '#5b8436'], 58).save(out / 'leaves.webp', quality=82)
leafy(512, 330, True, ['#b5702a', '#c98b35', '#9a5426', '#d6a144', '#8f6a2c'], 58).save(out / 'leaves2.webp', quality=82)
leafy(512, 2600, False, ['#3f6228', '#56803a', '#2f4f20', '#6b9344'], 34).convert('RGB').save(out / 'hedge.jpg', quality=84)

# bark
fibre = noise(1.0, 8, 1); write(ramp(.45 + fibre * .16 - np.clip(noise(.8, 9, 1) - .7, 0, 1) * .5, '#2b2019', '#5b4838', '#85705a'), 'bark.jpg', 256)

# clouds, seamless
c = noise(1.9, 1, 2.2, 2); write(np.repeat(np.clip(.5 + c * .22, 0, 1)[..., None], 3, 2), 'clouds.jpg', 1024, 88)

# house fronts: four bays by four floors, 14 m wide and 13 m high
def front(name, wall, frame, kind, trim):
    S, bay = 1024, 256; g = noise(.6) * .02 + noise(1.8) * .022
    a = np.ones((S, S, 3)) * rgb(wall) * (1 + g[..., None] * 1.6)
    if kind == 'brick':
        y, x = np.indices((S, S)); row = y // 8; bx = (x + (row % 2) * 11) // 22; tone = r.normal(0, .07, (S // 8 + 1, 50))[row, bx % 50]; a *= (1 + tone)[..., None]; m = (y % 8 == 0) | ((x + (row % 2) * 11) % 22 == 0); a[m] = a[m] * .5 + rgb('#c9beae') * .42
    if kind == 'panel': a[:, ::128] *= .72; a[::256] *= .72
    im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)); d = ImageDraw.Draw(im, 'RGBA'); px = lambda c, k=1: tuple(int(v * 255) for v in np.clip(rgb(c) * k, 0, 1)); sky = [px('#7f9fb6'), px('#a9c0cc'), px('#5a7388')]
    for f in range(4):
        d.rectangle([0, f * bay + 244, S, f * bay + 252], fill=px(trim)); d.rectangle([0, f * bay + 252, S, f * bay + 255], fill=(0, 0, 0, 70))
        for b in range(4):
            x0, x1, y0, y1 = (b * bay + 26, b * bay + 230, f * bay + 30, f * bay + 214) if kind == 'panel' else (b * bay + 66, b * bay + 190, f * bay + 40, f * bay + 214)
            d.rectangle([x0 - 9, y0 - 12, x1 + 9, y1 + 8], fill=px(trim)); d.rectangle([x0 - 2, y0 - 2, x1 + 2, y1 + 2], fill=px(frame, .8)); d.rectangle([x0 - 14, y1 + 8, x1 + 14, y1 + 16], fill=px(trim, 1.08)); d.rectangle([x0 - 14, y1 + 16, x1 + 14, y1 + 21], fill=(0, 0, 0, 80))
            pane = np.zeros((y1 - y0, x1 - x0, 3)); t = np.linspace(0, 1, y1 - y0)[:, None, None]; pane[:] = np.array(sky[int(r.integers(3))]) / 255 * (1 - t) + np.array(px('#39444d')) / 255 * t; u = np.linspace(0, 1, x1 - x0)[None, :]; band = np.clip(1 - np.abs((u + t[..., 0] * .45) - r.uniform(.3, 1.1)) * 7, 0, 1); pane += band[..., None] * .16
            if r.random() < .16: pane = pane * .45 + rgb('#f2c777') * .5
            im.paste(Image.fromarray((np.clip(pane, 0, 1) * 255).astype(np.uint8)), (x0, y0)); d.rectangle([x0, y0, x1, y0 + 9], fill=(10, 14, 20, 120)); d.rectangle([x0, y0, x0 + 5, y1], fill=(10, 14, 20, 80)); pick = r.random()
            if pick < .35: d.rectangle([x0 + 3, y0 + 4, x1 - 3, y0 + int(r.uniform(.2, .7) * (y1 - y0))], fill=(238, 231, 214, 165))
            elif pick < .6: w = int((x1 - x0) * .2); [d.rectangle([q, y0 + 4, q + w, y1 - 3], fill=(226, 214, 196, 150)) for q in (x0 + 3, x1 - 3 - w)]
            mid = (x0 + x1) // 2; d.rectangle([mid - 3, y0, mid + 3, y1], fill=px(frame)); d.rectangle([x0, y0 + (y1 - y0) // 3, x1, y0 + (y1 - y0) // 3 + 5], fill=px(frame)); d.rectangle([x0, y0, x1, y1], outline=px(frame), width=5)
            if kind == 'stucco' and (b + f) % 2: d.rectangle([x0 - 22, y1 - 42, x1 + 22, y1 - 38], fill=px('#23262b')); [d.rectangle([q, y1 - 40, q + 2, y1 + 8], fill=px('#23262b')) for q in range(x0 - 22, x1 + 22, 11)]; d.rectangle([x0 - 24, y1 + 6, x1 + 24, y1 + 14], fill=px(trim, .8))
    im.filter(ImageFilter.GaussianBlur(.5)).save(out / name, quality=84)
front('front0.jpg', '#96503c', '#f0ebe0', 'brick', '#d9cfbd'); front('front1.jpg', '#d9c7a2', '#3a3f45', 'stucco', '#eee4cf'); front('front2.jpg', '#7f8a92', '#22272d', 'panel', '#9fa9b0'); front('front3.jpg', '#6d4236', '#1f2a2c', 'brick', '#b7a68e')

# street level: four shops, 28 m by 4 m
im = Image.new('RGB', (2048, 292), '#3b3e42'); d = ImageDraw.Draw(im, 'RGBA'); shops = [('Corner Bakery', '#274a3c', '#c9553d'), ('Second Chapter Books', '#5b2a2a', '#e0c27a'), ('Fern & Pot', '#2c4a63', '#7fa463'), ('Hill Hardware', '#7a5a24', '#d8d2c4')]
for i, (name, board, cloth) in enumerate(shops):
    x = i * 512; d.rectangle([x, 0, x + 511, 292], fill=board); d.rectangle([x + 10, 14, x + 501, 66], fill=tuple(int(v * 255) for v in rgb(board) * .72)); d.text((x + 256, 40), name, fill='#f3e6c8', font=text_font(34), anchor='mm')
    for k, (a, b) in enumerate(((16, 300), (400, 496))):
        g = np.linspace(0, 1, 176)[:, None, None]; pane = np.ones((176, b - a, 3)) * (rgb('#f0c98a') * (1 - g) * .75 + rgb('#4a3a2c') * g + .06); im.paste(Image.fromarray((np.clip(pane, 0, 1) * 255).astype(np.uint8)), (x + a, 86))
        for s in range(3): y = 140 + s * 44; d.rectangle([x + a + 4, y + 26, x + b - 4, y + 30], fill=(60, 42, 28, 255)); [d.rectangle([q, y + 26 - int(r.integers(8, 24)), q + int(r.integers(7, 15)), y + 26], fill=tuple(int(v) for v in r.integers(70, 230, 3)) + (255,)) for q in range(x + a + 8, x + b - 16, 17)]
        d.polygon([(x + a + 20, 262), (x + a + 90, 86), (x + a + 130, 86), (x + a + 60, 262)], fill=(255, 255, 255, 26)); d.rectangle([x + a, 86, x + b, 262], outline='#191b1e', width=6)
    d.rectangle([x + 312, 78, x + 388, 286], fill=tuple(int(v * 255) for v in rgb(board) * 1.35)); d.rectangle([x + 322, 90, x + 378, 210], fill='#8fa6b0'); d.ellipse([x + 372, 222, x + 380, 230], fill='#d9b45c')
    for q in range(12, 500, 40): d.polygon([(x + q, 72), (x + q + 20, 72), (x + q + 22, 108), (x + q - 2, 108)], fill=cloth); d.polygon([(x + q + 20, 72), (x + q + 40, 72), (x + q + 42, 108), (x + q + 22, 108)], fill='#f2ead8')
im.save(out / 'shops.jpg', quality=85)
