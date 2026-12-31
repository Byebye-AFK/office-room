"""Packs the modelled and lit office into small files for the browser."""
import base64, json, shutil
import numpy as np
from PIL import Image
from glb import Glb
from shapes import MATERIALS

BRIGHTEST = 6.0  # light is stored as sqrt(value / BRIGHTEST)


def store(a): return np.sqrt(np.clip(a, 0, BRIGHTEST) / BRIGHTEST)


def soften(a, axis):
    n = min(3, a.shape[axis] // 5); weights = np.hanning(2 * n + 3)[1:-1]; weights /= weights.sum(); pad = [(0, 0)] * 3; pad[axis] = (n, n); b = np.pad(a, pad, 'edge')
    return sum(w * np.take(b, range(i, i + a.shape[axis]), axis) for i, w in enumerate(weights)).astype(a.dtype)


def clean(a, boxes):
    """Removes grain from each surface and carries its edges outwards a little."""
    from pyoidn import denoise
    out = np.zeros_like(a)
    for x, y, w, h in boxes.values():
        tile = np.ascontiguousarray(a[y:y + h, x:x + w])
        # The denoiser needs some room to work in, so narrow surfaces are mirrored outwards first.
        py, px = (max(0, (64 - n + 1) // 2) for n in (h, w))
        tile = np.asarray(denoise(np.ascontiguousarray(np.pad(tile, ((py, py), (px, px), (0, 0)), 'symmetric')), hdr=True))[py:py + h, px:px + w]
        if min(w, h) < 24: tile = soften(soften(tile, 0), 1)
        out[y - 3:y + h + 3, x - 3:x + w + 3] = np.pad(tile, ((3, 3), (3, 3), (0, 0)), 'edge')
    return out


def mesh(glb, name, pieces, lit, uv1):
    points = np.concatenate([p['points'] for p in pieces]); lo, hi = points.min(0), points.max(0); middle, half = (lo + hi) / 2, max((hi - lo).max() / 2, 1e-4)
    starts = np.cumsum([0] + [len(p['points']) for p in pieces]); tris = np.concatenate([p['triangles'] + s for p, s in zip(pieces, starts)])
    n = np.concatenate([p['normals'] for p in pieces]); uv = np.concatenate([p['uv'] for p in pieces]).astype(np.float32)
    q = np.round((points - middle) / half * 32767).astype(np.int16)
    attributes = dict(POSITION=glb.accessor(q, 'VEC3', normalized=True, bounds=True), NORMAL=glb.accessor(np.round(n * 127).astype(np.int8), 'VEC3', normalized=True))
    if MATERIALS[pieces[0]['material']].get('map'): attributes['TEXCOORD_0'] = glb.accessor(uv, 'VEC2')
    if uv1: attributes['TEXCOORD_1'] = glb.accessor(np.round(np.concatenate([p['uv1'] for p in pieces]) * 65535).astype(np.uint16), 'VEC2', normalized=True)
    elif lit: light = store(np.concatenate([p['light'] for p in pieces])); attributes['_LIGHT'] = glb.accessor(np.round(np.c_[light, np.ones(len(light))] * 255).astype(np.uint8), 'VEC4', normalized=True)
    glb.doc['meshes'].append(dict(primitives=[dict(attributes=attributes, indices=glb.accessor(tris.ravel().astype(np.uint16 if len(points) < 65535 else np.uint32), 'SCALAR', 34963))]))
    glb.doc['nodes'].append(dict(name=name, mesh=len(glb.doc['meshes']) - 1, translation=middle.tolist(), scale=[half] * 3))
    return len(glb.doc['nodes']) - 1


def groups(pieces):
    out = {}
    for p in pieces: out.setdefault((p['room'], p['part'] or '', p['material'], bool(p['big'])), []).append(p)
    return out


CELL, TALLEST, UNIT = .1, 3.0, .0125

def heights(k, rooms):
    """How high things stand, cell by cell, so that what you throw lands on them. Runs of (count, height) bytes."""
    x0, z0 = (min(r[a] for r in rooms.values()) for a in ('x0', 'z0')); x1, z1 = (max(r[a] for r in rooms.values()) for a in ('x1', 'z1'))
    columns, rows = round((x1 - x0) / CELL), round((z1 - z0) / CELL); top = np.zeros((rows, columns))
    for p in k.pieces:
        if p['room'] == 'weapons' or '#' in (p['part'] or '') or p['big'] or p['material'] in ('leaf', 'leafdark', 'leaflight', 'glass', 'sky'): continue
        a, b, c = (p['points'][p['triangles'][:, i]] for i in range(3)); longest = max(np.linalg.norm(b - a, axis=1).max(), np.linalg.norm(c - a, axis=1).max(), np.linalg.norm(c - b, axis=1).max()); n = int(np.clip(np.ceil(longest / .05), 1, 60))
        u, v = np.meshgrid(np.arange(n + 1) / n, np.arange(n + 1) / n); keep = u + v <= 1 + 1e-9; u, v = u[keep], v[keep]
        points = (a[:, None] + u[None, :, None] * (b - a)[:, None] + v[None, :, None] * (c - a)[:, None]).reshape(-1, 3); points = points[points[:, 1] < TALLEST]
        i, j = np.floor((points[:, 0] - x0) / CELL).astype(int), np.floor((points[:, 2] - z0) / CELL).astype(int); inside = (i >= 0) & (i < columns) & (j >= 0) & (j < rows); np.maximum.at(top, (j[inside], i[inside]), points[inside, 1])
    flat = np.where(top < .03, 0, np.round(top / UNIT)).astype(np.uint8).ravel(); edges = np.r_[0, np.flatnonzero(np.diff(flat)) + 1, len(flat)]; runs = bytearray()
    for a, b in zip(edges, edges[1:]):
        for start in range(a, b, 255): runs += bytes((min(255, b - start), flat[start]))
    return dict(x0=x0, z0=z0, columns=columns, rows=rows, cell=CELL, unit=UNIT, runs=base64.b64encode(runs).decode())


def export(k, rooms, obstacles, cache, textures, out, atlas, pack):
    target = out / 'office'; target.mkdir(parents=True, exist_ok=True)
    lit = lambda p: not MATERIALS[p['material']].get('light') and p['material'] != 'glass'
    for room in rooms:
        big = [p for p in k.pieces if p['room'] == room and p['big']]; small = [p for p in k.pieces if p['room'] == room and not p['big'] and lit(p)]
        light = np.load(cache / f'{room}-small.npy'); at = 0
        for p in small: p['light'] = light[at:at + len(p['points'])]; at += len(p['points'])
        assert at == len(light), 'the models changed since they were lit: bake again'
        picture = np.load(cache / f'{room}-big.npy'); size = picture.shape[0]; boxes, _ = pack(big, size)
        for i, p in enumerate(big): x, y, w, h = boxes[i]; p['uv1'] = (np.array([[0, 1], [1, 1], [0, 0], [1, 0]], float) * [w - 1, h - 1] + [x + .5, y + .5]) / size
        Image.fromarray(np.round(store(clean(picture, boxes)) * 255).astype(np.uint8)).save(target / f'light-{room}.webp', quality=92, method=5)
    glb = Glb(); glb.doc['nodes'] = [dict(name='office', children=[])]
    for (room, part, material, big), pieces in sorted(groups([p for p in k.pieces if p['room'] != 'weapons']).items()):
        glb.doc['nodes'][0]['children'].append(mesh(glb, f'{room}|{part}|{material}|{"big" if big else "small"}', pieces, lit(pieces[0]), big))
    glb.save(target / 'office.glb')
    glb = Glb(); glb.doc['nodes'] = [dict(name='weapons', children=[])]
    for (room, part, material, big), pieces in sorted(groups([p for p in k.pieces if p['room'] == 'weapons']).items()): glb.doc['nodes'][0]['children'].append(mesh(glb, f'{room}|{part}|{material}|small', pieces, False, False))
    glb.save(target / 'weapons.glb')
    used = {MATERIALS[p['material']].get('map') for p in k.pieces} - {None}
    for name in used:
        for file in (f'{name}.jpg', f'{name}_n.jpg'):
            if (textures / file).exists(): shutil.copyfile(textures / file, target / file)
    here = {m: dict(MATERIALS[m], normal=(textures / f"{MATERIALS[m].get('map')}_n.jpg").exists()) for m in sorted({p['material'] for p in k.pieces})}
    client = __import__('pathlib').Path(__file__).resolve().parent.parent / 'src/client'
    (client / 'office.json').write_text(json.dumps(dict(brightest=BRIGHTEST, materials=here, obstacles=obstacles), indent=1) + '\n')
    (client / 'heights.json').write_text(json.dumps(heights(k, rooms)) + '\n')
    print('office', (target / 'office.glb').stat().st_size // 1024, 'KB; folder', sum(f.stat().st_size for f in target.iterdir()) // 1024, 'KB')
