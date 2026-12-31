import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const base = new URL('./models/', document.baseURI);
const models = new Map();
const loader = new GLTFLoader();
// Plain <img> decoding works everywhere, including pages that may not fetch blob: addresses.
loader.register((parser) => { parser.textureLoader = new THREE.TextureLoader(parser.options.manager); return { name: 'plain-images' }; });

/** Loads every file, reporting progress from 0 to 1. */
export async function loadAll(files, onProgress = () => {}) {
  let done = 0;
  await Promise.all(files.map(async (file) => {
    const url = new URL(file, base).href;
    if (/\.glb$/.test(file)) models.set(file, await loader.loadAsync(url));
    else {
      const texture = await new THREE.TextureLoader().loadAsync(url);
      models.set(file, texture);
    }
    onProgress(++done / files.length);
  }));
}

export function loadModel(file) {
  const model = models.get(file);
  if (!model) throw new Error(`${file} is not loaded`);
  return model;
}
