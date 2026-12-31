import * as THREE from 'three';

const shine = (color, emissive, emissiveIntensity) => new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity, roughness: 0.4 });

/** Short-lived sparks, dart trails and the hammer's shockwave. */
export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.live = [];
    this.starShape = new THREE.OctahedronGeometry(0.045);
    this.starColors = [shine('#fffaf0', '#ffb52e', 1.2), shine('#ffd23f', '#ffb52e', 1.2)];
    this.dartColor = shine('#ff8a1f', '#ff5a1f', 2);
    this.flashColor = new THREE.MeshBasicMaterial({ color: '#ffd9a0', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  }

  #add(mesh, life, step) {
    this.scene.add(mesh);
    this.live.push({ mesh, life, age: 0, step });
  }

  stars(at, count = 9) {
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(this.starShape, this.starColors[i % 2]);
      mesh.position.copy(at);
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 + 0.2, Math.random() - 0.5).multiplyScalar(4.4);
      this.#add(mesh, 0.65, (dt, p) => {
        v.y -= 9 * dt;
        mesh.position.addScaledVector(v, dt);
        mesh.rotation.x += dt * 9;
        mesh.scale.setScalar(1 - p);
      });
    }
  }

  /** Pieces of something that broke. They lie about for a moment, then go. */
  shards(at, materials, count, floor) {
    for (let i = 0; i < count; i++) {
      const size = 0.012 + Math.random() * 0.026;
      const mesh = new THREE.Mesh(new THREE.TetrahedronGeometry(size), materials[i % materials.length]);
      mesh.scale.set(1, 0.35, 1);
      mesh.castShadow = true;
      mesh.position.copy(at);
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8, Math.random() - 0.5).multiplyScalar(4.2);
      const life = 5 + Math.random() * 3;
      this.#add(mesh, life, (dt, p) => {
        if (v.lengthSq() > 0) {
          v.y -= 9.8 * dt;
          mesh.position.addScaledVector(v, dt);
          mesh.rotation.x += v.x * dt * 6;
          mesh.rotation.z += v.z * dt * 6;
          const ground = floor(mesh.position.x, mesh.position.z) + size * 0.3;
          if (mesh.position.y < ground) { mesh.position.y = ground; v.set(v.x * 0.4, -v.y * 0.25, v.z * 0.4); if (v.lengthSq() < 0.06) { v.set(0, 0, 0); mesh.rotation.x = mesh.rotation.z = 0; } }
        }
        if (p > 0.9) mesh.scale.setScalar((1 - p) * 10 * 0.7);
      });
    }
  }

  drops(at, color) {
    const material = new THREE.MeshStandardMaterial({ color, roughness: 0.1 });
    for (let i = 0; i < 18; i++) {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.006 + Math.random() * 0.01, 8, 6), material);
      mesh.position.copy(at);
      const v = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9, Math.random() - 0.5).multiplyScalar(4);
      this.#add(mesh, 0.7, (dt) => { v.y -= 9.8 * dt; mesh.position.addScaledVector(v, dt); });
    }
  }

  /** A few loose pages, for a book that hit something. */
  pages(at, count = 5) {
    const material = this.pageColor ??= new THREE.MeshStandardMaterial({ color: '#f4f0e6', side: THREE.DoubleSide, roughness: 0.95 });
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 0.16), material);
      mesh.position.copy(at);
      mesh.castShadow = true;
      const [turn, sway] = [Math.random() * 6, 0.5 + Math.random() * 0.8];
      const v = new THREE.Vector3((Math.random() - 0.5) * 2.4, 1.2 + Math.random(), (Math.random() - 0.5) * 2.4);
      this.#add(mesh, 2.4 + Math.random(), (dt, p) => {
        v.x *= Math.exp(-1.6 * dt); v.z *= Math.exp(-1.6 * dt);
        v.y = Math.max(-0.75, v.y - 5 * dt);
        if (mesh.position.y < 0.01) return;
        mesh.position.addScaledVector(v, dt);
        mesh.position.x += Math.sin(p * 9 + turn) * sway * dt;
        mesh.rotation.set(-Math.PI / 2 + Math.sin(p * 9 + turn) * 0.7, Math.cos(p * 7 + turn) * 0.5, turn + p * 2);
      });
    }
  }

  steam(at) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.16, depthWrite: false }));
    mesh.position.copy(at);
    this.#add(mesh, 1.1, (dt, p) => { mesh.position.y += 0.22 * dt; mesh.scale.setScalar(1 + p * 2.2); mesh.material.opacity = 0.16 * (1 - p); });
  }

  dart(from, to) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.018, 0.35), this.dartColor);
    mesh.lookAt(to.clone().sub(from));
    const life = Math.max(0.05, from.distanceTo(to) / 60);
    this.#add(mesh, life, (_, p) => mesh.position.lerpVectors(from, to, p));
  }

  flash(at) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 8), this.flashColor);
    mesh.position.copy(at);
    this.#add(mesh, 0.07, (_, p) => mesh.scale.setScalar(1 + p));
  }

  shockwave(at, radius) {
    const material = new THREE.MeshBasicMaterial({ color: '#fff1c9', transparent: true, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(new THREE.RingGeometry(0.86, 1, 48), material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(at.x, 0.05, at.z);
    this.#add(mesh, 0.4, (_, p) => { mesh.scale.setScalar(0.2 + radius * p); material.opacity = 1 - p; });
  }

  update(dt) {
    this.live = this.live.filter((e) => {
      e.age += dt;
      e.step(dt, Math.min(1, e.age / e.life));
      if (e.age < e.life) return true;
      e.mesh.removeFromParent();
      if (e.mesh.geometry !== this.starShape) e.mesh.geometry.dispose();
      return false;
    });
  }
}
