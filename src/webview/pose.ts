import * as THREE from 'three';

/** Moves the vertices of a mesh with its bones, for shaders that know nothing about them. */
export class Skinner {
  readonly geometry = new THREE.BufferGeometry();
  private rest: { from: Float32Array; to: THREE.BufferAttribute; place: boolean }[] = [];
  private index: Uint16Array;
  private weight: Float32Array;
  private inverse = new THREE.Matrix4();
  private one = new THREE.Matrix4();

  /** `plain` has the attributes of the mesh as they are in the file, before any bone moved them. */
  constructor(private mesh: THREE.SkinnedMesh, plain: THREE.BufferGeometry) {
    for (const [name, a] of Object.entries(plain.attributes) as [string, THREE.BufferAttribute][]) {
      if (!/^(position|normal|tangent)$/.test(name)) {
        this.geometry.setAttribute(name, a);
        continue;
      }
      const to = new THREE.BufferAttribute(new Float32Array(a.array), a.itemSize).setUsage(THREE.DynamicDrawUsage);
      this.geometry.setAttribute(name, to);
      this.rest.push({ from: a.array as Float32Array, to, place: name === 'position' });
    }
    this.geometry.setIndex(plain.index);
    const [i, w] = [mesh.geometry.getAttribute('skinIndex'), mesh.geometry.getAttribute('skinWeight')];
    this.index = new Uint16Array(i.count * 4);
    this.weight = new Float32Array(i.count * 4);
    for (let v = 0; v < i.count; v++) for (let k = 0; k < 4; k++) {
      this.index[v * 4 + k] = i.getComponent(v, k) * 16;
      this.weight[v * 4 + k] = w.getComponent(v, k);
    }
  }

  /** `world` is where the mesh stands; the matrices of the bones must be up to date. */
  update(world: THREE.Matrix4) {
    const { skeleton, bindMatrix } = this.mesh;
    this.inverse.copy(world).invert();
    // One matrix for every bone, from the vertex in the file to the space of the mesh.
    const bones = new Float32Array(skeleton.bones.length * 16);
    skeleton.bones.forEach((b, i) => this.one.multiplyMatrices(this.inverse, b.matrixWorld).multiply(skeleton.boneInverses[i]).multiply(bindMatrix).toArray(bones, i * 16));
    const { index, weight } = this;
    const m = new Float32Array(12);
    for (let v = 0; v < index.length / 4; v++) {
      m.fill(0);
      for (let k = v * 4; k < v * 4 + 4; k++) {
        const w = weight[k];
        if (!w) continue;
        const b = index[k];
        for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) m[c * 3 + r] += bones[b + c * 4 + r] * w;
      }
      for (const { from, to, place } of this.rest) {
        const at = v * to.itemSize;
        const [x, y, z] = [from[at], from[at + 1], from[at + 2]];
        let a = m[0] * x + m[3] * y + m[6] * z;
        let b = m[1] * x + m[4] * y + m[7] * z;
        let c = m[2] * x + m[5] * y + m[8] * z;
        if (place) (a += m[9]), (b += m[10]), (c += m[11]);
        else {
          const l = Math.hypot(a, b, c) || 1;
          (a /= l), (b /= l), (c /= l);
        }
        const out = to.array;
        (out[at] = a), (out[at + 1] = b), (out[at + 2] = c);
      }
    }
    for (const { to } of this.rest) to.needsUpdate = true;
    this.geometry.boundingSphere = this.geometry.boundingBox = null;
  }
}

/** One model playing one animation. */
export class Pose {
  readonly duration: number;
  private start: number;
  private mixer: THREE.AnimationMixer;
  private action: THREE.AnimationAction;

  constructor(private model: THREE.Object3D, { clip, start, duration }: { clip: THREE.AnimationClip; start: number; duration: number }, bones: Set<string>, private skins: { skinner: Skinner; drawn: THREE.Object3D }[]) {
    this.duration = duration;
    this.start = start;
    // Like in the game, only bones move.
    const own = new THREE.AnimationClip(clip.name, clip.duration, clip.tracks.filter(t => bones.has(t.name.slice(0, t.name.lastIndexOf('.')))));
    this.mixer = new THREE.AnimationMixer(model);
    this.action = this.mixer.clipAction(own).play();
  }
  /** Repeats the animation, but its very end can still be shown. */
  update(time: number) {
    this.action.time = this.start + (time > this.duration ? time % this.duration : time);
    this.mixer.update(0);
    this.model.updateWorldMatrix(true, true);
    for (const { skinner, drawn } of this.skins) skinner.update(drawn.matrixWorld);
  }
}
