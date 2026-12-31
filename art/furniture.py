"""Every piece of furniture. Each stands on the floor at the current spot, facing +z."""
import numpy as np
from shapes import turn, curve

rng = np.random.default_rng(21)
V = lambda *a: np.array(a, float)


def puff(amount, w, d, axis=1):
    """Swells the middle of a cushion."""
    a, b = [i for i in range(3) if i != axis]
    def shape(p):
        q = p.copy(); f = np.clip(1 - (2 * p[:, a] / w) ** 2, 0, 1) * np.clip(1 - (2 * p[:, b] / d) ** 2, 0, 1)
        q[:, axis] += np.sign(p[:, axis]) * np.minimum(np.abs(p[:, axis]) * 30, 1) * amount * f
        return q
    return shape

def then(*shapes):
    def shape(p):
        for s in shapes: p = s(p)
        return p
    return shape

def hollow(k, axis=2, along=0):
    def shape(p):
        q = p.copy(); q[:, axis] += k * p[:, along] ** 2; return q
    return shape


def star_base(k, metal='chrome', reach=.32):
    k.rod(.032, .30, 'black', y=.10); k.rod(.02, .16, metal, y=.27); k.rod(.055, .05, metal, y=.075)
    for i in range(5):
        a = i * 2 * np.pi / 5 + .3; c, s = np.cos(a), np.sin(a)
        k.tube([(c * .03, .10, s * .03), (c * reach * .6, .088, s * reach * .6), (c * reach, .068, s * reach)], [.021, .017, .014], metal, 8)
        with k.at(c * reach, .03, s * reach, ry=-a + .6):
            for x in (-.014, .014): k.rod(.03, .018, 'rubber', x=x + .009, z=0, seg=12, rz=np.pi / 2)
            k.rod(.008, .04, 'black')

def executive_chair(k, leather='leather'):
    star_base(k); k.box(.26, .035, .26, 'black', y=.415, r=.012)
    k.box(.54, .11, .52, leather, y=.455, z=.01, r=.05, seg=3, shape=puff(.018, .54, .52))
    back = then(hollow(-.55), lambda p: np.stack([p[:, 0] * (1 - .12 * np.clip(p[:, 1] * 2, -1, 1)), p[:, 1], p[:, 2] + .07 * np.cos((p[:, 1] + .12) * 5)], 1))
    with k.at(0, .86, -.27, rx=-.16):
        k.box(.54, .76, .085, leather, r=.04, seg=3, shape=back)
        for y, h in ((-.24, .20), (-.02, .20), (.2, .2)): k.box(.40, h, .06, leather, y=y, z=.045, r=.029, seg=3, shape=then(puff(.02, .4, h, 2), hollow(-.55), lambda p: np.stack([p[:, 0], p[:, 1], p[:, 2] + .07 * np.cos((p[:, 1] + .12) * 5)], 1) if False else p))
    k.box(.05, .36, .03, 'chrome', y=.55, z=-.27, r=.01, rx=-.12)
    for s in (-1, 1):
        k.tube([(s * .2, .42, .02), (s * .31, .44, .02), (s * .325, .55, .03), (s * .32, .655, .02)], .013, 'chrome', 8, smooth=4)
        k.box(.065, .03, .29, leather, x=s * .32, y=.672, z=.0, r=.014, seg=2)

def task_chair(k, color='fabricgrey'):
    star_base(k, 'black', .3); k.box(.24, .035, .24, 'plastic', y=.41, r=.012)
    k.box(.49, .075, .47, color, y=.452, r=.035, seg=3, shape=then(puff(.012, .49, .47), lambda p: np.stack([p[:, 0], p[:, 1] - .10 * np.clip(p[:, 2] - .12, 0, 1), p[:, 2]], 1)))
    k.tube([(0, .40, -.12), (0, .41, -.26), (0, .56, -.31), (0, .72, -.29)], .018, 'plastic', 8, smooth=4)
    with k.at(0, .80, -.255, rx=-.14):
        k.box(.45, .52, .012, 'mesh', r=.005, shape=hollow(-.5))
        frame = curve(np.array([(-.225, -.25), (-.235, .12), (-.17, .265), (.17, .265), (.235, .12), (.225, -.25), (0, -.275)], float), 5, True); k.tube([(x, y, -.5 * x * x) for x, y in frame], .013, 'plastic', 8, True)
        k.box(.36, .06, .02, 'plastic', y=-.1, z=-.02, r=.008, shape=hollow(-.5))
    for s in (-1, 1):
        k.tube([(s * .15, .41, 0), (s * .28, .43, -.02), (s * .295, .5, -.02), (s * .295, .63, -.02)], .012, 'plastic', 8, smooth=4); k.box(.075, .022, .24, 'rubber', x=s * .295, y=.645, z=.01, r=.01, seg=2)

def mug(k, x, y, z, material='ceramic', ry=0):
    with k.at(x, y, z, ry=ry), k.loose('mug'):
        k.lathe([(0, 0), (.034, 0), (.039, .006), (.041, .09), (.038, .092), (.036, .086), (.035, .012), (0, .01)], material, seg=18); k.rod(.035, .004, 'soil', y=.07, seg=18, edge=0)
        k.tube([(.038, .072, 0), (.062, .070, 0), (.066, .045, 0), (.058, .024, 0), (.037, .022, 0)], .0055, material, 6, smooth=3)

def glass(k, x, y, z):
    with k.loose('glass'): k.lathe([(0, .004), (.027, .004), (.031, .11), (.033, .11), (.029, 0), (0, 0)], 'glass', x, y, z, seg=16)

