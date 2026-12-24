import type { Message } from './textproto';
import { all, num, parse, str } from './textproto';
import { applyOp, applyOps, keepLineEndings, Path } from './edit';
import { signature } from './compare';
import { Resources, renamer } from './resources';
import { ROOT_TYPES } from './schema';
import type { PackJob } from './packed';
import type { SceneNode } from './scene';
import { bodyOf } from './sceneOps';

export interface AtlasImage {
  /** Stable across edits: by file for images, by place for the frames of an animation. */
  key: string;
  path: Path;
  /** File in the project. */
  image: string;
  /** What sprites call it. */
  name: string;
  /** Where the page can load the file from; library files have to be asked for. */
  uri?: string;
  size?: [number, number];
  /** From the top left corner. */
  pivot: [number, number];
  /** Place on a page that TexturePacker made; `image` is the page then. */
  sprite?: AtlasSprite;
  error?: string;
}
export interface AtlasSprite {
  /** Name in the `.tpinfo`, before renaming. */
  source: string;
  page: number;
  /** x, y, width and height on the page. */
  rect: [number, number, number, number];
  /** Turned clockwise on the page. */
  rotated: boolean;
  /** Where the rect starts in the original image. */
  trim: [number, number];
  /** Corners of triangles in the original image. Outside of them the page can show other images. */
  shape?: number[];
}
export interface AtlasAnimation {
  key: string;
  path: Path;
  id: string;
  playback: string;
  fps: number;
  flip: [boolean, boolean];
  frames: AtlasImage[];
  error?: string;
}
export interface Atlas {
  images: AtlasImage[];
  animations: AtlasAnimation[];
  /** Number of different files, and the smallest texture that could hold them. */
  files: number;
  page?: [number, number];
  pages: number;
  /** Pages that are packed already, by TexturePacker. */
  packed?: { image: string; uri?: string; w: number; h: number }[];
  /** Why there is little to see. */
  problem?: string;
}

