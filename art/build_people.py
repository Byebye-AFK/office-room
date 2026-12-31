"""Builds the people of the office as rigged GLB files.

Everything comes from CC0 data (see art/README.md):
  --makehuman   the MakeHuman repository: base mesh and body/face shapes
  --wardrobe    HumanForge's assets/human folder: rig, clothes, hair, skins

  python art/build_people.py --makehuman DIR --wardrobe DIR --out public/models/people
"""
import argparse, gzip, json, struct
from pathlib import Path
import numpy as np
from PIL import Image
from glb import Glb, linear

def person(shape, skin, hair, hair_color, clothes, face=None, eyes='brown', brows='eyebrow001', height=0.0, dye=None, tan='#ffffff'):
    return dict(shape=shape, skin=skin, hair=hair, hair_color=hair_color, clothes=clothes, face=face or {}, eyes=eyes, brows=brows, height=height, dye=dye or {}, tan=tan)

# shape: race weights, gender (0 female, 1 male), age (0 young, 1 old), muscle and weight (-1..1)
def shape(race, gender, age=0.0, muscle=0.0, weight=0.0): return dict(race=race, gender=gender, age=age, muscle=muscle, weight=weight)

CAST = {
    # the four managers
    'morgan': person(shape({'african': .85, 'caucasian': .15}, 1, .38, .3, .15), 'middleage_african_male', 'short04', '#1b1512', ['toigo_male_double-breasted_suit', 'shoes03'],
                     {'chin/chin-width-incr': .4, 'nose/nose-scale-horiz-incr': .25, 'head/head-square': .4}, 'brown', 'eyebrow006', .35),
    'sofia': person(shape({'asian': .35, 'caucasian': .4, 'african': .25}, 0, .22, 0, -.1), 'middleage_asian_female', 'culturalibre_hair_01', '#1a100c', ['toigo_female_suit_2', 'shoes04'],
                    {'head/head-oval': .5, 'mouth/mouth-lowerlip-volume-incr': .4, 'eyes/r-eye-scale-incr': .3, 'eyes/l-eye-scale-incr': .3}, 'brown', 'eyebrow002', .1, dye={'toigo_female_suit_2': '#5b2434'}, tan='#d9b294'),
    'dante': person(shape({'caucasian': .8, 'african': .2}, 1, .25, .2, -.1), 'middleage_caucasian_male', 'culturalibre_hair_02', '#3a2a1e', ['toigo_male_suit_3', 'shoes03'],
                    {'nose/nose-hump-incr': .35, 'chin/chin-prominent-incr': .4, 'cheek/l-cheek-bones-incr': .4, 'cheek/r-cheek-bones-incr': .4}, 'green', 'eyebrow009', .2),
    'ingrid': person(shape({'caucasian': 1}, 0, .5, .1, 0), 'middleage_caucasian_female', 'toigo_curled_under_bob', '#cdb892', ['toigo_female_double-breasted_suit', 'shoes04'],
                     {'head/head-rectangular': .35, 'nose/nose-scale-vert-incr': .2, 'chin/chin-height-incr': .25}, 'blue', 'eyebrow003', .3),
    # the desk agents
    'desk1': person(shape({'asian': 1}, 1, .05, 0, -.2), 'young_asian_male', 'short02', '#15100e', ['male_casualsuit02', 'shoes01'],
                    {'head/head-oval': .4}, 'brown', 'eyebrow004', 0, dye={'male_casualsuit02': '#3d4348'}),
    'desk2': person(shape({'african': .8, 'caucasian': .2}, 0, .05, .1, 0), 'young_african_female', 'afro01', '#1d1410', ['female_casualsuit01', 'shoes02'],
                    {'mouth/mouth-upperlip-volume-incr': .3, 'cheek/l-cheek-volume-incr': .3, 'cheek/r-cheek-volume-incr': .3}, 'brown', 'eyebrow007', .05, dye={'female_casualsuit01': '#b5812f'}),
    'desk3': person(shape({'caucasian': 1}, 1, .12, .1, .45), 'young_caucasian_male', 'short01', '#7a4a26', ['male_casualsuit03', 'shoes05'],
                    {'head/head-round': .5, 'nose/nose-volume-incr': .4}, 'lightblue', 'eyebrow010', .1),
    'desk4': person(shape({'caucasian': .9, 'asian': .1}, 0, .02, 0, -.2), 'young_caucasian_female', 'ponytail01', '#8a5a34', ['female_casualsuit01', 'shoes01'],
                    {'head/head-triangular': .3, 'nose/nose-point-up': .3}, 'grey', 'eyebrow002', 0, dye={'female_casualsuit01': '#d8d2c4'}),
    'desk5': person(shape({'african': 1}, 1, .02, .35, 0), 'young_african_male', 'short03', '#120d0b', ['male_casualsuit04', 'shoes06'],
                    {'chin/chin-width-incr': .25}, 'brown', 'eyebrow006', .2, dye={'male_casualsuit04': '#2f5d50'}),
    'desk6': person(shape({'asian': 1}, 0, .1, 0, 0), 'young_asian_female', 'toigo_blunt_bob_with_bangs', '#17100e', ['female_elegantsuit01', 'shoes04'],
                    {'head/head-round': .3, 'mouth/mouth-scale-horiz-decr': .2}, 'brown', 'eyebrow005', -.1),
    'desk7': person(shape({'caucasian': .7, 'asian': .3}, 1, .6, 0, .1), 'old_caucasian_male', 'short04', '#a8a49c', ['male_casualsuit01', 'shoes01'],
                    {'nose/nose-scale-vert-incr': .3, 'head/head-rectangular': .4}, 'grey', 'eyebrow009', .05),
    'desk8': person(shape({'african': .5, 'caucasian': .5}, 0, .3, 0, .35), 'middleage_african_female', 'braid01', '#2a1a12', ['female_casualsuit01', 'shoes02'],
                    {'head/head-square': .2}, 'brownlight', 'eyebrow001', 0, dye={'female_casualsuit01': '#7c3f58'}),
    # the player
    'you': person(shape({'caucasian': .6, 'asian': .4}, 1, .1, .25, -.05), 'young_caucasian_male', 'short02', '#2a1d16', ['male_elegantsuit01', 'shoes03'],
                  {'chin/chin-prominent-incr': .3}, 'brown', 'eyebrow004', .25),
}