def paper(k, x, y, z, ry=0, count=3):
    for i in range(count): k.sheet(.21, .297, 'paper' if i == count - 1 else 'white', x + rng.normal(0, .004), y + .0015 + i * .0012, z + rng.normal(0, .004), picture=i == count - 1, rx=-np.pi / 2, ry=ry + rng.normal(0, .035))

def pen(k, x, y, z, ry=0, material='black'):
    with k.at(x, y + .005, z, ry=ry): k.rod(.0045, .14, material, z=-.07, seg=8, rx=np.pi / 2)

def laptop(k, x, y, z, ry=0, part=None):
    """The screen faces +z of the spot, towards whoever types."""
    with k.at(x, y, z, ry=ry):
        k.box(.33, .014, .225, 'steel', y=.007, r=.006); k.box(.27, .003, .10, 'plastic', y=.0145, z=-.025, r=.001); k.box(.10, .002, .06, 'steel', y=.0145, z=.068, r=.001)
        for r in range(4):
            for c in range(12): k.box(.0185, .003, .019, 'black', x=-.121 + c * .022, y=.0165, z=-.063 + r * .0245, r=.0015)
        with k.at(0, .012, -.115, rx=-.32):
            k.box(.33, .218, .007, 'steel', y=.109, r=.003); k.sheet(.312, .196, 'screenoff', y=.110, z=.0042)
            if part:
                with k.named(part): k.sheet(.306, .188, 'code', y=.110, z=.005, picture=True)

def monitor(k, x, y, z, ry=0, w=.62, h=.36, part=None):
    with k.at(x, y, z, ry=ry):
        k.box(.24, .012, .18, 'steel', y=.006, r=.005); k.tube([(0, .01, -.03), (0, .2, -.045), (0, .33, -.03)], .016, 'steel', 10, smooth=3); k.box(.1, .1, .03, 'plastic', y=.33, z=-.02, r=.006)
        with k.at(0, .34, 0, rx=-.05):
            k.box(w, h, .022, 'plastic', r=.006); k.sheet(w - .014, h - .014, 'screenoff', z=.0115); k.box(w * .6, h * .5, .03, 'plastic', z=-.018, r=.012)
            if part:
                with k.named(part): k.sheet(w - .02, h - .02, 'code', z=.0122, picture=True)

def keyboard(k, x, y, z, ry=0):
    with k.at(x, y, z, ry=ry, rx=.04):
        k.box(.43, .014, .135, 'plasticlight', y=.009, r=.005)
        for r in range(5):
            for c in range(17): k.box(.0195, .008, .0195, 'white' if (c + r) % 9 else 'fabricgrey', x=-.196 + c * .0245, y=.019, z=-.049 + r * .0245, r=.003)

def mouse(k, x, y, z): k.box(.06, .034, .105, 'plasticlight', x=x, y=y + .015, z=z, r=.016, seg=3, shape=puff(.004, .06, .105))

def desk_lamp(k, x, y, z, ry=0, material='black'):
    with k.at(x, y, z, ry=ry):
        k.rod(.075, .018, material, seg=24); k.tube([(0, .015, 0), (0, .27, -.10)], .007, material, 8); k.tube([(0, .27, -.10), (0, .46, .10)], .007, material, 8); k.rod(.014, .03, 'brass', x=-.015, y=.27, z=-.10, rz=-np.pi / 2)
        with k.at(0, .455, .12, rx=.5): k.lathe([(.018, .045), (.03, .04), (.07, -.045), (.068, -.047), (.028, .03), (0, .034)], material, seg=22); k.rod(.022, .035, 'lamp', y=-.02)

def books(k, w, x, y, z, h=.24, d=.17):
    """A row of books: spines at the front, a paper block behind."""
    s = rng.uniform(0, 1); span = w / (h * 4)
    with k.named('books'): _row(k, w, x, y, z, h, d, s, span)

def _row(k, w, x, y, z, h, d, s, span):
    k.box(w, h * .86, d - .01, 'white', x=x, y=y + h * .43, z=z - .006, r=.002)
    points = V([-w / 2, 0, 0], [w / 2, 0, 0], [w / 2, h, 0], [-w / 2, h, 0]).reshape(4, 3) + [x, y, z + d / 2]
    k.add(points, [[0, 1, 2], [0, 2, 3]], np.tile([0., 0, 1], (4, 1)), 'books', [[s, 1], [s + span, 1], [s + span, 0.17], [s, 0.17]])

def leaf(k, base, direction, length, width, material, droop=.5, rows=5, fold=.25):
    """One curved leaf growing from `base`."""
    direction = np.asarray(direction, float); direction /= np.linalg.norm(direction); side = np.cross(direction, [0, 1, 0]); side = side / max(np.linalg.norm(side), 1e-6) if np.linalg.norm(side) > 1e-3 else V(1, 0, 0)
    t = np.linspace(0, 1, rows + 1); middle = np.asarray(base) + np.outer(t * length, direction) - np.outer(droop * length * t ** 2.2, [0, 1, 0]); half = width / 2 * np.sin(np.pi * np.clip(t * .94 + .06, 0, 1) ** .8) ** .8
    ahead = np.gradient(middle, axis=0); up = np.cross(side, ahead); up /= np.linalg.norm(up, axis=1, keepdims=True); up *= np.sign(up[:, 1:2].sum() or 1)
    points = np.concatenate([middle - half[:, None] * side + up * (half * fold)[:, None], middle, middle + half[:, None] * side + up * (half * fold)[:, None]]); n = np.concatenate([up + side * fold, up, up - side * fold]); n /= np.linalg.norm(n, axis=1, keepdims=True)
    i = np.arange(rows); m = rows + 1; quads = [np.stack([i + a, i + b, i + b + 1, i + a, i + b + 1, i + a + 1], 1) for a, b in ((0, m), (m, 2 * m))]
    k.add(points, np.concatenate(quads).reshape(-1, 3), n, material)

