import * as THREE from 'three';
import { loadModel } from './assets.js';
import { ARMORY, WEAPON_SPOTS, collide, wallBetween } from './layout.js';
import { surface } from './surfaces.js';

export const WEAPON_NAMES = { bat: 'bat', hammer: 'hammer', gun: 'gun' };
const REACH = 1.9;

/** Models have the grip at their origin and the business end up +y. */
export function weaponModel(kind) {
  const group = new THREE.Group();
  for (const part of loadModel('office/weapons.glb').scene.children[0].children) {
    const [, name, material] = part.name.split('|');
    if (name !== kind) continue;
    const mesh = part.clone();
    mesh.material = surface(material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
  return group;
}

// How each one hangs on the pegboard: where its grip is and which way it turns.
const HANG = {
  bat: { x: 0, y: 1.85, out: 0.105, turn: new THREE.Euler(0, 0, Math.PI) },
  hammer: { x: 0, y: 1.42, out: 0.105, turn: new THREE.Euler(0, Math.PI / 2, 0) },
  gun: { x: -0.085, y: 1.437, out: 0.1, turn: new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, -1, 0))) },
};
const REST = { bat: 0.036, hammer: 0.057, gun: 0.017 }; // height of the grip when lying down

/** The three weapons, wherever they are: on the rack, in your hands or on the floor. */
export class Weapons {
  constructor(scene) {
    this.scene = scene;
    this.items = Object.keys(WEAPON_NAMES).map((kind) => {
      const root = new THREE.Group();
      const model = weaponModel(kind);
      root.add(model);
      scene.add(root);
      const item = { kind, root, model, at: new THREE.Vector3(), held: false };
      this.#hang(item);
      return item;
    });
  }

  get held() { return this.items.find((i) => i.held) ?? null; }

  #hang(item) {
    const spot = HANG[item.kind];
    const { z } = WEAPON_SPOTS[item.kind];
    this.scene.add(item.root);
    item.held = false;
    item.root.position.set(ARMORY.x1 - spot.out, spot.y, z + spot.x);
    item.root.rotation.set(0, -Math.PI / 2, 0);
    item.model.position.set(0, 0, 0);
    item.model.rotation.copy(spot.turn);
    item.at.set(ARMORY.x1 - 0.3, 1.3, z);
  }

  /** The weapon you could pick up from here, if any. */
  nearby(position, forward) {
    let best = null;
    for (const item of this.items) {
      if (item.held) continue;
      const offset = item.at.clone().sub(position).setY(0);
      const distance = offset.length();
      if (distance > REACH || wallBetween(position, item.at) || (distance > 0.6 && offset.normalize().dot(forward) < 0.55)) continue;
      if (!best || distance < best.distance) best = { item, distance };
    }
    return best?.item ?? null;
  }

  take(item) {
    item.held = true;
    item.root.position.set(0, 0, 0);
    item.root.rotation.set(0, 0, 0);
    item.model.position.set(0, 0, 0);
    item.model.rotation.set(0, 0, 0);
    return item;
  }

  /** Hangs the held weapon up if you're at its place on the rack, or lays it on the floor. */
  drop(position, forward) {
    const item = this.held;
    if (!item) return null;
    const { z } = WEAPON_SPOTS[item.kind];
    if (Math.hypot(position.x - ARMORY.x1, position.z - z) < 2 && forward.x > 0.3) { this.#hang(item); return { item, hung: true }; }
    item.held = false;
    this.scene.add(item.root);
    const at = position.clone().addScaledVector(forward, 0.75).setY(0);
    collide(at, 0.3);
    if (wallBetween(position, at)) at.copy(position);
    item.at.copy(at);
    item.root.position.set(at.x, REST[item.kind], at.z);
    item.root.rotation.set(0, Math.atan2(forward.x, forward.z) + 1.1, 0);
    item.model.position.set(0, 0, item.kind === 'gun' ? 0 : -0.3);
    item.model.rotation.copy(item.kind === 'gun' ? new THREE.Euler(Math.PI / 2, 0, 0).setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1))) : new THREE.Euler(Math.PI / 2, item.kind === 'hammer' ? 0 : 0.4, 0));
    return { item, hung: false };
  }
}
