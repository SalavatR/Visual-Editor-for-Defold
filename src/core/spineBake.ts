// Poses calculated by the project's own Spine plugin: how the request is put and the answer is read.
import type { SpinePart } from './spine';

const float = new DataView(new ArrayBuffer(4));

/**
 * A made-up compiled atlas in which every image has its own strip of texture space: image number
 * i covers u from i * 4 to i * 4 + 1. That way the vertices tell which image they show.
 */
export function stripAtlas(names: string[]): Uint8Array {
  const out: number[] = [];
  const varint = (n: number, to = out) => {
    for (; n > 127; n = Math.floor(n / 128)) to.push((n % 128) | 128);
    to.push(n);
  };
  const number = (field: number, n: number, to = out) => (varint(field * 8, to), varint(n, to));
  const bytes = (field: number, data: ArrayLike<number>) => {
    varint(field * 8 + 2);
    varint(data.length);
    for (let i = 0; i < data.length; i++) out.push(data[i]);
  };
  const utf8 = new TextEncoder();
  bytes(1, utf8.encode('strip'));
  number(2, 1);
  number(3, 1);
  names.forEach((name, i) => {
    const id = utf8.encode(name);
    const animation: number[] = [1 * 8 + 2];
    varint(id.length, animation);
    animation.push(...id);
    number(2, 1, animation);
    number(3, 1, animation);
    number(4, i, animation);
    number(5, i + 1, animation);
    bytes(5, animation);
  });
  const coords: number[] = [];
  names.forEach((_, i) => {
    for (const v of [i * 4, 1, i * 4, 0, i * 4 + 1, 0, i * 4 + 1, 1]) {
      float.setFloat32(0, v, true);
      for (let k = 0; k < 4; k++) coords.push(float.getUint8(k));
    }
  });
  bytes(14, coords);
  return Uint8Array.from(out);
}

/** x, y, u, v, r, g, b, a and the dark color. */
const VERTEX = 44;
const BLENDS = ['normal', 'additive', 'multiply', 'screen'];

export interface Bake {
  frames: number;
  fps: number;
  /** Parts at a frame, back to front, like `pose` returns them. */
  parts(frame: number): SpinePart[];
}

export function readBake(data: Uint8Array, names: string[]): Bake {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const frames = view.getInt32(0, true);
  const offsets: number[] = [];
  for (let f = 0, at = 8; f < frames; f++) {
    offsets.push(at);
    at += 12 + view.getInt32(at, true) * VERTEX + view.getInt32(at + 4, true) * 4 + view.getInt32(at + 8, true) * 12;
  }
  return {
    frames, fps: view.getFloat32(4, true),
    parts(frame) {
      const at = offsets[frame];
      const [nv, ni, nd] = [0, 4, 8].map(k => view.getInt32(at + k, true));
      const vertex = (i: number, field: number) => view.getFloat32(at + 12 + i * VERTEX + field * 4, true);
      const indexAt = at + 12 + nv * VERTEX;
      const out: SpinePart[] = [];
      for (let d = 0; d < nd; d++) {
        const [start, count, blend] = [0, 4, 8].map(k => view.getInt32(indexAt + ni * 4 + d * 12 + k, true));
        let part: SpinePart | undefined;
        let [base, end, image] = [0, 0, -1];
        for (let i = start; i < start + count; i += 3) {
          const t = [0, 1, 2].map(k => view.getInt32(indexAt + (i + k) * 4, true));
          const shown = Math.floor((vertex(t[0], 2) + vertex(t[1], 2) + vertex(t[2], 2)) / 12 + 0.25);
          if (!part || image !== shown || Math.min(...t) >= end || Math.min(...t) < base) {
            image = shown;
            base = end = Math.min(...t);
            const dark = [8, 9, 10].map(c => vertex(t[0], c));
            part = { region: names[image], positions: [], uvs: [], indices: [], color: [4, 5, 6, 7].map(c => vertex(t[0], c)), ...(dark.some(Boolean) && { dark }), blend: BLENDS[blend] ?? 'normal' };
            out.push(part);
          }
          for (const to = Math.max(...t) + 1; end < to; end++) {
            part.positions.push(vertex(end, 0), vertex(end, 1));
            part.uvs.push(vertex(end, 2) - image * 4, vertex(end, 3));
          }
          part.indices.push(...t.map(k => k - base));
        }
      }
      return out.filter(p => p.color[3] > 0);
    },
  };
}
