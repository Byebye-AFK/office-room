import * as THREE from 'three';
import { loadAll } from './assets.js';
import { Call } from './call.js';
import { Character } from './character.js';
import { connect } from './connection.js';
import { Effects } from './effects.js';
import { Hud } from './hud.js';
import { heightAt, roomAt, wallBetween } from './layout.js';
import { LOOK_FILES, lookFor } from './people.js';
import { Player } from './player.js';
import { Sound } from './sound.js';
import { ROOM_LIGHT, switchLight } from './surfaces.js';
import { Things } from './things.js';
import { canListen, createEars, createMouth } from './voice.js';
import { WEAPON_NAMES, Weapons } from './weapons.js';
import { WORLD_FILES, World } from './world.js';

const TALK_RANGE = 6;
const REVIVE_RANGE = 4;
const BAT_RANGE = 3;
const HAMMER = { ahead: 1.9, radius: 2.4 };

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.autoClear = false;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 1.25;

const loading = document.getElementById('loading');
try {
  await loadAll([...WORLD_FILES, ...LOOK_FILES], (part) => { loading.querySelector('progress').value = part; });
} catch (error) {
  loading.querySelector('p').textContent = 'The office could not be loaded. Check your connection and reload the page.';
  throw error;
}

const world = new World(renderer);
const player = new Player(world.scene, canvas);
const effects = new Effects(world.scene);
const weapons = new Weapons(world.scene);
const characters = new Map();
const raycaster = new THREE.Raycaster();
let state = null;
let clockSkew = 0; // server clock minus ours, for fading boosts
let target = null;
let welcomed = false;
const lastSaid = new Map();
const before = new Map(); // how each agent was last time, to know what to play

const sound = new Sound();
try { sound.on = localStorage.getItem('agent-office-sound') !== 'off'; } catch { /* storage may be blocked */ }
const things = new Things(world, { effects, sound: (...a) => sound.play(...a), people: () => characters.values(), onHit: struck });

const mouth = createMouth();
let voices = true;
try { voices = localStorage.getItem('agent-office-voices') !== 'off'; } catch { /* storage may be blocked */ }
let call = null; // a phone call with one agent
let holding = null; // what you're saying while T is held
let spokenTo = null; // who you last talked to with T: their answer is read out too
const aloud = []; // replies waiting to be read out when you're not on a call

const hud = new Hud({
  send: (command) => connection.send(command),
  onDrop: putDown,
  onView: toggleView,
  onClose: () => canvas.focus(),
  onCall: toggleCall,
  onMute: () => call?.mute(),
  onCutIn: () => call?.interrupt(),
  onListen: hush,
  onVoices: toggleVoices,
  onSound: toggleSound,
  onSharp: toggleSharp,
  play: (name) => sound.play(name),
});
player.enabled = () => !hud.busy;
player.onAttack = attack;
player.onStep = (running) => sound.play(roomAt(player.position).name === 'bullpen' ? 'carpet' : 'step', null, running ? 1.25 : 0.8);

const connection = connect({
  onOnline: (online) => hud.setOnline(online),
  onLockedOut: () => hud.lockedOut(),
  onToast: (text) => hud.toast(text),
  onState(next, info) {
    state = next;
    clockSkew = next.now - Date.now();
    syncCharacters();
    world.update(next);
    hud.update(next, info);
    announce();
    playNews();
    call?.update(state.agents.find((a) => a.id === call.id));
    if (!welcomed) { welcomed = true; hud.openWelcome(() => player.lock()); }
  },
});

function syncCharacters() {
  const present = new Set(state.agents.map((a) => a.id));
  for (const [id, c] of characters) if (!present.has(id)) { c.dispose(); characters.delete(id); }
  for (const agent of state.agents) {
    const existing = characters.get(agent.id);
    if (existing) { existing.update(agent); continue; }
    const c = new Character(agent, lookFor(agent, new Set([...characters.values()].map((other) => other.person.look))));
    characters.set(agent.id, c);
    world.scene.add(c.root);
  }
}

// Say aloud (as a small message) what agents say while you're elsewhere.
function announce() {
  for (const agent of state.agents) {
    const seen = lastSaid.get(agent.id);
    const lines = agent.log.filter((l) => l.who === agent.name && l.at > (seen ?? 0));
    const line = lines.at(-1);
    if (line || seen === undefined) lastSaid.set(agent.id, line?.at ?? 0);
    if (seen === undefined || !line) continue;
    for (const { text } of lines) readOut(agent, text);
    if (call?.id !== agent.id) sound.play('message');
    if (hud.chatId !== agent.id && call?.id !== agent.id) hud.toast(`${agent.name}: ${line.text.length > 110 ? `${line.text.slice(0, 110)}...` : line.text}`);
  }
}

