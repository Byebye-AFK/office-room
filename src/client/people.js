import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { loadModel } from './assets.js';

// Which model plays whom. Desk agents get a fixed look per name, and the next
// free one if a colleague at the desks already has it.
const DESK_LOOKS = {
  desk1: ['Bo', 'Kai', 'Jude'], desk2: ['Naomi', 'Cleo', 'Ada'], desk3: ['Otto', 'Finn', 'Hugo'], desk4: ['Lena', 'Iris', 'Quinn'],
  desk5: ['Theo', 'Dean', 'Remy'], desk6: ['Sadie', 'Esme'], desk7: ['Milo'], desk8: ['Paige', 'Grace'],
};
const MANAGER_LOOKS = ['morgan', 'sofia', 'dante', 'ingrid'];
const looks = Object.keys(DESK_LOOKS);

export const LOOK_FILES = [...MANAGER_LOOKS, ...looks, 'you'].map((name) => `people/${name}.glb`);

export function lookFor(agent, taken) {
  if (agent.kind === 'manager') return MANAGER_LOOKS[agent.seat % MANAGER_LOOKS.length];
  const own = Math.max(0, looks.findIndex((l) => DESK_LOOKS[l].includes(agent.name)));
  for (let i = 0; i < looks.length; i++) {
    const look = looks[(own + i) % looks.length];
    if (!taken.has(look)) return look;
  }
  return looks[own];
}

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Q = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
const basis = (forward, normal) => {
  const f = forward.clone().normalize();
  const side = f.clone().cross(normal).normalize();
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, f, side.clone().cross(f)));
};

/**
 * A pose, in the person's own space (metres, facing +z, floor at 0).
 * Hands and feet are given as places to reach; elbows and knees follow.
 * Every part is a vector or quaternion, so any two poses can be blended.
 */
export function pose(overrides = {}) {
  return {
    hips: V(0, 0.96, 0), hipsTurn: Q(), // where the pelvis is
    spine: Q(), chest: Q(), neck: Q(), head: Q(),
    handL: V(0.26, 0.86, 0.06), handR: V(-0.26, 0.86, 0.06), // wrists
    pointL: V(0.05, -1, 0.15), pointR: V(-0.05, -1, 0.15), // where the fingers point
    palmL: V(-1, 0, 0), palmR: V(1, 0, 0),
    elbowL: V(0.5, 0, -1), elbowR: V(-0.5, 0, -1), // where the elbows go
    footL: V(0.11, 0.09, 0), footR: V(-0.11, 0.09, 0), // ankles
    toeL: V(0.12, -0.3, 1), toeR: V(-0.12, -0.3, 1),
    kneeL: V(0.08, 0, 1), kneeR: V(-0.08, 0, 1),
    curl: V(0.35, 0.35, 0), // left fingers, right fingers
    ...overrides,
  };
}

export function blend(out, a, b, t) {
  for (const key of Object.keys(a)) {
    if (a[key].isQuaternion) (out[key] ??= new THREE.Quaternion()).slerpQuaternions(a[key], b[key], t);
    else (out[key] ??= V()).lerpVectors(a[key], b[key], t);
  }
  return out;
}

/** Bones and the maths that puts them in a pose. */
class Rig {
  constructor(root) {
    this.bone = {};
    root.traverse((o) => { if (o.isBone) this.bone[o.name] = o; });
    this.rest = {};
    const place = (b, base) => {
      const at = base.clone().add(b.position);
      this.rest[b.name] = at;
      b.children.forEach((c) => c.isBone && place(c, at));
    };
    place(this.bone.Hips, V());
    this.turn = {};
    this.at = {};
    for (const name of Object.keys(this.bone)) { this.turn[name] = new THREE.Quaternion(); this.at[name] = V(); }
    this.hand = {};
    for (const side of ['Left', 'Right']) {
      const [wrist, index, pinky, middle] = ['', 'Index1', 'Pinky1', 'Middle1'].map((n) => this.rest[`${side}Hand${n}`]);
      const forward = middle.clone().sub(wrist);
      const across = index.clone().sub(pinky);
      const normal = forward.clone().cross(across).normalize().multiplyScalar(side === 'Left' ? 1 : -1); // out of the palm
      this.hand[side] = { rest: basis(forward, normal).invert(), bend: normal.clone().cross(forward).normalize().negate(), normal };
    }
    this.length = (a, b) => this.rest[a].distanceTo(this.rest[b]);
    this.height = this.rest.Head.y;
  }

