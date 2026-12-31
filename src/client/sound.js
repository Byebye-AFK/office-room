// Every sound is made here from noise and tones, so there are no sound files.
import * as THREE from 'three';

const between = (lo, hi) => lo + Math.random() * (hi - lo);

const LOUD = 1.9; // for the effects as a whole; the limiter catches the loudest

export class Sound {
  constructor() {
    this.on = true;
    this.ears = new THREE.Vector3();
    this.right = new THREE.Vector3(1, 0, 0);
    this.quiet = false; // while a microphone is open
    this.keys = 0;
    this.nextBird = 4;
    // Browsers only allow sound after you've clicked or pressed something.
    const wake = () => {
      try { this.#start(); } catch { this.broken = true; }
      if (this.context?.state === 'running' || this.broken) for (const e of ['pointerdown', 'keydown']) removeEventListener(e, wake, true);
    };
    for (const e of ['pointerdown', 'keydown']) addEventListener(e, wake, true);
  }

  #start() {
    if (this.context) { this.context.resume(); return; }
    this.build(new AudioContext({ latencyHint: 'interactive' }));
    this.context.resume();
  }

  /** Lays the wiring. Separate so that a check can render sounds without a loudspeaker. */
  build(context) {
    const c = this.context = context;
    const limit = new DynamicsCompressorNode(c, { threshold: -14, ratio: 5, attack: 0.002, release: 0.16 });
    this.master = new GainNode(c, { gain: this.on ? 1 : 0 });
    this.master.connect(limit).connect(c.destination);
    this.effects = new GainNode(c, { gain: LOUD });
    this.effects.connect(this.master);
    this.room = new GainNode(c, { gain: 0 });
    this.room.connect(this.master);

    this.hiss = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const h = this.hiss.getChannelData(0);
    for (let i = 0; i < h.length; i++) h[i] = Math.random() * 2 - 1;
    // What the rooms give back: a short, soft echo.
    const echo = c.createBuffer(2, c.sampleRate * 0.7, c.sampleRate);
    for (const side of [0, 1]) { const e = echo.getChannelData(side); for (let i = 0; i < e.length; i++) e[i] = (Math.random() * 2 - 1) * Math.exp(-i / c.sampleRate / 0.11); }
    this.echo = new ConvolverNode(c, { buffer: echo });
    this.echo.connect(new GainNode(c, { gain: 0.16 })).connect(this.effects);

    const steady = (type, frequency, gain, rate) => {
      const source = new AudioBufferSourceNode(c, { buffer: this.hiss, loop: true, playbackRate: rate });
      const level = new GainNode(c, { gain });
      source.connect(new BiquadFilterNode(c, { type, frequency, Q: 0.5 })).connect(level).connect(this.room);
      source.start();
      return level;
    };
    this.air = steady('lowpass', 190, 0.05, 0.5);
    this.street = steady('lowpass', 420, 0, 0.8);
    this.carPan = new StereoPannerNode(c);
    this.car = steady('bandpass', 260, 0, 1);
    this.car.disconnect();
    this.car.connect(this.carPan).connect(this.room);
    this.room.gain.linearRampToValueAtTime(this.quiet ? 0 : 1, c.currentTime + 1.5);
  }

  toggle(on = !this.on) {
    this.on = on;
    this.master?.gain.setTargetAtTime(on ? 1 : 0, this.context.currentTime, 0.03);
    return on;
  }

  /** Turns the office down while someone is speaking into the microphone. */
  hush(quiet) {
    if (quiet === this.quiet) return;
    this.quiet = quiet;
    if (!this.context) return;
    this.room.gain.setTargetAtTime(quiet ? 0 : 1, this.context.currentTime, 0.2);
    this.effects.gain.setTargetAtTime(quiet ? LOUD * 0.3 : LOUD, this.context.currentTime, 0.1);
  }

  get ready() { return this.on && this.context && (this.context.state === 'running' || this.context instanceof OfflineAudioContext); }