// What just happened to whom, as sounds from where they sit.
function playNews() {
  const first = before.size === 0;
  for (const agent of state.agents) {
    const was = before.get(agent.id);
    before.set(agent.id, { status: agent.status, boostUntil: agent.boostUntil });
    const at = characters.get(agent.id)?.centre();
    if (first || !at) continue;
    if (!was) { sound.play('hire', at, 2); continue; }
    if (agent.status !== was.status) {
      if (agent.status === 'down') sound.play('knockout', at, 1.6);
      else if (was.status === 'down') sound.play('revive', at, 1.6);
      else if (agent.status === 'approval') sound.play('ask', null);
      else if (agent.status === 'done') sound.play('done', null);
    } else if (agent.boostUntil > (was.boostUntil ?? 0)) sound.play('boost', at, 1.4);
  }
  for (const id of before.keys()) if (!state.agents.some((a) => a.id === id)) before.delete(id);
}

function toggleSound() {
  hud.setSound(sound.toggle());
  try { localStorage.setItem('agent-office-sound', sound.on ? 'on' : 'off'); } catch { /* not remembered */ }
}

let sharpLock = false;
try { sharpLock = localStorage.getItem('agent-office-sharp') === 'on'; } catch { /* storage may be blocked */ }
function toggleSharp() {
  sharpLock = !sharpLock;
  if (sharpLock) { sharpness = 1; slow = 0; }
  resize();
  hud.setSharp(sharpLock);
  try { localStorage.setItem('agent-office-sharp', sharpLock ? 'on' : 'off'); } catch { /* not remembered */ }
}

// ---- voices ----------------------------------------------------------------------

function readOut(agent, text) {
  if (call) { if (call.id === agent.id) call.reply(text); return; }
  const talkedTo = spokenTo?.id === agent.id && Date.now() - spokenTo.at < 180_000;
  if (!voices || holding || hud.listening || !(hud.chatId === agent.id || talkedTo)) return;
  aloud.push({ id: agent.id, text });
  if (!mouth.now) nextAloud();
}

function nextAloud() {
  const line = aloud.shift();
  if (!line) return;
  const person = characters.get(line.id);
  if (!person || person.agent.status === 'down') { nextAloud(); return; }
  mouth.say(line.text, { id: line.id, look: person.person.look }, nextAloud);
}

/** Stops reading replies out, because you want to talk. */
function hush() { aloud.length = 0; if (!call) mouth.stop(); }

function toggleVoices() {
  voices = !voices;
  if (!voices) hush();
  hud.setVoices(voices);
  try { localStorage.setItem('agent-office-voices', voices ? 'on' : 'off'); } catch { /* not remembered */ }
}

function toggleCall(id) {
  if (call) { const same = call.id === id; call.end(); if (same) return; }
  const person = characters.get(id);
  if (!person) return;
  if (person.agent.status === 'down') { hud.toast(`${person.agent.name} is knocked out. Revive them first.`); return; }
  hush();
  let mine = null;
  mine = new Call({
    agent: person.agent, look: person.person.look, ears: createEars, mouth,
    send: (text) => hud.run({ type: 'talk', id, text, spoken: true }),
    onChange: () => { if (call === mine) showCall(); },
    onEnd: (reason) => {
      sound.play('hangup');
      if (call === mine) { call = null; hud.showCall(null); }
      if (reason) hud.toast(reason);
    },
  });
  if (mine.over) return; // the microphone can be refused straight away
  call = mine;
  sound.play('ring', null, 0.6);
  showCall();
}

function showCall() {
  hud.showCall({ id: call.id, name: `Call: ${call.agent.name}`, status: call.status, caption: call.caption, muted: call.muted });
}
setInterval(() => call?.tick(), 1000);

