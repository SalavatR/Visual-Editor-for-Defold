import * as THREE from 'three';
import { FPS, MAX_SECONDS, PARTICLE_BYTES, ParticleChunk, ParticleInfo, readChunk } from '../core/particles';
import { framePixel, tileRect } from './quads';
import type { Look } from '../core/look';
import type { SpineImage } from './spine';

/** Frames asked for at once. */
const CHUNK = 30;
/** The simulation of one file. Every place that shows the file draws from the same one. */
export class ParticleStream {
  private chunks: ParticleChunk[] = [];
  private asked = false;
  private time = 0;
  /** Goes up with every jump: what was asked for before it is of no use. */
  private round = 0;
  private target = 0;
  /** A jump went behind the end of the effect. */
  private past = false;

  constructor(private path: string, private request: (path: string, start: number, frames: number) => Promise<Uint8Array>, private report: (e: Error | undefined) => void, private arrived: () => void, resume = 0) {
    this.time = this.target = Math.min(MAX_SECONDS * FPS, Math.floor(resume));
    this.ask(this.target);
  }
  /** In frames. */
  get position() {
    return this.time;
  }
  private ask(start: number) {
    if (this.asked) return;
    this.asked = true;
    const { round } = this;
    this.request(this.path, start, CHUNK).then(
      data => {
        this.asked = false;
        if (round !== this.round) return this.ask(this.target);
        const c = readChunk(data);
        this.report(undefined);
        // The engine starts over when the effect had already ended by then.
        if (!this.chunks.length && c.first !== start) this.past = true;
        else this.chunks.push(c);
        this.arrived();
      },
      // Stays asked: the same question would get the same answer.
      e => this.report(e as Error),
    );
  }
  /** Goes to a frame. The picture follows when it has been simulated. */
  seek(frame: number) {
    const [first] = this.chunks;
    this.time = frame;
    this.past = false;
    const at = first && frame >= first.first ? this.chunks.findIndex(c => frame < c.first + c.frames.length) : -1;
    if (at >= 0) return void this.chunks.splice(0, at);
    this.round++;
    this.chunks = [];
    this.target = Math.floor(frame);
    this.ask(this.target);
  }
  advance(seconds: number) {
    if (this.past) this.seek(0);
    const [first] = this.chunks;
    if (!first) return;
    this.time += seconds * FPS;
    const stop = first.first + first.frames.length;
    if (this.time >= stop) {
      if (this.chunks.length > 1) {
        this.chunks.shift();
        // Another round starts from zero.
        if (first.over) this.time = Math.max(0, this.time - stop);
      } else this.time = Math.max(first.first, stop - 0.001); // Waits for the rest to arrive.
    }
    const last = this.chunks[this.chunks.length - 1];
    if (this.chunks.length < 3) this.ask(last.over ? 0 : last.first + last.frames.length);
  }
  /** What to draw now. */
  now(): { chunk: ParticleChunk; frame: number } | undefined {
    const [chunk] = this.chunks;
    if (!chunk?.frames.length) return undefined;
    return { chunk, frame: Math.max(0, Math.min(chunk.frames.length - 1, Math.floor(this.time) - chunk.first)) };
  }
}

interface Options {
  tint: number[];
  /** Undefined while its shaders are on their way. */
  material(map: THREE.Texture | null, blend: string, look?: Look): THREE.Material | undefined;
  image(path: string, look?: Look): SpineImage | undefined;
  /** Emitters that the user has hidden. */
  hidden(key: string): boolean;
}

/** Particles on screen: a single mesh, filled again for every frame. */
export class ParticleView {
  readonly mesh = new THREE.Mesh(new THREE.BufferGeometry(), [] as THREE.Material[]);
  private materials = new Map<string, THREE.Material>();
  private capacity = 0;

