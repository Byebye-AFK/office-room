import * as THREE from 'three';
import { loadModel } from './assets.js';
import { SURFACES } from './layout.js';

const { materials, brightest } = SURFACES;
export const SURFACE_FILES = [...new Set(Object.values(materials).flatMap((m) => (m.map ? [`office/${m.map}.jpg`, ...(m.normal ? [`office/${m.map}_n.jpg`] : [])] : [])))];
export const LIGHT_FILES = ['boardroom', 'bullpen', 'armory'].map((room) => `office/light-${room}.webp`);

function picture(name, color) {
  const texture = loadModel(`office/${name}`);
  texture.flipY = false;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 8;
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const cache = new Map();

// Each room's lamps can be switched off. `level` colours everything the lamps light.
export const ROOM_LIGHT = Object.fromEntries(['boardroom', 'bullpen', 'armory'].map((room) => [room, { on: true, now: 1, dark: room === 'armory' ? 0.07 : 0.3, level: { value: new THREE.Color(1, 1, 1) }, lamps: [] }]));

export function switchLight(room, on = !ROOM_LIGHT[room].on) { ROOM_LIGHT[room].on = on; }

/** Fades lamps that were just switched. */
export function updateLight(dt) {
  for (const r of Object.values(ROOM_LIGHT)) {
    const goal = r.on ? 1 : 0;
    if (r.now === goal) continue;
    r.now = r.on ? Math.min(1, r.now + dt * 7) : Math.max(0, r.now - dt * 5);
    const k = r.dark + (1 - r.dark) * r.now;
    r.level.value.setRGB(k * (0.8 + 0.2 * r.now), k * (0.92 + 0.08 * r.now), k * (1.12 - 0.12 * r.now)); // what is left is daylight, which is bluer
    for (const { material, color } of r.lamps) material.color.copy(color).multiplyScalar(0.12 + 0.88 * r.now);
  }
}

/**
 * A material from the shared list. `light` says where its baked light comes
 * from: a room name (a light picture), 'points' (stored per point), or nothing
 * for things that move and are lit live. `room` is whose lamps they are.
 */
export function surface(name, light = '', room = '') {
  const key = `${name}|${light}|${room}`;
  if (!cache.has(key)) {
    const spec = materials[name];
    const material = make(spec, light, room);
    if (spec.light && room) ROOM_LIGHT[room].lamps.push({ material, color: material.color.clone() });
    cache.set(key, material);
  }
  return cache.get(key);
}

function make(spec, light, room) {
  const base = { color: spec.color ?? '#ffffff', map: spec.map ? picture(`${spec.map}.jpg`, true) : null, side: spec.sides === 2 ? THREE.DoubleSide : THREE.FrontSide };
  if (spec.light || (spec.glow && spec.map)) {
    const m = new THREE.MeshBasicMaterial(base);
    m.color.multiplyScalar(spec.glow);
    return m;
  }
  const m = new THREE.MeshStandardMaterial({ ...base, roughness: spec.rough ?? 0.8, metalness: spec.metal ?? 0 });
  if (spec.glass) { m.transparent = true; m.opacity = spec.glass; m.depthWrite = false; m.side = THREE.DoubleSide; }
  if (spec.normal) m.normalMap = picture(`${spec.map}_n.jpg`);
  if (spec.glow) { m.emissive.set(m.color); m.emissiveIntensity = spec.glow; }
  if (light) baked(m, light, room);
  return m;
}

// Fixed things take their light from the bake. The live lamp only darkens them
// where a person or a weapon throws a shadow, and reflections fade in dim corners.
function baked(m, light, name) {
  const { level } = ROOM_LIGHT[name];
  const room = light !== 'points' && loadModel(`office/light-${light}.webp`);
  if (room) { room.flipY = false; room.generateMipmaps = false; room.minFilter = THREE.LinearFilter; }
  m.customProgramCacheKey = () => (room ? 'baked-picture' : 'baked-points');
  m.onBeforeCompile = (shader) => {
    if (room) shader.uniforms.bakedMap = { value: room };
    shader.uniforms.lampLevel = level;
    const [into, out] = room ? ['attribute vec2 uv1; varying vec2 vBaked;', 'vBaked = uv1;'] : ['attribute vec4 _light; varying vec3 vBaked;', 'vBaked = _light.rgb;'];
    shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${into}`).replace('#include <begin_vertex>', `#include <begin_vertex>\n${out}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform vec3 lampLevel; ${room ? 'uniform sampler2D bakedMap; varying vec2 vBaked;' : 'varying vec3 vBaked;'}`)
      .replace('#include <shadowmap_pars_fragment>', '#include <shadowmap_pars_fragment>\n#include <shadowmask_pars_fragment>')
      .replace('#include <lights_fragment_begin>', '#undef RE_Direct\n#include <lights_fragment_begin>')
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
        vec3 baked = ${room ? 'texture2D( bakedMap, vBaked ).rgb' : 'vBaked'};
        baked *= baked * ${brightest.toFixed(2)} * lampLevel;
        irradiance = baked * PI * mix( 0.5, 1.0, getShadowMask() );
        radiance *= clamp( dot( baked, vec3( 0.45 ) ) + 0.15, 0.0, 1.0 );`);
  };
}