  /** A way out for one sound, as loud and as far to the side as the place it comes from. */
  #out(at, gain) {
    const c = this.context;
    let [level, side] = [gain, 0];
    if (at) {
      const way = new THREE.Vector3().subVectors(at, this.ears);
      const far = way.length();
      level *= 1 / (1 + (far / 2.6) ** 1.6);
      side = far > 0.3 ? THREE.MathUtils.clamp(way.dot(this.right) / far, -1, 1) * 0.8 : 0;
    }
    if (level < 0.004) return null;
    const out = new GainNode(c, { gain: level });
    const pan = new StereoPannerNode(c, { pan: side });
    out.connect(pan);
    pan.connect(this.effects);
    pan.connect(this.echo);
    return out;
  }

  // ---- the three building blocks -----------------------------------------------------

  #shape(gain, when, attack, last) {
    const g = new GainNode(this.context, { gain: 0 });
    g.gain.setValueAtTime(0, when);
    g.gain.linearRampToValueAtTime(gain, when + attack);
    g.gain.exponentialRampToValueAtTime(0.0004, when + attack + last);
    return g;
  }

  #noise(out, { type = 'lowpass', from, to = from, q = 0.7, last, gain = 1, after = 0, attack = 0.002 }) {
    const when = this.context.currentTime + after;
    const source = new AudioBufferSourceNode(this.context, { buffer: this.hiss, loop: true, playbackRate: between(0.9, 1.1) });
    const filter = new BiquadFilterNode(this.context, { type, Q: q });
    filter.frequency.setValueAtTime(from, when);
    filter.frequency.exponentialRampToValueAtTime(to, when + attack + last);
    source.connect(filter).connect(this.#shape(gain, when, attack, last)).connect(out);
    source.start(when, Math.random() * 1.5);
    source.stop(when + attack + last + 0.05);
  }

  #tone(out, { type = 'sine', from, to = from, last, gain = 1, after = 0, attack = 0.003 }) {
    const when = this.context.currentTime + after;
    const source = new OscillatorNode(this.context, { type });
    source.frequency.setValueAtTime(from, when);
    source.frequency.exponentialRampToValueAtTime(to, when + attack + last);
    source.connect(this.#shape(gain, when, attack, last)).connect(out);
    source.start(when);
    source.stop(when + attack + last + 0.05);
  }

  /** A struck object: several pitches that don't quite agree, fading at their own speeds. */
  #ring(out, base, parts, last, gain, after = 0) {
    parts.forEach((p, i) => this.#tone(out, { from: base * p, last: last / (1 + i * 0.5), gain: gain / (1 + i * 0.7), after, attack: 0.001 }));
  }

  // ---- the sounds ----------------------------------------------------------------------

  play(name, at = null, strength = 1) {
    if (!this.ready) return;
    const [make, gain = 1] = SOUNDS[name] ?? [];
    const out = make && this.#out(at, gain * strength);
    if (!out) return;
    make({ noise: (o) => this.#noise(out, o), tone: (o) => this.#tone(out, o), ring: (...a) => this.#ring(out, ...a) }, strength);
    // Let finished sounds go.
    setTimeout(() => out.disconnect(), 6000);
  }

  /** Once per frame: the room's own noises, typing, traffic and birds. */
  update(dt, camera, { typing = [], car = null, windows = 0 } = {}) {
    if (!this.context) return;
    camera.getWorldPosition(this.ears);
    this.right.set(1, 0, 0).applyQuaternion(camera.quaternion);
    if (!this.ready) return;
    const now = this.context.currentTime;
    this.street.gain.setTargetAtTime(0.012 + windows * 0.05, now, 0.3);
    if (car) {
      const way = new THREE.Vector3(car.x - this.ears.x, 0, car.z - this.ears.z);
      this.car.gain.setTargetAtTime((0.1 + windows * 0.34) / (1 + (way.length() / 16) ** 2), now, 0.1);
      this.carPan.pan.setTargetAtTime(THREE.MathUtils.clamp(way.normalize().dot(this.right), -1, 1) * 0.8, now, 0.1);
    }
    if (this.quiet) return;
    for (const { at, pace } of typing) if (Math.random() < dt * 7 * pace) this.play(Math.random() < 0.12 ? 'space' : 'key', at, between(0.5, 1));
    this.nextBird -= dt;
    if (this.nextBird < 0) { this.nextBird = between(3, 11); this.play('bird', new THREE.Vector3(this.ears.x > 0 ? 22 : -20, 5, this.ears.z + between(-12, 12)), 0.6 + windows * 2); }
  }
}

const METAL = [1, 2.32, 3.86, 5.41];
const CHINA = [1, 1.71, 2.63, 3.9];

/** name: [how it is made, how loud] */
const SOUNDS = {
  // moving about
  step: [({ noise, tone }) => { noise({ from: between(260, 380), to: 120, last: 0.09, gain: 0.5 }); tone({ from: 92, to: 55, last: 0.07, gain: 0.35 }); noise({ type: 'bandpass', from: 1500, last: 0.03, gain: 0.05, after: 0.045 }); }, 1.1],
  carpet: [({ noise, tone }) => { noise({ from: between(190, 250), to: 90, last: 0.1, gain: 0.55 }); tone({ from: 74, to: 48, last: 0.07, gain: 0.25 }); noise({ type: 'bandpass', from: 2600, last: 0.06, gain: 0.025, after: 0.02 }); }, 1.3],
  // hands
  grab: [({ noise }) => { noise({ type: 'bandpass', from: 900, to: 1900, last: 0.09, gain: 0.4, attack: 0.02 }); noise({ from: 700, last: 0.04, gain: 0.5, after: 0.08 }); }, 0.9],
  book: [({ noise, tone }) => { for (let i = 0; i < 7; i++) noise({ type: 'bandpass', from: between(2200, 4200), q: 1.2, last: 0.028, gain: 0.18, after: i * 0.026 }); noise({ type: 'bandpass', from: 700, to: 1300, last: 0.12, gain: 0.32, attack: 0.03 }); tone({ from: 170, to: 120, last: 0.05, gain: 0.3, after: 0.19 }); }, 0.6],
  whoosh: [({ noise }) => { noise({ type: 'bandpass', from: 420, to: 1500, q: 1.1, last: 0.13, gain: 0.7, attack: 0.09 }); }, 0.6],
  flutter: [({ noise }) => { for (let i = 0; i < 11; i++) noise({ type: 'bandpass', from: between(1500, 3300), q: 0.9, last: 0.034, gain: 0.28 * (1 - i / 14), after: 0.04 + i * 0.035 }); }, 0.9],
  // landings
  thud: [({ noise, tone }) => { tone({ from: 150, to: 62, last: 0.13, gain: 0.9 }); noise({ from: 900, to: 200, last: 0.08, gain: 0.8 }); noise({ type: 'bandpass', from: 2400, last: 0.025, gain: 0.3 }); }, 1.5],
  soft: [({ noise, tone }) => { noise({ from: 380, to: 130, last: 0.16, gain: 0.9, attack: 0.008 }); tone({ from: 95, to: 60, last: 0.1, gain: 0.5 }); }, 1.5],
  crumple: [({ noise }) => { for (let i = 0; i < 14; i++) noise({ type: 'highpass', from: between(2000, 5000), last: between(0.008, 0.03), gain: between(0.08, 0.35), after: between(0, 0.3) }); }, 0.7],
  clink: [({ ring, noise }) => { ring(between(2100, 2700), CHINA, 0.16, 0.4); noise({ type: 'highpass', from: 4000, last: 0.012, gain: 0.3 }); }, 1],
  smash: [({ ring, noise }) => { noise({ type: 'highpass', from: 1800, to: 4200, last: 0.3, gain: 0.7 }); noise({ from: 700, to: 200, last: 0.09, gain: 0.8 }); for (let i = 0; i < 16; i++) ring(between(1900, 6200), CHINA, between(0.05, 0.22), between(0.06, 0.24), between(0, 0.42) ** 1.4); }, 0.8],
  splash: [({ noise, tone }) => { noise({ type: 'bandpass', from: 1700, to: 600, last: 0.28, gain: 0.6 }); for (let i = 0; i < 6; i++) tone({ from: between(500, 1100), to: between(900, 1900), last: 0.04, gain: 0.14, after: between(0.05, 0.35) }); }, 0.6],
  glass: [({ ring, noise, tone }) => { ring(between(700, 820), METAL, 0.22, 0.4); tone({ from: 130, to: 80, last: 0.12, gain: 0.8 }); noise({ from: 1500, last: 0.03, gain: 0.5 }); }, 0.7],
  // weapons
  bat: [({ noise, tone }) => { tone({ type: 'triangle', from: 430, to: 210, last: 0.07, gain: 0.8 }); tone({ from: 160, to: 70, last: 0.16, gain: 1 }); noise({ type: 'bandpass', from: 1700, to: 700, last: 0.05, gain: 1 }); }, 0.95],
  hammer: [({ noise, tone, ring }) => { tone({ from: 88, to: 34, last: 0.55, gain: 1.3 }); noise({ from: 1200, to: 90, last: 0.4, gain: 1 }); ring(410, METAL, 0.5, 0.2); for (let i = 0; i < 7; i++) noise({ from: between(500, 1400), last: 0.05, gain: 0.25, after: between(0.12, 0.5) }); }, 1.15],
  gun: [({ noise, tone }) => { noise({ type: 'highpass', from: 700, last: 0.09, gain: 1 }); noise({ from: 2400, to: 200, last: 0.2, gain: 1 }); tone({ type: 'triangle', from: 720, to: 90, last: 0.11, gain: 0.9 }); noise({ type: 'bandpass', from: 3200, q: 3, last: 0.03, gain: 0.35, after: 0.16 }); }, 0.95],
  knockout: [({ tone, noise }) => { [0, 1, 2, 3, 4].forEach((i) => tone({ type: 'triangle', from: 920 - i * 110, to: 780 - i * 110, last: 0.1, gain: 0.22, after: 0.12 + i * 0.1 })); noise({ from: 420, to: 90, last: 0.24, gain: 1, after: 0.42 }); tone({ from: 100, to: 42, last: 0.3, gain: 1, after: 0.42 }); }, 0.55],
  ouch: [({ tone }) => { tone({ type: 'sawtooth', from: 270, to: 180, last: 0.13, gain: 0.09, attack: 0.02 }); tone({ from: 540, to: 330, last: 0.14, gain: 0.3, attack: 0.02 }); tone({ from: 1150, to: 850, last: 0.1, gain: 0.1, attack: 0.02 }); }, 1.6],
  boost: [({ tone }) => { [523, 659, 784, 1047].forEach((f, i) => tone({ from: f, to: f * 1.01, last: 0.22, gain: 0.22, after: 0.08 + i * 0.055 })); }, 0.55],
  revive: [({ tone }) => { [392, 523, 659, 784].forEach((f, i) => { tone({ from: f, last: 0.5, gain: 0.26, after: i * 0.1, attack: 0.03 }); tone({ from: f * 2, last: 0.3, gain: 0.07, after: i * 0.1, attack: 0.03 }); }); }, 0.6],
  // office news
  hire: [({ ring }) => { ring(988, [1, 2.76, 5.4], 0.8, 0.3); ring(784, [1, 2.76, 5.4], 1.1, 0.3, 0.24); }, 0.45],
  done: [({ ring }) => { ring(1319, [1, 2.76], 0.7, 0.3); ring(1760, [1, 2.76], 0.9, 0.24, 0.1); }, 0.4],
  ask: [({ tone }) => { for (const t of [0, 0.34]) { tone({ from: 740, last: 0.13, gain: 0.35, after: t }); tone({ from: 988, last: 0.2, gain: 0.35, after: t + 0.11 }); } }, 0.55],
  message: [({ tone }) => { tone({ from: 520, to: 880, last: 0.07, gain: 0.4 }); }, 1.2],
  open: [({ noise, tone }) => { noise({ type: 'bandpass', from: 1200, to: 2300, last: 0.06, gain: 0.25, attack: 0.02 }); tone({ from: 660, to: 700, last: 0.06, gain: 0.12 }); }, 1],
  refuse: [({ tone }) => { tone({ type: 'triangle', from: 210, to: 190, last: 0.12, gain: 0.5 }); tone({ type: 'triangle', from: 165, to: 150, last: 0.18, gain: 0.5, after: 0.13 }); }, 0.45],
  ring: [({ tone }) => { for (const t of [0, 0.62]) for (const f of [440, 480]) tone({ from: f, last: 0.5, gain: 0.22, after: t, attack: 0.02 }); }, 0.45],
  hangup: [({ tone, noise }) => { noise({ from: 1800, last: 0.03, gain: 0.5 }); tone({ from: 480, to: 300, last: 0.12, gain: 0.25, after: 0.04 }); }, 0.9],
  // things in the rooms
  key: [({ noise }) => { noise({ type: 'bandpass', from: between(2200, 3600), q: 1.4, last: 0.016, gain: 0.8 }); noise({ from: 600, last: 0.02, gain: 0.35, after: 0.006 }); }, 0.6],
  space: [({ noise }) => { noise({ type: 'bandpass', from: 1300, q: 1, last: 0.03, gain: 0.9 }); noise({ from: 420, last: 0.03, gain: 0.6 }); }, 0.6],
  bird: [({ tone }) => { const f = between(2600, 4300); const n = 2 + Math.floor(Math.random() * 5); for (let i = 0; i < n; i++) tone({ from: f * between(0.92, 1.1), to: f * between(1.05, 1.35), last: between(0.05, 0.11), gain: 0.5, after: i * between(0.1, 0.17), attack: 0.012 }); }, 0.5],
  switch: [({ noise, tone }) => { noise({ type: 'bandpass', from: 2700, q: 1.5, last: 0.014, gain: 1 }); tone({ from: 320, to: 180, last: 0.03, gain: 0.5, after: 0.004 }); }, 1.2],
  coffee: [({ noise, tone }) => {
    for (let i = 0; i < 26; i++) noise({ type: 'bandpass', from: between(700, 1200), q: 2, last: 0.035, gain: 0.35, after: i * 0.028 });
    tone({ type: 'sawtooth', from: 105, to: 112, last: 0.75, gain: 0.05, attack: 0.05 });
    noise({ type: 'highpass', from: 3400, to: 2600, last: 0.9, gain: 0.16, after: 0.85, attack: 0.12 });
    for (let i = 0; i < 26; i++) tone({ from: between(260, 420) + i * 9, to: between(420, 640) + i * 9, last: 0.045, gain: 0.12, after: 1 + i * 0.055 });
  }, 0.75],
  printer: [({ noise, tone }) => { for (let i = 0; i < 7; i++) { tone({ type: 'square', from: i % 2 ? 236 : 180, to: i % 2 ? 250 : 172, last: 0.17, gain: 0.05, after: i * 0.2, attack: 0.02 }); noise({ type: 'bandpass', from: i % 2 ? 2600 : 1500, last: 0.16, gain: 0.22, after: i * 0.2, attack: 0.03 }); } noise({ type: 'highpass', from: 2300, to: 4200, last: 0.2, gain: 0.35, after: 1.45, attack: 0.05 }); }, 0.6],
  water: [({ tone, noise }) => { noise({ type: 'bandpass', from: 1400, last: 1, gain: 0.12, attack: 0.1 }); for (let i = 0; i < 9; i++) { const f = between(180, 300); tone({ from: f, to: f * 2.1, last: 0.09, gain: 0.45, after: 0.15 + i * between(0.09, 0.13) }); } }, 0.6],
  sip: [({ noise, tone }) => { noise({ type: 'bandpass', from: 1500, to: 3400, q: 1.4, last: 0.28, gain: 0.4, attack: 0.08 }); tone({ from: 210, to: 120, last: 0.09, gain: 0.4, after: 0.5 }); }, 0.5],
};
export const SOUND_NAMES = Object.keys(SOUNDS);
