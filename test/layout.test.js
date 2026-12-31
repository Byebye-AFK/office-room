import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { ARMORY, ARMORY_DOOR, BOARDROOM, DESK, DESK_SEATS, DOOR, MANAGER_SEATS, OBSTACLES, SPAWN, SURFACES, WEAPON_SPOTS, collide, roomAt, wallBetween } from '../src/client/layout.js';


const RADIUS = 0.34;

// Every spot you can reach on foot from where you start, on a 20 cm grid.
function reachable() {
  const step = 0.2;
  const free = (x, z) => OBSTACLES.every((o) => Math.hypot(x - Math.min(Math.max(x, o.x0), o.x1), z - Math.min(Math.max(z, o.z0), o.z1)) >= RADIUS);
  const seen = new Set();
  const queue = [[Math.round(SPAWN.x / step), Math.round(SPAWN.z / step)]];
  while (queue.length) {
    const [i, j] = queue.pop();
    const key = `${i},${j}`;
    if (seen.has(key) || !free(i * step, j * step)) continue;
    seen.add(key);
    queue.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
  }
  return [...seen].map((k) => k.split(',').map((n) => n * step)).map(([x, z]) => ({ x, z }));
}
const spots = reachable();
const near = (to, distance) => spots.some((s) => Math.hypot(s.x - to.x, s.z - to.z) < distance && !wallBetween(s, to));

test('you can walk to every agent, desk and weapon', () => {
  for (const seat of [...MANAGER_SEATS, ...DESK_SEATS]) assert.ok(near(seat, 1.6), `nobody can get near ${seat.x}, ${seat.z}`);
  for (const [kind, { z }] of Object.entries(WEAPON_SPOTS)) assert.ok(near({ x: ARMORY.x1 - 0.3, z }, 1.5), `the ${kind} is out of reach`);
});

test('nobody can walk out of the building', () => {
  for (const s of spots) {
    const room = roomAt(s);
    const doorway = s.x > BOARDROOM.x1 && s.x < ARMORY.x0 && s.z > ARMORY_DOOR.z0 && s.z < ARMORY_DOOR.z1;
    assert.ok(doorway || (s.x >= room.x0 && s.x <= room.x1 && s.z >= room.z0 && s.z <= room.z1), `outside at ${s.x}, ${s.z}`);
  }
});

test('walls block, doorways do not', () => {
  const middle = (DOOR.x0 + DOOR.x1) / 2;
  assert.equal(wallBetween({ x: middle, z: 1 }, { x: middle, z: -1 }), false);
  assert.equal(wallBetween({ x: 0, z: 1 }, { x: 0, z: -1 }), true);
  const door = (ARMORY_DOOR.z0 + ARMORY_DOOR.z1) / 2;
  assert.equal(wallBetween({ x: 13, z: door }, { x: 16, z: door }), false);
  assert.equal(wallBetween({ x: 13, z: 7 }, { x: 16, z: 7 }), true);
});

test('no way of walking ends up inside the furniture', () => {
  let turn = 1;
  const random = () => { turn = (turn * 48271) % 2147483647; return turn / 2147483647; }; // the same walk every time
  const at = { x: SPAWN.x, z: SPAWN.z };
  for (let i = 0, heading = 0; i < 40000; i++) {
    if (i % 25 === 0) heading = random() * Math.PI * 2;
    at.x += Math.sin(heading) * 0.12;
    at.z += Math.cos(heading) * 0.12;
    collide(at, RADIUS);
    const inside = OBSTACLES.find((o) => at.x > o.x0 && at.x < o.x1 && at.z > o.z0 && at.z < o.z1);
    assert.equal(inside, undefined, `inside something at ${at.x}, ${at.z}`);
  }
});

test('the rooms were built from the current floor plan', () => {
  for (const { x, z } of DESK_SEATS) assert.ok(SURFACES.obstacles.some((o) => Math.abs((o.x0 + o.x1) / 2 - x) < 0.01 && Math.abs((o.z0 + o.z1) / 2 - z - DESK.ahead) < 0.01), 'run art/build_office.py again');
});

test('every model and picture the page asks for is there', () => {
  const models = new URL('../public/models/', import.meta.url);
  for (const m of Object.values(SURFACES.materials)) if (m.map) assert.ok(existsSync(new URL(`office/${m.map}.jpg`, models)), m.map);
  const source = readFileSync(new URL('../src/client/people.js', import.meta.url), 'utf8');
  for (const name of ['you', ...source.match(/MANAGER_LOOKS = \[(.*?)\]/)[1].match(/\w+/g), ...source.match(/desk\d(?=:)/g)]) assert.ok(existsSync(new URL(`people/${name}.glb`, models)), name);
});