def pot(k, r=.2, h=.36, material='ceramic'):
    k.lathe([(0, 0), (r * .72, 0), (r * .76, .015), (r, h - .02), (r, h), (r - .02, h), (r - .025, h - .05), (0, h - .05)], material, seg=28); k.rod(r - .028, .02, 'soil', y=h - .055, seg=24, edge=0)

def fig_tree(k, height=2.1, material='leafdark', potted='ceramic'):
    pot(k, .24, .42, potted)
    for _ in range(3):
        lean = rng.uniform(-.18, .18, 2); top = height * rng.uniform(.78, 1); path = V((0, .36, 0), (lean[0] * .4, top * .45, lean[1] * .4), (lean[0], top * .8, lean[1])).reshape(3, 3) + [rng.uniform(-.05, .05), 0, rng.uniform(-.05, .05)]
        line = curve(path, 8); k.tube(line, np.linspace(.017, .009, len(line)), 'soil', 7)
        for i in range(20):
            p = line[int(len(line) * rng.uniform(.38, .999))]; a = i * 2.4 + rng.uniform(-.3, .3); leaf(k, p, (np.cos(a), rng.uniform(.25, 1.1), np.sin(a)), rng.uniform(.22, .36), rng.uniform(.13, .19), material if rng.random() > .3 else 'leaf', rng.uniform(.3, .7))

def palm(k, height=1.9, potted='terracotta'):
    pot(k, .22, .36, potted)
    for i in range(15):
        a = i * 2.4; out = rng.uniform(.35, .75); h = height * rng.uniform(.55, 1); line = curve(V((0, .32, 0), (np.cos(a) * out * .25, h * .62, np.sin(a) * out * .25), (np.cos(a) * out * .75, h * .98, np.sin(a) * out * .75), (np.cos(a) * out * 1.15, h * .84, np.sin(a) * out * 1.15)).reshape(4, 3), 7)
        k.tube(line, np.linspace(.008, .003, len(line)), 'leaf', 5); flow = np.gradient(line, axis=0)
        for j in range(8, len(line) - 1):
            f = flow[j] / np.linalg.norm(flow[j]); s = np.cross(f, [0, 1, 0]); s /= np.linalg.norm(s); size = .30 * np.sin(np.pi * (j - 6) / (len(line) - 5)) + .07
            for sign in (-1, 1): leaf(k, line[j], f * .6 + s * sign + V(0, .12, 0), size, .028, 'leaf', .35, 3, .1)

def snake_plant(k, r=.13, potted='stone', tall=.6):
    pot(k, r, r * 1.7, potted)
    for i in range(14):
        a = i * 2.4; rad = r * .55 * np.sqrt(i / 14); leaf(k, (np.cos(a) * rad, r * 1.5, np.sin(a) * rad), (np.cos(a) * .16, 1, np.sin(a) * .16), tall * rng.uniform(.6, 1), .05, 'leafdark' if i % 3 else 'leaflight', -.02, 4, .5)

def small_plant(k, x, y, z, potted='ceramic'):
    with k.at(x, y, z), k.loose('plant'):
        pot(k, .055, .09, potted)
        for i in range(16): a = i * 2.4; leaf(k, (0, .075, 0), (np.cos(a), rng.uniform(.5, 1.6), np.sin(a)), rng.uniform(.08, .14), .032, 'leaf' if i % 2 else 'leaflight', .7, 3)

def sofa(k, w=2.3, color='fabricgrey', pillows=('fabricrust', 'fabriccream')):
    k.box(w, .16, .86, color, y=.24, r=.04, seg=2); n = max(1, round((w - .36) / .8)); each = (w - .38) / n
    for i in range(n):
        x = (i - (n - 1) / 2) * each; k.box(each - .01, .17, .66, color, x=x, y=.385, z=.07, r=.055, seg=3, shape=puff(.022, each, .66)); k.box(each - .02, .42, .19, color, x=x, y=.63, z=-.27, r=.07, seg=3, shape=puff(.03, each, .42, 2), rx=-.16)
    k.box(w, .56, .15, color, y=.52, z=-.37, r=.06, seg=3)
    for s in (-1, 1): k.box(.18, .44, .88, color, x=s * (w / 2 - .09), y=.42, r=.06, seg=3)
    for x in (-1, 1):
        for z in (-.34, .34): k.lathe([(0, 0), (.014, 0), (.024, .17), (0, .17)], 'walnut', x * (w / 2 - .12), 0, z, 12)
    for i, p in enumerate(pillows):
        with k.loose('pillow'): k.box(.42, .42, .13, p, x=(-1) ** i * (w / 2 - .42), y=.66, z=-.06, r=.06, seg=3, shape=puff(.05, .42, .42, 2), rx=-.35, ry=(-1) ** i * .25)

def armchair(k, color='leathertan'):
    k.box(.70, .14, .68, color, y=.34, r=.05, seg=3, shape=puff(.03, .7, .68)); k.box(.70, .56, .13, color, y=.66, z=-.31, r=.055, seg=3, shape=then(puff(.02, .7, .56, 2), hollow(-.25)), rx=-.22)
    for s in (-1, 1):
        k.tube([(s * .39, 0, .33), (s * .38, .52, .28), (s * .38, .55, .2), (s * .38, .56, -.3), (s * .39, .5, -.36), (s * .40, 0, -.44)], .017, 'walnut', 10, smooth=5); k.box(.06, .025, .5, 'walnut', x=s * .38, y=.575, z=0, r=.01)
    k.tube([(-.38, .27, .30), (.38, .27, .30)], .013, 'walnut'); k.tube([(-.38, .27, -.36), (.38, .27, -.36)], .013, 'walnut')