# Where a garment's printed logo is, and the part that is jeans, as fractions of its texture.
LOGO = {'male_casualsuit02': (.56, .165, .075), 'male_casualsuit04': (.555, .165, .075), 'female_casualsuit01': (.79, .22, .09)}
JEANS = {'male_casualsuit02': (0, .40, .74, 1), 'male_casualsuit04': (0, .40, .74, 1), 'female_casualsuit01': (0, .43, .74, 1)}


def dyed(path, garment, color):
    """The garment's texture in another colour, without its logo. Jeans, shirt fronts and ties keep theirs."""
    image = np.asarray(Image.open(path).convert('RGB')).astype(float) / 255
    size = image.shape[0]; high, low = image.max(2), image.min(2)
    mask = (high - low) / np.maximum(high, 1e-3) > .35
    if garment in JEANS:
        x0, y0, x1, y1 = (int(v * size) for v in JEANS[garment]); mask[:] = True; mask[y0:y1, x0:x1] = False
    if garment in LOGO:
        x, y, r = LOGO[garment]; x, y, r = int(x * size), int(y * size), int(r * size)
        yy, xx = np.mgrid[:size, :size]; far = np.hypot(xx - x, yy - y)
        ring = image[(far > r) & (far < r * 1.12)]; cloth = np.median(ring, axis=0)
        fade = np.clip((r * 1.1 - far) / (r * .1), 0, 1)[..., None]
        grain = np.random.default_rng(1).normal(1, .02, (size, size, 1))
        image = image * (1 - fade) + cloth * grain * fade
    light = image @ [.3, .59, .11]; middle = np.median(light[mask])
    target = np.array([int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)])
    image[mask] = np.clip(target * (1 + (light[mask] / middle - 1)[:, None] * .7), 0, 1)
    return Image.fromarray((image * 255).astype(np.uint8))


SMILE = {'mouth-corner-puller': .9, 'mouth-elevation': .15}
BLINK = {'eye-left-closure': 1, 'eye-right-closure': 1}
TALK = {'mouth-open': .55}