/** Hold T: what you say goes to the person you're looking at when you let go. */
function startHolding() {
  if (call) { call.interrupt(); return; }
  if (holding) return;
  const person = target?.near && !target.weapon ? characters.get(target.agentId) : null;
  if (!person || person.agent.status === 'down') { hud.toast('Look at someone nearby, then hold T while you speak.'); return; }
  hush();
  const mine = { id: person.id, parts: [], held: true };
  const show = (words) => { if (holding === mine) hud.showCall({ id: `hold-${mine.id}`, name: `To ${person.agent.name}`, status: mine.held ? 'sending' : 'hearing', caption: words, holding: true }); };
  const stop = () => { if (holding === mine) { holding = null; hud.showCall(null); } };
  mine.ears = createEars({
    quietMs: Infinity,
    onHearing: (words) => show([...mine.parts, words].join(' ')),
    onSaid: (words) => {
      if (words) mine.parts.push(words);
      if (mine.held || holding !== mine) return;
      stop();
      const text = mine.parts.join(' ');
      if (!text) { hud.toast('I didn\'t hear anything. Hold T while you speak.'); return; }
      spokenTo = { id: mine.id, at: Date.now() };
      hud.run({ type: 'talk', id: mine.id, text, spoken: true });
    },
    onProblem: (problem) => { stop(); hud.toast(problem); },
  });
  holding = mine;
  show('');
  mine.ears.open();
}

function stopHolding() {
  if (!holding?.held) return;
  holding.held = false;
  holding.ears.finish();
}

// ---- weapons ---------------------------------------------------------------------

function takeWeapon(item) {
  putDown();
  player.hold(weapons.take(item));
  hud.setHolding(WEAPON_NAMES[item.kind]);
  sound.play('grab');
}

function takeThing(what) {
  putDown();
  hold(things.take(what));
}

function hold(thing) {
  player.hold(things.grip(thing));
  hud.setHolding(things.name(thing), true);
}

/** Lets go of whatever you're holding, gently. */
function putDown() {
  if (things.held) things.release(player.position.clone().addScaledVector(player.forward(), 1.2).setY(1), true);
  else {
    const dropped = weapons.drop(player.position, player.forward());
    if (!dropped) return;
    sound.play(dropped.hung ? 'grab' : 'thud', dropped.item.at, 0.6);
  }
  player.hold(null);
  hud.setHolding(null);
  canvas.focus();
}

function toggleView() {
  player.thirdPerson = !player.thirdPerson;
  hud.setView(player.thirdPerson);
}

// ---- throwing -------------------------------------------------------------------

/** Where the crosshair points: on a person, a wall, the furniture or the floor. */
function aimPoint() {
  const aim = lookingAt(Infinity);
  const from = player.camera.getWorldPosition(new THREE.Vector3());
  const way = player.camera.getWorldDirection(new THREE.Vector3());
  const end = aim ? aim.point.distanceTo(from) : 30;
  if (aim?.agentId) return aim.point;
  const p = from.clone();
  for (let gone = 0.8; gone < end; gone += 0.08) {
    p.copy(from).addScaledVector(way, gone);
    if (p.y < heightAt(p.x, p.z)) return p;
  }
  return from.addScaledVector(way, end);
}

const CRIES = { book: ['Ow!', 'Hey!', 'My head!', 'A book?!'], pillow: ['Oof!', 'Soft!', 'Hey!'], apple: ['Ow!', 'Snack!', 'Hey!'], page: ['Rude.', 'Hey!', 'Missed!'], mug: ['Ow!', 'My shirt!'], glass: ['Ow!', 'Wet!'], plant: ['The plant!', 'Ow!'], vase: ['Ow!', 'That was old!'] };

// Thrown things are only for fun: a flinch and a word, but no change to the work.
function struck(c, thing, at) {
  effects.stars(at, 4);
  if (thing.kind === 'book') effects.pages(at);
  sound.play(['pillow', 'page', 'apple'].includes(thing.kind) ? 'soft' : 'thud', at, 1.3);
  if (c.agent.status === 'down') return;
  const cries = CRIES[thing.kind];
  c.bonk(cries[Math.floor(Math.random() * cries.length)]);
  sound.play('ouch', at, 1.2);
}

// ---- coffee, water, paper and lights ----------------------------------------------

const MACHINES = {
  coffee: { ask: 'Make a coffee', busy: 'coffee', takes: 2.5, gives: () => things.make('mug', 'coffee') },
  cooler: { ask: 'Get some water', busy: 'water', takes: 1.4, gives: () => things.make('glass', 'water') },
  printer: { ask: 'Print a page and crumple it', busy: 'printer', takes: 1.7, gives: () => things.make('page') },
};
let machine = null; // the one that is running

