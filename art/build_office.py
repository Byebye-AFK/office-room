"""Builds the office: rooms, furniture and weapons, with the light baked in.

  python art/build_office.py --textures DIR --out public/models [--samples 128] [--quick]

Needs Blender's Python module (bpy), numpy, pillow and pyoidn.
"""
import argparse, json, shutil, sys, time
from contextlib import contextmanager
from pathlib import Path
import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent; sys.path.insert(0, str(HERE))
import furniture as f
from glb import Glb
from shapes import Kit, MATERIALS, slab

LAYOUT = json.loads((HERE.parent / 'src/client/layout.json').read_text())
B, D, A = LAYOUT['boardroom'], LAYOUT['bullpen'], LAYOUT['armory']
ROOMS = {'boardroom': B, 'bullpen': D, 'armory': A}
obstacles, lamps, suns = [], [], []


def block(x, z, w, d, tall=1): obstacles.append(dict(x0=round(x - w / 2, 3), x1=round(x + w / 2, 3), z0=round(z - d / 2, 3), z1=round(z + d / 2, 3)))
def lamp(x, y, z, w, d, power, color=(1, .86, .68)): lamps.append(dict(at=(x, y, z), size=(w, d), power=power, color=color, facing=(0, -1, 0)))

SIDES = {'west': np.pi / 2, 'east': -np.pi / 2, 'south': np.pi, 'north': 0}  # north wall faces +z

@contextmanager
def on(k, side, along, y=0, off=0):
    """Stands on a wall of the current room, facing in. `along` is the world x or z."""
    r = ROOMS[k.room]; x, z = {'west': (r['x0'] + off, along), 'east': (r['x1'] - off, along), 'north': (along, r['z0'] + off), 'south': (along, r['z1'] - off)}[side]
    if k.room == 'boardroom' and side == 'north': z = .12 + off
    if k.room == 'bullpen' and side == 'south': z = -.12 - off
    with k.at(x, y, z, ry=SIDES[side]): yield

def wall(k, side, material, holes=(), density=26, base=.12):
    """holes: (from, to, bottom, top) in world coordinates along the wall."""
    r = ROOMS[k.room]; lo, hi = (r['z0'], r['z1']) if side in ('west', 'east') else (r['x0'], r['x1']); H = r['height']; flip = -1 if side in ('west', 'south') else 1
    tile = MATERIALS[material].get('tile', 1); cuts = sorted({lo, hi, *(c for h in holes for c in h[:2])})
    for a, b in zip(cuts, cuts[1:]):
        hole = next((h for h in holes if h[0] <= a and h[1] >= b), None)
        for y0, y1 in ([(0, H)] if not hole else [(0, hole[2]), (hole[3], H)]):
            if y1 - y0 < .01: continue
            left = min(a * flip, b * flip)
            with on(k, side, (a + b) / 2): k.sheet(b - a, y1 - y0, material, y=(y0 + y1) / 2, big=density, scroll=(left / tile, (H - y1) / tile))
        if base and not (hole and hole[2] < base):
            with on(k, side, (a + b) / 2): k.box(b - a, base, .018, 'trim', y=base / 2, z=.009, r=.004)

def floor(k, material, density=42): r = ROOMS[k.room]; k.sheet(r['x1'] - r['x0'], r['z1'] - r['z0'], material, (r['x0'] + r['x1']) / 2, 0, (r['z0'] + r['z1']) / 2, big=density, rx=-np.pi / 2)
def ceiling(k, material, density=11): r = ROOMS[k.room]; k.sheet(r['x1'] - r['x0'], r['z1'] - r['z0'], material, (r['x0'] + r['x1']) / 2, r['height'], (r['z0'] + r['z1']) / 2, big=density, rx=np.pi / 2)

def window(k, side, at, w, y0, y1, power, blind=.45, sill=True):
    h, m = y1 - y0, (y0 + y1) / 2
    with on(k, side, at):
        for s in (-1, 1): k.box(.03, h, .26, 'paint', x=s * (w / 2 - .012), y=m, z=-.12, r=.004); k.box(.07, h, .07, 'black', x=s * (w / 2 - .045), y=m, z=-.17, r=.006)
        k.box(w, .03, .26, 'paint', y=y1 - .012, z=-.12, r=.004); k.box(w + .1, .045, .36, 'stone' if sill else 'paint', y=y0 - .01, z=-.08, r=.008)
        for y in (y0 + .045, y1 - .045): k.box(w, .07, .07, 'black', y=y, z=-.17, r=.006)
        for x in ((-w / 6, w / 6) if w > 3 else (0,)): k.box(.05, h, .06, 'black', x=x, y=m, z=-.17, r=.006)
        k.box(w, .045, .055, 'black', y=y0 + h * .30, z=-.17, r=.006)
        with k.named('glass'): k.sheet(w - .06, h - .06, 'glass', y=m, z=-.17)
        k.box(w - .08, .07, .07, 'paint', y=y1 - .05, z=-.05, r=.02, seg=2)
        if blind: k.sheet(w - .12, blind, 'fabriccream', y=y1 - .06 - blind / 2, z=-.05, grid=(8, 2)); k.box(w - .12, .02, .012, 'steel', y=y1 - .06 - blind, z=-.05, r=.004)
        r, t = k.spot; suns.append(dict(at=tuple(t + r @ [0, m, -.24]), size=(w, h), power=power, color=(.80, .90, 1), facing=tuple(r @ [0, 0, 1])))

