// The floor plan, in metres. +z is towards the boardroom's back wall.
// layout.json is shared with art/build_office.py, which models the rooms;
// office.json comes back from it with the space each piece of furniture takes.
import plan from './layout.json' with { type: 'json' };
import office from './office.json' with { type: 'json' };
import heights from './heights.json' with { type: 'json' };

export const { boardroom: BOARDROOM, bullpen: BULLPEN, armory: ARMORY, door: DOOR, armoryDoor: ARMORY_DOOR, spawn: SPAWN, table: TABLE, managerSeats: MANAGER_SEATS, deskSeats: DESK_SEATS, desk: DESK, screen: SCREEN, weapons: WEAPON_SPOTS } = plan;
export const SURFACES = office;

const box = (x0, x1, z0, z1) => ({ x0, x1, z0, z1 });
const T = 0.13;
const right = BOARDROOM.x1;

/** Walls that stop walking, a shot and a glance. The boardroom's glass counts. */
export const WALLS = [
  box(BOARDROOM.x0 - 1, BOARDROOM.x0, BULLPEN.z0 - 1, BOARDROOM.z1 + 1),
  box(BOARDROOM.x0, right, BOARDROOM.z1, BOARDROOM.z1 + 1),
  box(BULLPEN.x0, BULLPEN.x1, BULLPEN.z0 - 1, BULLPEN.z0),
  box(right, right + 1, BULLPEN.z0 - 1, 0),
  box(BULLPEN.x0, DOOR.x0, -T, T), box(DOOR.x1, right, -T, T),
  box(right, ARMORY.x0, 0, ARMORY_DOOR.z0), box(right, ARMORY.x0, ARMORY_DOOR.z1, BOARDROOM.z1 + 1),
  box(ARMORY.x0, ARMORY.x1, ARMORY.z0 - 1, ARMORY.z0), box(ARMORY.x0, ARMORY.x1, ARMORY.z1, ARMORY.z1 + 1),
  box(ARMORY.x1, ARMORY.x1 + 1, ARMORY.z0 - 1, ARMORY.z1 + 1),
];

const seats = [...MANAGER_SEATS, ...DESK_SEATS].map(({ x, z }) => box(x - 0.3, x + 0.3, z - 0.35, z + 0.3));
export const OBSTACLES = [...WALLS, ...office.obstacles, ...seats];

export function roomAt({ x, z }) {
  if (x > right + 0.15) return ARMORY;
  return z >= 0 ? BOARDROOM : BULLPEN;
}

/** Whether a wall stands between two places. */
export function wallBetween(a, b) {
  return WALLS.some((w) => {
    let [from, to] = [0, 1];
    for (const [p, d, lo, hi] of [[a.x, b.x - a.x, w.x0, w.x1], [a.z, b.z - a.z, w.z0, w.z1]]) {
      if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return false; continue; }
      const [s, t] = [(lo - p) / d, (hi - p) / d];
      from = Math.max(from, Math.min(s, t));
      to = Math.min(to, Math.max(s, t));
    }
    return from < to;
  });
}

/** Pushes a circle out of every obstacle it overlaps. */
export function collide(position, radius) {
  for (let pass = 0; pass < 3; pass++) {
    for (const o of OBSTACLES) {
      const nx = Math.min(Math.max(position.x, o.x0), o.x1);
      const nz = Math.min(Math.max(position.z, o.z0), o.z1);
      const dx = position.x - nx;
      const dz = position.z - nz;
      const dist = Math.hypot(dx, dz);
      if (dist >= radius) continue;
      if (dist > 1e-6) {
        position.x = nx + (dx / dist) * radius;
        position.z = nz + (dz / dist) * radius;
      } else { // centre is inside: leave by the nearest side
        const sides = [[position.x - o.x0, 'x', o.x0 - radius], [o.x1 - position.x, 'x', o.x1 + radius], [position.z - o.z0, 'z', o.z0 - radius], [o.z1 - position.z, 'z', o.z1 + radius]];
        const [, axis, value] = sides.reduce((a, b) => (b[0] < a[0] ? b : a));
        position[axis] = value;
      }
    }
  }
}

// How high things stand, in small cells, for whatever you throw or put down.
const tops = new Uint8Array(heights.columns * heights.rows);
{
  const runs = Uint8Array.from(atob(heights.runs), (c) => c.charCodeAt(0));
  let at = 0;
  for (let i = 0; i < runs.length; i += 2) { tops.fill(runs[i + 1], at, at + runs[i]); at += runs[i]; }
}

/** The height of the highest thing at a place: 0 is bare floor. */
export function heightAt(x, z) {
  const i = Math.floor((x - heights.x0) / heights.cell);
  const j = Math.floor((z - heights.z0) / heights.cell);
  return i < 0 || j < 0 || i >= heights.columns || j >= heights.rows ? 0 : tops[j * heights.columns + i] * heights.unit;
}