function fixtureNearby() {
  const eye = player.position.clone().setY(1.5);
  const way = player.camera.getWorldDirection(new THREE.Vector3());
  let best = null;
  const consider = (what, at, reach, tight) => {
    const offset = at.clone().sub(eye);
    const far = offset.length();
    const facing = offset.normalize().dot(way);
    if (far < reach && facing > tight && (!best || facing > best.facing)) best = { ...what, facing, near: true };
  };
  for (const name of Object.keys(MACHINES)) consider({ machine: name }, world.fixtures[name].at, 2.3, 0.86);
  for (const s of world.switches) consider({ switch: s }, s.at, 2.4, 0.965);
  return best;
}

function runMachine(name) {
  if (machine) return;
  const m = MACHINES[name];
  const { at, box } = world.fixtures[name];
  machine = { left: m.takes, steam: name === 'coffee' ? at.clone().setY(box.max.y - 0.1) : null, done() { putDown(); hold(m.gives()); sound.play('grab'); } };
  sound.play(m.busy, at, 1.5);
}

function flick(s) {
  switchLight(s.room);
  sound.play('switch', s.at, 1.5);
}

function drink() {
  things.held.full = '';
  for (const o of things.held.root.children) if (o.material.transparent && things.held.kind === 'glass' && o.geometry.type === 'CylinderGeometry') o.visible = false;
  sound.play('sip');
  player.quick = 60;
  hud.toast('That helps. You walk faster for a minute.');
}

// ---- aiming ------------------------------------------------------------------------

function lookingAt(range) {
  raycaster.setFromCamera(new THREE.Vector2(0, 0), player.camera);
  const things = [...world.solid, world.monitor, ...[...characters.values()].map((c) => c.hit), ...world.desks.filter((d) => d.hit.userData.free).map((d) => d.hit)];
  for (const hit of raycaster.intersectObjects(things, false)) {
    // In third person the ray starts behind you; ignore what is behind your back.
    const toHit = hit.point.clone().sub(player.position).setY(0);
    if (player.thirdPerson && toHit.dot(player.forward()) < 0) continue;
    return { ...hit.object.userData, point: hit.point, distance: hit.distance, near: toHit.length() <= range };
  }
  return null;
}

// Someone on the floor is easy to miss with the crosshair, so take the nearest.
function fallenNearby() {
  let best = null;
  for (const c of characters.values()) {
    if (c.agent.status !== 'down') continue;
    const at = c.centre();
    const offset = at.clone().sub(player.position).setY(0);
    const distance = offset.length();
    if (distance > REVIVE_RANGE || wallBetween(player.position, at) || (distance > 0.8 && offset.normalize().dot(player.forward()) < 0.6)) continue;
    if (!best || distance < best.distance) best = { agentId: c.id, distance, near: true };
  }
  return best;
}

function standing() { return [...characters.values()].filter((c) => c.agent.status !== 'down'); }

function batTarget() {
  const forward = player.forward();
  let best = null;
  for (const c of standing()) {
    const at = c.centre();
    const offset = at.clone().sub(player.position).setY(0);
    const distance = offset.length();
    const facing = offset.normalize().dot(forward);
    if (distance > BAT_RANGE || facing < 0.7 || wallBetween(player.position, at)) continue;
    const score = facing - distance * 0.1;
    if (!best || score > best.score) best = { c, score };
  }
  return best?.c ?? null;
}

function attack() {
  const kind = player.weapon;
  if (kind && !player.swing && kind !== 'gun') sound.play('whoosh', null, kind === 'thing' ? 0.6 : 1);
  player.attack(() => {
    if (kind === 'thing') {
      if (!things.held) return;
      things.release(aimPoint());
      player.letGo();
      hud.setHolding(null);
      return;
    }
    if (kind === 'gun') sound.play('gun');
    if (kind === 'hammer') sound.play('hammer');
    let hit = [];
    if (kind === 'bat') hit = [batTarget()].filter(Boolean);
    else if (kind === 'hammer') {
      const centre = player.position.clone().addScaledVector(player.forward(), HAMMER.ahead);
      effects.shockwave(centre, HAMMER.radius);
      hit = standing().filter((c) => {
        const at = c.centre().setY(0);
        return at.distanceTo(centre) <= HAMMER.radius && !wallBetween(player.position, at);
      });
    } else if (kind === 'gun') {
      const aim = lookingAt(Infinity);
      const muzzle = player.item.root.localToWorld(new THREE.Vector3(0, 0.2, -0.05));
      effects.flash(muzzle);
      effects.dart(muzzle, aim?.point ?? muzzle.clone().addScaledVector(player.camera.getWorldDirection(new THREE.Vector3()), 30));
      if (aim) sound.play(aim.agentId ? 'soft' : 'thud', aim.point, 0.7);
      const c = characters.get(aim?.agentId);
      if (c && c.agent.status !== 'down') hit = [c];
    }
    if (kind === 'bat' && hit.length) sound.play('bat');
    if (!hit.length) { hitDummy(kind); return; }
    for (const c of hit) { c.whack(); effects.stars(c.centre()); }
    hud.run({ type: 'attack', weapon: kind, ids: hit.map((c) => c.id) });
  });
}