def divider(k):
    """The glass wall between the two rooms. The spot of each part is the wall's own line."""
    door = LAYOUT['door']
    for x0, x1 in ((-13.4, -4.7), (4.7, 7.6)):
        n = round((x1 - x0) / 1.45)
        for i in range(n + 1): k.box(.05, 2.95, .1, 'black', x=x0 + (x1 - x0) * i / n, y=1.825, r=.006)
        for y in (.37, 3.28): k.box(x1 - x0 + .05, .05, .26, 'black', x=(x0 + x1) / 2, y=y, r=.006)
        k.box(x1 - x0, .035, .07, 'black', x=(x0 + x1) / 2, y=2.45, r=.004)
        with k.named('glass'): k.sheet(x1 - x0, 2.9, 'glass', (x0 + x1) / 2, 1.825, 0)
    for x in (door['x0'], door['x1']): k.box(.09, 3.0, .32, 'walnut', x=x, y=1.5, r=.006)
    k.box(door['x1'] - door['x0'] + .09, .09, .32, 'walnut', x=(door['x0'] + door['x1']) / 2, y=3.0, r=.006); k.box(door['x1'] - door['x0'], .012, .26, 'steel', x=(door['x0'] + door['x1']) / 2, y=.004, r=.003)

def boardroom(k):
    k.room = 'boardroom'; door, arm = LAYOUT['door'], LAYOUT['armoryDoor']; H = B['height']; holes = [(-13.4, -4.7, .35, 3.3), (4.7, 7.6, .35, 3.3), (door['x0'], door['x1'], 0, 3.0)]
    windows = [2.6, 7.2, 11.8, 16.4]; spans = [(z - 1.75, z + 1.75, .55, 4.3) for z in windows]
    floor(k, 'oak'); ceiling(k, 'ceiling'); wall(k, 'west', 'wall', spans); wall(k, 'north', 'wall', holes); wall(k, 'south', 'brick'); wall(k, 'east', 'wall', [(arm['z0'], arm['z1'], 0, 2.6)])
    for z in windows: window(k, 'west', z, 3.5, .55, 4.3, 620, .5 if z != 11.8 else .9)
    divider(k)
    # screen wall
    s = LAYOUT['screen']; k.box(8.7, H, .03, 'black', y=H / 2, z=.135, r=.002)
    for i in range(62): k.box(.07, H - .02, .045, 'walnut', x=-4.27 + i * .14, y=H / 2, z=.17, r=.004, along=1)
    k.box(s['w'] + .1, s['h'] + .1, .05, 'plastic', x=s['x'], y=s['y'], z=s['z'] - .032, r=.012, seg=2)
    # ceiling: beams, a timber raft over the table, lamps
    for z in (.9, 5, 10, 15, 19.2): slab(k, 28, .26, .22, 'walnut', y=H - .13, z=z, density=14, skip='top left right')
    for x in (-5.4, -1.8, 1.8, 5.4):
        with k.at(x, 0, 6): f.pendant(k, H, .92, 3.0)
        lamp(x, H - .98, 6, 2.9, .06, 150)
    for x in (-10.5, 0, 10.5):
        for z in (2.6, 12.4, 17.3):
            with k.at(x, 0, z): f.panel_light(k, H, 1.6, .34)
            lamp(x, H - .06, z, 1.6, .34, 130, (1, .92, .8))
    # the managers
    t = LAYOUT['table']; seats = [q['x'] for q in LAYOUT['managerSeats']]
    with k.at(t['x'], 0, t['z']): f.board_table(k, t['w'], t['d'], seats)
    block(t['x'], t['z'], t['w'], t['d'])
    for q in LAYOUT['managerSeats']:
        with k.at(q['x'], 0, q['z'], ry=(q['x'] % 1 - .5) * .12): f.executive_chair(k)
    k.sheet(17, 6.2, 'ruggrey', 0, .007, 5.4, big=42, rx=-np.pi / 2); k.box(17.1, .006, 6.3, 'fabricblue', y=.003, z=5.4, r=.002)
    # lounge, back right
    k.sheet(6.4, 4.6, 'rug', 8.6, .008, 16.3, big=42, rx=-np.pi / 2); k.box(6.46, .007, 4.66, 'fabriccream', x=8.6, y=.0035, z=16.3, r=.002)
    with k.at(8.6, 0, 18.6, ry=np.pi): f.sofa(k, 3.1, 'fabricgrey')
    with k.at(12.1, 0, 16.2, ry=-np.pi / 2): f.sofa(k, 2.3, 'fabricgrey', ('fabricblue',))
    with k.at(6.0, 0, 15.6, ry=np.pi / 2 + .35): f.armchair(k)
    with k.at(8.6, 0, 14.3, ry=.12): f.armchair(k)
    with k.at(8.8, 0, 16.5): f.coffee_table(k, .62)
    with k.at(11.9, 0, 18.5): f.side_table(k); f.small_plant(k, .05, .522, 0, 'ceramicblue')
    with k.at(12.9, 0, 18.9, ry=-2.4): f.floor_lamp(k)
    lamp(12.7, 1.4, 18.7, .3, .3, 45, (1, .75, .48))
    for x, z, w, d in ((8.6, 18.6, 3.1, .95), (12.1, 16.2, .95, 2.3), (6, 15.6, .85, .85), (8.6, 14.3, .85, .85), (8.8, 16.5, 1.1, 1.1), (12.5, 18.8, 1.1, 1)): block(x, z, w, d)
    # library along the back wall
    for x in (-3.8, 0, 3.8):
        with on(k, 'south', x, off=.18): f.bookcase(k, 3.0, 2.9, .34)
        block(x, B['z1'] - .18, 3.0, .4)
    for x in (-1.9, 1.9):
        with k.at(x, 0, 19.5): f.snake_plant(k, .15, 'stone', .75)
        block(x, 19.5, .35, .35)
    # coffee bar, back left
    with on(k, 'south', -9.6, off=.28):
        f.credenza(k, 4.2)
        with k.at(-.9, .86, -.02), k.named('coffee'): f.espresso(k)
        for i in range(5): f.mug(k, .1 + i * .11, .86, .06 + .05 * (i % 2), ('ceramic', 'terracotta', 'ceramicblue')[i % 3], i)
        k.lathe([(0, 0), (.12, 0), (.17, .07), (.165, .072), (.11, .012), (0, .012)], 'maple', 1.05, .86, 0, 30)
        for i in range(7):
            a = i * 2.4; r = .0 if i == 6 else .075
            with k.loose('apple'): k.lathe([(0, 0), (.028, .012), (.038, .04), (.026, .07), (0, .064)], ('red', 'leaflight', 'orange')[i % 3], 1.05 + np.cos(a) * r, .875 + (.045 if i == 6 else 0), np.sin(a) * r, 14)
        for y in (1.55, 2.0):
            k.box(2.6, .035, .24, 'walnut', y=y, z=-.14, r=.004)
            for i in range(9): (f.mug if y < 1.8 else f.glass)(k, -1.1 + i * .27, y + .018, -.14)
        with k.at(1.75, .86, 0): f.palm(k, .8, 'ceramic') if False else f.small_plant(k, 0, 0, 0, 'terracotta')
    block(-9.6, B['z1'] - .28, 4.2, .56)
    for x in (-11, -9.6, -8.2):
        with k.at(x, 0, 19.4): f.dome(k, H, 2.1, .2, 'brass')
        lamp(x, 2.85, 19.4, .1, .1, 22)
    # left side: reading corner, whiteboard, plants
    with k.at(-12.2, 0, 14.2, ry=np.pi / 2 + .3): f.armchair(k, 'fabricrust')
    with k.at(-11.9, 0, 12.8): f.side_table(k); f.books(k, .16, 0, .522, 0, .22)
    block(-12.2, 14.2, .85, .85); block(-11.9, 12.8, .5, .5)
    for x, z, kind in ((-13.1, 9.5, 'fig'), (-13.1, 4.9, 'palm'), (13.1, 1.0, 'fig'), (-13.1, 19.1, 'fig'), (13.2, 13.6, 'palm'), (-13.1, .8, 'palm')):
        with k.at(x, 0, z): f.fig_tree(k, 2.4) if kind == 'fig' else f.palm(k, 2.1)
        block(x, z, .55, .55)
    # right wall: art, credenza, clock, sign over the weapons room
    for z, art, w, h in ((2.2, 'art1', 1.2, 1.6), (4.1, 'art0', 1.2, 1.6), (6.0, 'art2', 1.2, 1.6)):
        with on(k, 'east', z, 2.05): f.framed(k, art, w, h)
        with on(k, 'east', z, 3.35): k.tube([(0, -.1, .0), (0, 0, .12), (0, .0, .2)], .008, 'brass', 8); k.box(.5, .035, .05, 'brass', z=.2, r=.012); k.sheet(.46, .035, 'lamp', y=-.019, z=.2, rx=np.pi / 2)
        lamp(13.78, 3.3, z, .1, .45, 16)
    with on(k, 'east', 4.1, off=.27): f.credenza(k, 3.6, .72); f.lathe_vase(k, 1.2, .72, 0); f.books(k, .3, -1.2, .72, 0, .26); k.box(.3, .03, .22, 'fabricblue', x=.0, y=.735, r=.003)
    block(B['x1'] - .27, 4.1, .54, 3.6)
    with on(k, 'east', 12.7, 2.6): f.clock(k, .3)
    m = (arm['z0'] + arm['z1']) / 2; depth = A['x0'] - B['x1']
    for z in (arm['z0'], arm['z1']): k.box(depth + .06, 2.6, .07, 'black', x=B['x1'] + depth / 2, y=1.3, z=z, r=.006)
    k.box(depth + .06, .08, arm['z1'] - arm['z0'] + .07, 'black', x=B['x1'] + depth / 2, y=2.6, z=m, r=.006); k.box(depth + .02, .012, arm['z1'] - arm['z0'], 'steel', x=B['x1'] + depth / 2, y=.004, z=m, r=.003)
    with on(k, 'east', m, 2.98): k.box(1.72, .46, .05, 'black', z=.03, r=.01); k.sheet(1.64, .41, 'sign', z=.056, picture=True)
    with k.at(-9.6, 0, 1.6, ry=.45): f.whiteboard_stand(k)
    block(-9.6, 1.6, 1.8, .6)

