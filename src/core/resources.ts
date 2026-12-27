import { all, bool, Message, num, parse, scalarOf, str, sub } from './textproto';
import { Clip, clipsOf, readGltf } from './models';
import { plainPath } from './paths';
import { extOf } from './schema';
import { contents, matchRegions, regions } from './spine';
import { loadSkeleton } from './spineMix';

/** Reads project resources by path (`/main/hero.atlas`). Resolves to undefined when missing. */
export interface ResourceSource {
  readBytes(path: string): Promise<Uint8Array | undefined>;
  readText(path: string): Promise<string | undefined>;
  /** The first bytes of a file, or all of it when that is no more work. */
  readHead?(path: string, length: number): Promise<Uint8Array | undefined>;
  /** All files with one of these extensions. */
  list?(exts: string[]): Promise<string[]>;
}

/** A drawable piece of an image. */
export interface Frame {
  image: string;
  /** Pixel rect on the page; `rotated` means it was packed turned 90 degrees clockwise. */
  rect?: { x: number; y: number; w: number; h: number; rotated: boolean };
  /** Placement of the trimmed rect in the original image, y down. */
  trim?: { x: number; y: number; w: number; h: number };
  /** Outline of a tightly packed sprite in original image pixels, y down: x, y, x, y... */
  polygon?: { points: number[]; indices: number[] };
  /** Zero-based tile of a tile source image. */
  tile?: TileGridInfo & { index: number };
  /** Normalized, y up as in Defold. */
  pivot?: [number, number];
  flipX?: boolean;
  flipY?: boolean;
}
export interface TileGridInfo {
  w: number;
  h: number;
  margin: number;
  spacing: number;
}
export interface Animation {
  frames: Frame[];
  playback: string;
  fps: number;
  flipX: boolean;
  flipY: boolean;
}
export interface ScriptProperty {
  id: string;
  type: string;
  value: string;
  exts?: string[];
}

/** Everything the view needs to draw a Spine skeleton. */
export interface SpineInfo {
  json: string;
  /** By the name the skeleton uses. */
  frames: Record<string, Frame>;
  animation: string;
  /** One skin, or several put together: see `mixName`. */
  skin: string;
  /** Also show the bones. */
  marks?: boolean;
}

const baseName = (path: string) => path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');

/** Parses and caches resources for one project. */
export class Resources {
  private cache = new Map<string, Promise<unknown>>();
  /** Every path that was asked for, also in vain, and the folders above. */
  private asked = new Set<string>();
  readonly source: ResourceSource;
  constructor(source: ResourceSource) {
    this.source = {
      readBytes: path => (this.note(path), source.readBytes(path)),
      readText: path => (this.note(path), source.readText(path)),
      ...(source.readHead && { readHead: (path: string, length: number) => (this.note(path), source.readHead!(path, length)) }),
      ...(source.list && { list: (exts: string[]) => source.list!(exts) }),
    };
  }

  /** Remembers a file that is used without being read here, such as an image the page loads by itself. */
  note(path: string) {
    // With its folders: deleting one is reported without the files inside.
    for (let p = plainPath(path); p.length > 1 && !this.asked.has(p); p = p.slice(0, p.lastIndexOf('/'))) this.asked.add(p);
  }
  /** Whether anything shown so far can depend on this file, or on a file in this folder. */
  uses(path: string): boolean {
    return this.asked.has(plainPath(path));
  }

  /** Whether this is a folder with something that is used. */
  holds(path: string): boolean {
    const start = plainPath(path) + '/';
    for (const p of this.asked) if (p.startsWith(start)) return true;
    return false;
  }

