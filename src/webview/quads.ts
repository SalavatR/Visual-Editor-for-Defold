import type { Frame, TileGridInfo } from '../core/resources';

/** Pixel rect of a tile. Defold applies the margin around every tile. */
export function tileRect(info: TileGridInfo, index: number, imageW: number) {
  const pitchX = info.spacing + info.margin * 2 + info.w;
  const pitchY = info.spacing + info.margin * 2 + info.h;
  const columns = Math.max(1, Math.floor((imageW + info.spacing) / pitchX));
  return { x: info.margin + (index % columns) * pitchX, y: info.margin + Math.floor(index / columns) * pitchY, w: info.w, h: info.h };
}

/** Copied around every tile, so that also a small picture of it has no colors of its neighbours. */
const EDGE = 4;

/**
 * Where tiles go in an image of their own, as Defold packs them with extruded borders.
 * Undefined when that image would be too large.
 */
export function spreadTiles(info: TileGridInfo, tiles: Iterable<number>) {
  const used = [...new Set(tiles)].sort((a, b) => a - b);
  const [w, h] = [info.w + EDGE * 2, info.h + EDGE * 2];
  if (!used.length || info.w < 1 || info.h < 1) return undefined;
  const columns = Math.max(1, Math.min(used.length, Math.ceil(Math.sqrt((used.length * h) / w))));
  const size = { w: columns * w, h: Math.ceil(used.length / columns) * h };
  if (Math.max(size.w, size.h) > 4096) return undefined;
  return { ...size, edge: EDGE, at: new Map(used.map((t, i) => [t, { x: (i % columns) * w + EDGE, y: Math.floor(i / columns) * h + EDGE, w: info.w, h: info.h }])) };
}
export type SpreadTiles = NonNullable<ReturnType<typeof spreadTiles>>;

/** UVs of one tile: top-left, top-right, bottom-right, bottom-left. Flags: 1 flip x, 2 flip y, 4 rotate 90 clockwise. */
export function tileUv(info: TileGridInfo, index: number, imageW: number, imageH: number, flags: number, r = tileRect(info, index, imageW)): number[] {
  let [l, t, rt, b] = [r.x / imageW, r.y / imageH, (r.x + r.w) / imageW, (r.y + r.h) / imageH];
  if (flags & 1) [l, rt] = [rt, l];
  if (flags & 2) [t, b] = [b, t];
  const corners = [[l, t], [rt, t], [rt, b], [l, b]];
  if (flags & 4) corners.unshift(corners.pop()!);
  return corners.flat();
}

/**
 * Where a point of the original image, 0..1 with v down, lies on the page. Points in borders
 * that the atlas cut off move to the nearest edge; `u` and `v` tell where they ended up.
 */
export function framePixel(frame: Frame, imageW: number, imageH: number, u: number, v: number): { x: number; y: number; u: number; v: number } {
  const rect = frame.tile ? { ...tileRect(frame.tile, frame.tile.index, imageW), rotated: false } : frame.rect ?? { x: 0, y: 0, w: imageW, h: imageH, rotated: false };
  const [w, h] = rect.rotated ? [rect.h, rect.w] : [rect.w, rect.h];
  const trim = frame.trim ?? { x: 0, y: 0, w, h };
  const a = Math.min(1, Math.max(0, (u * trim.w - trim.x) / w));
  const b = Math.min(1, Math.max(0, (v * trim.h - trim.y) / h));
  return {
    x: rect.rotated ? rect.x + (1 - b) * rect.w : rect.x + a * rect.w, y: rect.rotated ? rect.y + a * rect.h : rect.y + b * rect.h,
    u: (trim.x + a * w) / (trim.w || 1), v: (trim.y + b * h) / (trim.h || 1),
  };
}

/** Size a frame is shown at when nothing else is asked for. */
export function naturalSize(frame: Frame, imageW: number, imageH: number): [number, number] {
  if (frame.tile) return [frame.tile.w, frame.tile.h];
  return frame.trim ? [frame.trim.w, frame.trim.h] : frame.rect ? [frame.rect.w, frame.rect.h] : [imageW, imageH];
}

/**
 * Lays a frame out as a grid of quads around its pivot. V runs top-down, matching
 * textures uploaded without flipping.
 */