class Library:
    def __init__(self, makehuman, wardrobe):
        data = Path(makehuman) / 'makehuman' / 'data'
        self.targets = data / 'targets'
        self.wardrobe = Path(wardrobe)
        self.manifest = json.loads((self.wardrobe / 'manifest.json').read_text())
        lines = (data / '3dobjs' / 'base.obj').read_text().splitlines()
        self.base = np.array([[float(x) for x in l.split()[1:4]] for l in lines if l.startswith('v ')]) * 0.1
        self.cache = {}

    def target(self, name):
        if name not in self.cache:
            numbers = ' '.join(l for l in (self.targets / f'{name}.target').read_text().splitlines() if not l.startswith('#'))
            rows = np.array(numbers.split(), float).reshape(-1, 4)
            self.cache[name] = (rows[:, 0].astype(int), rows[:, 1:4] * 0.1)
        return self.cache[name]

    def apply(self, points, name, weight):
        if abs(weight) > 1e-4:
            index, delta = self.target(name)
            points[index] += delta * weight

    def proxy(self, id):
        return next(p for p in self.manifest['proxies'] if p['id'] == id)


def read_glb(path):
    raw = gzip.decompress(Path(path).read_bytes())
    size = struct.unpack('<I', raw[12:16])[0]
    doc, blob = json.loads(raw[20:20 + size]), raw[28 + size:]
    kinds = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
    def read(i):
        a = doc['accessors'][i]; view = doc['bufferViews'][a['bufferView']]
        width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]; kind = np.dtype(kinds[a['componentType']])
        start = view.get('byteOffset', 0) + a.get('byteOffset', 0); stride = view.get('byteStride', width * kind.itemsize)
        rows = np.lib.stride_tricks.as_strided(np.frombuffer(blob, np.uint8, offset=start)[:(a['count'] - 1) * stride + width * kind.itemsize], (a['count'], width * kind.itemsize), (stride, 1))
        out = np.ascontiguousarray(rows).view(kind).reshape(a['count'], width)
        return out.astype(np.float64) / np.iinfo(kind).max if a.get('normalized') else out
    prim = doc['meshes'][0]['primitives'][0]
    return {k: read(v) for k, v in prim['attributes'].items()}, read(prim['indices']).ravel().astype(np.uint32)


def shaped_base(lib, who):
    s, points = who['shape'], lib.base.copy()
    ages = {'young': 1 - s['age'], 'old': s['age']}
    genders = {'male': s['gender'], 'female': 1 - s['gender']}
    split = lambda v, name: {f'average{name}': 1 - abs(v), f'max{name}' if v > 0 else f'min{name}': abs(v)}
    for age, wa in ages.items():
        for gender, wg in genders.items():
            if wa * wg < 1e-3: continue
            for race, wr in s['race'].items(): lib.apply(points, f'macrodetails/{race}-{gender}-{age}', wa * wg * wr)
            for muscle, wm in split(s['muscle'], 'muscle').items():
                for weight, ww in split(s['weight'], 'weight').items():
                    lib.apply(points, f'macrodetails/universal-{gender}-{age}-{muscle}-{weight}', wa * wg * wm * ww)
                    side = 'maxheight' if who['height'] > 0 else 'minheight'
                    lib.apply(points, f'macrodetails/height/{gender}-{age}-{muscle}-{weight}-{side}', wa * wg * wm * ww * abs(who['height']) * .5)
                    lib.apply(points, f'macrodetails/proportions/{gender}-{age}-{muscle}-{weight}-idealproportions', wa * wg * wm * ww * .15)
    for name, weight in who['face'].items(): lib.apply(points, name, weight)
    return points


def expression(lib, points, units):
    moved = points.copy()
    for unit, weight in units.items(): lib.apply(moved, f'expression/units/caucasian/{unit}', weight)
    return moved


def fit(proxy, mesh, points):
    """Places a piece of clothing or hair on the shaped body."""
    scale = np.array([abs(points[a][i] - points[b][i]) / size for i, (a, b, size) in enumerate(proxy['scale'])])
    return np.einsum('ij,ijk->ik', mesh['_REFW'], points[mesh['_REFS'].astype(int)]) + mesh['_OFFS'] * scale


