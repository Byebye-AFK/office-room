import * as THREE from 'three';
import { SPAWN, collide, roomAt } from './layout.js';
import { Person, pose } from './people.js';

const SPEED = 3.9;
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const turned = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));

// How each weapon is held and swung. Everything is seen from the eyes: x to the
// left, y up, z ahead. `at` is the right hand, `up` runs from the grip to the
// business end, `out` is where the knuckles point.
const GRIPS = {
  bat: {
    length: 0.5, impact: 0.2, slide: 0, left: -0.085,
    keys: [
      [0, [-0.19, -0.27, 0.46], [-0.42, 0.74, 0.52], [0.3, 0, 1]],
      [0.2, [-0.30, -0.16, 0.26], [-0.62, 0.55, -0.55], [0.1, 0.4, 0.9]],
      [0.4, [-0.02, -0.22, 0.56], [-0.05, 0.12, 1], [1, 0, 0.1]],
      [0.62, [0.22, -0.26, 0.42], [0.95, 0.10, 0.25], [0.3, 0, -1]],
      [1, [-0.19, -0.27, 0.46], [-0.42, 0.74, 0.52], [0.3, 0, 1]],
    ],
  },
  hammer: {
    length: 0.85, impact: 0.42, slide: 0.24, left: -0.02,
    keys: [
      [0, [-0.15, -0.30, 0.46], [-0.50, 0.72, 0.48], [0.3, 0, 1]],
      [0.32, [-0.07, 0.10, 0.28], [-0.12, 0.75, -0.62], [0, 0.6, 0.8]],
      [0.5, [-0.02, -0.52, 0.56], [0, -0.30, 0.95], [0, -0.95, -0.3]],
      [0.66, [-0.02, -0.54, 0.55], [0, -0.34, 0.94], [0, -0.94, -0.34]],
      [1, [-0.15, -0.30, 0.46], [-0.50, 0.72, 0.48], [0.3, 0, 1]],
    ],
  },
  gun: {
    length: 0.34, impact: 0, slide: 0, left: 0,
    keys: [
      [0, [-0.075, -0.155, 0.47], [0, 0, 1], [0, 0, 1]],
      [0.22, [-0.075, -0.115, 0.42], [0, 0.26, 0.96], [0, 0.26, 0.96]],
      [1, [-0.075, -0.155, 0.47], [0, 0, 1], [0, 0, 1]],
    ],
  },
};

// Anything you can throw is held low on the right, and leaves the hand at `impact`.
GRIPS.thing = {
  length: 0.42, impact: 0.15, slide: 0, left: 0,
  keys: [
    [0, [-0.21, -0.24, 0.45], [0, 1, 0.1], [0.12, 0.1, 1]],
    [0.2, [-0.25, 0.02, 0.16], [0, 0.8, -0.6], [0.1, 0.75, 0.25]],
    [0.42, [-0.08, -0.06, 0.62], [0, 0.5, 0.8], [0.05, -0.15, 1]],
    [0.6, [-0.02, -0.32, 0.5], [0, 0.6, 0.6], [0.15, -0.6, 0.8]],
    [1, [-0.24, -0.42, 0.34], [0, 1, 0.1], [0.12, 0.1, 1]],
  ],
};

function keyed(keys, p) {
  const i = Math.max(1, keys.findIndex(([t]) => t >= p));
  const [[t0, ...a], [t1, ...b]] = [keys[i - 1], keys[i]];
  const s = THREE.MathUtils.smoothstep((p - t0) / (t1 - t0), 0, 1);
  return a.map((from, k) => V(...from).lerp(V(...b[k]), s));
}

/** The person you play: walking, looking, both cameras, and whatever you carry. */
export class Player {
  constructor(scene, canvas) {
    this.scene = scene;
    this.canvas = canvas;
    this.camera = new THREE.PerspectiveCamera(66, 1, 0.04, 420);
    this.position = V(SPAWN.x, 0, SPAWN.z);
    this.yaw = SPAWN.yaw;
    this.pitch = -0.03;
    this.keys = new Set();
    this.thirdPerson = false;
    this.item = null; // what you carry
    this.swing = null;
    this.stride = 0;
    this.walk = 0; // 0 standing, 1 walking
    this.enabled = () => true;

    this.person = new Person('you');
    this.body = new THREE.Group();
    this.body.add(this.person.root);
    this.hips = this.person.rig.rest.Hips.y;
    this.eye = this.person.rig.rest.Head.y + 0.085;
    scene.add(this.body, this.camera);
    this.#input();
  }