export function layoutFrame(frame: Frame, imageW: number, imageH: number, size?: [number, number], slice9?: number[]) {
  const rect = frame.tile ? { ...tileRect(frame.tile, frame.tile.index, imageW), rotated: false } : frame.rect ?? { x: 0, y: 0, w: imageW, h: imageH, rotated: false };
  const srcW = rect.rotated ? rect.h : rect.w;
  const srcH = rect.rotated ? rect.w : rect.h;
  const trim = frame.trim ?? { x: 0, y: 0, w: srcW, h: srcH };
  const [outW, outH] = size ?? [trim.w, trim.h];
  const [pivotX, pivotY] = frame.pivot ?? [0.5, 0.5];

  // Cuts in source pixels, and where they land in the displayed rect.
  let [sx, sy] = [[trim.x, trim.x + srcW], [trim.y, trim.y + srcH]];
  let [dx, dy] = [sx.map(v => (v / trim.w) * outW), sy.map(v => (v / trim.h) * outH)];
  if (size && slice9?.some(v => v > 0)) {
    const [left, top, right, bottom] = slice9;
    const clampX = (v: number) => Math.min(Math.max(v, trim.x), trim.x + srcW);
    const clampY = (v: number) => Math.min(Math.max(v, trim.y), trim.y + srcH);
    sx = [0, left, trim.w - right, trim.w].map(clampX);
    sy = [0, top, trim.h - bottom, trim.h].map(clampY);
    dx = [0, left, outW - right, outW];
    dy = [0, top, outH - bottom, outH];
  }
  const positions: number[] = [];
  const uvs: number[] = [];
  const units: number[] = [];
  const index: number[] = [];
  /** Source pixel, and the place it goes to in the displayed rect (y down). */
  const vertex = (srcX: number, srcY: number, dstX: number, dstY: number) => {
    let x = dstX / (outW || 1);
    let y = 1 - dstY / (outH || 1);
    if (frame.flipX) x = 1 - x;
    if (frame.flipY) y = 1 - y;
    positions.push((x - pivotX) * outW, (y - pivotY) * outH, 0);
    const a = (srcX - trim.x) / srcW;
    const b = (srcY - trim.y) / srcH;
    const px = rect.rotated ? rect.x + (1 - b) * rect.w : rect.x + a * rect.w;
    const py = rect.rotated ? rect.y + a * rect.h : rect.y + b * rect.h;
    uvs.push(px / imageW, py / imageH);
    units.push(srcX / trim.w, srcY / trim.h);
  };
  if (frame.polygon && sx.length === 2) {
    const { points, indices } = frame.polygon;
    for (let i = 0; i < points.length; i += 2) vertex(points[i], points[i + 1], (points[i] / trim.w) * outW, (points[i + 1] / trim.h) * outH);
    return { positions, uvs, units, index: indices };
  }
  for (let j = 0; j < sy.length; j++) for (let i = 0; i < sx.length; i++) vertex(sx[i], sy[j], dx[i], dy[j]);
  const n = sx.length;
  for (let j = 0; j + 1 < sy.length; j++)
    for (let i = 0; i + 1 < n; i++) {
      const k = j * n + i;
      index.push(k, k + n, k + n + 1, k, k + n + 1, k + 1);
    }
  return { positions, uvs, units, index };
}

/**
 * A ring sector as Defold's pie nodes draw it: counterclockwise from the right, in a
 * rect of the given size. UVs are 0..1 with v up; `uv` maps them into the texture.
 */
export function layoutPie(size: [number, number], pivot: [number, number], pie: { inner: number; vertices: number; angle: number; rectangle: boolean }, uv: (u: number, v: number) => [number, number]) {
  const [w, h] = size;
  const total = (Math.max(-360, Math.min(360, pie.angle)) * Math.PI) / 180;
  const count = Math.max(4, Math.min(1000, Math.round(pie.vertices)));
  const angles = Array.from({ length: count + 1 }, (_, i) => (total * i) / count);
  if (pie.rectangle)
    for (const corner of [1, 3, 5, 7].map(k => (Math.sign(total) * k * Math.PI) / 4)) if (Math.abs(corner) < Math.abs(total)) angles.push(corner);
  angles.sort((a, b) => Math.abs(a) - Math.abs(b));
  const inner = w ? Math.min(1, Math.max(0, (pie.inner * 2) / w)) : 0;
  const positions: number[] = [];
  const uvs: number[] = [];
  const index: number[] = [];
  const point = (c: number, s: number, r: number) => {
    const [u, v] = [0.5 + (c * r) / 2, 0.5 + (s * r) / 2];
    positions.push((u - pivot[0]) * w, (v - pivot[1]) * h, 0);
    uvs.push(...uv(u, v));
  };
  angles.forEach((a, i) => {
    const [c, s] = [Math.cos(a), Math.sin(a)];
    point(c, s, inner);
    point(c, s, pie.rectangle ? 1 / Math.max(Math.abs(c), Math.abs(s)) : 1);
    const k = i * 2;
    if (i) index.push(k - 2, k - 1, k + 1, k - 2, k + 1, k);
  });
  return { positions, uvs, index };
}