  /** Gives back all memory, once nothing is shown any more. */
  release() {
    this.cache.clear();
    this.asked.clear();
  }
  invalidate(path?: string) {
    if (path === undefined) return this.cache.clear();
    // Derived entries (frames) depend on other files, so drop them all with the changed one. None is made from code.
    const derived = !/\.(script|gui_script|render_script|lua)$/.test(path);
    const same = plainPath(path);
    for (const k of [...this.cache.keys()]) {
      const of = plainPath(k.slice(k.indexOf(':') + 1));
      if (of === same || of.startsWith(same + '/') || (derived && k.startsWith('frames:'))) this.cache.delete(k);
    }
  }

  private memo<T>(key: string, make: () => Promise<T>): Promise<T> {
    let p = this.cache.get(key) as Promise<T> | undefined;
    if (!p) {
      p = make();
      p.catch(() => {});
      this.cache.set(key, p);
    }
    return p;
  }

  /** Rejects with a readable message when the file is missing or malformed. */
  message(path: string): Promise<Message> {
    return this.memo('msg:' + path, async () => {
      const text = await this.source.readText(path);
      if (text === undefined) throw new Error(`File not found: ${path}`);
      return parse(text.replace(/\r\n/g, '\n'));
    });
  }

  /** Something made from several files; forgotten when any file changes. */
  derived<T>(key: string, make: () => Promise<T>): Promise<T> {
    return this.memo('frames:' + key, make);
  }

  frames(path: string): Promise<Map<string, Frame>> {
    return this.memo('frames:' + path, async () => {
      const ext = extOf(path);
      if (/^(png|jpe?g|webp)$/.test(ext)) return new Map([[baseName(path), { image: path }]]);
      const msg = await this.message(path);
      if (ext === 'atlas') return atlasFrames(msg);
      if (ext === 'tilesource') return tileSourceFrames(msg);
      if (ext === 'tpatlas') return texturePackerFrames(msg, str(msg, 'file'), await this.message(str(msg, 'file')));
      return new Map();
    });
  }

  /** Every image and animation by name, with all of its frames. */
  animations(path: string): Promise<Map<string, Animation>> {
    return this.memo('frames:all:' + path, async () => {
      const frames = await this.frames(path);
      const out = new Map([...frames].map(([k, f]): [string, Animation] => [k, { frames: [{ ...f, flipX: false, flipY: false }], playback: 'PLAYBACK_NONE', fps: 30, flipX: false, flipY: false }]));
      if (!/^(atlas|tilesource|tpatlas)$/.test(extOf(path))) return out;
      const msg = await this.message(path);
      for (const { msg: m } of all(msg, 'animations')) {
        if (!m) continue;
        const id = str(m, 'id');
        const first = frames.get(id);
        const from = num(m, 'start_tile', 1) - 1;
        const list = first?.tile
          ? Array.from({ length: Math.max(1, Math.min(4096, num(m, 'end_tile', 1) - from)) }, (_, i): Frame => ({ image: first.image, tile: { ...first.tile!, index: from + i } }))
          : all(m, 'images').flatMap(f => {
              const image = f.msg ? str(f.msg, 'image') : scalarOf(m, f);
              const frame = extOf(path) === 'atlas' ? { image } : frames.get(image) ?? frames.get(baseName(image));
              return frame ? [frame] : [];
            });
        if (list.length) out.set(id, { frames: list, playback: str(m, 'playback', 'PLAYBACK_ONCE_FORWARD'), fps: num(m, 'fps', 30), flipX: num(m, 'flip_horizontal') > 0, flipY: num(m, 'flip_vertical') > 0 });
      }
      return out;
    });
  }

  /** Where the pictures of an animation are held, one by one. Only atlases say so for each of them. */
  async pivots(path: string, id: string): Promise<Frame['pivot'][]> {
    if (extOf(path) !== 'atlas') return [];
    const found = all(await this.message(path), 'animations').filter(a => str(a.msg, 'id') === id).pop();
    return all(found?.msg, 'images').map(f => pivotIn(f.msg));
  }

