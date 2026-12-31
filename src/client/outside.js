import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadModel } from './assets.js';
import { ARMORY, BOARDROOM, BULLPEN } from './layout.js';

const PICTURES = ['grass', 'asphalt', 'paving', 'hedge', 'bark', 'clouds', 'shops', 'front0', 'front1', 'front2', 'front3'];
export const OUTSIDE_FILES = [...PICTURES.map((n) => `outside/${n}.jpg`), 'outside/leaves.webp', 'outside/leaves2.webp'];

const SUN = new THREE.Vector3(-0.80, 0.62, 0.30).normalize();
const FRONT = { w: 14, h: 13 }; // what one picture of a house front covers
const GROUND = -0.16;
// Both streets run past the long sides of the office: x of the near kerb, far kerb and house fronts.
const STREETS = { west: { near: -27, far: -35, houses: -38.5 }, east: { near: 38, far: 46, houses: 49.5 } };

/** The same numbers every time, so the street looks the same on each visit. */
function dice(seed) {
  let s = seed;
  return (lo = 0, hi = 1) => { s = (s * 1664525 + 1013904223) >>> 0; return lo + (hi - lo) * (s / 4294967296); };
}

function picture(file, repeat = true) {
  const t = loadModel(`outside/${file}`);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Gathers shapes by material, then makes one mesh of each. */
class Yard {
  constructor(scene, materials) { this.scene = scene; this.materials = materials; this.parts = new Map(); }

  add(material, geometry, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0 } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(1, 1, 1)));
    if (!this.parts.has(material)) this.parts.set(material, []);
    this.parts.get(material).push(g);
  }

  /** A box by its corners. `tile` is how many metres one picture covers. */
  box(material, x0, x1, y0, y1, z0, z1, tile = 1, tileY = tile, shift = 0) {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).toNonIndexed();
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const { position: p, normal: n, uv } = g.attributes;
    for (let i = 0; i < p.count; i++) {
      const [ax, ay] = [Math.abs(n.getX(i)), Math.abs(n.getY(i))];
      const along = ax > 0.5 ? p.getZ(i) - z0 : p.getX(i) - x0;
      uv.setXY(i, (ay > 0.5 ? p.getX(i) : along) / tile + shift, ay > 0.5 ? p.getZ(i) / tile : (p.getY(i) - y0) / tileY);
    }
    if (!this.parts.has(material)) this.parts.set(material, []);
    this.parts.get(material).push(g);
  }

  rod(material, x, y0, y1, z, r, r1 = r, seg = 10) { this.add(material, new THREE.CylinderGeometry(r1, r, y1 - y0, seg), { x, y: (y0 + y1) / 2, z }); }

  finish(shadows = true) {
    for (const [name, parts] of this.parts) {
      const mesh = new THREE.Mesh(mergeGeometries(parts), this.materials[name]);
      mesh.castShadow = shadows && !['grass', 'asphalt', 'paving', 'paint'].includes(name);
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.scene.add(mesh);
    }
    this.parts.clear();
  }
}