// With nobody in the way, the training dummy takes it.
function hitDummy(kind) {
  const { at } = world.fixtures.dummy;
  const offset = at.clone().sub(player.position).setY(0);
  const far = offset.length();
  if (far > (kind === 'gun' ? 12 : BAT_RANGE) || offset.normalize().dot(player.forward()) < (kind === 'gun' ? 0.985 : 0.7) || wallBetween(player.position, at)) return;
  world.knock(offset, { bat: 1.3, hammer: 2, gun: 1 }[kind]);
  effects.stars(at.clone().setY(1.3), 6);
  sound.play(kind === 'bat' ? 'bat' : 'soft', at);
}

// The browser can take a moment to capture the mouse, and by then a form may be open.
document.addEventListener('pointerlockchange', () => { if (hud.busy && document.pointerLockElement) document.exitPointerLock(); });

// ---- keys -----------------------------------------------------------------------------

function interact() {
  if (!target?.near) return;
  if (target.weapon) { takeWeapon(target.weapon); return; }
  if (target.gap) { things.putBack(); player.hold(null); hud.setHolding(null); return; }
  if (target.book || target.thing) { takeThing(target); return; }
  if (target.machine) { runMachine(target.machine); return; }
  if (target.switch) { flick(target.switch); return; }
  if (target.drink) { drink(); return; }
  sound.play('open');
  if (target.agentId) hud.openChat(target.agentId);
  else if (target.monitor) hud.openMonitor();
  else if (target.free) hud.openHire(target.seat);
  if (hud.busy && document.pointerLockElement) document.exitPointerLock();
}

addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || hud.busy) return;
  if (e.code === 'KeyG') putDown();
  else if (e.code === 'KeyV') toggleView();
  else if (e.code === 'KeyN') toggleSound();
  else if (e.code === 'KeyM') hud.openMonitor();
  else if (e.code === 'KeyE') { e.preventDefault(); interact(); }
  else if (e.code === 'KeyF') attack();
  else if (e.code === 'KeyT' && canListen) startHolding();
  else if (e.code === 'KeyX' && call) call.mute();
  else if (e.code === 'KeyC' && call) call.end();
  else if (e.code === 'KeyC' && canListen && target?.near && !target.weapon && target.agentId) toggleCall(target.agentId);
  else if (e.code === 'KeyR' && target?.near && characters.get(target.agentId)?.agent.status === 'down') hud.run({ type: 'revive', id: target.agentId });
});

addEventListener('keyup', (e) => { if (e.code === 'KeyT') stopHolding(); });
addEventListener('blur', stopHolding);

function describeTarget() {
  if (hud.busy || !target?.near) return '';
  if (target.weapon) return `E  ${weapons.held ? 'Swap for' : 'Take'} the ${WEAPON_NAMES[target.weapon.kind]}`;
  if (target.gap) return 'E  Put the book back';
  if (target.book) return `E  Take "${target.book.spine.title}"`;
  if (target.thing) return `E  Take ${things.name(target.thing, 'a')}`;
  if (target.machine) return machine ? '' : `E  ${MACHINES[target.machine].ask}`;
  if (target.switch) return `E  Turn the lights ${ROOM_LIGHT[target.switch.room].on ? 'off' : 'on'}`;
  if (target.drink) return 'E  Drink it';
  if (target.agentId) {
    const { agent } = characters.get(target.agentId) ?? {};
    if (!agent) return '';
    if (agent.status === 'down') return `R  Revive ${agent.name}`;
    return `E  Talk to ${agent.name}${canListen && !call && !holding ? '    T  Hold to speak    C  Call' : ''}`;
  }
  if (target.monitor) return 'E  Open the monitor';
  return target.free ? 'E  Hire someone for this desk' : '';
}