def coffee_table(k, r=.55):
    k.lathe([(0, .36), (r - .03, .36), (r, .375), (r, .39), (r - .008, .398), (0, .398)], 'walnut', seg=48)
    for i in range(3): a = i * 2.094 + .4; k.tube([(np.cos(a) * r * .8, 0, np.sin(a) * r * .8), (np.cos(a) * r * .45, .365, np.sin(a) * r * .45)], [.011, .016], 'black', 10)
    for i, (c, s) in enumerate((('fabricblue', .30), ('fabriccream', .26), ('fabricrust', .22))): k.box(s, .028, s * .72, c, x=-.14, y=.413 + i * .029, z=.05, r=.004, ry=.2 + i * .13); k.box(s - .008, .02, s * .72 - .004, 'white', x=-.138, y=.413 + i * .029, z=.052, r=.001, ry=.2 + i * .13)
    k.lathe([(0, 0), (.05, 0), (.11, .05), (.14, .085), (.136, .087), (.1, .054), (0, .012)], 'ceramicblue', .2, .398, -.1, 28)

def side_table(k):
    k.rod(.24, .022, 'walnut', y=.5, seg=36); k.rod(.014, .5, 'black'); k.rod(.17, .014, 'black', seg=30)

def floor_lamp(k):
    k.rod(.15, .025, 'black', seg=30); k.tube([(0, .02, 0), (0, 1.1, 0), (0, 1.52, .06), (0, 1.62, .25)], .010, 'brass', 10, smooth=6)
    k.lathe([(.24, 1.36), (.16, 1.62), (.157, 1.62), (.237, 1.36)], 'shade', 0, 0, .25, 32); k.lathe([(0, 1.43), (.03, 1.44), (.042, 1.48), (.02, 1.54), (0, 1.55)], 'lamp', 0, 0, .25, 14)

def bookcase(k, w=2.4, h=2.6, d=.34, wood='walnut', rows=6):
    t = .028; k.box(w, .08, d - .03, 'black', y=.04, r=.004)
    k.box(w, h, .014, wood, y=h / 2, z=-d / 2 + .007, r=.002); bays = round(w / .8); inner = w / bays
    for i in range(bays + 1): k.box(t, h - .08, d, wood, x=-w / 2 + t / 2 + i * (w - t) / bays, y=h / 2 + .04, r=.003)
    gap = (h - .08 - t) / rows
    for r in range(rows + 1): k.box(w, t, d, wood, y=.08 + t / 2 + r * gap, r=.003)
    for r in range(rows):
        for b in range(bays):
            x = -w / 2 + (b + .5) * inner; y = .08 + t + r * gap; pick = rng.random(); room = inner - .05
            if pick < .62: bw = room * rng.uniform(.55, .98); books(k, bw, x - (room - bw) / 2, y, .01 + rng.uniform(-.02, .03), min(gap - .06, rng.uniform(.24, .32)))
            elif pick < .74: small_plant(k, x + rng.uniform(-.1, .1), y, .02, rng.choice(['ceramic', 'terracotta', 'stone']))
            elif pick < .86:
                with k.loose('vase'): k.lathe([(0, 0), (.05, 0), (.085, .07), (.06, .16), (.028, .20), (.034, .23), (.028, .23), (.022, .2), (0, .19)], rng.choice(['ceramicblue', 'ceramic', 'terracotta']), x - .12, y, 0, 24)
                books(k, room * .4, x + .14, y, .01, .25)
            else:
                k.box(.26, .20, .02, 'black', x=x, y=y + .11, z=-.04, r=.004, rx=-.12); k.sheet(.22, .16, rng.choice(['art0', 'art1', 'art2']), x, y + .111, -.0285, picture=True, rx=-.12)
    if rows > 1: 
        for b in range(bays): k.box(inner - .02, gap * 1, .02, wood, x=-w / 2 + (b + .5) * inner, y=.08 + t + gap / 2 - .012, z=d / 2 - .006, r=.004); k.rod(.008, .1, 'brass', x=-w / 2 + (b + .5) * inner + inner * .38, y=.08 + gap * .5, z=d / 2 + .02, seg=8)

def credenza(k, w=3.2, h=.86, d=.5, wood='walnut', top='stone'):
    k.box(w - .06, .09, d - .08, 'black', y=.045, r=.003); k.box(w, h - .12, d, wood, y=.09 + (h - .12) / 2, r=.004); k.box(w + .03, .03, d + .03, top, y=h - .015, r=.006); n = round(w / .62)
    for i in range(n): x = (i + .5) * w / n - w / 2; k.box(w / n - .008, h - .14, .02, wood, x=x, y=.09 + (h - .12) / 2, z=d / 2 + .008, r=.004, along=1); k.rod(.006, .16, 'brass', x=x + (w / n / 2 - .05) * (1 if i % 2 == 0 else -1), y=h * .62, z=d / 2 + .034, seg=8)

def espresso(k):
    k.box(.42, .06, .42, 'steel', y=.03, r=.01); k.box(.40, .36, .24, 'steel', y=.22, z=-.08, r=.02, seg=2); k.box(.42, .09, .40, 'black', y=.415, r=.02, seg=2); k.box(.36, .012, .2, 'black', y=.066, z=.1, r=.003)
    for x in (-.09, .09): k.rod(.032, .05, 'chrome', x=x, y=.31, z=.10); k.tube([(x, .325, .12), (x, .32, .25)], [.012, .016], 'black', 10); k.rod(.016, .02, 'chrome', x=x, y=.292, z=.10)
    k.tube([(.18, .37, .06), (.2, .3, .14), (.2, .15, .15)], .006, 'chrome', 8, smooth=4)
    for x in (-.14, -.07, 0, .07, .14): k.rod(.011, .008, 'chrome', x=x, y=.415, z=.2, seg=10, rx=np.pi / 2)
    for i in range(4): mug(k, -.14 + i * .09, .46, -.02, 'ceramic' if i % 2 else 'ceramicblue', i)

