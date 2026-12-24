import * as THREE from 'three';
import type { SpineInfo } from '../core/resources';
import { duration, pose, Skeleton, SpinePart } from '../core/spine';
import type { Bake } from '../core/spineBake';
import { markedBone } from '../core/spineMix';
import { framePixel } from './quads';

export interface SpineImage {
  texture: THREE.Texture;
  w: number;
  h: number;
}
interface Options {
  tint: number[];
  /** Blending of the whole component; a slot's own mode is used when this is plain. */
  blend: string;
  /** `dark` is for parts with a second color. */
  material(map: THREE.Texture | null, blend: string, dark: boolean): THREE.Material;
  /** Whether second colors are used: a GUI does not. */
  dark: boolean;
  /** For shaders of the project: colors as they are in the skeleton, and pictures upside down. */
  raw?: boolean;
  /** Returns the image if it is loaded, otherwise starts loading and calls `update` again later. */
  image(path: string): SpineImage | undefined;
}
const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** Parts between two frames; a part that only one of them has stays as in the first. */
function between(a: SpinePart[], b: SpinePart[], t: number): SpinePart[] {
  if (a.length !== b.length) return a;
  const mix = (x: number[], y: number[]) => x.map((v, i) => v + (y[i] - v) * t);
  return a.map((p, i) => (p.region === b[i].region && p.positions.length === b[i].positions.length ? { ...p, positions: mix(p.positions, b[i].positions), color: mix(p.color, b[i].color), ...(p.dark && b[i].dark && { dark: mix(p.dark, b[i].dark) }) } : p));
}

/** One skeleton on screen: a single mesh, rebuilt for every moment that is shown. */
export class SpineView {
  readonly mesh: THREE.Mesh;
  readonly duration: number;
  /** Where every bone is: origin, the end of its x axis and of its y axis. */
  bones = new Map<number, number[]>();
  /** Called when they moved. */
  onBones?: () => void;
  /** Left, bottom, right, top of what was drawn last. */
  bounds: [number, number, number, number] = [0, 0, 0, 0];
  private materials = new Map<string, THREE.Material>();
  private time = 0;
  /** From the project's Spine plugin; until it arrives, or without one, our own calculation is shown. */
  private bake?: Bake;