def bullpen(k):
    k.room = 'bullpen'; H = D['height']; door = LAYOUT['door']; holes = [(-13.4, -4.7, .35, 3.3), (4.7, 7.6, .35, 3.3), (door['x0'], door['x1'], 0, 3.0)]; windows = [-3.2, -7.9, -12.6, -17.3]; spans = [(z - 1.75, z + 1.75, .75, 4.1) for z in windows]
    floor(k, 'carpet'); ceiling(k, 'ceiling'); wall(k, 'south', 'wallcool', holes); wall(k, 'west', 'wallcool', spans); wall(k, 'east', 'wallcool', spans); wall(k, 'north', 'wallgreen')
    for z in windows: window(k, 'west', z, 3.5, .75, 4.1, 520, .6); window(k, 'east', z, 3.5, .75, 4.1, 380, .4)
    tones = ('fabricblue', 'fabricgrey', 'fabricrust')
    for i, q in enumerate(LAYOUT['deskSeats']):
        with k.at(q['x'], 0, q['z']): f.workstation(k, i, tones[(i + i // 3) % 3]); f.task_chair(k, tones[(i + 1) % 3]); k.sheet(3.4, 2.6, 'ruggrey', 0, .006, .3, big=36, rx=-np.pi / 2); f.pendant(k, H, 1.5, 2.0)
        lamp(q['x'], H - 1.56, q['z'], 1.9, .06, 120, (1, .93, .84)); block(q['x'], q['z'] + LAYOUT['desk']['ahead'], 2.4, .98)
    for x in (-11.2, -4.25, 4.25, 11.2):
        for z in (-3, -11, -17.6):
            with k.at(x, 0, z): f.panel_light(k, H, 1.6, .34)
            lamp(x, H - .06, z, 1.6, .34, 110, (.95, .97, 1))
    for x in (-4.25, 4.25):
        for z in (-11,): slab(k, .5, H, .5, 'white', x, H / 2, z, 30, 'top bottom'); k.box(.54, .12, .54, 'black', x=x, y=.06, z=z, r=.006); block(x, z, .5, .5)
    # ducts and beams overhead
    for z in (-5.2, -9.4, -13.4, -17): slab(k, 28, .2, .18, 'trim', y=H - .1, z=z, density=14, skip='top left right')
    k.tube([(-13.9, H - .42, -15.6), (13.9, H - .42, -15.6)], .2, 'trim', 20)
    for x in range(-13, 14, 2): k.tube([(x, H - .42, -15.6), (x + .05, H - .42, -15.6)], .212, 'trim', 20)
    # far wall: storage, print corner, boards, a coat of shelves
    for x, w in ((-10.6, 3.6), (-6.4, 3.6)):
        with on(k, 'north', x, off=.18): f.bookcase(k, w, 2.3, .34, 'maple', 5)
        block(x, D['z0'] + .18, w, .4)
    with on(k, 'north', -2.2, off=.32): f.filing(k, 5)
    block(-2.2, D['z0'] + .32, 2.36, .66)
    with on(k, 'north', 3.0, 1.75): k.box(3.1, 1.6, .03, 'steel', z=.015, r=.006); k.sheet(3.0, 1.5, 'whiteboard', z=.032, picture=True); k.box(1.4, .02, .08, 'steel', y=-.8, z=.06, r=.005)
    with on(k, 'north', 6.6, 1.8): f.framed(k, 'cork', 2.0, 1.25, 'maple', 0)
    with on(k, 'north', 8.6, 1.9): k.sheet(.45, .56, 'calendar', z=.006, picture=True)
    with on(k, 'north', 0.3, 3.4): f.clock(k, .28)
    with on(k, 'north', 10.2, off=.35), k.named('printer'): f.printer(k)
    with on(k, 'north', 11.5, off=.3): f.credenza(k, 1.5, .8, .5, 'maple', 'white'); [k.box(.21, .05, .3, 'white', x=-.45 + i * .3, y=.825, r=.004) for i in range(3)]
    with on(k, 'north', 13.0, off=.3), k.named('cooler'): f.water_cooler(k)
    block(10.2, D['z0'] + .35, .7, .66); block(11.5, D['z0'] + .3, 1.5, .55); block(13.0, D['z0'] + .3, .4, .4)
    # a sofa corner by the glass
    k.sheet(5, 3.0, 'rug', -9.4, .008, -2.4, big=36, rx=-np.pi / 2)
    with k.at(-9.4, 0, -.95, ry=np.pi): f.sofa(k, 2.6, 'fabricblue', ('fabriccream', 'fabricrust'))
    with k.at(-9.4, 0, -2.6): f.coffee_table(k, .5)
    with k.at(-11.6, 0, -2.4, ry=np.pi / 2 - .2): f.armchair(k)
    block(-9.4, -.95, 2.6, .95); block(-9.4, -2.6, .9, .9); block(-11.6, -2.4, .85, .85)
    # high table with stools
    with k.at(2.2, 0, -2.4):
        k.box(2.2, .045, .75, 'walnut', y=1.05, r=.01, seg=2)
        for s in (-1, 1): k.tube([(s * .95, 0, -.3), (s * .95, 1.03, -.3), (s * .95, 1.03, .3), (s * .95, 0, .3)], .018, 'black', 8)
        k.tube([(-.95, .2, 0), (.95, .2, 0)], .012, 'black', 8); f.laptop(k, -.5, 1.073, 0, .1); f.mug(k, .3, 1.073, .1, 'terracotta'); f.paper(k, .65, 1.073, -.05, .2)
        for x in (-.6, .6):
            for s in (-1, 1):
                with k.at(x, 0, s * .62): k.lathe([(0, .70), (.16, .70), (.175, .725), (.165, .75), (0, .755)], 'leathertan', seg=26); [k.tube([(np.cos(a) * .2, 0, np.sin(a) * .2), (np.cos(a) * .1, .7, np.sin(a) * .1)], .011, 'black', 7) for a in (.785, 2.356, 3.927, 5.498)]; k.tube([(np.cos(a) * .16, .28, np.sin(a) * .16) for a in np.linspace(0, 2 * np.pi, 17)[:-1]], .008, 'black', 6, True)
    block(2.2, -2.4, 2.2, 1.5)
    for x, z, kind in ((-13.1, -5.6, 'palm'), (13.1, -5.6, 'fig'), (13.1, -10.3, 'palm'), (-13.1, -10.3, 'fig'), (-13.2, -19.2, 'fig'), (13.1, -.9, 'fig'), (-13.1, -15, 'palm'), (13.1, -15, 'fig')):
        with k.at(x, 0, z): f.fig_tree(k, 2.3, potted='stone') if kind == 'fig' else f.palm(k, 2.0)
        block(x, z, .55, .55)
    with on(k, 'south', 12.6, 1.9): f.framed(k, 'art2', .9, 1.2)

def armory(k):
    k.room = 'armory'; H = A['height']; d = LAYOUT['armoryDoor']; cx, cz = (A['x0'] + A['x1']) / 2, (A['z0'] + A['z1']) / 2
    floor(k, 'concrete', 60); ceiling(k, 'ceilingdark', 20); wall(k, 'west', 'brick', [(d['z0'], d['z1'], 0, 2.6)], 40, 0)
    for side in ('east', 'north', 'south'): wall(k, side, 'brickdark', density=40, base=0)
    w = LAYOUT['weapons']; zs = [w[n]['z'] for n in ('bat', 'hammer', 'gun')]; mid = sum(zs) / 3
    with on(k, 'east', mid): f.rack_wall(k, 7.2, [z - mid for z in zs])
    for z in zs: lamp(A['x1'] - .22, 2.38, z, .2, .26, 60, (1, .92, .8))
    block(A['x1'] - .17, mid, .36, 7.2)
    with on(k, 'south', cx - 1.4, off=.42): f.workbench(k)
    block(cx - 1.4, A['z1'] - .42, 2.6, .8)
    with on(k, 'south', cx - 1.4, 1.7): k.box(2.4, .9, .025, 'pegboard', z=.013, r=.004); [k.box(.03, .22, .012, 'steel', x=-1 + i * .19, y=.08, z=.05, r=.004) or k.box(.045, .14, .025, ('red', 'yellow', 'black', 'orange')[i % 4], x=-1 + i * .19, y=-.1, z=.05, r=.01, seg=2) for i in range(11)]
    with on(k, 'south', cx + 2.6, off=.3): f.shelving(k)
    block(cx + 2.6, A['z1'] - .3, 1.9, .55)
    with on(k, 'north', cx - 2.2, off=.27): f.lockers(k, 5)
    block(cx - 2.2, A['z0'] + .27, 2.1, .54)
    with k.at(cx + 1.0, 0, A['z0'] + .7, ry=.2), k.named('dummy'): f.dummy(k)
    block(cx + 1.0, A['z0'] + .7, .55, .55)
    with on(k, 'north', cx + 2.4, 1.75): f.framed(k, 'target', .75, 1.06, 'maple', 0)
    with on(k, 'north', cx + 3.5, 1.75): f.framed(k, 'target', .75, 1.06, 'maple', 0)
    for x, z, s, r in ((A['x0'] + .55, A['z1'] - .55, .7, .1), (A['x0'] + 1.3, A['z1'] - .5, .55, -.15), (A['x0'] + .5, A['z0'] + 1.2, .6, .25)):
        with k.at(x, 0, z, ry=r): f.crate(k, s, s * .8)
        block(x, z, s, s)
    with k.at(A['x0'] + .58, .56, A['z1'] - .55, ry=-.2): f.crate(k, .5, .4)
    with k.at(cx - .3, .0, cz + .1):  # bench in the middle, with a long mat under it
        k.box(5.4, .012, 3.2, 'rubber', y=.006, r=.004); k.box(1.7, .06, .42, 'maple', y=.45, r=.01, seg=2); [k.tube([(s * .65, 0, -.16), (s * .65, .42, -.12), (s * .65, .42, .12), (s * .65, 0, .16)], .016, 'black', 8) for s in (-1, 1)]
    block(cx - .3, cz + .1, 1.7, .45)
    for i in range(14): k.box(.16, .003, .09, 'yellow' if i % 2 == 0 else 'black', x=A['x0'] + .16, y=.002, z=d['z0'] + .07 + i * .143, r=.001)
    for x in (cx - 2.6, cx + 1.2):
        for z in (cz - 2, cz + 2):
            with k.at(x, 0, z): f.dome(k, H, .8, .26)
            lamp(x, H - .86, z, .16, .16, 210, (1, .9, .76))
    for z in (A['z0'] + .5, A['z1'] - .5): k.tube([(A['x0'], H - .2, z), (A['x1'], H - .2, z)], .045, 'steel', 12)
    slab(k, 10, .24, .16, 'pegboard', cx, H - .12, cz, 16, 'top left right')

def weapons(k):
    k.room = 'weapons'
    for name in ('bat', 'hammer', 'gun'):
        with k.named(name): getattr(f, name)(k)

def lathe_vase(k, x, y, z):
    with k.loose('vase'): _vase(k, x, y, z)

def _vase(k, x, y, z):
    k.lathe([(0, 0), (.06, 0), (.10, .1), (.08, .24), (.035, .32), (.045, .36), (.038, .36), (.028, .32), (0, .3)], 'ceramicblue', x, y, z, 30)
    for i in range(9): a = i * 2.4; f.leaf(k, (x, y + .33, z), (np.cos(a) * .6, 1.3, np.sin(a) * .6), .4, .05, 'leaflight', .25, 4)
f.lathe_vase = lathe_vase

# --- baking -------------------------------------------------------------------
def pack(sheets, size=2048, pad=3):
    """Finds each big surface a place in one picture; returns pixel boxes."""
    scale = 1.0
    while True:
        boxes, x, y, row, ok = {}, 0, 0, 0, True
        for i in sorted(range(len(sheets)), key=lambda i: -sheets[i]['big']['h'] * sheets[i]['big']['density']):
            b = sheets[i]['big']; w, h = (max(3, int(v * b['density'] * scale)) for v in (b['w'], b['h']))
            if x + w + 2 * pad > size: x, y, row = 0, y + row, 0
            if x + w + 2 * pad > size or y + h + 2 * pad > size: ok = False; break
            boxes[i] = (x + pad, y + pad, w, h); x += w + 2 * pad; row = max(row, h + 2 * pad)
        if ok: return boxes, scale
        scale *= .97

def bake(k, textures, samples, atlas):
    import bpy
    from mathutils import Matrix, Vector
    bpy.ops.wm.read_factory_settings(use_empty=True); scene = bpy.context.scene; scene.render.engine = 'CYCLES'; c = scene.cycles; c.device = 'CPU'; c.samples = samples; c.max_bounces = 7; c.diffuse_bounces = 6; c.sample_clamp_indirect = 6; c.use_adaptive_sampling = False; c.caustics_reflective = c.caustics_refractive = False
    world = bpy.data.worlds.new('w'); scene.world = world; world.use_nodes = True; world.node_tree.nodes['Background'].inputs[0].default_value = (.6, .75, .95, 1); world.node_tree.nodes['Background'].inputs[1].default_value = .0
    images, used = {}, sorted({p['material'] for p in k.pieces})
    def material(name, image=None):
        m, spec = bpy.data.materials.new(name), MATERIALS[name]; m.use_nodes = True; t = m.node_tree; shader = t.nodes['Principled BSDF']; color = [int(spec.get('color', '#ffffff')[i:i + 2], 16) / 255 for i in (1, 3, 5)]; color = [((v + .055) / 1.055) ** 2.4 if v > .04 else v / 12.92 for v in color]; shader.inputs['Roughness'].default_value = 1; shader.inputs['Specular IOR Level'].default_value = 0
        if spec.get('map'):
            node = t.nodes.new('ShaderNodeTexImage'); node.image = images.setdefault(spec['map'], bpy.data.images.load(str(textures / f"{spec['map']}.jpg"))); uv = t.nodes.new('ShaderNodeUVMap'); uv.uv_map = 'uv'; t.links.new(uv.outputs[0], node.inputs[0]); mix = t.nodes.new('ShaderNodeVectorMath'); mix.operation = 'MULTIPLY'; mix.inputs[1].default_value = color; t.links.new(node.outputs[0], mix.inputs[0]); t.links.new(mix.outputs[0], shader.inputs['Base Color'])
        else: shader.inputs['Base Color'].default_value = (*color, 1)
        if image: node = t.nodes.new('ShaderNodeTexImage'); node.image = image; t.nodes.active = node; node.select = True
        return m
    def solid(name, pieces, image=None, boxes=None):
        starts = np.cumsum([0] + [len(p['points']) for p in pieces]); points = np.concatenate([p['points'] for p in pieces]); tris = np.concatenate([p['triangles'] + s for p, s in zip(pieces, starts)])
        mesh = bpy.data.meshes.new(name); mesh.from_pydata([], [], []); mesh.vertices.add(len(points)); mesh.vertices.foreach_set('co', points.astype(np.float32).ravel()); mesh.loops.add(tris.size); mesh.loops.foreach_set('vertex_index', tris.astype(np.int32).ravel()); mesh.polygons.add(len(tris)); mesh.polygons.foreach_set('loop_start', np.arange(len(tris), dtype=np.int32) * 3)
        names = sorted({p['material'] for p in pieces}); [mesh.materials.append(material(n, image)) for n in names]; mesh.polygons.foreach_set('material_index', np.concatenate([np.full(len(p['triangles']), names.index(p['material']), np.int32) for p in pieces]))
        uv = np.concatenate([p['uv'] for p in pieces]); layer = mesh.uv_layers.new(name='uv'); layer.data.foreach_set('uv', np.stack([uv[:, 0], 1 - uv[:, 1]], 1)[tris.ravel()].astype(np.float32).ravel())
        if boxes:
            for i, p in enumerate(pieces): x, y, w, h = boxes[i]; b = p['big']; local = np.array([[0, 1], [1, 1], [0, 0], [1, 0]], float); p['uv1'] = (local * [w, h] + [x, y]) / atlas
            uv1 = np.concatenate([p['uv1'] for p in pieces]); layer = mesh.uv_layers.new(name='light'); layer.data.foreach_set('uv', np.stack([uv1[:, 0], 1 - uv1[:, 1]], 1)[tris.ravel()].astype(np.float32).ravel()); mesh.uv_layers.active = layer; layer.active_render = True
        else: mesh.attributes.new('light', 'FLOAT_COLOR', 'POINT'); mesh.color_attributes.active_color = mesh.color_attributes['light']; mesh.color_attributes.render_color_index = 0
        mesh.update(calc_edges=True); mesh.validate(); mesh.normals_split_custom_set_from_vertices(np.concatenate([p['normals'] for p in pieces]).astype(np.float32))
        o = bpy.data.objects.new(name, mesh); scene.collection.objects.link(o); return o
    todo = []
    lit = [p for p in k.pieces if p['room'] != 'weapons' and not MATERIALS[p['material']].get('light') and p['material'] != 'glass']
    for room in ROOMS:
        big = [p for p in lit if p['room'] == room and p['big']]; small = [p for p in lit if p['room'] == room and not p['big']]
        boxes, scale = pack(big, atlas); image = bpy.data.images.new(room, atlas, atlas, float_buffer=True, alpha=False); image.colorspace_settings.name = 'Non-Color'; print(room, 'atlas scale', round(scale, 2), 'points', sum(len(p['points']) for p in small), flush=True)
        todo += [(solid(f'{room}-big', big, image, boxes), big, image, boxes), (solid(f'{room}-small', small), small, None, None)]
    def light(kind, at, toward, **settings):
        data = bpy.data.lights.new(kind, kind); [setattr(data, a, v) for a, v in settings.items()]; o = bpy.data.objects.new(kind, data); scene.collection.objects.link(o); o.matrix_world = Matrix.Translation(at) @ Vector(toward).to_track_quat('-Z', 'Y').to_matrix().to_4x4()
    for l in lamps: 
        along_x = l['size'][0] >= l['size'][1]; light('AREA', l['at'], l['facing'], shape='RECTANGLE', size=l['size'][0], size_y=l['size'][1], energy=l['power'], color=l['color'], spread=np.pi)
        o = scene.collection.objects[-1]; o.matrix_world = Matrix.Translation(l['at']) @ Matrix.Rotation(-np.pi / 2, 4, 'X')
    for l in suns: light('AREA', l['at'], l['facing'], shape='RECTANGLE', size=l['size'][0], size_y=l['size'][1], energy=l['power'], color=l['color'])
    for i, l in enumerate(suns): o = scene.collection.objects[-len(suns) + i]; o.matrix_world = Matrix.Translation(l['at']) @ Matrix.Rotation(-np.pi / 2 if l['facing'][0] > 0 else np.pi / 2, 4, 'Y')
    light('SUN', (0, 0, 0), (.80, -.50, -.26), energy=7.5, color=(1, .84, .64), angle=.012)
    scene.render.bake.use_pass_direct = scene.render.bake.use_pass_indirect = True; scene.render.bake.use_pass_color = False; scene.render.bake.margin = 3
    for o, pieces, image, boxes in todo:
        start = time.time(); [x.select_set(x == o) for x in scene.objects]; bpy.context.view_layer.objects.active = o; c.samples = samples if image else samples * 2
        bpy.ops.object.bake(type='DIFFUSE', target='IMAGE_TEXTURES' if image else 'VERTEX_COLORS', use_clear=True, margin=3)
        if image:
            a = np.empty(atlas * atlas * image.channels, np.float32); image.pixels.foreach_get(a); a = a.reshape(atlas, atlas, -1)[::-1, :, :3].copy()
            np.save(CACHE / f'{o.name}.npy', a)
        else:
            a = np.empty(len(o.data.vertices) * 4, np.float32); o.data.color_attributes['light'].data.foreach_get('color', a); a = a.reshape(-1, 4)[:, :3]; at = 0
            for p in pieces: n = len(p['points']); p['light'] = a[at:at + n].copy(); at += n
            np.save(CACHE / f'{o.name}.npy', a)
        print(o.name, f'baked in {time.time() - start:.0f}s, mean {a.mean():.3f}, 99% {np.percentile(a, 99):.2f}', flush=True)

CACHE = None
if __name__ == '__main__':
    args = argparse.ArgumentParser(); args.add_argument('--textures', required=True); args.add_argument('--out', default='public/models'); args.add_argument('--cache', required=True); args.add_argument('--samples', type=int, default=128); args.add_argument('--atlas', type=int, default=2048); args.add_argument('--stage', choices=('bake', 'export', 'both'), default='both'); args = args.parse_args()
    CACHE = Path(args.cache); CACHE.mkdir(parents=True, exist_ok=True)
    k = Kit(); boardroom(k); bullpen(k); armory(k); weapons(k); print(len(k.pieces), 'pieces', sum(len(p['triangles']) for p in k.pieces), 'triangles')
    if args.stage != 'export': bake(k, Path(args.textures), args.samples, args.atlas)
    if args.stage != 'bake':
        from export import export; export(k, ROOMS, obstacles, CACHE, Path(args.textures), Path(args.out), args.atlas, pack)