const ATLAS = ROOT_TYPES.atlas;
export const baseName = (path: string) => path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');
const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** Reads an atlas. `nodes` is the same content in the form that comparing versions works on. */
export async function buildAtlas(res: Resources, root: Message, uri: (path: string) => string | undefined = () => undefined): Promise<{ atlas: Atlas; nodes: SceneNode[] }> {
  const rename = renamer(str(root, 'rename_patterns'));
  const nodes: SceneNode[] = [];
  const node = (key: string, id: string, type: string, path: Path, msg: Message) =>
    nodes.push({ key, id, kind: 'component', type, t: { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }, path, sig: signature(msg, []), children: [] });

  const files = new Set<string>();
  const read = (msg: Message, key: string, path: Path): AtlasImage => {
    const image = str(msg, 'image');
    if (image) files.add(image);
    return { key, path, image, name: rename(baseName(image)), pivot: [num(msg, 'pivot_x', 0.5), num(msg, 'pivot_y', 0.5)] };
  };
  const seen = new Map<string, number>();
  const images = all(root, 'images').flatMap((f, i) => {
    if (!f.msg) return [];
    const image = str(f.msg, 'image');
    const nth = seen.get(image) ?? 0;
    seen.set(image, nth + 1);
    const item = read(f.msg, `i:${image}${nth ? `#${nth}` : ''}`, ['images', i]);
    node(item.key, item.name, 'image', item.path, f.msg);
    return [item];
  });
  const ids = new Map<string, number>();
  const animations = all(root, 'animations').flatMap((f, i): AtlasAnimation[] => {
    const msg = f.msg;
    if (!msg) return [];
    const id = str(msg, 'id');
    const nth = ids.get(id) ?? 0;
    ids.set(id, nth + 1);
    const key = `a:${id}${nth ? `#${nth}` : ''}`;
    const path: Path = ['animations', i];
    node(key, id, 'animation', path, msg);
    return [{
      key, path, id, playback: str(msg, 'playback', 'PLAYBACK_ONCE_FORWARD'), fps: num(msg, 'fps', 30), flip: [num(msg, 'flip_horizontal') > 0, num(msg, 'flip_vertical') > 0],
      frames: all(msg, 'images').flatMap((g, k) => (g.msg ? [read(g.msg, `${key}/${k}`, [...path, 'images', k])] : [])),
    }];
  });

  const sizes = new Map<string, [number, number] | null | undefined>();
  const list = [...files];
  // A few at a time: opening a thousand files at once can hit the system's limit.
  await Promise.all(Array.from({ length: 24 }, async () => {
    for (let path = list.pop(); path !== undefined; path = list.pop()) sizes.set(path, await res.imageSize(path));
  }));
  const names = new Map<string, number>();
  for (const n of [...images.map(i => i.name), ...animations.map(a => a.id)]) names.set(n, (names.get(n) ?? 0) + 1);
  const finish = (i: AtlasImage) => {
    const size = sizes.get(i.image);
    if (!i.image) i.error = 'No image is set';
    else if (size === null) i.error = `File not found: ${i.image}`;
    else if (size) i.size = size;
    if (size !== null) i.uri = uri(i.image);
  };
  for (const i of images) {
    finish(i);
    if (!i.error && names.get(i.name)! > 1) i.error = `The name "${i.name}" is used more than once`;
  }
  for (const a of animations) {
    a.frames.forEach(finish);
    const broken = a.frames.filter(f => f.error).length;
    if (!a.id) a.error = 'The animation has no name';
    else if (names.get(a.id)! > 1) a.error = `The name "${a.id}" is used more than once`;
    else if (!a.frames.length) a.error = 'The animation has no frames';
    else if (broken) a.error = `${broken} of ${a.frames.length} frames cannot be loaded`;
  }
  return { atlas: { images, animations, files: files.size, ...pageSize(root, [...sizes.values()].filter(s => !!s) as [number, number][]) }, nodes };
}

/** What Defold's packer needs for this atlas. */
export function packJob(root: Message): PackJob {
  const files = [...all(root, 'images'), ...all(root, 'animations').flatMap(a => all(a.msg, 'images'))].map(f => str(f.msg, 'image'));
  if (files.includes('')) throw new Error('One of the images has no file');
  return { text: root.src, images: [...new Set(files)] };
}

/** The smallest power-of-two texture with enough room. The real one can be larger, as packing leaves gaps. */
export function pageSize(root: Message, sizes: [number, number][]): { page?: [number, number]; pages: number } {
  if (!sizes.length) return { pages: 1 };
  const extra = num(root, 'margin') + 2 * (num(root, 'extrude_borders') + num(root, 'inner_padding'));
  const area = sizes.reduce((n, [w, h]) => n + (w + extra) * (h + extra), 0);
  const power = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(1, n)));
  let [w, h] = [power(Math.max(...sizes.map(s => s[0]))), power(Math.max(...sizes.map(s => s[1])))];
  const [maxW, maxH] = [num(root, 'max_page_width') || Infinity, num(root, 'max_page_height') || Infinity];
  while (w * h < area) {
    if ((w <= h || h * 2 > maxH) && w * 2 <= maxW) w *= 2;
    else if (h * 2 <= maxH) h *= 2;
    else break;
  }
  return { page: [w, h], pages: Math.max(1, Math.ceil(area / (w * h))) };
}

/** Frame shown after a number of steps; undefined once a one-time animation is over. */
export function frameAt(playback: string, count: number, step: number): number | undefined {
  const mode = playback.replace('PLAYBACK_', '');
  if (!count) return undefined;
  if (mode === 'NONE') return 0;
  const length = /PINGPONG/.test(mode) ? Math.max(1, count * 2 - 2) : count;
  if (/^ONCE/.test(mode) && step >= length) return undefined;
  const i = step % length;
  if (/BACKWARD/.test(mode)) return count - 1 - i;
  return i < count ? i : length - i;
}

// ---- edits -----------------------------------------------------------------

const messageAt = (text: string, path: Path): Message => {
  let m: Message | undefined = parse(text.replace(/\r\n/g, '\n'));
  for (let i = 0; i < path.length; i += 2) m = all(m, String(path[i]))[Number(path[i + 1])]?.msg;
  if (!m) throw new Error('This part of the atlas no longer exists');
  return m;
};
const idOf = (m: Message) => str(m, 'id');