  skeleton(json: string) {
    return this.memo('spine:' + json, async () => {
      const data = await this.source.readBytes(json);
      if (!data) throw new Error(`File not found: ${json}`);
      const s = loadSkeleton(json, data);
      const { animations: list, ...rest } = contents(s);
      return { ...rest, list, regions: regions(s), animations: list.map(a => a.name) };
    });
  }
  /** Skeleton, images and names behind a `.spinescene`. */
  spine(path: string): Promise<{ json: string; frames: Record<string, Frame>; missing: string[]; animations: string[]; skins: string[] }> {
    return this.memo('frames:' + path, async () => {
      const scene = await this.message(path);
      const json = str(scene, 'spine_json');
      const { animations, skins, regions } = await this.skeleton(json);
      return { json, animations, skins, ...matchRegions(regions, await this.frames(str(scene, 'atlas'))) };
    });
  }
  /** What a `.glb` or `.gltf` contains, without its vertices. */
  modelFile(path: string): Promise<{ clips: Clip[]; bones: number }> {
    return this.memo('model:' + path, async () => {
      if (!/\.gl(b|tf)$/i.test(path)) throw new Error(`Cannot show ${path}`);
      const { readHead } = this.source;
      const start = path.toLowerCase().endsWith('.glb') && readHead ? await readHead.call(this.source, path, 20) : undefined;
      const data = start && start.length >= 20 ? await readHead!.call(this.source, path, 20 + new DataView(start.buffer, start.byteOffset).getUint32(12, true)) : await this.source.readBytes(path);
      if (!data) throw new Error(`File not found: ${path}`);
      const gltf = readGltf(data);
      return { clips: clipsOf(gltf, path), bones: new Set(gltf.skins?.flatMap(s => s.joints)).size };
    });
  }
  /** The animations of a model. An `.animationset` takes the longest one of every file and names it after the file. */
  async clips(path: string, prefix = '', seen: string[] = []): Promise<Clip[]> {
    if (extOf(path) !== 'animationset') return (await this.modelFile(path)).clips;
    if (seen.includes(path)) throw new Error(`${path} contains itself`);
    const files = all(await this.message(path), 'animations').map(a => str(a.msg, 'animation')).filter(Boolean);
    const lists = await Promise.all(files.map(async f => {
      const base = f.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
      if (extOf(f) === 'animationset') return this.clips(f, base + '/', [...seen, path]);
      const { clips } = await this.modelFile(f);
      return clips.length ? [{ ...clips.reduce((a, b) => (b.duration > a.duration ? b : a)), name: prefix + base }] : [];
    }));
    return lists.flat();
  }
  async spineInfo(path: string, animation: string, skin: string): Promise<SpineInfo> {
    if (!path) throw new Error('No Spine scene is set');
    const s = await this.spine(path);
    if (animation && !s.animations.includes(animation)) throw new Error(`No animation "${animation}" in ${path}`);
    if (skin && !s.skins.includes(skin)) throw new Error(`No skin "${skin}" in ${path}`);
    return { json: s.json, frames: s.frames, animation, skin: skin || 'default' };
  }

  /** Width and height; null when there is no such file, undefined when its format is unknown. */
  imageSize(path: string): Promise<[number, number] | null | undefined> {
    return this.memo('size:' + path, async () => {
      if (!path) return null;
      const png = /\.png$/i.test(path);
      const data = png && this.source.readHead ? await this.source.readHead(path, 24) : await this.source.readBytes(path);
      return data ? sizeOf(data) : null;
    });
  }

  scriptProperties(path: string): Promise<ScriptProperty[]> {
    return this.memo('script:' + path, async () => parseScriptProperties((await this.source.readText(path)) ?? ''));
  }
}

/** A value of game.project. */
export async function projectValue(res: Resources, category: string, key: string): Promise<string | undefined> {
  const project = await res.derived('project', async () => (await res.source.readText('/game.project')) ?? '');
  const part = new RegExp(`^\\[${category}\\]([^[]*)`, 'm').exec(project)?.[1] ?? '';
  return new RegExp(`^${key}\\s*=\\s*(.*)$`, 'm').exec(part)?.[1].trim();
}

