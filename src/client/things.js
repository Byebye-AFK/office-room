import * as THREE from 'three';
import { WALLS, heightAt, roomAt } from './layout.js';
import SPINES from './spines.json' with { type: 'json' };
import { surface } from './surfaces.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const REACH = 2.5;
const SPEED = 12.5;
const GRAVITY = 9.8;
const RESTOCK = 90; // seconds until something broken is replaced

// What each thing is called, how it bounces and what it sounds like. `flat`: it comes to rest lying down.
const KINDS = {
  book: { bounce: 0.22, land: 'thud', flat: true },
  mug: { a: 'a mug', the: 'the mug', land: 'clink', breaks: 3.4, bounce: 0.3 },
  glass: { a: 'a glass', the: 'the glass', land: 'clink', breaks: 2.8, bounce: 0.3 },
  vase: { a: 'the vase', the: 'the vase', land: 'clink', breaks: 3.4, bounce: 0.25 },
  plant: { a: 'the plant', the: 'the plant', land: 'clink', breaks: 4.4, bounce: 0.2 },
  pillow: { a: 'the cushion', the: 'the cushion', land: 'soft', bounce: 0.12, flat: true },
  apple: { a: 'an apple', the: 'the apple', land: 'soft', bounce: 0.42 },
  page: { a: 'the paper ball', the: 'the paper ball', land: 'crumple', bounce: 0.35 },
};

/** Reads a mesh's points in world space. */
function points(mesh) {
  const p = mesh.geometry.attributes.position;
  return Array.from({ length: p.count }, (_, i) => V().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld));
}

// ---- books ------------------------------------------------------------------------------

const paper = SPINES.find((s) => s.color === '#e6e1d6') ?? SPINES[0];
const plain = (s) => [s.x0 + (s.x1 - s.x0) * 0.05, 0.6]; // a spot of bare cloth on that spine

/** The six sides of a book standing upright, spine to +z, centred on its middle. */
function bookShape(spine, w, h, d) {
  const position = [], normal = [], uv = [];
  const [cloth, page] = [plain(spine), [paper.x0 + (paper.x1 - paper.x0) * 0.5, 0.62]];
  const side = (n, corners, at) => {
    for (const i of [0, 1, 2, 0, 2, 3]) { position.push(...corners[i]); normal.push(...n); uv.push(...(Array.isArray(at[0]) ? at[i] : at)); }
  };
  const [x, y, z] = [w / 2, h / 2, d / 2];
  const { x0, x1, top } = spine;
  side([0, 0, 1], [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]], [[x0, 1], [x1, 1], [x1, top], [x0, top]]);
  side([1, 0, 0], [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z]], cloth);
  side([-1, 0, 0], [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z]], cloth);
  const [a, b] = [x * 0.86, 0.004]; // the pages sit a little inside the covers
  side([0, 1, 0], [[-a, y - b, z - b], [a, y - b, z - b], [a, y - b, -z + b], [-a, y - b, -z + b]], page);
  side([0, -1, 0], [[-a, -y + b, -z + b], [a, -y + b, -z + b], [a, -y + b, z - b], [-a, -y + b, z - b]], page);
  side([0, 0, -1], [[a, -y, -z + b], [-a, -y, -z + b], [-a, y, -z + b], [a, y, -z + b]], page);
  return { position, normal, uv };
}

