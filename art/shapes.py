"""Small modelling kit: every piece is points, triangles, normals and a material name.

Coordinates are the game's own: metres, y up, +z towards the boardroom's back wall.
"""
import json
from contextlib import contextmanager
from pathlib import Path
import numpy as np

MATERIALS = json.loads((Path(__file__).parent / 'materials.json').read_text())
STEP = .4  # longest edge, so light stored per point stays smooth


def turn(rx=0, ry=0, rz=0):
    cx, sx, cy, sy, cz, sz = np.cos(rx), np.sin(rx), np.cos(ry), np.sin(ry), np.cos(rz), np.sin(rz)
    x = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]]); y = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]]); z = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return y @ x @ z


class Kit:
    def __init__(self):
        self.pieces, self.spot, self.room, self.part, self.count = [], (np.eye(3), np.zeros(3)), 'boardroom', None, 0

    @contextmanager
    def at(self, x=0, y=0, z=0, ry=0, rx=0, rz=0):
        before = self.spot; r, t = before
        self.spot = (r @ turn(rx, ry, rz), t + r @ np.array([x, y, z], float))
        yield
        self.spot = before

    @contextmanager
    def named(self, part):
        before, self.part = self.part, part
        yield
        self.part = before

    def loose(self, kind):
        """Something small enough to pick up: it stays a mesh of its own, called kind#number."""
        self.count += 1
        return self.named(f'{kind}#{self.count}')

    def add(self, points, triangles, normals, material, uv=None, big=None, along=None):
        points, normals, triangles = np.asarray(points, float), np.asarray(normals, float), np.asarray(triangles, int).reshape(-1, 3)
        if uv is None: points, triangles, normals, uv = box_uv(points, triangles, normals, MATERIALS[material].get('tile', 1), along)
        r, t = self.spot
        self.pieces.append(dict(points=points @ r.T + t, triangles=triangles, normals=normals @ r.T, uv=np.asarray(uv, float), material=material, room=self.room, part=self.part, big=big))

    # --- solids -----------------------------------------------------------
    def box(self, w, h, d, material, x=0, y=0, z=0, r=.006, seg=1, shape=None, along=None, **spin):
        """A box centred on x, y, z with rounded edges. `shape` bends it: a function from points to points."""
        size = np.array([w, h, d], float) / 2; r = min(r, size.min() * .98)
        points, normals, tris = [], [], []; base = 0
        for axis in range(3):
            u, v = (axis + 1) % 3, (axis + 2) % 3
            gu, gv = steps(size[u] - r, seg), steps(size[v] - r, seg)
            for sign in (1, -1):
                a, b = np.meshgrid(np.arange(len(gu[0])), np.arange(len(gv[0])), indexing='ij'); a, b = a.ravel(), b.ravel()
                n = np.zeros((len(a), 3)); n[:, axis] = sign; n[:, u], n[:, v] = np.tan(gu[1][a]), np.tan(gv[1][b]); n /= np.linalg.norm(n, axis=1, keepdims=True)
                p = np.zeros((len(a), 3)); p[:, axis] = sign * (size[axis] - r); p[:, u], p[:, v] = gu[0][a], gv[0][b]
                points.append(p + n * r); normals.append(n)
                i, j = np.meshgrid(np.arange(len(gu[0]) - 1), np.arange(len(gv[0]) - 1), indexing='ij'); q = (i * len(gv[0]) + j).ravel() + base; k = len(gv[0])
                quad = np.stack([q, q + k, q + k + 1, q, q + k + 1, q + 1], 1)
                tris.append(quad if sign > 0 else quad[:, ::-1]); base += len(p)
        points, normals, tris = np.concatenate(points), np.concatenate(normals), np.concatenate(tris).reshape(-1, 3)
        if shape: points, normals = bend(points, normals, shape)
        with self.at(x, y, z, **spin): self.add(points, tris, normals, material, along=along)

    def lathe(self, profile, material, x=0, y=0, z=0, seg=20, arc=None, **spin):
        """Spins (radius, height) points around y. Corners sharper than 35 degrees stay sharp."""
        profile = np.array(profile, float); d = np.diff(profile, axis=0); n = np.stack([d[:, 1], -d[:, 0]], 1); n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        a = np.linspace(0, 2 * np.pi, seg + 1); ca, sa = np.cos(a), np.sin(a); points, normals, tris = [], [], []; base = 0
        for i in range(len(d)):
            if np.linalg.norm(d[i]) < 1e-7: continue
            ends = []
            for k, other in ((0, i - 1), (1, i + 1)):
                m = n[i]
                if 0 <= other < len(d) and n[i] @ n[other] > .8: m = n[i] + n[other]; m = m / np.linalg.norm(m)
                ends.append(m)
            count = max(1, int(np.ceil(np.linalg.norm(d[i]) / STEP)))
            for k in range(count + 1):
                t = k / count; p = profile[i] + d[i] * t; m = ends[0] * (1 - t) + ends[1] * t
                points.append(np.stack([p[0] * ca, np.full_like(a, p[1]), p[0] * sa], 1)); normals.append(np.stack([m[0] * ca, np.full_like(a, m[1]), m[0] * sa], 1))
            for k in range(count):
                q = base + k * (seg + 1) + np.arange(seg); tris.append(np.stack([q, q + seg + 1, q + 1, q + 1, q + seg + 1, q + seg + 2], 1))
            base += (count + 1) * (seg + 1)
        with self.at(x, y, z, **spin): self.add(np.concatenate(points), np.concatenate(tris), np.concatenate(normals), material)

    def rod(self, radius, height, material, x=0, y=0, z=0, seg=16, edge=None, **spin):
        """A cylinder standing on y with a small bevel."""
        e = min(radius, height / 2) * .25 if edge is None else edge
        self.lathe([(0, 0), (radius - e, 0), (radius, e), (radius, height - e), (radius - e, height), (0, height)], material, x, y, z, seg, **spin)

    def tube(self, path, radius, material, seg=10, closed=False, smooth=0):
        path = np.array(path, float)
        if smooth: path = curve(path, smooth, closed)
        n = len(path); ahead = np.roll(path, -1, 0) - np.roll(path, 1, 0)
        if not closed: ahead[0], ahead[-1] = path[1] - path[0], path[-1] - path[-2]
        ahead /= np.linalg.norm(ahead, axis=1, keepdims=True); side = np.cross(ahead[0], [0, 1, 0] if abs(ahead[0][1]) < .9 else [1, 0, 0]); a = np.linspace(0, 2 * np.pi, seg + 1); points, normals = [], []
        radii = np.interp(np.linspace(0, 1, n), np.linspace(0, 1, max(np.size(radius), 2)), np.broadcast_to(radius, max(np.size(radius), 2)))
        for i in range(n):
            side = side - ahead[i] * (side @ ahead[i]); side /= np.linalg.norm(side); up = np.cross(ahead[i], side)
            m = np.cos(a)[:, None] * side + np.sin(a)[:, None] * up; points.append(path[i] + m * radii[i]); normals.append(m)
        if closed: points.append(points[0]); normals.append(normals[0]); n += 1
        q = (np.arange(n - 1)[:, None] * (seg + 1) + np.arange(seg)).ravel(); tris = [np.stack([q, q + 1, q + seg + 1, q + 1, q + seg + 2, q + seg + 1], 1).reshape(-1, 3)]
        points, normals = np.concatenate(points), np.concatenate(normals)
        if not closed:
            for end, sign in ((0, -1), (n - 1, 1)):
                b = len(points); ring = points[end * (seg + 1):(end + 1) * (seg + 1)]; points = np.concatenate([points, ring, [path[end]]]); normals = np.concatenate([normals, np.tile(ahead[end] * sign, (seg + 2, 1))])
                i = b + np.arange(seg); fan = np.stack([i, i + 1, np.full(seg, b + seg + 1)], 1); tris.append(fan if sign > 0 else fan[:, ::-1])
        self.add(points, np.concatenate(tris), normals, material)

    def sheet(self, w, h, material, x=0, y=0, z=0, big=None, picture=False, shape=None, grid=(1, 1), scroll=(0, 0), wide=1, **spin):
        """A flat rectangle facing +z. `big` gives it a place in the light picture, in pixels per metre."""
        nu, nv = grid if not big else (1, 1)
        u, v = np.meshgrid(np.linspace(0, 1, nu + 1), np.linspace(0, 1, nv + 1)); u, v = u.ravel(), v.ravel()
        points = np.stack([(u - .5) * w, (v - .5) * h, np.zeros_like(u)], 1); normals = np.tile([0., 0, 1], (len(u), 1))
        i, j = np.meshgrid(np.arange(nu), np.arange(nv)); q = (j * (nu + 1) + i).ravel(); k = nu + 1
        tris = np.stack([q, q + 1, q + k + 1, q, q + k + 1, q + k], 1)
        if shape: points, normals = bend(points, normals, shape)
        tile = MATERIALS[material].get('tile', 1)
        uv = np.stack([u * wide, 1 - v], 1) if picture else np.stack([u * w / tile + scroll[0], (1 - v) * h / tile + scroll[1]], 1)
        with self.at(x, y, z, **spin): self.add(points, tris, normals, material, uv, big and dict(w=w, h=h, density=big))