def water_cooler(k):
    k.box(.32, .98, .32, 'plasticlight', y=.49, r=.02, seg=2); k.box(.24, .2, .06, 'plastic', y=.72, z=.145, r=.01); k.box(.2, .012, .1, 'steel', y=.63, z=.17, r=.003); k.lathe([(0, .98), (.05, .98), (.06, 1.03), (.135, 1.08), (.14, 1.1), (.14, 1.40), (.125, 1.43), (0, 1.44)], 'glass', seg=28)
    for x, m in ((-.05, 'red'), (.05, 'ceramicblue')): k.box(.025, .035, .05, m, x=x, y=.79, z=.17, r=.006)

def printer(k):
    k.box(.66, .52, .58, 'plasticlight', y=.30, r=.02, seg=2); k.box(.6, .02, .5, 'plastic', y=.565, r=.005); k.box(.68, .30, .6, 'plasticlight', y=.74, r=.03, seg=2); k.box(.66, .06, .56, 'plastic', y=.92, r=.02, seg=2); k.box(.22, .016, .14, 'plastic', x=.2, y=.96, z=.22, r=.005, rx=.35); k.sheet(.12, .07, 'code', .2, .9685, .222, rx=.35 - np.pi / 2, picture=True); k.box(.3, .01, .22, 'white', x=-.08, y=.592, z=.17, r=.002)
    for y in (.16, .34): k.box(.6, .15, .012, 'plasticlight', y=y, z=.292, r=.004); k.box(.18, .02, .012, 'plastic', y=y + .045, z=.299, r=.004)

def filing(k, count=3, color='locker'):
    for i in range(count):
        x = (i - (count - 1) / 2) * .47; k.box(.46, 1.32, .6, color, x=x, y=.67, r=.008)
        for d in range(4): k.box(.425, .30, .018, color, x=x, y=.18 + d * .315, z=.302, r=.006); k.box(.13, .022, .022, 'chrome', x=x, y=.25 + d * .315, z=.322, r=.006); k.box(.07, .035, .004, 'white', x=x, y=.20 + d * .315, z=.313, r=.001)

def bin_(k, material='black', h=.32): k.lathe([(0, 0), (.105, 0), (.135, h), (.128, h), (.1, .012), (0, .012)], material, seg=26)

def framed(k, picture, w, h, frame='black', mat=.05):
    k.box(w + .06, h + .06, .03, frame, z=.015, r=.004); k.sheet(w, h, 'white', z=.031); k.sheet(w - 2 * mat, h - 2 * mat, picture, z=.032, picture=True)

def clock(k, r=.24):
    k.lathe([(0, 0), (r, 0), (r + .012, .012), (r + .012, .035), (r - .008, .035), (r - .01, .02), (0, .02)], 'black', seg=48, rx=np.pi / 2); k.lathe([(0, .021), (r - .011, .021)][::-1], 'white', seg=48, rx=np.pi / 2)
    for i in range(12): a = i * np.pi / 6; k.box(.008 if i % 3 else .014, .035, .004, 'black', x=np.sin(a) * (r - .045), y=np.cos(a) * (r - .045), z=.024, rz=-a, r=.001)
    for a, l, w in ((-.95, .12, .012), (.9, .18, .008)): k.box(w, l, .004, 'black', x=np.sin(a) * l * .42, y=np.cos(a) * l * .42, z=.028, rz=-a, r=.001)

def pendant(k, y, drop, length=1.5, material='black', light='lamp'):
    """A slim hanging lamp. y is the ceiling."""
    k.box(length, .055, .075, material, y=y - drop, r=.012); k.sheet(length - .04, .055, light, y=y - drop - .0285, rx=np.pi / 2)
    for s in (-1, 1): k.tube([(s * length * .38, y - drop + .02, 0), (s * length * .38, y, 0)], .0025, 'black', 5)

def dome(k, y, drop, r=.24, material='black'):
    k.lathe([(.03, .2), (.05, .19), (r * .7, .12), (r, 0), (r - .006, 0), (r * .68, .11), (.03, .175)], material, 0, y - drop, 0, 32); k.lathe([(0, .02), (.045, .035), (.05, .08), (.02, .13), (0, .13)], 'lamp', 0, y - drop, 0, 16); k.tube([(0, y - drop + .18, 0), (0, y, 0)], .005, 'black', 6); k.rod(.05, .02, 'black', y=y - .02)

def panel_light(k, y, w=1.2, d=.3):
    k.box(w + .04, .025, d + .04, 'paint', y=y - .012, r=.004); k.sheet(w, d, 'lampcool', y=y - .026, rx=np.pi / 2)