/** Adds files as images. Those already there, or whose name is taken, are left out and returned. */
export function addImages(text: string, images: string[]): { text: string; keys: string[]; skipped: string[] } {
  const root = messageAt(text, []);
  const rename = renamer(str(root, 'rename_patterns'));
  const names = new Set([...all(root, 'images').map(f => rename(baseName(str(f.msg, 'image')))), ...all(root, 'animations').map(f => str(f.msg, 'id'))]);
  const [keys, skipped]: string[][] = [[], []];
  for (const image of [...images].sort(natural)) {
    const name = rename(baseName(image));
    if (names.has(name)) {
      skipped.push(image);
      continue;
    }
    names.add(name);
    keys.push(`i:${image}`);
    text = applyOp(text, ATLAS, { op: 'add', path: [], name: 'images', body: `image: ${JSON.stringify(image)}\n` });
  }
  return { text, keys, skipped };
}

/** What a new frame is made from: a file, or an image or frame of this atlas with all its settings. */
export type FrameSource = string | Path;
const frameBody = (text: string, from: FrameSource) => (typeof from === 'string' ? `image: ${JSON.stringify(from)}\n` : bodyOf(messageAt(text, from)));

export function addAnimation(text: string, from: FrameSource[]): { text: string; key: string } {
  const root = messageAt(text, []);
  const frames = from.map(f => ({ body: frameBody(text, f), name: baseName(typeof f === 'string' ? f : str(messageAt(text, f), 'image')) }));
  frames.sort((a, b) => natural(a.name, b.name));
  // walk_01, walk_02 -> walk
  const names = frames.map(f => f.name);
  let common = names[0] ?? '';
  while (common && !names.every(n => n.startsWith(common))) common = common.slice(0, -1);
  const base = common.replace(/[\d_\-. ]+$/, '') || 'animation';
  const taken = new Set([...all(root, 'images').map(f => baseName(str(f.msg, 'image'))), ...all(root, 'animations').map(f => str(f.msg, 'id'))]);
  let id = base;
  for (let n = 1; taken.has(id); n++) id = `${base}_${n}`;
  const body = `id: ${JSON.stringify(id)}\n` + frames.map(f => `images {\n${f.body.replace(/\n+$/, '').replace(/^(?=.)/gm, '  ')}\n}\n`).join('');
  return { text: applyOp(text, ATLAS, { op: 'add', path: [], name: 'animations', body }), key: `a:${id}` };
}

/** Puts frames in front of frame number `at`. */
export function addFrames(text: string, animation: Path, from: FrameSource[], at?: number): { text: string; keys: string[] } {
  const msg = messageAt(text, animation);
  const count = all(msg, 'images').length;
  const where = Math.min(at ?? count, count);
  const bodies = from.map(f => frameBody(text, f));
  const added = applyOps(text, ATLAS, bodies.map(body => ({ op: 'add', path: animation, name: 'images', body })));
  return { text: where < count ? moveFrames(added, animation, bodies.map((_, i) => count + i), where).text : added, keys: bodies.map((_, i) => `a:${idOf(msg)}/${where + i}`) };
}

/** Moves frames in front of the frame that is number `at` now. */
export function moveFrames(text: string, animation: Path, indices: number[], at: number): { text: string; keys: string[] } {
  const id = idOf(messageAt(text, animation));
  const picked = [...new Set(indices)].sort((a, b) => a - b);
  const first = at - picked.filter(i => i < at).length;
  const next = keepLineEndings(text, src => {
    const fields = all(messageAt(src, animation), 'images');
    const rest = fields.map((_, i) => i).filter(i => !picked.includes(i));
    const order = [...rest.slice(0, first), ...picked, ...rest.slice(first)];
    // Every place keeps its surroundings, only the content moves. From the end, so that offsets stay valid.
    const pieces = fields.map(f => src.slice(f.start, f.end));
    let out = src;
    for (let i = fields.length - 1; i >= 0; i--) out = out.slice(0, fields[i].start) + pieces[order[i]] + out.slice(fields[i].end);
    return out;
  });
  return { text: next, keys: picked.map((_, i) => `a:${id}/${first + i}`) };
}

export function removeItems(text: string, paths: Path[]): string {
  // An animation takes its frames along.
  const whole = new Set(paths.filter(p => p.length === 2).map(p => JSON.stringify(p)));
  const list = paths.filter(p => p.length === 2 || !whole.has(JSON.stringify(p.slice(0, 2))));
  const last = (p: Path) => Number(p[p.length - 1]);
  // Frames first, then from the end, so that the remaining numbers stay valid.
  list.sort((a, b) => b.length - a.length || last(b) - last(a));
  return list.reduce((t, path) => applyOp(t, ATLAS, { op: 'remove', path }), text);
}