def slab(k, w, h, d, material, x=0, y=0, z=0, density=30, skip=''):
    """A large plain block whose faces get the fine light picture. skip: faces nobody sees."""
    with k.at(x, y, z):
        for name, a, b, off, spin in (('front', w, h, (0, 0, d / 2), {}), ('back', w, h, (0, 0, -d / 2), dict(ry=np.pi)), ('right', d, h, (w / 2, 0, 0), dict(ry=np.pi / 2)), ('left', d, h, (-w / 2, 0, 0), dict(ry=-np.pi / 2)), ('top', w, d, (0, h / 2, 0), dict(rx=-np.pi / 2)), ('bottom', w, d, (0, -h / 2, 0), dict(rx=np.pi / 2))):
            if name not in skip: k.sheet(a, b, material, *off, big=density, **spin)


def steps(half, seg):
    """Coordinates and slopes along one side of a rounded box."""
    a = np.linspace(-np.pi / 4, 0, seg + 1); count = max(1, int(np.ceil(half * 2 / STEP))); flat = np.linspace(-half, half, count + 1)[1:-1]
    return np.concatenate([np.full(seg + 1, -half), flat, np.full(seg + 1, half)]), np.concatenate([a, np.zeros(len(flat)), -a[::-1]])


def bend(points, normals, shape):
    e = 1e-4; j = np.stack([(shape(points + e * axis) - shape(points - e * axis)) / (2 * e) for axis in np.eye(3)], 2)
    n = np.einsum('nij,nj->ni', np.linalg.inv(j).transpose(0, 2, 1), normals) if np.abs(np.linalg.det(j)).min() > 1e-9 else normals
    return shape(points), n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)