/** Width and height of the window that a project asks for. */
export async function displaySize(res: Resources): Promise<[number, number]> {
  const [w, h] = await Promise.all((['width', 'height'] as const).map(async k => Number(await projectValue(res, 'display', k))));
  return [w > 0 ? w : 960, h > 0 ? h : 640];
}

function sizeOf(data: Uint8Array): [number, number] | undefined {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= 24 && v.getUint32(0) === 0x89504e47) return [v.getUint32(16), v.getUint32(20)];
  if (data.length > 4 && v.getUint16(0) === 0xffd8)
    // JPEG: walk the segments up to the one that starts the picture.
    for (let at = 2; at + 9 < data.length; at += 2 + v.getUint16(at + 2)) {
      const kind = data[at + 1];
      if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return [v.getUint16(at + 7), v.getUint16(at + 5)];
    }
  return undefined;
}

export function renamer(patterns: string): (name: string) => string {
  const pairs = patterns.split(',').map(p => p.split('=')).filter(p => p[0]);
  return name => pairs.reduce((n, [from, to = '']) => n.split(from.trim()).join(to.trim()), name);
}

/** Atlases measure the pivot from the top left corner, frames from the bottom left. */
const pivotIn = (m: Message | undefined): [number, number] => [num(m, 'pivot_x', 0.5), 1 - num(m, 'pivot_y', 0.5)];

function atlasFrames(msg: Message): Map<string, Frame> {
  const out = new Map<string, Frame>();
  const rename = renamer(str(msg, 'rename_patterns'));
  const frame = (m: Message): Frame => ({ image: str(m, 'image'), pivot: pivotIn(m) });
  for (const f of all(msg, 'images')) if (f.msg) out.set(rename(baseName(str(f.msg, 'image'))), frame(f.msg));
  for (const f of all(msg, 'animations')) {
    const first = all(f.msg, 'images')[0]?.msg;
    if (first) out.set(str(f.msg, 'id'), { ...frame(first), flipX: num(f.msg, 'flip_horizontal') > 0, flipY: num(f.msg, 'flip_vertical') > 0 });
  }
  return out;
}

export function tileInfo(msg: Message): TileGridInfo {
  return { w: num(msg, 'tile_width'), h: num(msg, 'tile_height'), margin: num(msg, 'tile_margin'), spacing: num(msg, 'tile_spacing') };
}

function tileSourceFrames(msg: Message): Map<string, Frame> {
  const image = str(msg, 'image') || str(msg, 'collision');
  const info = tileInfo(msg);
  return new Map(
    all(msg, 'animations').map(f => [
      str(f.msg, 'id'),
      { image, tile: { ...info, index: num(f.msg, 'start_tile', 1) - 1 }, flipX: num(f.msg, 'flip_horizontal') > 0, flipY: num(f.msg, 'flip_vertical') > 0 },
    ]),
  );
}

/** Pages are named next to their `.tpinfo`, or by their full path in the project. */
export const pagePath = (info: string, name: string) => (name.startsWith('/') ? name : info.replace(/[^/]*$/, '') + name);

