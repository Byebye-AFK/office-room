"""Makes the tileable surface pictures: colour, normal and roughness."""
import json
import numpy as np
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

N = 1024
rng = np.random.default_rng(7)

def noise(power=1.6, sx=1.0, sy=1.0, low=1, n=N):
    """Seamless cloudy noise, mean 0, spread 1. sx/sy stretch it."""
    f = np.fft.fftfreq(n) * n
    r = np.hypot(f[:, None] * sy, f[None, :] * sx); r[0, 0] = 1
    spectrum = np.fft.fft2(rng.normal(size=(n, n))) / r ** power
    spectrum[(r < low)] = 0
    out = np.fft.ifft2(spectrum).real
    return (out - out.mean()) / out.std()

def rgb(h): return np.array([int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)])
def ramp(t, *stops):
    t = np.clip(t, 0, 1)[..., None] * (len(stops) - 1); i = np.minimum(t.astype(int), len(stops) - 2); c = np.array([rgb(s) for s in stops])
    return c[i[..., 0]] * (1 - (t - i)) + c[i[..., 0] + 1] * (t - i)

def normal(height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength; dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack([-dx, dy, np.ones_like(height)]); n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n * .5 + .5

def save(out, name, color, height=None, strength=1.0, size=1024):
    def write(a, file, q):
        im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)); im = im.resize((size, size), Image.LANCZOS) if size != im.width else im; im.save(out / file, quality=q)
    write(color, f'{name}.jpg', 88)
    if height is not None: write(normal(height, strength), f'{name}_n.jpg', 86)

def grain(seed_shift=0, sx=1.0, sy=14.0):
    # long fibres along x, with slow waves so the figure isn't ruler-straight
    wave = noise(2.4, 1, 3, 1) * 5; y = np.arange(N)[:, None] + wave
    fibre = noise(.9, sy, 1, 2); idx = (y.astype(int)) % N
    fibre = np.take_along_axis(fibre, idx, 0)
    rings = np.sin((y / N * 2 * np.pi * 7) + noise(2, 1, 2, 1) * 2.2)
    pores = np.clip(noise(.35, 40, 1, 6) - 1.1, 0, 2)
    return fibre, rings, pores