def curve(path, count, closed=False):
    """A smooth line through the points."""
    p = np.concatenate([path[-1:], path, path[:2]]) if closed else np.concatenate([2 * path[:1] - path[1:2], path, 2 * path[-1:] - path[-2:-1]]); out = []
    for i in range(1, len(p) - 2):
        for t in np.arange(count) / count:
            a, b, c, d = p[i - 1:i + 3]; out.append(.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    if not closed: out.append(p[-2])
    return np.array(out)


def box_uv(points, triangles, normals, tile, along):
    """Lays the pattern on each side of a piece in real size, long fibres along its longest side."""
    span = np.ptp(points, axis=0); long = int(np.argmax(span)) if along is None else along
    a, b, c = points[triangles[:, 0]], points[triangles[:, 1]], points[triangles[:, 2]]; axis = np.abs(np.cross(b - a, c - a)).argmax(1)
    corners = triangles.ravel(); key = corners * 3 + np.repeat(axis, 3); used, index = np.unique(key, return_inverse=True); v, ax = used // 3, used % 3
    first, second = (ax + 1) % 3, (ax + 2) % 3; swap = second == long; first, second = np.where(swap, second, first), np.where(swap, first, second)
    rows = np.arange(len(v)); shift = (np.abs(np.sin(span @ [12.9, 78.2, 37.7])) * 7) % 1
    uv = np.stack([points[v][rows, first] / tile + shift, points[v][rows, second] / tile + shift * 3 % 1], 1)
    return points[v], index.reshape(-1, 3), normals[v], uv