// ---- what the office sounds like from here -------------------------------------------

function hearOffice(dt) {
  const { x, z } = player.position;
  const room = roomAt(player.position);
  const pane = room.name === 'armory' ? 30 : Math.min(x + 14, room.name === 'bullpen' ? 14 - x : 30); // metres to the nearest window
  const typing = [];
  for (const c of characters.values()) if (c.agent.status === 'working') typing.push({ at: c.centre(), pace: c.agent.boostUntil > Date.now() + clockSkew ? 1.6 : 1 });
  sound.hush(Boolean(holding || hud.listening || (call && !call.muted)));
  sound.update(dt, player.camera, { typing, car: world.outside.nearestCar(player.position)?.car, windows: Math.max(0, 1 - pane / 9) });
}

// ---- frame loop -------------------------------------------------------------------------

// Draws fewer pixels on slower computers, without dropping below 1:1 native resolution.
let sharpness = 1;
let slow = 0;
let startedAt = 0;
function keepSmooth(ms, now) {
  if (sharpLock || ms > 400 || document.hidden) return; // a pause, not a slow frame
  if (!startedAt) startedAt = now;
  if (now - startedAt < 2500) return; // ignore initial shader compilation and asset upload
  const floor = 1 / Math.min(devicePixelRatio || 1, 2);
  slow = Math.max(0, slow * 0.97 + (ms > 26 ? 0.03 : ms < 15 ? -0.004 : 0));
  if (slow > 0.6 && sharpness > floor) { sharpness = Math.max(floor, sharpness - 0.125); slow = 0; resize(); }
  else if (slow < 0.05 && sharpness < 1 && ms < 18) { sharpness = Math.min(1, sharpness + 0.125); slow = 0; resize(); }
}

function resize() {
  const ratio = sharpLock ? 2 : Math.min(devicePixelRatio || 1, 2);
  renderer.setPixelRatio(Math.max(1, ratio * (sharpLock ? 1 : sharpness)));
  renderer.setSize(innerWidth, innerHeight, false);
  player.camera.aspect = innerWidth / innerHeight;
  player.camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();
hud.setHolding(null);
hud.setVoices(voices);
hud.setSound(sound.on);
hud.setSharp(sharpLock);

let previous = performance.now();
renderer.setAnimationLoop((ms) => {
  const dt = Math.min(0.05, Math.max(0, (ms - previous) / 1000));
  keepSmooth(ms - previous, ms);
  previous = ms;
  if (hud.busy) player.keys.clear();
  player.update(dt);
  const now = Date.now() + clockSkew;
  for (const c of characters.values()) c.speaking = mouth.now?.id === c.id;
  for (const c of characters.values()) c.animate(dt, ms / 1000, now, state?.boostMs ?? 1);
  effects.update(dt);
  things.update(dt);
  world.animate(dt, roomAt(player.position));
  if (machine) {
    machine.left -= dt;
    if (machine.steam && Math.random() < dt * 9) effects.steam(machine.steam.clone().add(new THREE.Vector3(Math.random() * 0.14 - 0.07, 0, 0)));
    if (machine.left <= 0) { const { done } = machine; machine = null; done(); }
  }
  world.scene.updateMatrixWorld();
  world.follow(player.position);
  target = lookingAt(TALK_RANGE);
  if (!target?.near || (!target.agentId && !target.free && !target.monitor)) target = fallenNearby() ?? target;
  const weapon = weapons.nearby(player.position, player.forward());
  if (weapon && !(target?.near && target.agentId)) target = { weapon, near: true };
  if (!target?.weapon) {
    const gap = things.gap(player.camera, player.position);
    const small = things.aimed(player.camera, player.position);
    const person = target?.near && target.agentId;
    if (gap && !person) target = { gap, near: true };
    else if (small && (!person || small.away < target.distance)) target = { ...small, near: true };
    else if (!person && !(target?.near && (target.free || target.monitor))) target = fixtureNearby() ?? (things.held?.full ? { drink: true, near: true } : target);
  }
  hud.prompt(describeTarget());
  hud.setRoom(roomAt(player.position));
  hearOffice(dt);
  world.draw(renderer, player.camera, dt, ms / 1000);
});

// For automated checks.
loading.remove();
window.agentOffice = { sound, things, effects, renderer, weapons, player, characters, world, hud, connection, mouth, get call() { return call; }, get state() { return state; }, get target() { return target; } };
