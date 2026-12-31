import * as THREE from 'three';
import { DESK_SEATS, MANAGER_SEATS } from './layout.js';
import { Person, blend, pose } from './people.js';
import { statusColor, statusLabel } from './status.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const turned = (x = 0, y = 0, z = 0) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'YXZ'));
const ease = (from, to, speed, dt) => from + (to - from) * (1 - Math.exp(-speed * dt));
const FLOOR = { x: 1.15, z: -0.45 }; // where someone knocked out lies, from their seat

function sprite(width, height, scale) {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthWrite: false, toneMapped: false }));
  s.scale.set(scale, (scale * height) / width, 1);
  s.renderOrder = 5;
  s.userData = { canvas, texture };
  return s;
}

let glowTexture;
function glowSprite() {
  if (!glowTexture) {
    const canvas = Object.assign(document.createElement('canvas'), { width: 128, height: 128 });
    const c = canvas.getContext('2d');
    const g = c.createRadialGradient(64, 64, 6, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,190,60,.95)');
    g.addColorStop(1, 'rgba(255,120,30,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
    glowTexture = new THREE.CanvasTexture(canvas);
  }
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending }));
}

function sitting(top) {
  const table = top + 0.055;
  return pose({
    hips: V(0, 0.595, -0.04), hipsTurn: turned(-0.12), spine: turned(0.12), chest: turned(0.04),
    handL: V(0.15, table, 0.37), handR: V(-0.17, table, 0.36), pointL: V(-0.35, -0.12, 1), pointR: V(0.35, -0.12, 1), palmL: V(0, -1, 0), palmR: V(0, -1, 0),
    elbowL: V(0.7, -1, -0.5), elbowR: V(-0.7, -1, -0.5),
    footL: V(0.13, 0.09, 0.36), footR: V(-0.13, 0.09, 0.30), kneeL: V(0.12, 1, 0.6), kneeR: V(-0.12, 1, 0.6),
  });
}

const LYING = pose({
  hips: V(FLOOR.x, 0.13, FLOOR.z), hipsTurn: turned(-Math.PI / 2), head: turned(0, 0.5, 0), curl: V(0.5, 0.6, 0),
  handL: V(FLOOR.x + 0.60, 0.05, FLOOR.z - 0.35), handR: V(FLOOR.x - 0.45, 0.05, FLOOR.z - 0.75), pointL: V(1, 0, 0.2), pointR: V(-0.6, 0, -1), palmL: V(0, 1, 0), palmR: V(0, 1, 0),
  elbowL: V(0.4, 0, 0.6), elbowR: V(-1, 0, 0),
  footL: V(FLOOR.x + 0.2, 0.08, FLOOR.z + 0.82), footR: V(FLOOR.x - 0.2, 0.08, FLOOR.z + 0.62), toeL: V(0.6, 0.6, 0.1), toeR: V(-0.6, 0.6, 0.2), kneeL: V(0.3, 1, 0), kneeR: V(-0.8, 0.7, 0),
});

/** An agent in the room: a seated person, a name tag and a thought bubble. */
export class Character {
  constructor(agent, look) {
    this.id = agent.id;
    const manager = agent.kind === 'manager';
    this.seat = (manager ? MANAGER_SEATS : DESK_SEATS)[agent.seat];
    this.table = manager ? 0.755 : 0.735;
    this.root = new THREE.Group();
    this.root.position.set(this.seat.x, 0, this.seat.z);
    this.person = new Person(look);
    this.top = this.person.rig.height - this.person.rig.rest.Hips.y + 0.60 + 0.24; // top of the head when seated
    this.tag = sprite(512, 176, 0.86);
    this.bubble = sprite(192, 160, 0.36);
    this.glow = glowSprite();
    this.hit = new THREE.Mesh(new THREE.BoxGeometry(0.85, 1.45, 0.9));
    this.hit.visible = false;
    this.hit.userData.agentId = agent.id;
    this.root.add(this.person.root, this.tag, this.bubble, this.glow, this.hit);
    this.fall = agent.status === 'down' ? 1 : 0;
    this.shake = 0;
    this.phase = agent.seat * 1.7 + (manager ? 0 : 3);
    this.current = sitting(this.table);
    this.update(agent);
  }