  constructor(readonly info: ParticleInfo, private o: Options) {
    this.mesh.frustumCulled = false;
    // Moving and see-through: clicks belong to what lies behind.
    this.mesh.raycast = () => {};
    this.mesh.userData.dispose = () => this.materials.forEach(m => m.userData.path || m.dispose());
    this.update(undefined);
  }
  /** Makes room for this many particles. Never shrinks, so that playing does not flood the GPU with buffers. */
  private reserve(count: number) {
    if (count <= this.capacity) return;
    this.capacity = Math.max(64, count, this.capacity * 2);
    const g = new THREE.BufferGeometry();
    const attribute = (size: number) => new THREE.BufferAttribute(new Float32Array(this.capacity * 4 * size), size).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', attribute(3));
    g.setAttribute('uv', attribute(2));
    // For the shaders of the project, where images start at the bottom.
    g.setAttribute('texcoord0', attribute(2));
    g.setAttribute('texcoord', g.getAttribute('texcoord0'));
    g.setAttribute('color', attribute(4));
    const index = new Uint32Array(this.capacity * 6);
    for (let i = 0; i < this.capacity; i++) index.set([0, 1, 2, 2, 3, 0].map(n => n + i * 4), i * 6);
    g.setIndex(new THREE.BufferAttribute(index, 1));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }
  update(now: { chunk: ParticleChunk; frame: number } | undefined) {
    const emitters = now?.chunk.frames[now.frame] ?? [];
    this.reserve(emitters.reduce((n, e) => n + e.count, 1));
    const g = this.mesh.geometry;
    const [position, uv, texcoord, color] = ['position', 'uv', 'texcoord0', 'color'].map(n => g.getAttribute(n).array as Float32Array);
    const materials: THREE.Material[] = [];
    g.clearGroups();
    let n = 0;
    emitters.forEach((e, i) => {
      const emitter = this.info.emitters[i];
      if (!emitter || !e.count || this.o.hidden(emitter.key)) return;
      const { data } = now!.chunk;
      for (let p = 0; p < e.count; p++) {
        const o = e.offset + p * PARTICLE_BYTES;
        const f = (corner: number, value: number) => data.getFloat32(o + corner * 20 + value * 4, true);
        const index = Math.max(0, Math.floor(f(0, 3) / 2));
        const frame = emitter.frames[index];
        const image = frame && this.o.image(frame.image, emitter.look);
        if (!image) continue;
        const key = `${frame.image} ${emitter.blend} ${emitter.look?.material ?? ''} ${JSON.stringify(emitter.look?.values ?? '')}`;
        let material = this.materials.get(key);
        if (!material) {
          material = this.o.material(image.texture, emitter.blend, emitter.look);
          if (!material) break;
          this.materials.set(key, material);
        }
        if (materials[materials.length - 1] === material) g.groups[g.groups.length - 1].count += 6;
        else {
          g.addGroup(n * 6, 6, materials.length);
          materials.push(material);
        }
        const whole = frame.tile ? { ...frame, rect: { ...tileRect(frame.tile, frame.tile.index, image.w), rotated: false } } : frame;
        // Corners: bottom left, bottom right, top right, top left.
        for (let c = 0; c < 4; c++) {
          const [u, v] = [f(c, 3) - 2 * index, f(c, 4)];
          const pixel = framePixel(whole, image.w, image.h, u, v);
          const at = n * 4 + c;
          // Where the atlas has cut off an empty border, the quad is smaller than the image.
          const [across, up] = [c ^ 1, 3 - c];
          const [du, dv] = [f(across, 3) - f(c, 3), f(up, 4) - f(c, 4)];
          const [dx, dy] = [du ? (pixel.u - u) / du : 0, dv ? (pixel.v - v) / dv : 0];
          for (let a = 0; a < 3; a++) position[at * 3 + a] = f(c, a) + (f(across, a) - f(c, a)) * dx + (f(up, a) - f(c, a)) * dy;
          uv[at * 2] = pixel.x / image.w;
          uv[at * 2 + 1] = pixel.y / image.h;
          texcoord[at * 2] = uv[at * 2];
          texcoord[at * 2 + 1] = 1 - uv[at * 2 + 1];
          for (let a = 0; a < 3; a++) color[at * 4 + a] = (data.getUint8(o + 80 + a) / 255) * this.o.tint[a];
          color[at * 4 + 3] = (data.getUint8(o + 83) / 255) * this.o.tint[3];
        }
        n++;
      }
    });
    for (const name of ['position', 'uv', 'texcoord0', 'color']) {
      const a = g.getAttribute(name) as THREE.BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * 4 * a.itemSize);
      a.needsUpdate = true;
    }
    this.mesh.material = materials;
    this.mesh.visible = n > 0;
  }
}