def planks(tones, rows=6, gap=1.6):
    fibre, rings, pores = grain()
    shade, height = np.zeros((N, N)), np.zeros((N, N)); w = N // rows
    out = np.zeros((N, N, 3))
    for r in range(rows):
        ys = slice(r * w, (r + 1) * w if r < rows - 1 else N); cut = int(rng.integers(0, N)); tone = rng.normal(0, .13, 2); roll = rng.integers(0, N, 2)
        for half in range(2):
            xs = (np.arange(N // 2) + cut + half * N // 2) % N
            block = lambda a: np.roll(np.roll(a, roll[half], 0), roll[1 - half], 1)[ys][:, xs]
            t = .5 + block(fibre) * .10 + block(rings) * .07 + tone[half] - block(pores) * .10
            out[np.ix_(np.arange(N)[ys], xs)] = ramp(t, *tones); height[np.ix_(np.arange(N)[ys], xs)] = block(fibre) * .12 - block(pores) * .35 + tone[half]
        edge = np.minimum(np.arange(w if r < rows - 1 else N - r * w), np.arange(w if r < rows - 1 else N - r * w)[::-1]); dark = np.clip(1 - edge / gap, 0, 1)[:, None]
        out[ys] *= 1 - dark[..., None] * .55; height[ys] -= dark * 5
        for half in range(2):
            col = (cut + half * N // 2) % N
            for k in range(2): out[ys, (col + k) % N] *= .5; height[ys, (col + k) % N] -= 4
    return out, height

def weave(threads=64):
    a = np.arange(N) / N * threads * 2 * np.pi; over = np.sin(a[:, None] / 2 * 1) * 0
    u, v = np.meshgrid(np.arange(N), np.arange(N)); c = N / threads; cu, cv = (u // c).astype(int), (v // c).astype(int); fu, fv = (u % c) / c, (v % c) / c
    warp = (cu + cv) % 2 == 0
    return np.where(warp, np.sin(fu * np.pi) ** .6 * (.6 + .4 * np.sin(fv * np.pi)), np.sin(fv * np.pi) ** .6 * (.6 + .4 * np.sin(fu * np.pi)))

def cells(count, jitter=1.0):
    pts = (np.stack(np.meshgrid(np.arange(count), np.arange(count)), -1).reshape(-1, 2) + .5 + rng.uniform(-.5, .5, (count * count, 2)) * jitter) / count * N
    from scipy.spatial import cKDTree
    tile = np.concatenate([pts + [dx * N, dy * N] for dx in (-1, 0, 1) for dy in (-1, 0, 1)])
    d, i = cKDTree(tile).query(np.stack(np.meshgrid(np.arange(N), np.arange(N)), -1).reshape(-1, 2), k=2, workers=-1)
    return d.reshape(N, N, 2) / (N / count), (i[:, 0] % len(pts)).reshape(N, N)

def text_font(size, bold=True):
    for f in (f'/usr/share/fonts/truetype/dejavu/DejaVuSans{"-Bold" if bold else ""}.ttf', f'/usr/share/fonts/truetype/liberation/LiberationSans-{"Bold" if bold else "Regular"}.ttf'):
        if Path(f).exists(): return ImageFont.truetype(f, size)
    return ImageFont.load_default(size)

def make(out):
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    c, h = planks(['#5d3c22', '#8a6039', '#a87d50', '#bf9768'], 6); save(out, 'oak', c, h, .9)
    fibre, rings, pores = grain(); t = .5 + fibre * .12 + rings * .06 - pores * .10
    save(out, 'walnut', ramp(t, '#3a271b', '#50382a', '#674a37', '#7d5d47'), fibre * .1 - pores * .4, .5)
    save(out, 'maple', ramp(.5 + fibre * .10 + rings * .06 - pores * .05, '#a98456', '#c4a072', '#d8b98d'), fibre * .1 - pores * .3, .4)
    loops = noise(.15, 1, 1, 90); big = noise(1.8); tile = np.indices((N, N)) // (N // 2); turn = (tile.sum(0) % 2)
    stripe = np.where(turn, noise(.5, 12, 1, 8), noise(.5, 1, 12, 8))
    c = ramp(.5 + loops * .12 + stripe * .10 + big * .03 + (turn - .5) * .07, '#24292e', '#3b434a', '#545d64', '#6b747a'); save(out, 'carpet', c, loops * .7 + stripe * .4, .9)
    w = weave(72); c = ramp(.35 + w * .4 + noise(.2) * .07, '#8d8d8d', '#d5d5d5', '#ffffff'); save(out, 'fabric', c, w * 2.2, 1.2, 512)
    (d, _) = cells(46); crease = np.clip((d[..., 1] - d[..., 0]) * 3.2, 0, 1); save(out, 'leather', ramp(.55 + crease * .3 + noise(1.5) * .06, '#8a8a8a', '#e0e0e0', '#ffffff'), crease * 2.2 + noise(1) * .15, 1.0, 512)
    cloud, fine = noise(1.9), noise(.6); pits = np.clip(noise(.9, low=20) - 2.0, 0, 1)
    save(out, 'concrete', ramp(.5 + cloud * .12 + fine * .05 - pits * .5, '#4f4f4d', '#7d7c78', '#a3a19b'), fine * .25 - pits * 3, .7)
    save(out, 'plaster', np.clip(np.ones((N, N, 3)) * .93 + (cloud * .008 + fine * .012)[..., None], 0, 1), noise(.8, low=12) * .6, .5, 512)
    # painted brick, 8 courses by 4 bricks
    c = np.ones((N, N)); bh, bw = N // 12, N // 4; y, x = np.indices((N, N)); row = y // bh; xo = (x + (row % 2) * bw // 2) % N; e = np.minimum(np.minimum(y % bh, bh - y % bh), np.minimum(xo % bw, bw - xo % bw)); bump = np.clip(e / 7, 0, 1) ** .6
    each = rng.normal(0, 1, (13, 5))[np.minimum(row, 12), xo // bw]
    save(out, 'brick', ramp(.45 + bump * .22 + each * .05 + fine * .05 + cloud * .04, '#6f6e6a', '#a9a7a1', '#d3d0c8'), bump * 7 + fine * .8 + each * .5, .8)
    # acoustic ceiling tile
    p = np.clip(noise(.3, low=60) - 1.35, 0, 1); edge = np.minimum(np.minimum(x, N - x), np.minimum(y, N - y)); rim = np.clip(1 - edge / 10, 0, 1)
    save(out, 'ceiling', np.clip(np.ones((N, N, 3)) * .90 - p[..., None] * .35 - rim[..., None] * .10, 0, 1), -p * 3 - rim * 3, .7, 512)
    # rug: soft geometric pattern
    u, v = x / N * 6, y / N * 6; k = np.abs((u % 1) - .5) + np.abs((v % 1) - .5); lines = np.exp(-((k - .33) / .035) ** 2) + np.exp(-((k - .15) / .03) ** 2)
    save(out, 'rug', ramp(.25 + lines * .6 + loops * .05 + big * .04, '#7c2f28', '#93443a', '#d9c6a6', '#e9dcc3'), loops + lines * .4, .9)
    brushed = noise(.4, 60, 1, 4); save(out, 'steel', ramp(.5 + brushed * .08, '#8b8d90', '#b4b6b9', '#d0d2d4'), brushed * .3, .4, 512)
    art(out); print('textures ready')

def art(out):
    # three abstract prints
    for i, (ground, shapes) in enumerate([('#e9e2d2', ['#1f3a4d', '#c8553d', '#e3a857']), ('#20303a', ['#d9c6a6', '#6d8f8a', '#c8553d']), ('#dfe3df', ['#2f5d50', '#d08a2e', '#1c2333'])]):
        im = Image.new('RGB', (768, 1024), ground); d = ImageDraw.Draw(im); r = np.random.default_rng(i + 3)
        for k in range(9):
            x, y, s = r.integers(60, 700), r.integers(80, 940), r.integers(90, 330); col = shapes[k % 3]
            [lambda: d.ellipse([x - s, y - s, x + s, y + s], fill=col), lambda: d.pieslice([x - s, y - s, x + s, y + s], int(r.integers(0, 4) * 90), int(r.integers(0, 4) * 90 + 180), fill=col), lambda: d.rectangle([x - s // 3, y - s, x + s // 3, y + s], fill=col)][k % 3]()
        a = np.asarray(im).astype(float) / 255; a = np.clip(a + noise(.4)[:1024, :768, None] * .018, 0, 1); Image.fromarray((a * 255).astype(np.uint8)).save(out / f'art{i}.jpg', quality=88)
    # whiteboard with a hand-drawn plan
    im = Image.new('RGB', (1536, 768), '#f7f8f8'); d = ImageDraw.Draw(im); r = np.random.default_rng(5); f = text_font(38, False)
    def box(x, y, w, h, t, c='#25405e'):
        j = lambda: int(r.integers(-3, 4)); d.line([(x + j(), y + j()), (x + w + j(), y + j()), (x + w + j(), y + h + j()), (x + j(), y + h + j()), (x + j(), y + j())], fill=c, width=5, joint='curve'); d.text((x + 20, y + h / 2 - 22), t, fill=c, font=f)
    box(80, 90, 260, 110, 'Brief'); box(480, 90, 300, 110, 'Split work'); box(930, 40, 260, 100, 'Build'); box(930, 190, 260, 100, 'Test'); box(1270, 110, 210, 110, 'Merge', '#a8321f')
    for a, b in [((345, 145), (475, 145)), ((785, 135), (925, 95)), ((785, 155), (925, 235)), ((1195, 95), (1265, 150)), ((1195, 235), (1265, 185))]: d.line([a, b], fill='#25405e', width=5); d.ellipse([b[0] - 9, b[1] - 9, b[0] + 9, b[1] + 9], fill='#25405e')
    for i, t in enumerate(['This week', '- login page', '- faster search', '- tidy the tests', '- release notes']): d.text((90, 330 + i * 66), t, fill='#a8321f' if i == 0 else '#2c2c2c', font=text_font(42, i == 0))
    for i in range(6): h = int(60 + i * 38 + r.integers(-20, 30)); d.rectangle([760 + i * 95, 690 - h, 820 + i * 95, 690], outline='#2f7d4f', width=5)
    d.line([(735, 692), (1360, 692)], fill='#2c2c2c', width=5); im.save(out / 'whiteboard.jpg', quality=88)
    # cork board with notes
    a = ramp(.5 + noise(.5) * .16, '#7d5632', '#a87a4b', '#c79a68'); im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).resize((1024, 640)); d = ImageDraw.Draw(im)
    for k in range(17):
        x, y = int(r.integers(30, 880)), int(r.integers(30, 510)); w = int(r.integers(80, 150)); h = int(w * r.uniform(.75, 1.3)); c = ['#f6e27a', '#f3a6a0', '#a9d3e6', '#fbfaf5', '#b9dba8'][k % 5]; d.rectangle([x + 4, y + 5, x + w + 4, y + h + 5], fill='#5e4026'); d.rectangle([x, y, x + w, y + h], fill=c)
        for l in range(3, int(h / 16)): d.line([(x + 10, y + l * 16), (x + w - int(r.integers(12, 50)), y + l * 16)], fill='#5b5b5b', width=2)
        d.ellipse([x + w // 2 - 6, y + 3, x + w // 2 + 6, y + 15], fill='#b3261e')
    im.save(out / 'cork.jpg', quality=88)
    # code on a monitor, and a sheet of paper
    im = Image.new('RGB', (1024, 576), '#12161d'); d = ImageDraw.Draw(im); d.rectangle([0, 0, 1024, 34], fill='#1c222c'); d.rectangle([0, 34, 170, 576], fill='#171c25')
    for l in range(27):
        y = 52 + l * 19; x = 200 + int(r.integers(0, 4)) * 28; d.rectangle([182, y + 3, 190, y + 9], fill='#3a4557')
        if l < 22: d.rectangle([18, 50 + l * 22, 18 + int(r.integers(50, 130)), 57 + l * 22], fill='#4a566a')
        for _ in range(int(r.integers(1, 6))): w = int(r.integers(20, 110)); d.rectangle([x, y, x + w, y + 9], fill=['#7fb3d9', '#c792ea', '#c3e88d', '#f0b36b', '#8b98ad'][int(r.integers(0, 5))]); x += w + 10
    im.save(out / 'code.jpg', quality=88)
    im = Image.new('RGB', (512, 724), '#f5f3ec'); d = ImageDraw.Draw(im); d.text((48, 44), 'Project brief', fill='#222', font=text_font(34))
    for l in range(22): d.rectangle([48, 120 + l * 25, 48 + int(r.integers(260, 416)) - (170 if l % 6 == 5 else 0), 126 + l * 25], fill='#8d8b86')
    im.save(out / 'paper.jpg', quality=88)
    im = Image.new('RGB', (512, 640), '#fdfdfb'); d = ImageDraw.Draw(im); d.rectangle([0, 0, 512, 110], fill='#a63d2f'); d.text((40, 28), 'December', fill='#fff', font=text_font(48))
    for i in range(31): d.text((34 + (i + 1) % 7 * 66, 150 + (i + 1) // 7 * 90), str(i + 1), fill='#333', font=text_font(30, False))
    im.save(out / 'calendar.jpg', quality=88)

def books(out):
    r = np.random.default_rng(5)
    # books: a strip of spines. spines.json says where each begins and ends, so that single books can be cut from it
    W, H = 4096, 640; im = Image.new('RGB', (W, H), '#15110e'); d = ImageDraw.Draw(im); x = 0; spines = []
    tones = ['#6b2a24', '#22364a', '#c9b48a', '#2f4a3c', '#8a6a3a', '#3b2f4a', '#d8d2c4', '#26272b', '#9a4a2f', '#4a5a66', '#7a1f2b', '#1f4f52', '#b9862f', '#e6e1d6']
    titles = ['Shipping on Friday', 'Small Teams', 'The Long Refactor', 'Notes on Naming', 'Quiet Machines', 'Queues', 'Merge Day', 'A Field Guide to Bugs', 'Reading Logs', 'The Kettle Problem', 'Good Defaults', 'Tables and Keys', 'Undo', 'On Meetings', 'Tidy Rooms', 'The Third Whack',
              'Cache and Consequence', 'Release Notes', 'Slow Mornings', 'Tests First', 'Leave It Better', 'Maps of the Codebase', 'Rubber Ducks', 'One More Thing', 'Off by One', 'The Coffee Ledger', 'Patterns', 'Simple Tools', 'Night Deploys', 'Fewer Words', 'Handover', 'Plain Text', 'Branches', 'Edges']
    writers = ['Hale', 'Moreno', 'Lindqvist', 'Okafor', 'Brandt', 'Sato', 'Novak', 'Clarke', 'Duval', 'Reyes']
    while x < W - 70:
        w = int(r.integers(64, 150)); w = min(w, W - x); top = int(r.integers(0, 110)); c = tones[int(r.integers(0, len(tones)))]; base = np.array(rgb(c)); pale = sum(base) > 1.6; ink = '#33291d' if pale else ('#e2c98d' if r.random() < .55 else '#efe9dc')
        shade = np.clip(1.12 - .55 * np.abs(np.linspace(-1, 1, w)) ** 2.6, 0, 1.15); cloth = base[None, None] * shade[None, :, None] * (1 + r.normal(0, .035, (H - top, w, 1))); im.paste(Image.fromarray((np.clip(cloth, 0, 1) * 255).astype(np.uint8)), (x, top))
        for y in ((top + 26, top + 30), (top + 38, top + 41), (H - 44, H - 40), (H - 32, H - 29)): d.rectangle([x + 5, y[0], x + w - 6, y[1]], fill=ink)
        size = int(min(w * .56, 58)); font = text_font(size, r.random() < .6); title = titles[len(spines) % len(titles)]; room = H - top - 190
        while font.getlength(title) > room and size > 14: size -= 2; font = text_font(size)
        label = Image.new('L', (int(font.getlength(title)) + 8, size + 16), 0); ImageDraw.Draw(label).text((4, 2), title, fill=255, font=font); label = label.rotate(-90, expand=True)
        if w > 100 and r.random() < .5: d.rectangle([x + 9, top + 64, x + w - 10, top + 76 + label.height], outline=ink, width=3)
        im.paste(Image.new('RGB', label.size, ink), (x + (w - label.width) // 2, top + 70), label); small = text_font(int(min(24, w * .26))); name = writers[int(r.integers(0, 10))]
        d.text((x + w / 2, H - 74), name, fill=ink, font=small, anchor='mm')
        spines.append(dict(x0=round((x + 1) / W, 5), x1=round((x + w - 1) / W, 5), top=round(top / H, 4), color=c, title=title, by=name)); x += w
    im.save(out / 'books.jpg', quality=90); (Path(__file__).resolve().parent.parent / 'src/client/spines.json').write_text(json.dumps(spines) + '\n')

def signs(out):
    im = Image.new('RGB', (1024, 256), '#1d2124'); d = ImageDraw.Draw(im); d.rectangle([14, 14, 1009, 241], outline='#e2b01f', width=8); d.text((512, 128), 'WEAPONS', fill='#f3f0e6', font=text_font(150), anchor='mm'); im.save(out / 'sign.jpg', quality=90)
    im = Image.new('RGB', (1024, 512), '#23282c'); d = ImageDraw.Draw(im)
    for i, (a, b) in enumerate([('BAT', 'one agent'), ('HAMMER', 'everyone nearby'), ('GUN', 'across the room'), ('', '')]):
        x, y = (i % 2) * 512, (i // 2) * 256; d.rectangle([x + 8, y + 8, x + 503, y + 247], fill='#ece7d8'); d.text((x + 256, y + 100), a, fill='#1d2124', font=text_font(92), anchor='mm'); d.text((x + 256, y + 190), b, fill='#a3261d', font=text_font(44, False), anchor='mm')
    im.save(out / 'labels.jpg', quality=90)
    im = Image.new('RGB', (512, 724), '#efe9d8'); d = ImageDraw.Draw(im)
    for i in range(9): q = 235 - i * 25; d.ellipse([256 - q, 340 - q, 256 + q, 340 + q], fill='#1c1c1c' if i < 6 and i >= 3 else '#efe9d8' if i < 3 else '#a3261d' if i == 8 else '#1c1c1c', outline='#8d877a' if i >= 3 else '#1c1c1c', width=3)
    r = np.random.default_rng(4)
    for _ in range(14): x, y = 256 + r.normal(0, 62), 340 + r.normal(0, 62); d.ellipse([x - 7, y - 7, x + 7, y + 7], fill='#d8cfb8', outline='#4a463c', width=2)
    d.text((256, 660), 'RANGE 2', fill='#333', font=text_font(40), anchor='mm'); im.save(out / 'target.jpg', quality=88)

if __name__ == '__main__':
    import sys; make(sys.argv[1]); books(Path(sys.argv[1])); signs(Path(sys.argv[1]))