def workstation(k, seat, tone):
    """Desk with everything on it. The spot is the seat; the desk stands ahead of it at +z."""
    top, z = .735, .72; k.box(2.4, .032, .95, 'maple', y=top - .016, z=z, r=.006); k.sheet(2.384, .934, 'maple', y=top + .0004, z=z, big=70, rx=-np.pi / 2)
    for s in (-1, 1):
        for dz in (-.36, .36): k.box(.05, top - .03, .05, 'black', x=s * 1.12, y=(top - .03) / 2, z=z + dz, r=.006)
        k.box(.05, .04, .72, 'black', x=s * 1.12, y=top - .06, z=z, r=.005)
    k.box(2.2, .04, .03, 'black', y=top - .06, z=z + .3, r=.004)
    k.box(2.36, .40, .03, tone, y=top + .02, z=z + .485, r=.012, seg=2); k.box(1.0, .06, .14, 'black', y=top - .1, z=z + .28, r=.01)
    with k.at(.82, 0, z - .02, ry=np.pi):
        k.box(.40, .54, .56, 'plasticlight', y=.32, r=.01)
        for d in range(3): k.box(.38, .165, .014, 'white', y=.145 + d * .175, z=.283, r=.004); k.box(.12, .014, .018, 'steel', y=.195 + d * .175, z=.295, r=.004)
        for x in (-.15, .15):
            for dz in (-.2, .2): k.rod(.025, .05, 'rubber', x=x, z=dz, seg=10)
    laptop(k, 0, top, .46, ry=np.pi, part=f'screen{seat}'); monitor(k, -.66 if seat % 2 else .66, top, z + .16, ry=np.pi + (.42 if seat % 2 else -.42), part=f'screen{seat}')
    side = 1 if seat % 2 else -1; mug(k, side * .34, top, z - .12, ('ceramic', 'ceramicblue', 'terracotta')[seat % 3], seat); paper(k, side * .62, top, z - .1, side * .2); pen(k, side * .78, top, z - .12, .4, 'ceramicblue')
    if seat in (0, 2, 4): desk_lamp(k, side * .98, top, z + .22, ry=np.pi - side * .7)
    else: small_plant(k, side * .98, top, z + .24, ('terracotta', 'stone', 'ceramic')[seat % 3])
    if seat in (1, 5): books(k, .22, side * .74, top, z + .3, .22)
    if seat in (3, 4): k.box(.076, .012, .076, 'yellow', x=side * .42, y=top + .006, z=z + .1, r=.001, ry=.2)
    if seat in (0, 3): 
        with k.at(-side * 1.0, top, z - .1): k.tube([(-.07, .02, 0), (-.06, .14, 0), (0, .175, 0), (.06, .14, 0), (.07, .02, 0)], .009, 'plastic', 8, smooth=5); [k.box(.03, .075, .065, 'leather', x=s * .066, y=.04, r=.013, seg=2) for s in (-1, 1)]
    with k.at(-1.35 if seat % 3 else 1.35, 0, z - .1): bin_(k)

def board_table(k, w, d, seats):
    """The managers' long table, centred on the spot, with a place set for each seat (x offsets)."""
    top = .755; k.box(w, .05, d, 'walnut', y=top - .025, r=.012, seg=2); k.sheet(w - .03, d - .03, 'walnut', y=top + .0004, big=60, rx=-np.pi / 2); k.box(w - .3, .07, d - .3, 'black', y=top - .085, r=.008)
    for x in (-w * .40, -w * .135, w * .135, w * .40):
        for s in (-1, 1): k.box(.09, top - .1, .035, 'black', x=x, y=(top - .1) / 2 + .01, z=s * d * .31, r=.006, rx=-s * .14)
        k.box(.12, .025, d * .84, 'black', x=x, y=.013, r=.006); k.box(.1, .04, d * .56, 'black', x=x, y=top - .13, r=.006)
    k.box(w - 1.4, .42, .025, 'walnut', y=.46, z=d * .12, r=.004)
    for i in range(3): k.box(.34, .006, .12, 'black', x=(i - 1) * w * .27, y=top + .003, z=.1, r=.002)
    for i, x in enumerate(seats):
        with k.at(x, top, 0, ry=np.pi):
            k.box(.72, .004, .46, ('leather', 'leathertan')[i % 2], y=.002, z=.60, r=.0015); laptop(k, 0, .003, .64); paper(k, -.50, 0, .62, .12); pen(k, -.35, 0, .62, .2, 'brass'); (mug if i % 2 else glass)(k, .42, 0, .42)
            k.box(.30, .075, .012, 'brass', y=.038, z=-.52, r=.003, rx=.25); k.box(.30, .012, .05, 'walnut', y=.006, z=-.50, r=.003)
    for x in (-w * .27, w * .27):
        with k.at(x, top, -.25):
            k.rod(.055, .02, 'plastic', seg=22); k.tube([(0, .02, 0), (0, .12, .01), (0, .19, -.03)], .004, 'plastic', 7, smooth=3)
    with k.at(0, top, 0):
        k.lathe([(0, 0), (.09, 0), (.13, .09), (.10, .2), (.112, .22), (.104, .22), (.092, .2), (0, .18)], 'ceramic', seg=30)
        for i in range(26): a = i * 2.4; leaf(k, (np.cos(a) * .04, .2, np.sin(a) * .04), (np.cos(a), rng.uniform(.6, 2), np.sin(a)), rng.uniform(.16, .30), .06, 'leaf' if i % 3 else 'leaflight', .6, 4)

def whiteboard_stand(k):
    k.box(1.84, .96, .02, 'white', y=1.36, r=.004); k.sheet(1.8, .9, 'whiteboard', y=1.36, z=.011, picture=True)
    for y in (.88, 1.84): k.box(1.88, .035, .04, 'steel', y=y, r=.008)
    for s in (-1, 1): k.box(.035, 1.0, .04, 'steel', x=s * .925, y=1.36, r=.008); k.box(.035, .8, .035, 'steel', x=s * .925, y=.48, r=.006); k.box(.04, .035, .62, 'steel', x=s * .925, y=.08, r=.008); [k.rod(.03, .02, 'rubber', x=s * .925 - .01, y=.032, z=z, seg=12, rz=-np.pi / 2) for z in (-.28, .28)]
    k.box(.9, .018, .07, 'steel', y=.86, z=.045, r=.005); [k.rod(.009, .12, m, x=-.2 + i * .13, y=.879, z=.05, seg=10, rz=-np.pi / 2) for i, m in enumerate(('red', 'ceramicblue', 'black'))]