  constructor(private skeleton: Skeleton, private info: SpineInfo, private o: Options) {
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), []);
    this.mesh.frustumCulled = false;
    this.mesh.userData.dispose = () => this.materials.forEach(m => m.dispose());
    this.duration = duration(skeleton.animations.get(info.animation));
  }

  use(bake: Bake) {
    if (!this.bake || bake.frames > this.bake.frames) this.bake = bake;
    this.refresh();
  }
  parts(time: number): SpinePart[] {
    const { bake } = this;
    if (bake && (bake.frames > 1 || !time)) {
      const at = Math.min(bake.frames - 1, time * bake.fps);
      const [a, b] = [bake.parts(Math.floor(at)), at % 1 ? bake.parts(Math.ceil(at)) : undefined];
      return b ? between(a, b, at % 1) : a;
    }
    return pose(this.skeleton, this.info.skin, this.info.animation, time);
  }
  refresh() {
    this.update(this.time);
  }
  update(time: number) {
    this.time = time;
    const positions: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const darks: number[] = [];
    this.bones.clear();
    const index: number[] = [];
    const groups: { key: string; material: THREE.Material; start: number; count: number }[] = [];
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const part of this.parts(time > this.duration ? time % (this.duration || 1) : time)) {
      const bone = markedBone(part.region);
      if (bone !== undefined) {
        const at = (u: number, v: number) => [0, 2, 4, 6].find(i => Math.abs(part.uvs[i] - u) < 1e-3 && Math.abs(part.uvs[i + 1] - v) < 1e-3) ?? 0;
        const [tl, tr, bl] = [at(0, 0), at(1, 0), at(0, 1)];
        const p = part.positions;
        const [x, y] = [0, 1].map(k => (p[tr + k] + p[bl + k]) / 2);
        this.bones.set(bone, [x, y, x + p[tr] - p[tl], y + p[tr + 1] - p[tl + 1], x + p[tl] - p[bl], y + p[tl + 1] - p[bl + 1]]);
        continue;
      }
      const frame = this.info.frames[part.region];
      const image = frame && this.o.image(frame.image);
      if (!image) continue;
      const blend = this.o.blend !== 'ALPHA' ? this.o.blend : { additive: 'ADD', multiply: 'MULT', screen: 'SCREEN' }[part.blend] ?? 'ALPHA';
      const second = this.o.dark && !!part.dark;
      const key = `${frame.image} ${blend}${second ? ' dark' : ''}`;
      let material = this.materials.get(key);
      if (!material) this.materials.set(key, (material = this.o.material(image.texture, blend, second)));
      const base = positions.length / 3;
      const color = part.color.map((v, i) => (i < 3 && !this.o.raw ? linear(v * this.o.tint[i]) : v * this.o.tint[3]));
      const p = part.positions;
      // A plain image: where its top left, top right and bottom left corners are.
      const corners = p.length === 8 && part.indices.length === 6 ? [[0, 0], [1, 0], [0, 1]].map(([u, v]) => [0, 2, 4, 6].find(i => Math.abs(part.uvs[i] - u) < 1e-4 && Math.abs(part.uvs[i + 1] - v) < 1e-4)) : [];
      const [o, right, down] = corners;
      for (let i = 0; i < p.length; i += 2) {
        const pixel = framePixel(frame, image.w, image.h, part.uvs[i], part.uvs[i + 1]);
        let [x, y] = [p[i], p[i + 1]];
        if (o !== undefined && right !== undefined && down !== undefined) {
          // The atlas may have cut empty borders off: shrink the quad accordingly.
          const [u, v] = [pixel.u, pixel.v];
          x = p[o] + (p[right] - p[o]) * u + (p[down] - p[o]) * v;
          y = p[o + 1] + (p[right + 1] - p[o + 1]) * u + (p[down + 1] - p[o + 1]) * v;
        }
        positions.push(x, y, 0);
        uvs.push(pixel.x / image.w, pixel.y / image.h);
        colors.push(...color);
        darks.push(...(second ? part.dark!.map((v, k) => v * this.o.tint[k]) : [0, 0, 0]));
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
      const last = groups[groups.length - 1];
      if (last?.key === key) last.count += part.indices.length;
      else groups.push({ key, material, start: index.length, count: part.indices.length });
      for (const i of part.indices) index.push(base + i);
    }
    if (box[0] <= box[2]) this.bounds = box;
    this.fill('position', positions, 3);
    this.fill('uv', uvs, 2);
    this.fill('color', colors, 4);
    if (this.o.raw) {
      const up = uvs.map((v, i) => (i % 2 ? 1 - v : v));
      for (const name of ['texcoord0', 'texcoord']) this.fill(name, up, 2);
      this.fill('darkcolor', darks, 3);
    } else if (this.o.dark && (this.mesh.geometry.getAttribute('dark') || darks.some(Boolean))) this.fill('dark', darks, 3);
    const { geometry } = this.mesh;
    if (geometry.index && geometry.index.count >= index.length) {
      (geometry.index.array as Uint32Array).set(index);
      geometry.index.needsUpdate = true;
    } else geometry.setIndex(new THREE.Uint32BufferAttribute(index, 1));
    geometry.clearGroups();
    groups.forEach((g, i) => geometry.addGroup(g.start, g.count, i));
    this.mesh.material = groups.map(g => g.material);
    geometry.boundingSphere = null;
    geometry.boundingBox = null;
    this.onBones?.();
  }
  /** Reuses the buffer while it is large enough, so that playing does not flood the GPU with new ones. */
  private fill(name: string, data: number[], size: number) {
    const { geometry } = this.mesh;
    const old = geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
    if (old && old.array.length >= data.length) {
      (old.array as Float32Array).set(data);
      // Leftovers must not count for bounds and picking.
      for (let i = data.length; i < old.array.length; i++) old.array[i] = data[i % size] ?? 0;
      old.needsUpdate = true;
    } else {
      // three keeps the vertex count of a geometry it has already drawn, so start a new one.
      const next = new THREE.BufferGeometry();
      for (const [k, v] of Object.entries(geometry.attributes)) if (k !== name) next.setAttribute(k, v);
      if (geometry.index) next.setIndex(geometry.index);
      next.setAttribute(name, new THREE.Float32BufferAttribute(data, size));
      geometry.dispose();
      this.mesh.geometry = next;
    }
  }
}