  /** Turns a bone so its total turn, in the person's space, is `turn`. */
  #set(name, turn) {
    const bone = this.bone[name];
    const parent = bone.parent.isBone ? this.turn[bone.parent.name] : null;
    this.turn[name].copy(turn);
    bone.quaternion.copy(turn);
    if (parent) {
      bone.quaternion.premultiply(parent.clone().invert());
      this.at[name].copy(bone.position).applyQuaternion(parent).add(this.at[bone.parent.name]);
    } else this.at[name].copy(bone.position);
  }

  #add(name, local) { // local turn on top of the parent's
    const parent = this.bone[name].parent;
    this.#set(name, this.turn[parent.name].clone().multiply(local));
  }

  #limb(upper, lower, end, target, pole) {
    const from = this.at[upper];
    const [a, b] = [this.length(upper, lower), this.length(lower, end)];
    const reach = target.clone().sub(from);
    const distance = THREE.MathUtils.clamp(reach.length(), Math.abs(a - b) + 0.01, a + b - 0.004);
    const direction = reach.normalize();
    const side = pole.clone().addScaledVector(direction, -pole.dot(direction)).normalize();
    const along = (a * a - b * b + distance * distance) / (2 * distance);
    const joint = from.clone().addScaledVector(direction, along).addScaledVector(side, Math.sqrt(Math.max(0, a * a - along * along)));
    const stop = from.clone().addScaledVector(direction, distance);
    const aim = (name, next, to) => this.#set(name, new THREE.Quaternion().setFromUnitVectors(this.rest[next].clone().sub(this.rest[name]).normalize(), to.normalize()));
    aim(upper, lower, joint.clone().sub(from));
    this.#follow(lower);
    aim(lower, end, stop.sub(joint));
    this.#follow(end);
  }

  #follow(name) { // carry a joint along with its parent, unturned
    const { parent, position } = this.bone[name];
    this.at[name].copy(position).applyQuaternion(this.turn[parent.name]).add(this.at[parent.name]);
  }

  apply(p) {
    this.bone.Hips.position.copy(p.hips);
    this.#set('Hips', p.hipsTurn);
    this.#add('Spine', p.spine);
    this.#add('Spine1', p.chest);
    this.#add('Spine2', p.chest);
    this.#add('Neck', p.neck);
    this.#add('Head', p.head);
    const none = new THREE.Quaternion();
    for (const [side, s] of [['Left', 'L'], ['Right', 'R']]) {
      // Shoulders lift a little when the hand goes up.
      this.#follow(`${side}Shoulder`);
      const above = p[`hand${s}`].clone().sub(this.at[`${side}Shoulder`]).dot(V(0, 1, 0).applyQuaternion(this.turn.Spine2));
      this.#add(`${side}Shoulder`, Q(0, 0, THREE.MathUtils.clamp(above * 0.8, -0.16, 0.4) * (s === 'L' ? 1 : -1)));
      this.#follow(`${side}Arm`);
      this.#limb(`${side}Arm`, `${side}ForeArm`, `${side}Hand`, p[`hand${s}`], p[`elbow${s}`]);
      this.#set(`${side}Hand`, basis(p[`point${s}`], p[`palm${s}`]).multiply(this.hand[side].rest));
      const curl = s === 'L' ? p.curl.x : p.curl.y;
      const { bend, normal } = this.hand[side];
      for (const finger of ['Index', 'Middle', 'Ring', 'Pinky']) {
        for (const joint of [1, 2, 3]) this.bone[`${side}Hand${finger}${joint}`].quaternion.setFromAxisAngle(bend, curl * (joint === 1 ? 0.8 : 1));
      }
      this.bone[`${side}HandThumb1`].quaternion.setFromAxisAngle(normal, curl * 0.35 * (s === 'L' ? 1 : -1)).multiply(new THREE.Quaternion().setFromAxisAngle(bend, curl * 0.5));
      this.bone[`${side}HandThumb2`].quaternion.setFromAxisAngle(bend, curl * 0.45);
      this.bone[`${side}HandThumb3`].quaternion.setFromAxisAngle(bend, curl * 0.5);
      this.#follow(`${side}UpLeg`);
      this.#limb(`${side}UpLeg`, `${side}Leg`, `${side}Foot`, p[`foot${s}`], p[`knee${s}`]);
      const foot = this.rest[`${side}ToeBase`].clone().sub(this.rest[`${side}Foot`]).normalize();
      this.#set(`${side}Foot`, basis(p[`toe${s}`], V(0, 1, 0).applyQuaternion(p.hipsTurn.w > 0.9 ? none : p.hipsTurn)).multiply(basis(foot, V(0, 1, 0)).invert()));
    }
  }
}

export class Person {
  constructor(look) {
    this.root = cloneSkinned(loadModel(`people/${look}.glb`).scene);
    this.look = look;
    this.rig = new Rig(this.root);
    this.skins = [];
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = o.receiveShadow = true;
      o.frustumCulled = false;
      this.skins.push(o);
      if (['eyebrows', 'eyelashes', 'eyes'].includes(o.material.name)) o.castShadow = false;
    });
    this.nextBlink = Math.random() * 4;
    this.face = { blink: 0, smile: 0, talk: 0 };
  }

  pose(p) { this.rig.apply(p); }

  /** Blinks now and then; `shut` keeps the eyes closed. */
  animateFace(dt, { smile = 0, talk = 0, shut = false } = {}) {
    this.nextBlink -= dt;
    if (this.nextBlink < -0.16) this.nextBlink = 2 + Math.random() * 4;
    const blink = shut ? 1 : this.nextBlink < 0 ? Math.sin((-this.nextBlink / 0.16) * Math.PI) : 0;
    this.face.blink = blink;
    this.face.smile += (smile - this.face.smile) * Math.min(1, dt * 4);
    this.face.talk += (talk - this.face.talk) * Math.min(1, dt * 14);
    for (const mesh of this.skins) {
      const m = mesh.morphTargetInfluences;
      if (m) { m[0] = this.face.blink; m[1] = this.face.smile; m[2] = this.face.talk; }
    }
  }

  /** The right hand's grip, for holding things. */
  get grip() { return this.rig.bone.RightHand; }

  hideHead(hidden) { this.rig.bone.Head.scale.setScalar(hidden ? 0.001 : 1); }

  dispose() { this.root.removeFromParent(); this.root.traverse((o) => o.skeleton?.dispose()); }
}
