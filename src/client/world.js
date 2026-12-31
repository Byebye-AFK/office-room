import * as THREE from 'three';
import { loadModel } from './assets.js';
import { ARMORY, ARMORY_DOOR, DESK, DESK_SEATS, MANAGER_SEATS, SCREEN, TABLE, WALLS } from './layout.js';
import { OUTSIDE_FILES, Outside } from './outside.js';
import { statusColor, statusLabel } from './status.js';
import { LIGHT_FILES, ROOM_LIGHT, SURFACE_FILES, surface, updateLight } from './surfaces.js';

export const WORLD_FILES = ['office/office.glb', 'office/weapons.glb', ...SURFACE_FILES, ...LIGHT_FILES, ...OUTSIDE_FILES];

// Light switches: by the opening on both sides, and inside the weapons room.
const SWITCHES = [
  { room: 'boardroom', x: 7.8, y: 1.2, z: 0.135, ry: 0 },
  { room: 'bullpen', x: 7.8, y: 1.2, z: -0.135, ry: Math.PI },
  { room: 'armory', x: ARMORY.x0 + 0.01, y: 1.2, z: ARMORY_DOOR.z0 - 0.3, ry: Math.PI / 2 },
];

export class World {
  constructor(renderer) {
    this.scene = new THREE.Scene();
    this.outside = new Outside(renderer);
    this.solid = []; // walls that stop a shot or a glance
    this.desks = [];
    this.screens = DESK_SEATS.map(() => []);
    this.#rooms();
    this.#wallMonitor();
    this.#desks();
    this.plates = MANAGER_SEATS.map((seat) => this.#plate(seat));
    this.#light(renderer);
  }

  #rooms() {
    const office = loadModel('office/office.glb').scene;
    this.loose = new Map(); // small things you can pick up, by part name
    this.rows = []; // rows of books, see things.js
    this.fixtures = {}; // things that do something: the dummy, coffee machine, printer and water cooler
    const paper = [];
    office.traverse((o) => {
      if (!o.isMesh) return;
      const [room, part, material, kind] = o.name.split('|');
      if (part === 'books') { if (material === 'books') this.rows.push({ mesh: o, room }); else paper.push(o); return; }
      if (part.includes('#')) { if (!this.loose.has(part)) this.loose.set(part, []); this.loose.get(part).push({ mesh: o, material, room }); }
      if (['dummy', 'coffee', 'printer', 'cooler'].includes(part)) (this.fixtures[part] ??= { meshes: [] }).meshes.push(o);
      const own = part === 'glass' || material === 'glass';
      o.material = surface(material, own ? '' : kind === 'big' ? room : 'points', room);
      o.receiveShadow = !own;
      if (material === 'glass') o.renderOrder = 2;
      if (part.startsWith('screen')) this.screens[Number(part.slice(6))].push(o);
    });
    office.updateMatrixWorld(true);
    office.traverse((o) => { o.matrixAutoUpdate = false; });
    for (const mesh of [...paper, ...this.rows.map((r) => r.mesh)]) mesh.removeFromParent();
    for (const f of Object.values(this.fixtures)) { f.box = new THREE.Box3(); for (const m of f.meshes) f.box.expandByObject(m); f.at = f.box.getCenter(new THREE.Vector3()); }
    this.scene.add(office);
    this.#dummy();
    this.switches = SWITCHES.map((s) => this.#switch(s));
    for (const w of WALLS) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w.x1 - w.x0, 6, w.z1 - w.z0));
      wall.position.set((w.x0 + w.x1) / 2, 3, (w.z0 + w.z1) / 2);
      wall.visible = false;
      this.scene.add(wall);
      this.solid.push(wall);
    }
  }

  // The training dummy rocks on its foot when something hits it.
  #dummy() {
    const { dummy } = this.fixtures;
    const foot = dummy.at.clone().setY(0);
    dummy.pivot = new THREE.Group();
    dummy.pivot.position.copy(foot);
    this.scene.add(dummy.pivot);
    for (const m of dummy.meshes) { m.removeFromParent(); m.position.sub(foot); m.matrixAutoUpdate = true; dummy.pivot.add(m); }
    dummy.lean = new THREE.Vector2();
    dummy.speed = new THREE.Vector2();
  }

  knock(way, strength = 1) {
    const { speed } = this.fixtures.dummy;
    const v = new THREE.Vector2(way.x, way.z).normalize().multiplyScalar(3.4 * strength);
    speed.add(v);
  }

  #switch({ room, x, y, z, ry }) {
    const plate = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: '#f1efe9', roughness: 0.45 });
    const rocker = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.06, 0.012), white);
    rocker.position.z = 0.009;
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.004, 0.002), new THREE.MeshBasicMaterial({ color: '#ff8a1f' }));
    lamp.position.set(0, -0.045, 0.008);
    plate.add(new THREE.Mesh(new THREE.BoxGeometry(0.085, 0.125, 0.014), white), rocker, lamp);
    plate.position.set(x, y, z);
    plate.rotation.y = ry;
    this.scene.add(plate);
    return { room, plate, rocker, lamp, at: plate.position };
  }

  /** Things that move by themselves, and lamps that were just switched. */
  animate(dt, room) {
    updateLight(dt);
    for (const s of this.switches) { const { on } = ROOM_LIGHT[s.room]; s.rocker.rotation.x = on ? -0.16 : 0.16; s.lamp.visible = !on; }
    const { now, dark } = ROOM_LIGHT[room.name];
    const level = dark + (1 - dark) * now;
    this.level = (this.level ?? 1) + (level - (this.level ?? 1)) * Math.min(1, dt * 9);
    this.sky.intensity = 1.1 * this.level;
    this.lamp.intensity = 1.6 * Math.max(0.05, now * this.level);
    this.scene.environmentIntensity = 0.25 + 0.75 * this.level;
    const d = this.fixtures.dummy;
    d.speed.addScaledVector(d.lean, -70 * dt).multiplyScalar(Math.exp(-2.6 * dt));
    d.lean.addScaledVector(d.speed, dt);
    d.lean.clampLength(0, 0.55);
    d.pivot.rotation.set(d.lean.y, 0, -d.lean.x);
  }

  // People and weapons move, so they are lit live: by a picture of the room
  // around them, and by one overhead lamp that also gives them shadows.
  #light(renderer) {
    const maker = new THREE.PMREMGenerator(renderer);
    this.scene.updateMatrixWorld(true);
    this.scene.background = new THREE.Color('#a9cbe0'); // stands in for the sky while the picture is taken
    this.scene.environment = maker.fromScene(this.scene, 0.01, 0.1, 120, { size: 256, position: new THREE.Vector3(0, 2.0, 10) }).texture;
    this.scene.background = null; // the real view is a scene of its own
    maker.dispose();
    this.sky = new THREE.HemisphereLight('#fff6ea', '#cdb79f', 1.1);
    this.scene.add(this.sky);
    const lamp = new THREE.DirectionalLight('#fff0dd', 1.6);
    lamp.position.set(-5, 13, 8);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(2048, 2048);
    Object.assign(lamp.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, near: 1, far: 32 });
    lamp.shadow.bias = -0.0004;
    lamp.shadow.normalBias = 0.02;
    lamp.shadow.radius = 5;
    this.lamp = lamp;
    this.scene.add(lamp, lamp.target);
  }

  /** The street first, then the rooms in front of it: they share one set of depths. */
  draw(renderer, camera, dt, time) {
    this.outside.update(dt, time, camera);
    renderer.clear();
    renderer.render(this.outside.scene, camera);
    renderer.render(this.scene, camera);
  }

  /** Keeps the live lamp over the part of the office you're in. */
  follow({ x, z }) {
    const step = 22 / 2048 * 8; // whole texels, so shadow edges don't crawl
    const [cx, cz] = [Math.round(x / step) * step, Math.round((z - 2) / step) * step];
    this.lamp.target.position.set(cx, 0, cz);
    this.lamp.position.set(cx - 5, 13, cz + 8);
  }

  #desks() {
    DESK_SEATS.forEach(({ x, z }, seat) => {
      const hit = new THREE.Mesh(new THREE.BoxGeometry(DESK.w, 1.5, 1.9));
      hit.position.set(x, 0.75, z + 0.45);
      hit.visible = false;
      hit.userData.seat = seat;
      this.scene.add(hit);
      this.desks.push({ hit });
    });
  }

  // The managers' names, engraved on the brass plates on the table.
  #plate({ x }) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 512, height: 128 });
    const map = new THREE.CanvasTexture(canvas);
    map.anisotropy = 8;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.07), new THREE.MeshStandardMaterial({ map, transparent: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: -2 }));
    mesh.position.set(x, 0.7955, TABLE.z + 0.5275);
    mesh.rotation.x = -0.25;
    this.scene.add(mesh);
    return { canvas, map, name: '' };
  }

  #engrave(plate, name) {
    if (plate.name === name) return;
    plate.name = name;
    const c = plate.canvas.getContext('2d');
    c.clearRect(0, 0, 512, 128);
    c.fillStyle = '#1d150a';
    c.font = '600 76px Georgia, serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(name, 256, 66, 470);
    plate.map.needsUpdate = true;
  }

  #wallMonitor() {
    this.canvas = Object.assign(document.createElement('canvas'), { width: 1400, height: 390 });
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.monitor = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.w, SCREEN.h), new THREE.MeshBasicMaterial({ map: this.texture, toneMapped: false }));
    this.monitor.position.set(SCREEN.x, SCREEN.y, SCREEN.z);
    this.monitor.userData.monitor = true;
    this.scene.add(this.monitor);
  }

  update(state) {
    for (const a of state.agents) if (a.kind === 'manager') this.#engrave(this.plates[a.seat], a.name);
    this.desks.forEach((d, seat) => {
      const agent = state.agents.find((a) => a.kind === 'desk' && a.seat === seat);
      d.hit.userData.free = !agent && seat < state.caps.desks;
      for (const screen of this.screens[seat]) screen.visible = Boolean(agent) && ['working', 'approval', 'waiting'].includes(agent.status);
    });
    this.#drawMonitor(state);
  }

  #drawMonitor(state) {
    const c = this.canvas.getContext('2d');
    const { width, height } = this.canvas;
    c.fillStyle = '#14161d';
    c.fillRect(0, 0, width, height);
    c.textBaseline = 'middle';
    const font = (weight, size) => { c.font = `${weight} ${size}px system-ui, sans-serif`; };
    font(700, 34);
    c.fillStyle = '#ffffff';
    const desks = state.agents.filter((a) => a.kind === 'desk').length;
    c.fillText(`$${state.spentToday.toFixed(2)} of $${state.caps.dailyCapUsd} today`, 28, 36);
    c.textAlign = 'right';
    c.fillText(`${desks} of ${state.caps.desks} desks`, width - 28, 36);
    c.textAlign = 'left';
    state.agents.slice(0, 10).forEach((a, i) => {
      const manager = a.kind === 'manager';
      const column = manager ? 0 : 1;
      const row = manager ? i : i - 4;
      const x = 28 + column * 560;
      const y = 92 + row * (manager ? 72 : 50);
      c.fillStyle = statusColor(a);
      c.beginPath();
      c.arc(x + 11, y, 11, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#ffffff';
      font(700, 30);
      c.fillText(a.name, x + 36, y, 130);
      font(500, 26);
      c.fillStyle = '#b9c0d0';
      c.fillText(a.status === 'working' ? a.activity : statusLabel(a), x + 180, y, manager ? 340 : 600);
    });
    if (!desks) {
      font(500, 28);
      c.fillStyle = '#b9c0d0';
      c.fillText('No one at the desks yet. Brief a manager or hire someone.', 588, 92, 780);
    }
    this.texture.needsUpdate = true;
  }
}