/** Every book on the shelves of one room, as one mesh from which single books can be taken. */
class Shelf {
  constructor(scene, row, room, seed) {
    this.books = [];
    const [position, normal, uv, light] = [[], [], [], []];
    const at = points(row);
    const lit = row.geometry.attributes._light;
    let dice = seed;
    const roll = () => { dice = (dice * 9301 + 49297) % 233280; return dice / 233280; };
    for (let r = 0; r < at.length; r += 4) {
      const [corner, right, , up] = at.slice(r, r + 4);
      const along = right.clone().sub(corner);
      const wide = along.length();
      const high = up.distanceTo(corner);
      along.normalize();
      const out = along.clone().cross(V(0, 1, 0));
      const turn = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(along, V(0, 1, 0), out));
      const brightness = [0, 1, 2].map((k) => (lit.getComponent(r, k) + lit.getComponent(r + 1, k) + lit.getComponent(r + 2, k) + lit.getComponent(r + 3, k)) / 4);
      const chosen = [];
      let used = 0;
      for (let i = Math.floor(roll() * SPINES.length); ; i++) {
        const spine = SPINES[i % SPINES.length];
        const w = high * 6.4 * (spine.x1 - spine.x0);
        if (chosen.length && used + w > wide + w * 0.4) break;
        chosen.push([spine, w]);
        used += w;
      }
      let x = 0;
      for (const [spine, w0] of chosen) {
        const w = (w0 * wide) / used - 0.001;
        const h = high * (1 - spine.top);
        const d = 0.145 + roll() * 0.02;
        const centre = corner.clone().addScaledVector(along, x + w / 2).add(V(0, h / 2 + 0.001, 0)).addScaledVector(out, -d / 2 - roll() * 0.012);
        x += w + 0.001;
        const shape = bookShape(spine, w, h, d);
        const from = position.length / 3;
        const tip = turn.clone();
        for (let i = 0; i < shape.position.length; i += 3) {
          position.push(...V(...shape.position.slice(i, i + 3)).applyQuaternion(tip).add(centre).toArray());
          normal.push(...V(...shape.normal.slice(i, i + 3)).applyQuaternion(tip).toArray());
          const shade = shape.normal[i + 2] === 1 ? 1 : 0.72;
          light.push(brightness[0] * shade, brightness[1] * shade, brightness[2] * shade, 1);
        }
        uv.push(...shape.uv);
        this.books.push({ shelf: this, spine, w, h, d, centre, turn, from, count: shape.position.length / 3, taken: false });
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('_light', new THREE.Float32BufferAttribute(light, 4));
    this.full = g.attributes.position.clone();
    this.mesh = new THREE.Mesh(g, surface('books', 'points', room));
    this.mesh.receiveShadow = true;
    this.mesh.userData.shelf = this;
    scene.add(this.mesh);
  }

  at(face) { return this.books.find((b) => face.a >= b.from && face.a < b.from + b.count); }

  /** Shows or hides one book. */
  set(book, taken) {
    book.taken = taken;
    const p = this.mesh.geometry.attributes.position;
    for (let i = book.from; i < book.from + book.count; i++) {
      if (taken) p.setXYZ(i, book.centre.x, book.centre.y, book.centre.z);
      else p.setXYZ(i, this.full.getX(i), this.full.getY(i), this.full.getZ(i));
    }
    p.needsUpdate = true;
  }
}

const covers = new Map();
function coverFor(spine) {
  if (!covers.has(spine)) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 360 });
    const c = canvas.getContext('2d');
    const pale = [1, 3, 5].reduce((sum, i) => sum + parseInt(spine.color.slice(i, i + 2), 16), 0) > 400;
    const ink = pale ? '#33291d' : '#e8d6a8';
    c.fillStyle = spine.color;
    c.fillRect(0, 0, 256, 360);
    for (let i = 0; i < 5000; i++) { c.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},${Math.random() * 0.06})`; c.fillRect(Math.random() * 256, Math.random() * 360, 2, 1); }
    c.fillStyle = 'rgba(0,0,0,.22)'; c.fillRect(15, 0, 4, 360);
    c.strokeStyle = ink; c.lineWidth = 3; c.strokeRect(34, 20, 204, 320); c.lineWidth = 1; c.strokeRect(40, 26, 192, 308);
    c.fillStyle = ink; c.textAlign = 'center'; c.font = '600 30px Georgia, serif';
    const lines = [''];
    for (const word of spine.title.split(' ')) { const next = `${lines.at(-1)} ${word}`.trim(); if (c.measureText(next).width > 170) lines.push(word); else lines[lines.length - 1] = next; }
    lines.forEach((line, i) => c.fillText(line, 136, 120 + i * 38, 176));
    c.fillRect(106, 120 + lines.length * 38 - 12, 60, 3);
    c.font = '22px Georgia, serif'; c.fillText(spine.by, 136, 305);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    covers.set(spine, new THREE.MeshStandardMaterial({ map, roughness: 0.65 }));
  }
  return covers.get(spine);
}

/** A single book to hold and throw, with its title on the front. */
function looseBook({ spine, w, h, d }) {
  const group = new THREE.Group();
  const shape = bookShape(spine, w, h, d);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(shape.position, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(shape.normal, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(shape.uv, 2));
  const front = new THREE.Mesh(new THREE.PlaneGeometry(d, h), coverFor(spine));
  front.rotation.y = Math.PI / 2;
  front.position.x = w / 2 + 0.0006;
  group.add(new THREE.Mesh(g, surface('books')), front);
  return group;
}

// ---- everything you can pick up ----------------------------------------------------------------

export class Things {
  /** `sound(name, at, strength)` and `effects` are for landings; `people()` lists who can be hit. */
  constructor(world, { effects, sound, people, onHit }) {
    Object.assign(this, { world, effects, sound, people, onHit });
    this.scene = world.scene;
    this.all = [];
    this.flying = new Set();
    this.held = null;
    this.gone = []; // broken things, waiting to be replaced
    this.shelves = world.rows.map(({ mesh, room }, i) => new Shelf(this.scene, mesh, room, 77 + i * 1000));
    for (const [part, meshes] of world.loose) this.#loose(part.split('#')[0], meshes);
    this.ray = new THREE.Raycaster();
    this.spares = { mug: this.all.find((t) => t.kind === 'mug'), glass: this.all.find((t) => t.kind === 'glass') };
  }

  // Something modelled in place becomes a group around its own middle.
  #loose(kind, meshes) {
    if (!KINDS[kind]) return;
    const box = new THREE.Box3();
    for (const { mesh } of meshes) for (const p of points(mesh)) box.expandByPoint(p);
    const centre = box.getCenter(V());
    const root = new THREE.Group();
    root.position.copy(centre);
    this.scene.add(root);
    for (const { mesh, material, room } of meshes) {
      mesh.removeFromParent();
      mesh.position.sub(centre);
      mesh.matrixAutoUpdate = true;
      mesh.userData.surfaces = [surface(material, 'points', room), surface(material)];
      root.add(mesh);
    }
    const half = box.getSize(V()).multiplyScalar(0.5);
    this.all.push({ kind, root, half, home: { at: centre.clone(), turn: root.quaternion.clone() }, moved: false, ...this.#size(kind, half) });
  }

  #size(kind, half) {
    return { radius: kind === 'book' ? half.y : Math.min(half.y, Math.max(half.x, half.z)), reach: half.length() };
  }

  // Once moved, a thing no longer has its baked light and is lit like people are.
  #free(thing) {
    thing.moved = true;
    thing.root.traverse((o) => { if (!o.isMesh) return; if (o.userData.surfaces) o.material = o.userData.surfaces[1]; o.castShadow = o.receiveShadow = true; });
  }

  name(thing, article = 'the') { return thing.kind === 'book' ? `${article === 'a' ? 'the book' : 'the book'} "${thing.spine.title}"` : KINDS[thing.kind][article]; }

  /** What the hand needs to know to hold it: see Player.hold. */
  grip(thing) {
    const turn = new THREE.Quaternion().setFromEuler(thing.kind === 'book' ? new THREE.Euler(-0.15, Math.PI / 2 - 0.35, 0, 'YXZ') : new THREE.Euler(0, thing.kind === 'mug' ? -0.6 : 0.3, 0));
    return { kind: 'thing', root: thing.root, half: thing.half, turn };
  }

  /** What the crosshair is on, within reach: a book on a shelf or something lying about. */
  aimed(camera, from) {
    this.ray.setFromCamera(new THREE.Vector2(0, 0), camera);
    const { origin, direction } = this.ray.ray;
    const eye = from.clone().setY(1.5);
    let best = null;
    for (const shelf of this.shelves) {
      if (shelf.mesh.geometry.boundingSphere && eye.distanceTo(shelf.mesh.geometry.boundingSphere.center) > shelf.mesh.geometry.boundingSphere.radius + REACH) continue;
      const hit = this.ray.intersectObject(shelf.mesh, false)[0];
      if (!hit || hit.point.distanceTo(eye) > REACH + 0.25) continue;
      const book = shelf.at(hit.face);
      if (book && !book.taken) best = { book, away: hit.distance };
    }
    for (const thing of this.all) {
      if (thing === this.held || this.flying.has(thing) || thing.broken) continue;
      const at = thing.root.position;
      if (at.distanceTo(eye) > REACH) continue;
      const away = at.clone().sub(origin).dot(direction);
      if (away <= 0) continue;
      const miss = origin.clone().addScaledVector(direction, away).distanceTo(at) - thing.reach * 0.62;
      if (miss < 0.05 && (!best || away < best.away)) best = { thing, away };
    }
    return best;
  }

  /** Where a book would go back: an empty place on the shelf you're looking at. */
  gap(camera, from) {
    if (this.held?.kind !== 'book') return null;
    this.ray.setFromCamera(new THREE.Vector2(0, 0), camera);
    const { origin, direction } = this.ray.ray;
    const { place } = this.held;
    if (!place?.taken || place.centre.distanceTo(from.clone().setY(1.5)) > REACH + 0.6) return null;
    const away = place.centre.clone().sub(origin).dot(direction);
    return away > 0 && origin.clone().addScaledVector(direction, away).distanceTo(place.centre) < 0.75 ? place : null;
  }

  take({ book, thing }) {
    if (book) {
      book.shelf.set(book, true);
      const root = looseBook(book);
      root.position.copy(book.centre);
      root.quaternion.copy(book.turn);
      const half = V(book.w / 2, book.h / 2, book.d / 2);
      thing = { kind: 'book', root, half, spine: book.spine, place: book, ...this.#size('book', half) };
      this.scene.add(root);
      this.all.push(thing);
    }
    this.#free(thing);
    this.held = thing;
    this.sound(thing.kind === 'book' ? 'book' : thing.kind === 'page' ? 'crumple' : 'grab', null);
    return thing;
  }

  putBack() {
    const { held } = this;
    held.place.shelf.set(held.place, false);
    this.#remove(held);
    this.held = null;
    this.sound('book', null, 0.8);
  }

  /** A new mug of coffee, glass of water or paper ball straight into your hand. */
  make(kind, full = '') {
    const root = new THREE.Group();
    let half;
    if (kind === 'page') {
      const g = new THREE.IcosahedronGeometry(0.05, 3);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) { const v = V().fromBufferAttribute(p, i); const k = 1 + 0.16 * Math.sin(v.x * 190 + v.y * 70) * Math.cos(v.y * 160 - v.z * 90) + 0.1 * Math.sin(v.z * 240 + v.x * 60); p.setXYZ(i, v.x * k, v.y * k, v.z * k); }
      const flat = g.toNonIndexed();
      flat.computeVertexNormals();
      root.add(new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ color: '#f4f1ea', roughness: 0.95 })));
      half = V(0.05, 0.05, 0.05);
    } else {
      const like = this.spares[kind];
      for (const mesh of like.root.children) { const copy = mesh.clone(); copy.userData = { surfaces: mesh.userData.surfaces }; root.add(copy); }
      if (full === 'water') { const water = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.026, 0.075, 18), new THREE.MeshStandardMaterial({ color: '#bfe0ea', transparent: true, opacity: 0.55, roughness: 0.05 })); water.position.y = -0.012; root.add(water); }
      half = like.half.clone();
    }
    const thing = { kind, root, half, full, extra: true, ...this.#size(kind, half) };
    this.scene.add(root);
    this.all.push(thing);
    this.#free(thing);
    this.held = thing;
    return thing;
  }

  #remove(thing) {
    thing.root.removeFromParent();
    this.flying.delete(thing);
    this.all = this.all.filter((t) => t !== thing);
  }

  /** Lets go of what you hold: thrown at a point, or just put down in front of you. */
  release(aim, gentle = false) {
    const thing = this.held;
    if (!thing) return null;
    this.held = null;
    const from = thing.root.getWorldPosition(V());
    thing.root.getWorldQuaternion(thing.root.quaternion);
    this.scene.add(thing.root);
    thing.root.position.copy(from);
    const way = aim.clone().sub(from);
    const far = way.length();
    const speed = gentle ? 1.6 : SPEED;
    const v = way.normalize().multiplyScalar(speed);
    // Lift it a little so that it arrives where you aimed.
    if (!gentle) v.y += Math.min(3.2, (GRAVITY * Math.min(far, 14)) / speed / 2);
    const spin = gentle ? V() : V(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(6).addScaledVector(V(-v.z, 0, v.x).normalize(), -8);
    Object.assign(thing, { v, spin, hit: new Set(), quiet: 0, age: 0 });
    this.flying.add(thing);
    if (!gentle) this.sound(thing.kind === 'book' ? 'flutter' : 'whoosh', null);
    return thing;
  }

  update(dt) {
    for (const thing of [...this.flying]) for (let left = dt; left > 0 && this.flying.has(thing); left -= 1 / 120) this.#fly(thing, Math.min(left, 1 / 120));
    this.gone = this.gone.filter((g) => {
      g.wait -= dt;
      if (g.wait > 0) return true;
      const { thing } = g;
      thing.root.position.copy(thing.home.at);
      thing.root.quaternion.copy(thing.home.turn);
      thing.root.traverse((o) => { if (o.userData.surfaces) { [o.material] = o.userData.surfaces; o.castShadow = false; } });
      this.scene.add(thing.root);
      thing.broken = false;
      return false;
    });
  }

  #fly(thing, dt) {
    const { root, v, spin } = thing;
    const at = root.position;
    const before = at.clone();
    const rest = thing.kind === 'book' ? thing.half.x : thing.kind === 'pillow' ? thing.half.z * 0.9 : thing.radius;
    thing.age += dt;
    v.y -= GRAVITY * dt;
    at.addScaledVector(v, dt);
    const speed = v.length();
    if (spin.lengthSq() > 0.01) root.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(spin.clone().normalize(), spin.length() * dt));

    // people
    for (const c of this.people()) {
      if (thing.hit.has(c.id) || speed < 2.5) continue;
      const middle = c.centre();
      const low = c.agent.status === 'down';
      if (Math.hypot(at.x - middle.x, at.z - middle.z) > 0.36 + thing.radius || at.y > (low ? 0.5 : c.top + 0.08) || at.y < 0.2) continue;
      thing.hit.add(c.id);
      this.onHit(c, thing, at.clone());
      if (this.#crash(thing, speed)) return;
      v.multiplyScalar(-0.22).add(V((Math.random() - 0.5) * 1.2, 1.5, (Math.random() - 0.5) * 1.2));
      spin.multiplyScalar(0.6);
      return;
    }
    // things in the room that react
    const dummy = this.world.fixtures.dummy;
    if (dummy && !thing.hit.has('dummy') && dummy.box.containsPoint(at)) {
      thing.hit.add('dummy');
      this.world.knock(v);
      this.sound('soft', at);
      if (this.#crash(thing, speed)) return;
      v.multiplyScalar(-0.2);
    }
    // walls and ceiling
    for (const w of WALLS) {
      if (at.x < w.x0 - thing.radius || at.x > w.x1 + thing.radius || at.z < w.z0 - thing.radius || at.z > w.z1 + thing.radius) continue;
      if (this.#crash(thing, speed)) return;
      const crossedX = before.x < w.x0 - thing.radius || before.x > w.x1 + thing.radius;
      at.copy(before);
      v[crossedX ? 'x' : 'z'] *= -0.35;
      this.#land(thing, speed, 0.9);
    }
    const room = roomAt(at);
    if (at.y > room.height - 0.1) { at.y = room.height - 0.1; v.y = -Math.abs(v.y) * 0.3; }
    // furniture and floor
    const top = heightAt(at.x, at.z);
    if (at.y - rest < top) {
      if (heightAt(before.x, before.z) + 0.1 < top && at.y - rest < top - 0.12) { // ran into the side of something
        if (this.#crash(thing, speed)) return;
        at.copy(before);
        v.x *= -0.3; v.z *= -0.3;
        this.#land(thing, speed, 0.9);
      } else {
        const fall = -v.y;
        if (this.#crash(thing, speed * 0.4 + fall * 0.7)) return;
        at.y = top + rest;
        v.y = fall > 0.9 ? fall * KINDS[thing.kind].bounce : 0;
        const slide = thing.kind === 'apple' || thing.kind === 'page' ? 0.8 : 0.45;
        if (fall > 0.6) { v.x *= slide; v.z *= slide; spin.multiplyScalar(0.5); this.#land(thing, fall, 0.45); } else { const drag = Math.exp(-(slide > 0.6 ? 2 : 7) * dt); v.x *= drag; v.z *= drag; spin.multiplyScalar(drag); }
        this.#settle(thing, dt);
      }
    }
    if (thing.age > 12 || !Number.isFinite(at.y) || at.y < -1) { at.y = Math.max(top, 0) + rest; v.set(0, 0, 0); this.#settle(thing, 9); }
  }

  #land(thing, speed, share) {
    if (thing.age - thing.quiet < 0.07) return;
    thing.quiet = thing.age;
    this.sound(KINDS[thing.kind].land, thing.root.position, Math.min(1.1, (speed / 9) * share * 1.6 + 0.12));
  }

  /** Lays it down the way it would lie, and stops once it's still. */
  #settle(thing, dt) {
    const { root, v } = thing;
    if (Math.abs(v.y) > 0.4) return;
    const { flat } = KINDS[thing.kind];
    const lying = flat ? (thing.kind === 'book' ? V(1, 0, 0) : V(0, 0, 1)) : V(0, 1, 0);
    const now = lying.clone().applyQuaternion(root.quaternion);
    if (thing.kind !== 'apple' && thing.kind !== 'page') {
      const goal = new THREE.Quaternion().setFromUnitVectors(now, V(0, now.y < 0 && flat ? -1 : 1, 0)).multiply(root.quaternion);
      root.quaternion.slerp(goal, 1 - Math.exp(-14 * dt));
      if (Math.abs(lying.applyQuaternion(root.quaternion).y) < 0.9995) return;
    }
    if (Math.hypot(v.x, v.z) > 0.06) return;
    this.flying.delete(thing);
  }

  #crash(thing, speed) {
    const { breaks } = KINDS[thing.kind];
    if (!breaks || speed < breaks) return false;
    const at = thing.root.position.clone();
    const colours = new Set();
    thing.root.traverse((o) => { if (o.isMesh && !o.material.transparent) colours.add(o.material); });
    this.effects.shards(at, colours.size ? [...colours] : [surface('glass')], thing.kind === 'plant' ? 26 : 16, (x, z) => heightAt(x, z));
    if (thing.full) this.effects.drops(at, thing.full === 'water' ? '#bfe0ea' : '#4a2c17');
    this.sound('smash', at);
    if (thing.full) this.sound('splash', at);
    if (thing.extra) { this.#remove(thing); return true; }
    thing.root.removeFromParent();
    this.flying.delete(thing);
    thing.broken = true;
    this.gone.push({ thing, wait: RESTOCK });
    return true;
  }
}