function texturePackerFrames(atlas: Message, infoPath: string, info: Message): Map<string, Frame> {
  const out = new Map<string, Frame>();
  const rename = renamer(str(atlas, 'rename_patterns'));
  for (const page of all(info, 'pages')) {
    const image = pagePath(infoPath, str(page.msg, 'name'));
    for (const s of all(page.msg, 'sprites')) {
      const r = sub(s.msg, 'frame_rect');
      const src = sub(s.msg, 'source_rect');
      const full = sub(s.msg, 'untrimmed_size');
      const pivot = sub(s.msg, 'pivot');
      const [fw, fh] = [num(full, 'width'), num(full, 'height')];
      const points = all(s.msg, 'vertices').flatMap(v => [num(v.msg, 'x'), num(v.msg, 'y')]);
      const indices = all(s.msg, 'indices').map(i => Number(scalarOf(s.msg!, i)));
      out.set(rename(str(s.msg, 'name')), {
        image,
        rect: { x: num(r, 'x'), y: num(r, 'y'), w: num(r, 'width'), h: num(r, 'height'), rotated: bool(s.msg, 'rotated') },
        trim: { x: num(src, 'x'), y: num(src, 'y'), w: fw, h: fh },
        ...(points.length && indices.length && { polygon: { points, indices } }),
        ...(pivot && fw && fh && { pivot: [num(pivot, 'x') / fw, 1 - num(pivot, 'y') / fh] as [number, number] }),
      });
    }
  }
  for (const a of all(atlas, 'animations')) {
    const first = all(a.msg, 'images')[0];
    const name = first && (first.msg ? str(first.msg, 'image') : scalarOf(a.msg!, first));
    const frame = name ? out.get(name) ?? out.get(baseName(name)) : undefined;
    if (frame) out.set(str(a.msg, 'id'), frame);
  }
  return out;
}

/** Reads `go.property()` declarations, with values in the form Defold stores overrides. */
export function parseScriptProperties(source: string): ScriptProperty[] {
  const out: ScriptProperty[] = [];
  const code = source.replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, '').replace(/--.*$/gm, '');
  const re = /\bgo\.property\s*\(\s*(["'])(.+?)\1\s*,\s*((?:[^()]|\([^()]*\))*)\)/g;
  for (let m; (m = re.exec(code)); ) {
    const id = m[2];
    const v = m[3].trim();
    const call = /^([\w.]+)\s*\(\s*([\s\S]*?)\s*\)$/.exec(v);
    const arg = call?.[2].replace(/^(["'])([\s\S]*)\1$/, '$2') ?? '';
    const vector = (n: number, fill: number[]) => {
      const parts = arg ? arg.split(',').map(p => parseFloat(p) || 0) : fill;
      while (parts.length < n) parts.push(parts.length === 1 ? parts[0] : 0);
      return parts.slice(0, n).map(p => (Number.isInteger(p) ? p.toFixed(1) : String(p))).join(', ');
    };
    if (/^(true|false)$/.test(v)) out.push({ id, type: 'PROPERTY_TYPE_BOOLEAN', value: v });
    else if (!call) {
      const n = Number(v);
      if (v && !Number.isNaN(n)) out.push({ id, type: 'PROPERTY_TYPE_NUMBER', value: Number.isInteger(n) ? n.toFixed(1) : String(n) });
    } else if (call[1] === 'hash') out.push({ id, type: 'PROPERTY_TYPE_HASH', value: arg });
    else if (call[1] === 'msg.url') out.push({ id, type: 'PROPERTY_TYPE_URL', value: arg });
    else if (call[1] === 'vmath.vector3') out.push({ id, type: 'PROPERTY_TYPE_VECTOR3', value: vector(3, [0, 0, 0]) });
    else if (call[1] === 'vmath.vector4') out.push({ id, type: 'PROPERTY_TYPE_VECTOR4', value: vector(4, [0, 0, 0, 0]) });
    else if (call[1] === 'vmath.quat') out.push({ id, type: 'PROPERTY_TYPE_QUAT', value: vector(4, [0, 0, 0, 1]) });
    else if (call[1].startsWith('resource.')) {
      const kind = call[1].slice(9);
      const exts: Record<string, string[]> = { texture: ['png', 'jpg', 'jpeg', 'cubemap', 'render_target'], tile_source: ['tilesource', 'atlas'], atlas: ['atlas', 'tilesource', 'tpatlas'] };
      out.push({ id, type: 'PROPERTY_TYPE_HASH', value: arg, exts: exts[kind] ?? [kind] });
    }
  }
  return out;
}