def normals(points, triangles, weld):
    t = triangles.reshape(-1, 3)
    face = np.cross(points[t[:, 1]] - points[t[:, 0]], points[t[:, 2]] - points[t[:, 0]])
    total = np.zeros((weld.max() + 1, 3))
    for i in range(3): np.add.at(total, weld[t[:, i]], face)
    out = total[weld]
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-12)


def build(lib, name, who, out):
    points = shaped_base(lib, who)
    faces = [expression(lib, points, units) for units in (BLINK, SMILE, TALK)]
    glb = Glb(); doc = glb.doc
    doc['meshes'] = [dict(name='person', primitives=[], extras=dict(targetNames=['blink', 'smile', 'talk']), weights=[0, 0, 0])]
    worn = [lib.proxy(c) for c in who['clothes']]
    hidden = np.zeros(len(points), bool)
    for p in worn:
        for start, end in p.get('deleteVerts', []): hidden[start:end + 1] = True

    parts = []
    body, triangles = read_glb(lib.wardrobe / lib.manifest['body']['file'])
    source = body['_MH'].ravel().astype(int)
    parts.append(dict(name='skin', at=[p[source] for p in (points, *faces)], uv=body['TEXCOORD_0'], joints=body['JOINTS_0'], weights=body['WEIGHTS_0'], triangles=triangles, weld=source,
                      keep=~hidden[source], material=dict(pbrMetallicRoughness=dict(baseColorTexture=glb.texture(lib.wardrobe / 'skins' / f"{who['skin']}{SKIN}", 1024 if name.startswith('desk') else 2048, 90), baseColorFactor=linear(who['tan']), metallicFactor=0, roughnessFactor=.52))))
    eyes = next(p for p in lib.manifest['proxies'] if p['kind'] == 'eyes')
    for p in [eyes, lib.proxy(who['brows']), lib.proxy('eyelashes01'), lib.proxy(who['hair']), *worn]:
        mesh, triangles = read_glb(lib.wardrobe / p['file'])
        at = [fit(p, mesh, shape_) for shape_ in (points, *faces)]
        _, weld = np.unique(np.round(at[0], 5), axis=0, return_inverse=True)
        kind = p['kind']
        texture = lib.wardrobe / (f"eyes/{who['eyes']}.webp" if kind == 'eyes' else p['texture'])
        if p['id'] in who['dye']: texture = dyed(texture, p['id'], who['dye'][p['id']])
        color = dict(eyes='#ffffff', eyebrows=who['hair_color'], eyelashes='#1a1311', hair=who['hair_color']).get(kind, '#ffffff')
        pbr = dict(baseColorTexture=glb.texture(texture, 1024 if kind in ('clothes', 'hair') else 512), metallicFactor=0, roughnessFactor=dict(eyes=.12, hair=.62, eyebrows=.9, eyelashes=.9).get(kind, p.get('roughness', .5 if 'shoes' in p['id'] else .86)))
        if p.get('tintable') or kind == 'eyelashes': pbr['baseColorFactor'] = linear(color)
        material = dict(pbrMetallicRoughness=pbr)
        if kind == 'hair': material.update(alphaMode='MASK', alphaCutoff=.35, doubleSided=True)
        elif p['transparent']: material.update(alphaMode='BLEND')
        elif p['doubleSided'] or kind == 'clothes': material['doubleSided'] = True
        if p.get('normalTexture'): material['normalTexture'] = dict(glb.texture(lib.wardrobe / p['normalTexture'], 1024), scale=1)
        parts.append(dict(name=p['id'] if kind == 'clothes' else kind, at=at, uv=mesh['TEXCOORD_0'], joints=mesh['_JOINTS'], weights=mesh['_WEIGHTS'], triangles=triangles, weld=weld, keep=None, material=material))

    ground = min(p['at'][0][:, 1].min() for p in parts)
    move = np.array([0, -ground, 0])
    for part in parts: add_part(glb, part, move)

    bones = lib.manifest['bones']; head = np.array([points[b['head']].mean(0) + move for b in bones])
    doc['nodes'] = [dict(name=name, children=[1, 2]), dict(name='body', mesh=0, skin=0)]
    for i, b in enumerate(bones):
        at = head[i] - (head[b['parent']] if b['parent'] >= 0 else 0)
        node = dict(name=b['name'].replace('mixamorig:', ''), translation=at.round(5).tolist())
        kids = [k + 2 for k, c in enumerate(bones) if c['parent'] == i]
        if kids: node['children'] = kids
        doc['nodes'].append(node)
    bind = np.tile(np.eye(4, dtype=np.float32), (len(bones), 1, 1)); bind[:, 3, :3] = -head
    doc['skins'] = [dict(joints=[i + 2 for i in range(len(bones))], skeleton=2, inverseBindMatrices=glb.accessor(bind.reshape(-1, 16), 'MAT4', None))]
    glb.save(out / f'{name}.glb')
    tall = max(p['at'][0][:, 1].max() for p in parts) - ground
    count = sum(a['count'] for pr in doc['meshes'][0]['primitives'] for a in [doc['accessors'][pr['indices']]]) // 3
    print(f'{name}: {tall:.2f} m tall, {count} triangles, {(out / f"{name}.glb").stat().st_size // 1024} KB')