  update(agent) {
    this.agent = agent;
    const key = [agent.name, agent.status, agent.merged, agent.interrupted, agent.hits, agent.status === 'working' && agent.activity].join('|');
    if (key === this.key) return;
    this.key = key;
    this.#drawTag(agent);
    this.#drawBubble(agent);
  }

  #drawTag(agent) {
    const { canvas, texture } = this.tag.userData;
    const c = canvas.getContext('2d');
    c.clearRect(0, 0, 512, 176);
    c.fillStyle = 'rgba(18,21,27,.82)';
    c.beginPath(); c.roundRect(4, 4, 504, 168, 26); c.fill();
    c.textAlign = 'center';
    c.fillStyle = '#fff';
    c.font = '600 58px system-ui, sans-serif';
    c.fillText(agent.name, 256, 66, 470);
    c.fillStyle = statusColor(agent);
    c.font = '500 36px system-ui, sans-serif';
    c.fillText(agent.status === 'working' ? agent.activity : statusLabel(agent), 256, 114, 470);
    for (let i = 0; i < 3; i++) {
      c.fillStyle = i < 3 - agent.hits ? '#ff6b57' : 'rgba(255,255,255,.22)';
      c.beginPath(); c.roundRect(166 + i * 62, 137, 54, 11, 5); c.fill();
    }
    texture.needsUpdate = true;
  }

  #drawBubble(agent) {
    const mark = { working: '...', approval: '!', waiting: '?', done: agent.merged ? '' : '\u2713', broke: '$', paused: '$', idle: agent.interrupted ? '||' : '' }[agent.status] ?? '';
    const words = this.words?.text;
    this.bubble.visible = Boolean(mark || words);
    const { canvas, texture } = this.bubble.userData;
    const c = canvas.getContext('2d');
    c.clearRect(0, 0, 192, 160);
    c.fillStyle = !words && agent.status === 'approval' ? '#ff8a1f' : '#fdfbf6';
    c.beginPath(); c.roundRect(8, 6, 176, 108, 50); c.fill();
    c.beginPath(); c.arc(70, 128, 13, 0, 7); c.arc(52, 150, 7, 0, 7); c.fill();
    c.fillStyle = !words && agent.status === 'approval' ? '#fff' : '#1c2333';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `700 ${words ? 50 : 78}px system-ui, sans-serif`;
    c.fillText(words ?? mark, 96, !words && mark === '...' ? 44 : 64, 160);
    texture.needsUpdate = true;
  }

  whack() { this.shake = 1; }

  /** Hit by something soft or silly: a flinch and a word about it, nothing more. */
  bonk(words) {
    this.shake = 0.75;
    this.words = { text: words, left: 1.8 };
    this.#drawBubble(this.agent);
  }

  /** Where the middle of this person is, for aiming. */
  centre(target = new THREE.Vector3()) {
    return target.set(this.seat.x + this.fall * FLOOR.x, this.fall > 0.5 ? 0.3 : 1.05, this.seat.z + this.fall * FLOOR.z);
  }

  /** What this person is doing right now, as a pose. */
  #act(t, boosted) {
    const { agent } = this;
    const p = sitting(this.table);
    const breath = Math.sin(t * 1.6);
    p.chest.copy(turned(0.04 + breath * 0.008));
    let [nod, look] = [0.02 + Math.sin(t * 0.37) * 0.04, Math.sin(t * 0.5) * 0.22];
    if (agent.status === 'working') {
      const tap = (offset) => Math.max(0, Math.sin(t * 15 + offset)) * 0.012;
      p.handL.set(0.095 + Math.sin(t * 1.9) * 0.012, p.handL.y + tap(0), 0.385);
      p.handR.set(-0.095 + Math.sin(t * 2.3 + 1) * 0.012, p.handR.y + tap(2), 0.385);
      p.pointL.set(-0.12, -0.1, 1);
      p.pointR.set(0.12, -0.1, 1);
      p.curl.set(0.32 + Math.sin(t * 15) * 0.13, 0.32 + Math.sin(t * 15 + 2) * 0.13, 0);
      p.spine.copy(turned(boosted ? 0.24 : 0.17));
      [nod, look] = [0.27, Math.sin(t * 0.8) * 0.08];
    } else if (agent.status === 'approval') {
      p.handR.set(-0.27 + Math.sin(t * 6) * 0.05, 1.56 + this.top - 1.42, 0.12);
      p.pointR.set(Math.sin(t * 6) * 0.25, 1, 0.05);
      p.palmR.set(0, 0, 1);
      p.elbowR.set(-1, -0.3, 0.2);
      p.curl.y = 0.08;
      [nod, look] = [-0.08, 0];
    } else if (['waiting', 'broke', 'paused'].includes(agent.status)) {
      // Chin on one hand, looking down.
      p.handR.set(-0.05, this.top - 0.33, 0.24);
      p.pointR.set(0.25, 0.9, -0.15);
      p.palmR.set(0.1, 0.1, -1);
      p.elbowR.set(-0.35, -1, 0.35);
      p.curl.y = 1.1;
      p.spine.copy(turned(0.22));
      [nod, look] = [0.24, 0.12];
    }
    p.neck.copy(turned(nod * 0.4, look * 0.4));
    p.head.copy(turned(nod * 0.6, look * 0.6));
    return p;
  }

  animate(dt, time, now, boostMs) {
    const { agent } = this;
    const down = agent.status === 'down';
    this.fall = ease(this.fall, down ? 1 : 0, down ? 6 : 3.5, dt);
    if (Math.abs(this.fall - (down ? 1 : 0)) < 0.002) this.fall = down ? 1 : 0;
    this.shake = Math.max(0, this.shake - dt * 2.4);
    const f = this.fall;
    if (this.words && (this.words.left -= dt) <= 0) { this.words = null; this.#drawBubble(agent); }

    const boosted = agent.boostUntil > now;
    const strength = boosted ? Math.min(1, (agent.boostUntil - now) / boostMs) : 0;
    const t = time * (boosted ? 1.7 : 1) + this.phase;
    const act = this.#act(t, boosted);
    blend(this.current, this.current, act, 1 - Math.exp(-7 * dt)); // glide from one activity to the next
    let shown = this.current;
    if (f > 0) {
      shown = blend(this.mixed ??= {}, this.current, LYING, f);
      shown.hips.y += Math.sin(f * Math.PI) * 0.25;
    }
    if (this.shake > 0) {
      const jolt = Math.sin(time * 38) * this.shake;
      shown = { ...shown, chest: shown.chest.clone().multiply(turned(this.shake * 0.22, 0, jolt * 0.1)), head: shown.head.clone().multiply(turned(this.shake * 0.35, 0, jolt * 0.25)) };
    }
    this.person.pose(shown);
    const spoke = agent.log?.at(-1);
    const talking = this.speaking || spoke && spoke.who === agent.name && now - spoke.at < 2600;
    this.person.animateFace(dt, { shut: f > 0.6, smile: agent.status === 'done' ? 0.8 : agent.status === 'idle' ? 0.35 : 0, talk: talking ? Math.max(0, Math.sin(time * 17) * Math.sin(time * 5.3)) : 0 });

    this.lift = ease(this.lift ?? 0, agent.status === 'approval' ? 0.3 : 0, 6, dt); // clear of a raised hand
    this.tag.position.set(f * FLOOR.x, this.top + 0.24 + this.lift - f * (this.top - 0.55), f * FLOOR.z);
    this.bubble.position.set(0.40, this.top + 0.56 + this.lift + Math.sin(time * 2 + this.phase) * 0.02, 0);
    this.glow.visible = strength > 0 && f < 0.5;
    if (this.glow.visible) {
      this.glow.position.set(0, this.top - 0.12, -0.15);
      this.glow.scale.setScalar(1.15 + Math.sin(time * 5) * 0.06);
      this.glow.material.opacity = 0.3 + 0.6 * strength;
    }
    this.bubble.material.color.set('#ffffff').lerp(new THREE.Color('#ffb52e'), strength);
    if (f > 0.5) { this.hit.scale.set(1.1, 0.38, 2); this.hit.position.set(FLOOR.x, 0.27, FLOOR.z); } else { this.hit.scale.set(1, 1, 1); this.hit.position.set(0, 0.78, 0); }
  }

  dispose() {
    for (const s of [this.tag, this.bubble]) { s.userData.texture.dispose(); s.material.dispose(); }
    this.glow.material.dispose();
    this.person.dispose();
    this.hit.geometry.dispose();
    this.root.removeFromParent();
  }
}