/** What you see through the windows: a garden, two streets, a town and the sky. */
export class Outside {
  constructor(renderer) {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog('#c3d8e8', 70, 420);
    this.wind = { value: 0 };
    this.#sky(renderer);
    this.#sun();
    const flat = (color, roughness = 0.85, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, ...extra });
    const look = (file, roughness = 0.95, extra = {}) => new THREE.MeshStandardMaterial({ map: picture(file), roughness, ...extra });
    this.materials = {
      grass: look('grass.jpg'), asphalt: look('asphalt.jpg', 0.9), paving: look('paving.jpg', 0.85), hedge: look('hedge.jpg'), bark: look('bark.jpg'),
      front0: look('front0.jpg', 0.8), front1: look('front1.jpg', 0.8), front2: look('front2.jpg', 0.55), front3: look('front3.jpg', 0.8), shops: look('shops.jpg', 0.6),
      brick: new THREE.MeshStandardMaterial({ color: '#dc9478', map: office('brick.jpg', true), normalMap: office('brick_n.jpg'), roughness: 0.9 }),
      paint: flat('#e9e5da', 0.8), stone: flat('#bdb4a5'), dark: flat('#26292d', 0.55, { metalness: 0.4 }), wood: flat('#8a5f3c', 0.75), roof: flat('#4d4a49', 0.95), metal: flat('#aeb4b8', 0.4, { metalness: 0.7 }),
      soil: flat('#4a382b'), glow: new THREE.MeshBasicMaterial({ color: '#ffe3b0' }), glass: flat('#40525e', 0.08, { metalness: 0.3 }),
      cloth0: flat('#c9553d', 0.9, { side: THREE.DoubleSide }), cloth1: flat('#efe6d2', 0.9, { side: THREE.DoubleSide }), flower0: flat('#e8b83a'), flower1: flat('#d8587a'), flower2: flat('#f3efe6'),
    };
    const yard = new Yard(this.scene, this.materials);
    this.#ground(yard);
    this.#building(yard);
    this.#garden(yard);
    this.#town(yard);
    yard.finish();
    this.#trees();
    this.#cars();
    this.#birds();
    this.scene.updateMatrixWorld(true);
  }

  #sky(renderer) {
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { clouds: { value: picture('clouds.jpg') }, sun: { value: SUN }, time: this.wind },
      vertexShader: 'varying vec3 vWay; void main() { vWay = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
      fragmentShader: `uniform sampler2D clouds; uniform vec3 sun; uniform float time; varying vec3 vWay;
        void main() {
          vec3 way = normalize( vWay ); float up = max( way.y, 0.0 );
          vec3 sky = mix( vec3( 0.78, 0.88, 0.94 ), vec3( 0.28, 0.54, 0.88 ), pow( up, 0.55 ) ); sky = mix( sky, vec3( 0.13, 0.33, 0.68 ), pow( up, 1.4 ) );
          float near = max( dot( way, sun ), 0.0 ); sky += vec3( 1.0, 0.82, 0.55 ) * ( pow( near, 8.0 ) * 0.22 + pow( near, 900.0 ) * 6.0 );
          vec2 at = way.xz / ( up + 0.16 ); float drift = time * 0.0016;
          float c = texture2D( clouds, at * 0.17 + drift ).r * 0.62 + texture2D( clouds, at * 0.52 - drift * 0.6 ).r * 0.26 + texture2D( clouds, at * 1.7 + drift ).r * 0.12;
          float cover = smoothstep( 0.50, 0.74, c ) * smoothstep( 0.02, 0.22, up );
          vec3 cloud = mix( vec3( 1.02, 1.0, 0.97 ), vec3( 0.72, 0.78, 0.86 ), smoothstep( 0.62, 0.92, c ) ) + vec3( 0.2, 0.15, 0.08 ) * pow( near, 6.0 );
          gl_FragColor = vec4( mix( sky, cloud, cover * 0.92 ), 1.0 );
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(380, 40, 24), material);
    this.dome.renderOrder = -1;
    this.dome.frustumCulled = false;
    const alone = new THREE.Scene();
    alone.add(this.dome);
    const lawn = new THREE.Mesh(new THREE.CircleGeometry(370, 32).rotateX(-Math.PI / 2).translate(0, -4, 0), new THREE.MeshBasicMaterial({ color: '#6f7a62' }));
    alone.add(lawn);
    const maker = new THREE.PMREMGenerator(renderer);
    this.scene.environment = maker.fromScene(alone, 0.01, 0.1, 500, { size: 128 }).texture;
    this.scene.environmentIntensity = 0.95;
    maker.dispose();
    this.scene.add(this.dome);
  }

  // Nothing out there that casts a shadow moves, so its shadows are drawn once.
  #sun() {
    const sun = new THREE.DirectionalLight('#fff0d8', 4.2);
    sun.position.copy(SUN).multiplyScalar(120);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    Object.assign(sun.shadow.camera, { left: -62, right: 62, top: 62, bottom: -62, near: 1, far: 260 });
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.05;
    sun.shadow.autoUpdate = false;
    sun.shadow.needsUpdate = true;
    this.scene.add(sun, sun.target);
    this.sun = sun;
  }

  #ground(yard) {
    const g = GROUND;
    const { west, east } = STREETS;
    const flat = (material, x0, x1, z0, z1, y, tile) => yard.box(material, x0, x1, y - 0.3, y, z0, z1, tile);
    flat('grass', west.near + 3, east.near - 3, -170, 170, g, 3.2);
    for (const s of [west, east]) {
      const [a, b] = [Math.min(s.near, s.far), Math.max(s.near, s.far)];
      flat('asphalt', a, b, -170, 170, g - 0.09, 5);
      const pavement = s === west ? [[b, b + 3], [s.houses, a]] : [[a - 3, a], [b, s.houses]];
      for (const [x0, x1] of pavement) {
        flat('paving', x0, x1, -170, 170, g + 0.03, 3);
        const kerb = Math.abs(x0 - a) < 0.01 || Math.abs(x0 - b) < 0.01 ? x0 : x1;
        yard.box('stone', kerb - 0.09, kerb + 0.09, g - 0.3, g + 0.045, -170, 170, 1);
      }
      const middle = (a + b) / 2;
      for (let z = -165; z < 165; z += 5) yard.box('paint', middle - 0.06, middle + 0.06, g - 0.2, g - 0.083, z, z + 2.2, 1);
      for (let i = 0; i < 9; i++) yard.box('paint', a + 0.5 + i * 0.82, a + 0.95 + i * 0.82, g - 0.2, g - 0.082, -26.4, -23.6, 1); // zebra crossing
    }
    flat('asphalt', -260, 260, 170, 420, g - 0.1, 9);
    flat('asphalt', -260, 260, -420, -170, g - 0.1, 9);
  }

  // The office from outside: brick walls, a flat roof, and what a weapons wing would have on it.
  #building(yard) {
    const [g, top] = [GROUND - 0.1, 4.1];
    const { x0, z0, z1, x1 } = ARMORY;
    const right = BOARDROOM.x1;
    yard.box('brick', x0 + 0.02, x1 + 0.3, g, top, z0 - 0.3, z1 + 0.3, 2.4);
    yard.box('stone', x0, x1 + 0.38, top, top + 0.14, z0 - 0.38, z1 + 0.38, 1);
    yard.box('roof', x0 + 0.3, x1, top + 0.02, top + 0.16, z0, z1, 1);
    yard.box('stone', x0, x1 + 0.36, g, 0.28, z0 - 0.36, z1 + 0.36, 1);
    yard.box('stone', right + 0.27, x1 + 0.33, 2.92, 3.02, z0 - 0.33, z1 + 0.33, 1);
    for (const [a, b] of [[-0.12, z0 - 0.3], [z1 + 0.3, BOARDROOM.z1 + 0.3]]) {
      yard.box('brick', right + 0.05, right + 0.32, g, 5.5, a, b, 2.4);
      yard.box('stone', right + 0.05, right + 0.38, g, 0.28, a, b, 1);
      yard.box('stone', right + 0.05, right + 0.42, 5.5, 5.64, a, b, 1);
    }
    yard.box('brick', x0 - 0.02, x0 + 0.02, top, 5.5, z0 - 0.3, z1 + 0.3, 2.4);
    // The wing's garden side: two frosted windows, a steel door with a lamp, a downpipe and a vent.
    const face = z0 - 0.3;
    for (const x of [16.6, 22.4]) {
      yard.box('stone', x - 0.78, x + 0.78, 0.98, 1.08, face - 0.1, face + 0.02, 1);
      yard.box('dark', x - 0.7, x + 0.7, 1.08, 2.62, face - 0.05, face + 0.02, 1);
      for (const [a, b] of [[-0.62, -0.03], [0.03, 0.62]]) for (const [c, d] of [[1.16, 1.8], [1.88, 2.54]]) yard.box('glass', x + a, x + b, c, d, face - 0.06, face, 1);
      yard.box('stone', x - 0.85, x + 0.85, 2.62, 2.8, face - 0.06, face + 0.02, 1);
    }
    yard.box('dark', 19.0, 20.1, -0.1, 2.2, face - 0.05, face + 0.02, 1);
    yard.box('metal', 19.05, 20.05, -0.08, 2.14, face - 0.075, face, 1);
    yard.box('dark', 19.9, 19.96, 0.95, 1.15, face - 0.13, face - 0.05, 1);
    yard.box('stone', 18.7, 20.4, g, -0.02, face - 1.2, face, 1);
    yard.box('dark', 19.46, 19.64, 2.46, 2.74, face - 0.2, face, 1);
    yard.box('glow', 19.48, 19.62, 2.42, 2.47, face - 0.19, face - 0.03, 1);
    for (const x of [14.75, 24.35]) { yard.rod('metal', x, 0.1, top, face - 0.08, 0.055); for (const y of [0.5, 2, 3.5]) yard.box('dark', x - 0.09, x + 0.09, y, y + 0.05, face - 0.15, face, 1); }
    yard.box('metal', 21.0, 21.5, 3.2, 3.55, face - 0.05, face, 1);
    // on its roof
    for (const [x, z, w] of [[17, 8.4, 1.5], [21.4, 12.5, 1.9]]) {
      yard.box('metal', x, x + w, top + 0.2, top + 1.15, z, z + 1.1, 1);
      yard.add('dark', new THREE.CylinderGeometry(0.38, 0.38, 0.06, 20), { x: x + w / 2, y: top + 1.18, z: z + 0.55 });
      yard.box('dark', x + 0.1, x + w - 0.1, top + 0.3, top + 1.0, z - 0.012, z, 1);
    }
    yard.rod('metal', 19.6, top, top + 1.5, 13.6, 0.09); yard.rod('metal', 15.6, top, top + 0.9, 10, 0.13);
    // Only there to throw the office's shadow.
    const mass = new THREE.Mesh(new THREE.BoxGeometry(BULLPEN.x1 - BULLPEN.x0 + 0.5, 5.6, BOARDROOM.z1 - BULLPEN.z0 + 0.5), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    mass.position.set(0, 2.7, 0);
    mass.castShadow = true;
    this.scene.add(mass);
  }

  #garden(yard) {
    const roll = dice(4);
    const g = GROUND;
    const flat = (material, x0, x1, z0, z1, y, tile) => yard.box(material, x0, x1, g - 0.2, y, z0, z1, tile);
    // paths and the terrace between the wing and the desks' windows
    flat('paving', 16.2, 27.5, -7.5, 4.6, g + 0.035, 3);
    flat('paving', 27.5, 35.2, -2.6, -0.4, g + 0.03, 3);
    flat('paving', 15.0, 17.2, -20, -7.5, g + 0.03, 3);
    flat('paving', -24.2, -16.2, 8.2, 10.4, g + 0.03, 3);
    flat('paving', -17.8, -15.6, -20, 20, g + 0.03, 3);
    // borders with flowers along the walls
    const bed = (x0, x1, z0, z1) => {
      yard.box('stone', x0 - 0.07, x1 + 0.07, g - 0.1, g + 0.13, z0 - 0.07, z1 + 0.07, 1);
      yard.box('soil', x0, x1, g, g + 0.16, z0, z1, 1);
      for (let n = (x1 - x0) * (z1 - z0) * 7; n > 0; n--) {
        const [x, z, h] = [roll(x0 + 0.1, x1 - 0.1), roll(z0 + 0.1, z1 - 0.1), roll(0.16, 0.4)];
        yard.add('hedge', new THREE.IcosahedronGeometry(roll(0.1, 0.19), 1), { x, y: g + 0.16 + h * 0.35, z, ry: roll(0, 6), rx: roll(0, 3) });
        const colour = `flower${Math.floor(roll(0, 2.999))}`;
        for (let i = 0; i < 4; i++) yard.add(colour, new THREE.IcosahedronGeometry(roll(0.025, 0.045), 0), { x: x + roll(-0.13, 0.13), y: g + 0.2 + h + roll(-0.06, 0.06), z: z + roll(-0.13, 0.13) });
      }
    };
    bed(14.95, 18.4, 4.75, 5.35); bed(20.7, 24.2, 4.75, 5.35); bed(14.6, 15.4, 0.4, 4.2);
    bed(27.7, 28.6, -7.2, -3.0); bed(27.7, 28.6, 0.1, 4.4);
    for (let z = -19; z < 0; z += 4.7) bed(-15.3, -14.7, z, z + 3);
    // clipped hedges
    const hedge = (x0, x1, z0, z1, h) => {
      const shape = new THREE.BoxGeometry(x1 - x0, h, z1 - z0, Math.ceil((x1 - x0) / 0.35), Math.ceil(h / 0.35), Math.ceil((z1 - z0) / 0.35));
      shape.translate((x0 + x1) / 2, g + h / 2, (z0 + z1) / 2);
      const { position: p, normal: n, uv } = shape.attributes;
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
        uv.setXY(i, (Math.abs(n.getX(i)) > 0.5 ? z : x) / 1.1, (Math.abs(n.getY(i)) > 0.5 ? z : y) / 1.1);
        const bump = (Math.sin(x * 7.3 + z * 3.1) + Math.sin(y * 9.1 + z * 6.7) + Math.sin(x * 4.4 - y * 5)) * 0.022;
        p.setXYZ(i, x + bump, y + bump * 0.8, z + bump);
      }
      shape.computeVertexNormals();
      yard.add('hedge', shape);
    };
    for (const [z0, z1] of [[-44, -4], [1, 44]]) hedge(33.6, 34.5, z0, z1, 1.05);
    for (const [z0, z1] of [[-44, 7.6], [11, 44]]) hedge(-23.6, -22.8, z0, z1, 0.95);
    hedge(15.2, 33.6, 23, 23.9, 1.6); hedge(15.2, 33.6, -24, -23.1, 1.6);
    // bistro tables under parasols
    [[18.6, -4.4, 'cloth0'], [22.6, -1.6, 'cloth1'], [24.8, -5.4, 'cloth0'], [19.2, 1.4, 'cloth1']].forEach(([x, z, cloth], i) => {
      const f = g + 0.035;
      yard.rod('dark', x, f, f + 0.03, z, 0.26); yard.rod('dark', x, f, f + 2.55, z, 0.022); yard.rod('wood', x, f + 0.71, f + 0.74, z, 0.42, 0.42, 28);
      const shade = new THREE.ConeGeometry(1.5, 0.55, 8, 1, true);
      yard.add(cloth, shade, { x, y: f + 2.42, z, ry: i });
      yard.add('dark', new THREE.SphereGeometry(0.04, 8, 6), { x, y: f + 2.72, z });
      for (let k = 0; k < 3; k++) {
        const a = i * 0.9 + k * 2.1;
        const [cx, cz] = [x + Math.cos(a) * 0.85, z + Math.sin(a) * 0.85];
        yard.add('wood', new THREE.CylinderGeometry(0.21, 0.21, 0.03, 18), { x: cx, y: f + 0.45, z: cz });
        for (let leg = 0; leg < 4; leg++) { const b = a + 0.78 + leg * 1.571; yard.rod('dark', cx + Math.cos(b) * 0.17, f, f + 0.45, cz + Math.sin(b) * 0.17, 0.011, 0.011, 6); }
        for (const s of [-0.16, 0, 0.16]) yard.box('dark', cx + Math.cos(a) * 0.2 - Math.sin(a) * s - 0.012, cx + Math.cos(a) * 0.2 - Math.sin(a) * s + 0.012, f + 0.45, f + 0.86, cz + Math.sin(a) * 0.2 + Math.cos(a) * s - 0.012, cz + Math.sin(a) * 0.2 + Math.cos(a) * s + 0.012);
      }
      yard.rod('paint', x + 0.14, f + 0.74, f + 0.82, z + 0.1, 0.035, 0.04); yard.rod('flower1', x - 0.1, f + 0.74, f + 0.88, z - 0.08, 0.03, 0.045);
    });
    // lamps strung over the terrace
    const posts = [[16.6, -7.1], [27.1, -7.1], [27.1, 4.2], [16.6, 4.2]];
    for (const [x, z] of posts) { yard.rod('dark', x, g, 3.5, z, 0.045, 0.035); yard.add('dark', new THREE.SphereGeometry(0.06, 10, 8), { x, y: 3.52, z }); }
    for (const [a, b] of [[0, 1], [1, 2], [2, 3], [0, 2], [1, 3]]) {
      const [from, to] = [new THREE.Vector3(posts[a][0], 3.45, posts[a][1]), new THREE.Vector3(posts[b][0], 3.45, posts[b][1])];
      const line = new THREE.QuadraticBezierCurve3(from, from.clone().lerp(to, 0.5).setY(2.75), to);
      yard.add('dark', new THREE.TubeGeometry(line, 24, 0.008, 4));
      for (let i = 1; i < 12; i++) { const p = line.getPoint(i / 12); yard.add('glow', new THREE.SphereGeometry(0.045, 8, 6), { x: p.x, y: p.y - 0.06, z: p.z }); }
    }
    // benches, bins and bicycles
    const bench = (x, z, ry) => {
      const at = (geometry, material, ox, y, oz) => yard.add(material, geometry, { x: x + Math.cos(ry) * ox + Math.sin(ry) * oz, y: g + y, z: z - Math.sin(ry) * ox + Math.cos(ry) * oz, ry });
      for (let i = 0; i < 4; i++) at(new THREE.BoxGeometry(1.7, 0.035, 0.09), 'wood', 0, 0.45, -0.18 + i * 0.115);
      for (let i = 0; i < 3; i++) at(new THREE.BoxGeometry(1.7, 0.09, 0.03), 'wood', 0, 0.6 + i * 0.12, -0.25 - i * 0.02);
      for (const s of [-0.72, 0.72]) { at(new THREE.BoxGeometry(0.05, 0.45, 0.42), 'dark', s, 0.22, 0); at(new THREE.BoxGeometry(0.05, 0.5, 0.04), 'dark', s, 0.68, -0.28); }
    };
    bench(30.8, -4.6, -Math.PI / 2); bench(30.8, 2.4, -Math.PI / 2); bench(-19.2, 5.6, Math.PI / 2); bench(-19.2, -6, Math.PI / 2); bench(-19.2, 14, Math.PI / 2);
    for (const [x, z, ry] of [[25.6, -9.2, 0.15], [26.3, -9.2, 0.1], [27.1, -9.2, 0.2], [27.9, -9.2, 0.12]]) this.#bicycle(yard, x, z, ry);
    for (const x of [25.6, 26.35, 27.1, 27.85]) yard.add('metal', new THREE.TorusGeometry(0.32, 0.022, 8, 18, Math.PI), { x, y: g + 0.3, z: -9.0, ry: Math.PI / 2 });
    for (const [x, z] of [[31, -1.5], [-19, 7.6]]) { yard.rod('dark', x, g, g + 0.85, z, 0.2, 0.24, 18); yard.rod('metal', x, g + 0.85, g + 0.9, z, 0.25, 0.2, 18); }
    for (const x of [28.9, 28.9]) yard.rod('stone', x, g, g + 0.02, -1.5, 0.1);
  }

  #bicycle(yard, x, z, ry) {
    const lean = 0.08;
    const put = (material, geometry, along, y, turn = 0) => yard.add(material, geometry.rotateZ(turn).translate(along, y, 0).rotateX(lean), { x, y: GROUND, z, ry: Math.PI / 2 + ry });
    for (const s of [-0.52, 0.52]) { put('dark', new THREE.TorusGeometry(0.33, 0.018, 8, 28), s, 0.35); for (let i = 0; i < 6; i++) put('metal', new THREE.CylinderGeometry(0.003, 0.003, 0.64, 4), s, 0.35, (i * Math.PI) / 6); }
    const bar = (ax, ay, bx, by, r = 0.016, m = 'cloth0') => { const l = Math.hypot(bx - ax, by - ay); put(m, new THREE.CylinderGeometry(r, r, l, 8), (ax + bx) / 2, (ay + by) / 2, Math.atan2(-(bx - ax), by - ay)); };
    bar(-0.52, 0.35, -0.12, 0.33); bar(-0.12, 0.33, -0.24, 0.86); bar(-0.52, 0.35, -0.22, 0.78); bar(-0.12, 0.33, 0.36, 0.72); bar(-0.21, 0.76, 0.34, 0.82); bar(0.52, 0.35, 0.33, 0.95);
    put('dark', new THREE.BoxGeometry(0.26, 0.05, 0.13), -0.26, 0.9); put('dark', new THREE.BoxGeometry(0.03, 0.03, 0.5), 0.32, 0.98); put('metal', new THREE.TorusGeometry(0.08, 0.012, 6, 16), -0.12, 0.33);
  }

  #town(yard) {
    const roll = dice(23);
    const house = (x0, x1, z0, z1, floors, kind, shop, streetX) => {
      const base = shop ? 4 : 0.9;
      const high = base + floors * (FRONT.h / 4);
      yard.box(shop ? 'roof' : 'stone', x0, x1, GROUND - 0.2, base, z0, z1, 1);
      yard.box(`front${kind}`, x0, x1, base, high, z0, z1, FRONT.w, FRONT.h, Math.floor(roll(0, 4)) / 4);
      yard.box('stone', x0 - 0.35, x1 + 0.35, high, high + 0.35, z0 - 0.05, z1 + 0.05, 1);
      yard.box('stone', x0 - 0.18, x1 + 0.18, base - 0.22, base, z0 - 0.02, z1 + 0.02, 1);
      yard.box('roof', x0 + 0.6, x1 - 0.6, high + 0.3, high + 0.9, z0 + 0.6, z1 - 0.6, 1);
      for (let i = 0; i < 2; i++) { const [cx, cz] = [roll(x0 + 1.5, x1 - 2.5), roll(z0 + 1, z1 - 2)]; yard.box('brick', cx, cx + 0.9, high, high + roll(1.6, 2.8), cz, cz + 0.6, 2.4); }
      if (shop) { // the shop fronts face the street
        const east = streetX > x0;
        const wide = z1 - z0;
        const g = new THREE.PlaneGeometry(wide - 0.2, base - 0.3);
        const from = Math.floor(roll(0, 4)) / 4;
        g.attributes.uv.setXY(0, from, 1); g.attributes.uv.setXY(1, from + wide / 28, 1); g.attributes.uv.setXY(2, from, 0); g.attributes.uv.setXY(3, from + wide / 28, 0);
        yard.add('shops', g, { x: east ? x1 + 0.04 : x0 - 0.04, y: (base - 0.3) / 2 + GROUND, z: (z0 + z1) / 2, ry: east ? Math.PI / 2 : -Math.PI / 2 });
        for (let z = z0 + 0.4; z + 3 < z1; z += 7) { const awning = new THREE.BoxGeometry(1.1, 0.05, 5.4); yard.add(Math.floor(z) % 2 ? 'cloth0' : 'cloth1', awning, { x: (east ? x1 : x0) + (east ? 0.5 : -0.5), y: 2.85, z: z + 2.7, rz: east ? -0.35 : 0.35 }); }
      }
    };
    for (const [near, dir, street] of [[STREETS.west.houses, -1, -30], [STREETS.east.houses, 1, 42]]) {
      let kind = dir > 0 ? 1 : 0;
      for (let z = -165; z < 160;) {
        const wide = 3.5 * Math.round(roll(3, 6));
        const deep = roll(11, 15);
        const [x0, x1] = dir > 0 ? [near, near + deep] : [near - deep, near];
        house(x0, x1, z, z + wide, Math.round(roll(3, 6)), kind, roll() < 0.62, street);
        kind = (kind + 1 + Math.floor(roll(0, 2.99))) % 4;
        z += wide + (roll() < 0.12 ? 7 : 0.04);
      }
    }
    // the blocks our own side of the streets, beyond the garden
    for (const [z0, z1] of [[52, 66], [-66, -52]]) for (let x = -20; x < 30; x += 17.5) house(x, x + 17.4, z0, z1, Math.round(roll(3, 5)), Math.floor(roll(0, 4)), false, 0);
    // taller blocks further off
    for (let i = 0; i < 70; i++) {
      const [a, far] = [roll(0, Math.PI * 2), roll(105, 290)];
      const [x, z] = [Math.cos(a) * far, Math.sin(a) * far];
      if (Math.abs(x) < 78 && Math.abs(z) < 175) continue;
      const [w, d, h] = [7 * Math.round(roll(2, 4)), 7 * Math.round(roll(2, 4)), 3.25 * Math.round(roll(6, 22))];
      const kind = roll() < 0.6 ? 2 : Math.floor(roll(0, 4));
      yard.box(`front${kind}`, x - w / 2, x + w / 2, 0, h, z - d / 2, z + d / 2, FRONT.w, FRONT.h);
      yard.box('stone', x - w / 2 - 0.3, x + w / 2 + 0.3, h, h + 0.8, z - d / 2 - 0.3, z + d / 2 + 0.3, 1);
      yard.box('roof', x - w / 5, x + w / 5, h, h + 4, z - d / 5, z + d / 5, 1);
    }
    // street lamps
    for (const [x, side] of [[STREETS.west.near + 0.6, -1], [STREETS.east.near - 0.6, 1]]) {
      for (let z = -88; z <= 88; z += 16) { yard.rod('dark', x, GROUND, 5.2, z, 0.075, 0.05); yard.box('dark', Math.min(x, x + side * 1.3), Math.max(x, x + side * 1.3), 5.15, 5.21, z - 0.03, z + 0.03); yard.box('dark', x + side * 1.3 - 0.3, x + side * 1.3 + 0.3, 5.08, 5.18, z - 0.12, z + 0.12); }
    }
  }

  #trees() {
    const roll = dice(91);
    const places = [];
    for (const [x, from, to, gap] of [[-25.4, -92, 92, 9.5], [36.4, -92, 92, 9.5], [-36.6, -90, 90, 19], [47.6, -90, 90, 19]]) for (let z = from; z < to; z += gap) places.push([x, z + roll(-1, 1), roll(0.75, 1.05)]);
    places.push([30.4, -11.5, 1.05], [31.2, 7.5, 1.1], [29, 17.5, 1.2], [20.5, -14.8, 0.95], [28.6, -18.5, 1.1], [21, 19.5, 0.9], [-19.6, 0.8, 0.95], [-20.4, -12, 1.1], [-20, 17.6, 1], [22, 36, 1.3], [4, 34, 1.2], [-12, 38, 1.3], [10, -36, 1.2], [-8, -33, 1.3], [26, -38, 1.2], [-18, 30, 1.1], [30, 42, 1.2], [-20, -30, 1.2]);
    const trunk = [];
    const limb = (points, r0, r1) => {
      const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), 8, 1, 8);
      const { position: p, uv, normal: n } = g.attributes;
      for (let i = 0; i < p.count; i++) { const k = 1 - (r0 + (r1 - r0) * uv.getX(i)); p.setXYZ(i, p.getX(i) - n.getX(i) * k, p.getY(i) - n.getY(i) * k, p.getZ(i) - n.getZ(i) * k); uv.setXY(i, uv.getY(i), uv.getX(i) * 2.5); }
      trunk.push(g.toNonIndexed());
    };
    limb([[0, -0.2, 0], [0.05, 1.2, 0.03], [-0.04, 2.6, 0.02], [0.08, 4.6, -0.05]], 0.2, 0.07);
    for (let i = 0; i < 7; i++) { const a = i * 2.4; const y = 2 + i * 0.32; limb([[0, y, 0], [Math.cos(a) * 0.6, y + 0.65, Math.sin(a) * 0.6], [Math.cos(a) * 1.35, y + 1.5, Math.sin(a) * 1.35]], 0.07, 0.02); }
    const crown = [];
    for (let i = 0; i < 230; i++) {
      const [a, up] = [i * 2.39996, 1 - (2 * (i + 0.5)) / 230];
      const flat = Math.sqrt(1 - up * up);
      const lump = 1 + 0.16 * Math.sin(a * 3 + up * 4) + 0.1 * Math.sin(a * 5 - up * 7);
      const deep = (i % 3 === 0 ? 0.62 : 0.95) * lump;
      const way = new THREE.Vector3(Math.cos(a) * flat, up, Math.sin(a) * flat);
      const card = new THREE.PlaneGeometry(1.25, 1.25);
      const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), way.clone().add(new THREE.Vector3(roll(-0.7, 0.7), roll(-0.7, 0.7), roll(-0.7, 0.7))).normalize()).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll(0, 6)));
      card.applyQuaternion(turn).translate(way.x * 2.0 * deep, 4.5 + way.y * 1.75 * deep, way.z * 2.0 * deep);
      const { normal: n } = card.attributes;
      for (let k = 0; k < n.count; k++) n.setXYZ(k, way.x * 0.85, way.y * 0.85 + 0.35, way.z * 0.85); // lit like one soft ball, not like loose cards
      crown.push(card.toNonIndexed());
    }
    const bark = new THREE.InstancedMesh(mergeGeometries(trunk), this.materials.bark, places.length);
    const leaves = (file, list) => {
      const material = new THREE.MeshStandardMaterial({ map: picture(file, false), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9 });
      material.onBeforeCompile = (shader) => {
        shader.uniforms.wind = this.wind;
        shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float wind;').replace('#include <begin_vertex>', `#include <begin_vertex>
          float gust = wind * 1.3 + instanceMatrix[3].x * 0.7 + instanceMatrix[3].z * 0.4;
          transformed.xz += vec2( sin( gust + position.y * 1.7 ), cos( gust * 0.8 + position.x * 2.1 ) ) * 0.035 * ( position.y - 2.0 );`)
          // Both sides of a leaf are lit from outside the crown.
          .replace('#include <project_vertex>', '#include <project_vertex>');
        shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0; vec3 normal = normalize( vNormal ); vec3 nonPerturbedNormal = normal;');
      };
      const mesh = new THREE.InstancedMesh(mergeGeometries(crown), material, list.length);
      mesh.frustumCulled = false;
      return mesh;
    };
    const split = [places.filter((_, i) => i % 6 !== 2), places.filter((_, i) => i % 6 === 2)];
    const crowns = [leaves('leaves.webp', split[0]), leaves('leaves2.webp', split[1])];
    const m = new THREE.Matrix4();
    const put = (mesh, i, [x, z, size]) => mesh.setMatrixAt(i, m.compose(new THREE.Vector3(x, GROUND, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), x * 7 + z), new THREE.Vector3(size, size * (1 + Math.sin(z) * 0.1), size)));
    places.forEach((p, i) => put(bark, i, p));
    split.forEach((list, k) => list.forEach((p, i) => put(crowns[k], i, p)));
    bark.frustumCulled = false;
    for (const mesh of [bark, ...crowns]) { mesh.castShadow = mesh.receiveShadow = true; this.scene.add(mesh); }
  }

  #cars() {
    const roll = dice(57);
    const outline = new THREE.Shape();
    // side view, nose to the right
    outline.moveTo(-2.12, 0.34); outline.lineTo(-1.72, 0.30); outline.absarc(-1.32, 0.32, 0.38, Math.PI, 0, true); outline.lineTo(0.92, 0.28); outline.absarc(1.32, 0.32, 0.38, Math.PI, 0, true); outline.lineTo(2.08, 0.32);
    outline.quadraticCurveTo(2.2, 0.5, 2.1, 0.68); outline.quadraticCurveTo(1.7, 0.86, 1.0, 0.92); outline.lineTo(-1.5, 0.98); outline.quadraticCurveTo(-2.05, 0.96, -2.14, 0.8); outline.closePath();
    const soft = (depth, bevel) => ({ depth, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 3, curveSegments: 10 });
    const body = new THREE.ExtrudeGeometry(outline, soft(1.5, 0.12)).translate(0, 0, -0.75);
    const cabin = new THREE.Shape();
    cabin.moveTo(-1.55, 0.96); cabin.quadraticCurveTo(-1.1, 1.42, -0.55, 1.44); cabin.lineTo(0.05, 1.44); cabin.quadraticCurveTo(0.5, 1.4, 1.02, 0.92); cabin.closePath();
    const glass = new THREE.ExtrudeGeometry(cabin, soft(1.26, 0.06)).translate(0, 0, -0.63);
    const lid = new THREE.Shape();
    lid.moveTo(-1.12, 1.40); lid.quadraticCurveTo(-0.7, 1.485, -0.3, 1.49); lid.quadraticCurveTo(0.15, 1.485, 0.4, 1.38); lid.lineTo(0.3, 1.40); lid.quadraticCurveTo(-0.4, 1.46, -1.05, 1.38); lid.closePath();
    const pillars = [new THREE.ExtrudeGeometry(lid, soft(1.24, 0.03)).translate(0, 0, -0.62)];
    for (const z of [-0.7, 0.7]) for (const x of [-0.45]) pillars.push(new THREE.BoxGeometry(0.07, 0.46, 0.03).translate(x, 1.2, z));
    const wheels = [];
    const rims = [];
    for (const x of [-1.32, 1.32]) for (const z of [-0.78, 0.78]) {
      wheels.push(new THREE.CylinderGeometry(0.32, 0.32, 0.2, 22).rotateX(Math.PI / 2).translate(x, 0.32, z));
      rims.push(new THREE.CylinderGeometry(0.2, 0.2, 0.215, 12).rotateX(Math.PI / 2).translate(x, 0.32, z));
    }
    const lights = [new THREE.BoxGeometry(0.06, 0.1, 0.34).translate(2.13, 0.66, -0.55), new THREE.BoxGeometry(0.06, 0.1, 0.34).translate(2.13, 0.66, 0.55)];
    const tails = [new THREE.BoxGeometry(0.06, 0.1, 0.36).translate(-2.2, 0.78, -0.55), new THREE.BoxGeometry(0.06, 0.1, 0.36).translate(-2.2, 0.78, 0.55)];
    const plain = (list) => mergeGeometries(list.map((g) => { const q = g.index ? g.toNonIndexed() : g; q.deleteAttribute('uv'); return q; }));
    const shadow = new THREE.PlaneGeometry(5.4, 2.7).rotateX(-Math.PI / 2).translate(0, 0.02, 0);
    const blob = Object.assign(document.createElement('canvas'), { width: 128, height: 64 });
    const c = blob.getContext('2d');
    c.filter = 'blur(7px)'; c.fillStyle = 'rgba(0,0,0,.72)'; c.fillRect(18, 15, 92, 34);
    const paint = new THREE.MeshStandardMaterial({ roughness: 0.22, metalness: 0.45 });
    const parts = [
      [plain([body]), paint, true], [plain(pillars), paint, true], [plain([glass]), this.materials.glass], [plain(wheels), new THREE.MeshStandardMaterial({ color: '#17181a', roughness: 0.9 })], [plain(rims), this.materials.metal],
      [plain(lights), new THREE.MeshBasicMaterial({ color: '#fff6dc' })], [plain(tails), new THREE.MeshStandardMaterial({ color: '#9b1c1c', roughness: 0.3 })],
      [shadow, new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(blob), transparent: true, depthWrite: false })],
    ];
    const colours = ['#8f1d22', '#1f3b5c', '#d9d8d2', '#2b2d30', '#7d8a90', '#c7a53a', '#35564a', '#e8e6e0', '#5b2f2a'].map((x) => new THREE.Color(x));
    this.traffic = [];
    for (let z = -80; z < 84; z += 6.1) {
      if (roll() < 0.6 && Math.abs(z + 25) > 5) this.traffic.push({ x: STREETS.east.far - 1.15, z: z + roll(-0.3, 0.3), way: 1, speed: 0 });
      if (roll() < 0.6 && Math.abs(z + 25) > 5) this.traffic.push({ x: STREETS.west.far + 1.15, z: z + roll(-0.3, 0.3), way: -1, speed: 0 });
    }
    for (const [x, way] of [[STREETS.east.near + 1.9, 1], [STREETS.west.near - 1.9, -1]]) for (let i = 0; i < 4; i++) this.traffic.push({ x, z: -150 + i * 75 + roll(-20, 20), way, speed: roll(8, 11) });
    this.cars = parts.map(([geometry, material, coloured]) => {
      const mesh = new THREE.InstancedMesh(geometry, material, this.traffic.length);
      mesh.frustumCulled = false;
      if (coloured) this.traffic.forEach((car, i) => { car.colour ??= colours[Math.floor(roll(0, 8.99))]; mesh.setColorAt(i, car.colour); });
      this.scene.add(mesh);
      return mesh;
    });
    this.traffic.forEach((car, i) => this.#park(car, i));
  }

  #park({ x, z, way }, i) {
    const m = new THREE.Matrix4().makeRotationY(way > 0 ? -Math.PI / 2 : Math.PI / 2).setPosition(x, GROUND - 0.09, z);
    for (const mesh of this.cars) { mesh.setMatrixAt(i, m); mesh.instanceMatrix.needsUpdate = true; }
  }

  #birds() {
    const wing = new THREE.BufferGeometry();
    wing.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.14, 0, 0, -0.16, 0.62, 0, -0.06, 0, 0, 0.14, -0.62, 0, -0.06, 0, 0, -0.16], 3));
    this.flock = new THREE.InstancedMesh(wing, new THREE.MeshBasicMaterial({ color: '#33383d', side: THREE.DoubleSide }), 14);
    this.flock.frustumCulled = false;
    this.scene.add(this.flock);
    this.rest = wing.attributes.position.clone();
  }

  update(dt, time, camera) {
    this.wind.value = time;
    this.dome.position.copy(camera.position);
    this.traffic.forEach((car, i) => {
      if (!car.speed) return;
      car.z += car.speed * car.way * dt;
      if (Math.abs(car.z) > 160) car.z = -160 * car.way;
      this.#park(car, i);
    });
    const p = this.flock.geometry.attributes.position;
    const beat = Math.sin(time * 9) * 0.28;
    p.setY(2, beat); p.setY(4, beat);
    p.needsUpdate = true;
    const m = new THREE.Matrix4();
    for (let i = 0; i < this.flock.count; i++) {
      const a = time * 0.05 + i * 0.035;
      const r = 62 + (i % 4) * 2.4;
      m.makeRotationY(-a).setPosition(Math.cos(a) * r, 27 + Math.sin(time * 0.6 + i) * 1.2 + (i % 3), Math.sin(a) * r);
      this.flock.setMatrixAt(i, m);
    }
    this.flock.instanceMatrix.needsUpdate = true;
  }

  /** The nearest moving car, for its sound. */
  nearestCar({ x, z }) {
    let best = null;
    for (const car of this.traffic) {
      if (!car.speed) continue;
      const far = Math.hypot(car.x - x, car.z - z);
      if (!best || far < best.far) best = { car, far };
    }
    return best;
  }
}

function office(name, color) {
  const t = loadModel(`office/${name}`).clone(); // the rooms use the same picture upside down
  t.flipY = true;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}