def add_part(glb, part, move):
    tri = part['triangles'].reshape(-1, 3)
    if part['keep'] is not None: tri = tri[part['keep'][tri].all(1)]
    used, tri = np.unique(tri, return_inverse=True); tri = tri.reshape(-1, 3).astype(np.uint16 if len(used) < 65535 else np.uint32)
    full = part['triangles']
    rest = part['at'][0]; normal = normals(rest, full, part['weld'])[used]
    weights = part['weights'][used] / np.maximum(part['weights'][used].sum(1, keepdims=True), 1e-9)
    w8 = np.floor(weights * 255).astype(int); w8[np.arange(len(w8)), weights.argmax(1)] += 255 - w8.sum(1)
    uv = part['uv'][used]
    inside = uv.min() >= 0 and uv.max() <= 1
    attributes = dict(
        POSITION=glb.accessor((rest[used] + move).astype(np.float32), 'VEC3', bounds=True),
        NORMAL=glb.accessor((normal * 127).round().astype(np.int8), 'VEC3', normalized=True),
        TEXCOORD_0=glb.accessor((uv * 65535).round().astype(np.uint16), 'VEC2', normalized=True) if inside else glb.accessor(uv.astype(np.float32), 'VEC2'),
        JOINTS_0=glb.accessor(part['joints'][used].astype(np.uint8), 'VEC4'), WEIGHTS_0=glb.accessor(w8.astype(np.uint8), 'VEC4', normalized=True))
    prim = dict(attributes=attributes, indices=glb.accessor(tri.ravel(), 'SCALAR', 34963), material=len(glb.doc['materials']))
    prim['targets'] = [dict(POSITION=sparse(glb, (moved[used] - rest[used]).astype(np.float32))) for moved in part['at'][1:]]
    glb.doc['meshes'][0]['primitives'].append(prim)
    glb.doc['materials'].append(dict(name=part['name'], **part['material']))


def sparse(glb, delta):
    rows = np.nonzero(np.abs(delta).max(1) > 2e-5)[0]
    a = dict(componentType=5126, count=len(delta), type='VEC3', min=delta.min(0).tolist(), max=delta.max(0).tolist())
    if len(rows):
        a['sparse'] = dict(count=len(rows), indices=dict(bufferView=glb.view(rows.astype(np.uint16).tobytes()), componentType=5123), values=dict(bufferView=glb.view(delta[rows].tobytes())))
    glb.doc['accessors'].append(a)
    return len(glb.doc['accessors']) - 1


SKIN = '.webp'
if __name__ == '__main__':
    args = argparse.ArgumentParser(); args.add_argument('--makehuman', required=True); args.add_argument('--wardrobe', required=True); args.add_argument('--out', default='public/models/people'); args.add_argument('--only')
    args = args.parse_args(); lib = Library(args.makehuman, args.wardrobe); out = Path(args.out); out.mkdir(parents=True, exist_ok=True)
    SKIN = next((s for s in ('_2k.webp', '_1k.webp', '.webp') if (lib.wardrobe / 'skins' / f'young_asian_male{s}').exists()), '.webp')
    for name, who in CAST.items():
        if not args.only or name in args.only.split(','): build(lib, name, who, out)