  get weapon() { return this.item?.kind ?? null; }

  #input() {
    const codes = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', ArrowLeft: 'l', KeyD: 'r', ArrowRight: 'r', ShiftLeft: 'run' };
    addEventListener('keydown', (e) => {
      if (!codes[e.code] || !this.enabled() || e.ctrlKey || e.metaKey) return;
      this.keys.add(codes[e.code]);
      e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(codes[e.code]));
    addEventListener('blur', () => this.keys.clear());

    // Pointer lock where the browser allows it, dragging where it doesn't.
    let drag = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.enabled()) return;
      this.canvas.focus();
      if (document.pointerLockElement === this.canvas) { this.onAttack?.(); return; }
      drag = { id: e.pointerId, moved: 0 };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const locked = document.pointerLockElement === this.canvas;
      if (!locked && drag?.id !== e.pointerId) return;
      if (drag) drag.moved += Math.abs(e.movementX) + Math.abs(e.movementY);
      this.#look(e.movementX, e.movementY, locked ? 0.0022 : 0.005);
    });
    this.canvas.addEventListener('pointerup', (e) => {
      if (drag?.id !== e.pointerId) return;
      const clicked = drag.moved < 5;
      drag = null;
      if (!clicked) return;
      if (this.lockRefused) this.onAttack?.();
      else this.lock().then(() => { if (this.lockRefused) this.onAttack?.(); });
    });
  }

  async lock() {
    try {
      await this.canvas.requestPointerLock();
      if (document.pointerLockElement !== this.canvas) await new Promise((r) => { setTimeout(r, 250); });
      if (document.pointerLockElement !== this.canvas) throw new Error('refused');
    } catch (error) {
      // Browsers also refuse briefly right after Esc; only treat a lasting refusal as "use dragging".
      if (error?.name !== 'SecurityError' || /sandbox/i.test(error.message) || this.lockFailed) this.lockRefused = true;
      this.lockFailed = true;
    }
  }

  #look(dx, dy, rate) {
    this.yaw -= dx * rate;
    this.pitch = clamp(this.pitch - dy * rate, -1.2, 1.1);
  }

  forward() { return V(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)); }

  /** Takes a weapon in hand, or lets go of it with null. */
  hold(item) {
    this.item = item;
    this.swing = null;
    if (!item) return;
    this.person.root.add(item.root); // follows the hand, see #carry
    item.root.scale.setScalar(1);
  }

  /** Swings, fires or throws what you hold. With empty hands nothing happens. */
  attack(onImpact) {
    if (!this.item || this.swing) return false;
    const { length, impact } = GRIPS[this.weapon];
    this.swing = { length, impact, time: 0, onImpact };
    return true;
  }

  /** The hand lets go, but its movement carries on. */
  letGo() { this.item = null; this.empty = Boolean(this.swing); }

  update(dt) {
    const { keys, position } = this;
    const input = V(keys.has('r') - keys.has('l'), 0, keys.has('b') - keys.has('f'));
    const moving = input.lengthSq() > 0;
    const running = keys.has('run');
    if (moving) {
      input.normalize().applyAxisAngle(V(0, 1, 0), this.yaw).multiplyScalar(SPEED * (running ? 1.6 : 1) * (this.quick > 0 ? 1.25 : 1) * dt);
      position.add(input);
      collide(position, 0.34);
      const before = Math.floor(this.stride / Math.PI + 0.5);
      this.stride += dt * (running ? 11.5 : 8);
      if (Math.floor(this.stride / Math.PI + 0.5) !== before) this.onStep?.(running);
    }
    this.quick = Math.max(0, (this.quick ?? 0) - dt);
    this.walk += ((moving ? 1 : 0) - this.walk) * Math.min(1, dt * 9);

    let progress = 0;
    if (this.swing) {
      const s = this.swing;
      s.time += dt;
      if (!s.hit && s.time >= s.impact) { s.hit = true; s.onImpact(); }
      progress = Math.min(1, s.time / s.length);
      if (progress >= 1) { this.swing = null; this.empty = false; progress = 0; }
    }
    this.#pose(progress);
    this.person.animateFace(dt);
    this.#placeCamera();
  }

  // Your own arms are the same in both views; from the eyes you look past your
  // own (hidden) head at them.
  #pose(p) {
    const { walk } = this;
    const [s, c] = [Math.sin(this.stride), Math.cos(this.stride)];
    const bob = Math.abs(c) * 0.03 * walk;
    this.body.position.copy(this.position);
    this.body.rotation.y = this.yaw + Math.PI;
    const lean = this.thirdPerson ? 0 : clamp(-this.pitch, 0, 1.2);
    const back = this.thirdPerson ? 0 : -0.10 - lean * 0.12; // keep your own chest out of your eyes
    const hips = V(0, this.hips - 0.015 - bob, back);
    const step = (sign) => V(0.105 * sign, 0.09 + Math.max(0, c * sign) * 0.13 * walk, back + s * sign * 0.34 * walk);
    const swing = s * 0.24 * walk;
    const next = pose({
      hips, hipsTurn: turned(0.02 * walk, s * 0.08 * walk), spine: turned(0.03 * walk, -s * 0.05 * walk), head: turned(-this.pitch * 0.7),
      footL: step(1), footR: step(-1), toeL: V(0.12, -0.32 - Math.max(0, -s) * 0.5 * walk, 1), toeR: V(-0.12, -0.32 - Math.max(0, s) * 0.5 * walk, 1),
      handL: V(0.27, this.hips - 0.1 + Math.abs(swing) * 0.2, 0.05 - swing + back), handR: V(-0.27, this.hips - 0.1 + Math.abs(swing) * 0.2, 0.05 + swing + back),
    });
    if (this.item?.kind === 'thing' || this.empty) this.#hold(next, p);
    else if (this.item) this.#grip(next, p, back);
    this.person.pose(next);
    if (this.item?.kind === 'thing') this.#present(); else if (this.item) this.#carry();
    this.person.hideHead(!this.thirdPerson);
  }

  /** Puts both hands on the weapon, following where you look. */
  #grip(next, p, back) {
    const grip = GRIPS[this.weapon];
    const [at, up, out] = keyed(grip.keys, p);
    const view = turned(-this.pitch);
    const sway = V(Math.sin(this.stride) * 0.008, -Math.abs(Math.cos(this.stride)) * 0.012, 0).multiplyScalar(this.walk);
    up.normalize().applyQuaternion(view);
    out.applyQuaternion(view).addScaledVector(up, this.weapon === 'gun' ? 0 : -out.dot(up)).normalize();
    // Pistols point where the knuckles point; bats and hammers stand across the hand.
    const across = this.weapon === 'gun' ? V(0, 1, 0).applyQuaternion(view).addScaledVector(out, -V(0, 1, 0).applyQuaternion(view).dot(out)).normalize() : up;
    const eye = V(0, this.eye - 0.015, 0);
    if (this.thirdPerson && this.weapon !== 'gun' && !p) at.add(V(-0.06, -0.22, -0.08));
    const wrist = at.add(sway).applyQuaternion(view).add(eye).addScaledVector(out, -0.085);
    this.shaft = across.clone();
    next.handR.copy(wrist);
    next.pointR.copy(out);
    next.palmR.copy(across.clone().cross(out));
    next.elbowR.set(-0.55, -1, -0.35);
    next.curl.set(0.95, this.weapon === 'gun' ? 0.95 : 1.15, 0);
    const left = this.weapon === 'gun' ? wrist.clone().add(V(0.052, -0.02, 0.012).applyQuaternion(view)) : wrist.clone().addScaledVector(up, grip.left - grip.slide * 0.9);
    next.handL.copy(left);
    next.pointL.copy(this.weapon === 'gun' ? V(-0.45, 0, 1).applyQuaternion(view) : out);
    next.palmL.copy(next.pointL.clone().cross(across));
    next.elbowL.set(0.55, -1, -0.35);
    next.chest = turned(-0.04, this.weapon === 'gun' ? 0 : -0.1);
    if (back) next.chest = turned();
  }

  /** One hand around something small. */
  #hold(next, p) {
    const [at, , out] = keyed(GRIPS.thing.keys, p);
    const view = turned(-this.pitch);
    const sway = V(Math.sin(this.stride) * 0.008, -Math.abs(Math.cos(this.stride)) * 0.012, 0).multiplyScalar(this.walk);
    out.normalize().applyQuaternion(view);
    if (this.thirdPerson && !p) at.add(V(-0.04, -0.2, -0.1));
    const wrist = at.add(sway).applyQuaternion(view).add(V(0, this.eye - 0.015, 0)).addScaledVector(out, -0.085);
    next.handR.copy(wrist);
    next.pointR.copy(out);
    next.palmR.copy(V(1, 0.25, 0).applyQuaternion(view));
    next.elbowR.set(-0.55, -1, -0.35);
    next.curl.set(0.35, this.empty ? 0.25 : 0.75, 0);
  }

  #present() {
    const { rig } = this.person;
    const palm = rig.hand.Right.normal.clone().applyQuaternion(rig.turn.RightHand);
    const out = V().subVectors(rig.rest.RightHandMiddle1, rig.rest.RightHand).normalize().applyQuaternion(rig.turn.RightHand);
    const { root, half, turn } = this.item;
    root.position.copy(rig.at.RightHand).addScaledVector(out, 0.085).addScaledVector(palm, 0.018 + Math.min(half.x, half.z, 0.08)).add(V(0, half.y * 0.25 - Math.max(0, half.y - 0.14) * 2.6, 0)); // big things hang lower, out of your sight
    root.quaternion.copy(turned(-this.pitch * 0.8)).multiply(turn);
  }

  /** Keeps the weapon in the right hand's palm. */
  #carry() {
    const { rig } = this.person;
    const hand = rig.hand.Right;
    const wrist = rig.at.RightHand;
    const turn = rig.turn.RightHand;
    const out = V(0, 0, 0).subVectors(rig.rest.RightHandMiddle1, rig.rest.RightHand).normalize().applyQuaternion(turn);
    const palm = hand.normal.clone().applyQuaternion(turn);
    const across = out.clone().cross(palm).normalize();
    const { root } = this.item;
    const m = new THREE.Matrix4();
    if (this.weapon === 'gun') m.makeBasis(out.clone().cross(across.clone().negate()), out, across.clone().negate());
    else m.makeBasis(palm.clone().negate(), across, palm.clone().negate().cross(across));
    root.quaternion.setFromRotationMatrix(m);
    root.position.copy(wrist).addScaledVector(out, 0.082).addScaledVector(palm, 0.032);
    if (this.weapon === 'gun') root.position.addScaledVector(across, 0.045);
    else root.position.addScaledVector(across, -GRIPS[this.weapon].slide);
  }

  #placeCamera() {
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    const bob = Math.sin(this.stride * 2) * 0.018 * this.walk;
    if (!this.thirdPerson) {
      this.camera.position.set(this.position.x, this.eye + bob, this.position.z);
      this.body.visible = true;
      return;
    }
    const back = V(0.55, 0.5, 2.7).applyEuler(this.camera.rotation);
    // Keep the camera in the room you're standing in: slide it closer when a
    // wall is behind you, and look over your head when it gets really close.
    const { x, z } = this.position;
    const room = roomAt(this.position);
    const fit = (from, by, lo, hi) => (by > 0 ? (hi - from) / by : by < 0 ? (lo - from) / by : 1);
    const reach = clamp(Math.min(1, fit(x, back.x, room.x0 + 0.25, room.x1 - 0.25), fit(z, back.z, room.z0 + 0.3, room.z1 - 0.3)), 0, 1);
    this.camera.position.set(x + back.x * reach, this.eye + back.y * reach + (1 - reach) * 0.6, z + back.z * reach);
    this.camera.position.y = clamp(this.camera.position.y, 0.4, room.height - 0.3);
    this.body.visible = reach > 0.42; // too close, it would only block the view
  }
}