# --- the weapons room ---------------------------------------------------------
def rack_wall(k, w, spots):
    """Pegboard with a lit bay for each weapon. The spot is on the wall, facing +z; spots are x offsets."""
    k.sheet(w, 2.0, 'pegboard', y=1.55, z=.04, big=70)
    for y in np.arange(.75, 2.45, .1):
        for x in np.arange(-w / 2 + .15, w / 2 - .1, .1): k.sheet(.014, .014, 'rubber', x, y, .0408)
    for s in (-1, 1): k.box(.05, 2.06, .07, 'steel', x=s * w / 2, y=1.55, z=.03, r=.006)
    for y in (.53, 2.57): k.box(w + .05, .05, .07, 'steel', y=y, z=.03, r=.006)
    for i, x in enumerate(spots):
        k.box(.62, .2, .015, 'black', x=x, y=.76, z=.05, r=.004); u, v = (i % 2) * .5, (i // 2) * .5
        k.add(V([-.29, -.085, 0], [.29, -.085, 0], [.29, .085, 0], [-.29, .085, 0]).reshape(4, 3) + [x, .76, .0585], [[0, 1, 2], [0, 2, 3]], np.tile([0., 0, 1], (4, 1)), 'labels', [[u + .008, v + .48], [u + .492, v + .48], [u + .492, v + .02], [u + .008, v + .02]])
        k.box(.30, .05, .16, 'black', x=x, y=2.42, z=.13, r=.01); k.sheet(.26, .11, 'lamp', x, 2.394, .13, rx=np.pi / 2)
    def hook(x, y, reach=.16): k.tube([(x, y, .04), (x, y, reach), (x, y + .035, reach + .015)], .007, 'chrome', 8)
    a, b, c = spots
    for x, y in ((a - .024, 1.93), (a + .024, 1.93), (a - .038, 1.42), (a + .038, 1.42), (b - .045, 1.96), (b + .045, 1.96), (b - .045, 1.30), (b + .045, 1.30)): hook(x, y)
    for dx in (.035, .08): hook(c + dx, 1.425, .13)
    k.box(w - .1, .03, .3, 'maple', y=.60, z=.17, r=.006)

def workbench(k, w=2.6):
    k.box(w, .07, .75, 'maple', y=.88, r=.008, seg=2); k.box(w - .1, .03, .66, 'maple', y=.24, r=.004)
    for x in (-1, 1):
        for z in (-.3, .3): k.box(.08, .845, .08, 'black', x=x * (w / 2 - .1), y=.4225, z=z, r=.006)
    k.box(w - .2, .1, .03, 'black', y=.79, z=.3, r=.004)
    with k.at(w * .32, .915, .22): k.box(.16, .04, .2, 'locker', y=.02, r=.008); k.box(.13, .1, .1, 'locker', y=.09, z=-.03, r=.015, seg=2); k.box(.15, .09, .045, 'steel', y=.1, z=.05, r=.006); k.box(.15, .09, .045, 'steel', y=.1, z=.12, r=.006); k.rod(.012, .2, 'chrome', y=.08, z=.13, seg=10, rx=np.pi / 2); k.rod(.006, .2, 'chrome', x=-.1, y=.08, z=.32, seg=8, rz=-np.pi / 2)
    with k.at(-w * .3, .915, -.08, ry=.15): k.box(.48, .2, .24, 'red', y=.1, r=.02, seg=2); k.box(.48, .035, .24, 'red', y=.215, r=.014, seg=2); k.tube([(-.13, .23, 0), (-.12, .28, 0), (.12, .28, 0), (.13, .23, 0)], .011, 'chrome', 8, smooth=3); [k.box(.05, .05, .012, 'chrome', x=x, y=.19, z=.122, r=.004) for x in (-.14, .14)]
    for i, m in enumerate(('yellow', 'red', 'ceramicblue')): k.rod(.014, .1, m, x=-.05 + i * .1, y=.929, z=.12 + i * .03, seg=10, rx=np.pi / 2, ry=.3 * i); k.rod(.004, .13, 'chrome', x=-.05 + i * .1, y=.929, z=.0 + i * .03, seg=8, rx=np.pi / 2)
    k.lathe([(0, 0), (.05, 0), (.05, .13), (.045, .14), (.045, .01), (0, .01)], 'steel', .25, .915, -.2, 20)
    for i in range(3): k.box(.46, .26, .4, ('olive', 'locker', 'olive')[i], x=(i - 1) * .68, y=.386, r=.012, seg=2)

def lockers(k, count=4):
    for i in range(count):
        x = (i - (count - 1) / 2) * .42; k.box(.41, 2.0, .5, 'locker', x=x, y=1.03, r=.008); k.box(.38, 1.92, .016, 'locker', x=x, y=1.03, z=.254, r=.005); k.box(.03, .14, .03, 'chrome', x=x + .13, y=1.05, z=.27, r=.008); k.box(.08, .04, .004, 'white', x=x, y=1.72, z=.264, r=.001)
        for y in (1.55, 1.6, 1.65, .3, .35, .4): k.box(.2, .012, .008, 'black', x=x, y=y, z=.263, r=.002)
    k.box(count * .42, .06, .48, 'black', y=.03, r=.003)

def crate(k, s=.6, h=.5, material='maple'):
    k.box(s - .04, h - .04, s - .04, material, y=h / 2, r=.003)
    for z in (-1, 1):
        for y in (.05, h - .05): k.box(s, .08, .025, material, y=y, z=z * (s / 2 - .012), r=.004); k.box(.025, .08, s, material, x=z * (s / 2 - .012), y=y, r=.004)
        for x in (-1, 1): k.box(.07, h, .025, material, x=x * (s / 2 - .035), y=h / 2, z=z * (s / 2 - .002), r=.004); k.box(.025, h, .07, material, x=z * (s / 2 - .002), y=h / 2, z=x * (s / 2 - .035), r=.004)

def shelving(k, w=1.9, h=2.1, d=.5):
    for x in (-1, 1):
        for z in (-1, 1): k.box(.045, h, .045, 'black', x=x * (w / 2 - .02), y=h / 2, z=z * (d / 2 - .02), r=.004)
    for i in range(4):
        y = .14 + i * .6; k.box(w, .035, d, 'steel', y=y, r=.004)
        for j in range(3):
            x = (j - 1) * w * .31; p = rng.random()
            if p < .5: k.box(.44, .28, .38, rng.choice(['olive', 'locker', 'yellow', 'plastic']), x=x, y=y + .16, r=.02, seg=2); k.box(.46, .03, .4, 'black', x=x, y=y + .30, r=.01)
            elif p < .75: [k.rod(.06, .2, m, x=x + (q - 1) * .14, y=y + .018, seg=20) for q, m in enumerate(('red', 'steel', 'ceramicblue'))]
            else: k.box(.4, .2, .3, 'maple', x=x, y=y + .12, r=.006)

def dummy(k):
    """A padded training figure on a heavy base."""
    k.lathe([(0, 0), (.27, 0), (.29, .05), (.26, .20), (.1, .26), (0, .26)], 'plastic', seg=36); k.rod(.04, .6, 'steel', y=.24)
    k.lathe([(0, .80), (.12, .81), (.165, .95), (.16, 1.1), (.20, 1.32), (.21, 1.42), (.15, 1.52), (.07, 1.55), (.06, 1.61), (0, 1.62)], 'leathertan', seg=28); k.lathe([(0, 1.6), (.06, 1.61), (.095, 1.7), (.10, 1.76), (.08, 1.84), (.03, 1.875), (0, 1.88)], 'leathertan', seg=24); k.lathe([(.168, .97), (.174, .975), (.17, 1.03), (.163, 1.03)], 'red', seg=28)

# --- things you can carry: grip at the origin, business end up +y -------------
def bat(k):
    k.lathe([(0, -.13), (.021, -.13), (.027, -.122), (.027, -.110), (.017, -.098), (.0135, -.07), (.0135, .17), (.018, .30), (.027, .44), (.033, .56), (.034, .66), (.030, .70), (.018, .715), (0, .718)], 'maple', seg=28)
    grip = [(.0145, y) for y in np.arange(-.095, .16, .0085)]; k.lathe([(r + (.0016 if i % 2 else 0), y) for i, (r, y) in enumerate(grip)], 'leather', seg=24); k.lathe([(.0345, .575), (.0350, .578), (.0350, .60), (.0345, .603)], 'red', seg=28); k.lathe([(.0345, .612), (.0350, .614), (.0350, .620), (.0345, .622)], 'black', seg=28)

def hammer(k):
    k.lathe([(0, -.14), (.017, -.14), (.021, -.12), (.019, -.05), (.0165, .1), (.0175, .45), (.02, .66), (0, .66)], 'walnut', seg=20); k.lathe([(.021, -.135), (.0235, -.13), (.0225, .06), (.019, .066)], 'rubber', seg=20); k.box(.075, .125, .10, 'steel', y=.62, r=.012, seg=2)
    for s in (-1, 1): k.lathe([(0, 0), (.046, 0), (.054, .008), (.054, .075), (.046, .088), (0, .088)], 'steel', 0, .62, s * .045, 28, rx=s * np.pi / 2)
    k.lathe([(.0545, .02), (.0565, .022), (.0565, .036), (.0545, .038)], 'orange', 0, .62, .045, 28, rx=np.pi / 2); k.lathe([(.0545, .02), (.0565, .022), (.0565, .036), (.0545, .038)], 'orange', 0, .62, -.045, 28, rx=-np.pi / 2); k.rod(.02, .012, 'brass', y=.68)

def gun(k):
    """Barrel along +y, top of the slide towards -z, grip along +z."""
    k.box(.030, .205, .036, 'black', y=.085, z=-.045, r=.005, seg=2); k.box(.028, .19, .026, 'plastic', y=.08, z=-.018, r=.005, seg=2)
    k.lathe([(0, 0), (.0075, 0), (.0075, .012), (.005, .012), (.0045, .002), (0, .002)], 'chrome', 0, .185, -.047, 16); k.box(.031, .09, .008, 'orange', y=.09, z=-.030, r=.002)
    for i in range(6): k.box(.0315, .003, .024, 'rubber', y=-.004 + i * .007, z=-.045, r=.0008)
    k.box(.005, .012, .006, 'orange', y=.175, z=-.065, r=.001); k.box(.018, .008, .007, 'black', y=-.005, z=-.065, r=.0015); k.box(.004, .045, .02, 'chrome', x=.0148, y=.075, z=-.048, r=.001)
    k.box(.031, .052, .115, 'plastic', y=.002, z=.040, r=.011, seg=3, rx=-.2)
    for i in range(7): k.box(.0325, .036, .005, 'rubber', y=.012 - i * .0022, z=.008 + i * .011, r=.0015, rx=-.2)
    k.tube([(0, .036, -.006), (0, .042, .024), (0, .062, .032), (0, .088, .026), (0, .094, -.006)], .0038, 'plastic', 8, smooth=4); k.tube([(0, .056, -.006), (0, .052, .010), (0, .058, .020)], [.0045, .0038, .003], 'chrome', 8, smooth=3); k.box(.034, .058, .012, 'plastic', y=-.010, z=.097, r=.004, seg=2, rx=-.2)
