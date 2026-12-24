import type { Message } from './textproto';
import { all, bool, num, parse, scalarOf, str, sub } from './textproto';
import { applyOp, applyOps, Op, Path } from './edit';
import { signature } from './compare';
import { pagePath, Resources, renamer } from './resources';
import { ROOT_TYPES } from './schema';
import type { Atlas, AtlasAnimation, AtlasImage } from './atlas';
import type { SceneNode } from './scene';

const TPATLAS = ROOT_TYPES.tpatlas;
const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

/** An atlas whose images were packed by TexturePacker: they come from its `.tpinfo`, only animations are made here. */
export async function buildTpAtlas(res: Resources, root: Message, uri: (path: string) => string | undefined = () => undefined): Promise<{ atlas: Atlas; nodes: SceneNode[] }> {
  const rename = renamer(str(root, 'rename_patterns'));
  const nodes: SceneNode[] = [];
  const node = (key: string, id: string, type: string, path: Path, sig: string) =>
    nodes.push({ key, id, kind: 'component', type, t: { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }, path, sig, children: [] });
  const file = str(root, 'file');
  let problem = file ? undefined : 'Choose the .tpinfo file that TexturePacker wrote, under File on the right.';
  const info = file ? await res.message(file).catch(e => void (problem = `${file}: ${(e as Error).message}`)) : undefined;

  const images: AtlasImage[] = [];
  const pages: { image: string; uri?: string; w: number; h: number }[] = [];
  const seen = new Map<string, number>();
  for (const page of all(info, 'pages')) {
    const image = pagePath(file, str(page.msg, 'name'));
    const [w, h] = ['width', 'height'].map(n => num(sub(page.msg, 'size'), n));
    const real = await res.imageSize(image);
    const lost = real === null ? `File not found: ${image}` : undefined;
    if (real && (real[0] !== w || real[1] !== h)) problem ??= `${image} is ${real[0]} × ${real[1]}, but the .tpinfo was written for ${w} × ${h}. Export both again from TexturePacker.`;
    if (lost) problem ??= lost;
    const at = uri(image);
    for (const s of all(page.msg, 'sprites')) {
      if (!s.msg) continue;
      const [r, src, full, pivot] = ['frame_rect', 'source_rect', 'untrimmed_size', 'pivot'].map(n => sub(s.msg, n));
      const source = str(s.msg, 'name');
      const nth = seen.get(source) ?? 0;
      seen.set(source, nth + 1);
      const size: [number, number] = [num(full, 'width'), num(full, 'height')];
      const points = all(s.msg, 'vertices').flatMap(v => [num(v.msg, 'x'), num(v.msg, 'y')]);
      const indices = all(s.msg, 'indices').map(i => Number(scalarOf(s.msg!, i)));
      const item: AtlasImage = {
        key: `i:${source}${nth ? `#${nth}` : ''}`, path: ['sprites', images.length], image, name: rename(source), size, uri: at, error: lost,
        pivot: pivot && size[0] && size[1] ? [num(pivot, 'x') / size[0], num(pivot, 'y') / size[1]] : [0.5, 0.5],
        sprite: {
          source, page: pages.length, rect: [num(r, 'x'), num(r, 'y'), num(r, 'width'), num(r, 'height')], rotated: bool(s.msg, 'rotated'),
          trim: [num(src, 'x'), num(src, 'y')], ...(points.length && indices.length && { shape: indices.flatMap(i => points.slice(i * 2, i * 2 + 2)) }),
        },
      };
      images.push(item);
      // Every export moves the images on the page: that alone does not make them different.
      node(item.key, item.name, 'image', item.path, signature(s.msg, ['frame_rect', 'rotated']));
    }
    pages.push({ image, uri: at, w, h });
  }
  if (info && !images.length) problem ??= `${file} has no images`;

  const bySource = new Map(images.map(i => [i.sprite!.source, i]));
  const ids = new Map<string, number>();
  const animations = all(root, 'animations').flatMap((f, i): AtlasAnimation[] => {
    const { msg } = f;
    if (!msg) return [];
    const id = str(msg, 'id');
    const nth = ids.get(id) ?? 0;
    ids.set(id, nth + 1);
    const key = `a:${id}${nth ? `#${nth}` : ''}`;
    const path: Path = ['animations', i];
    node(key, id, 'animation', path, signature(msg, []));
    return [{
      key, path, id, playback: str(msg, 'playback', 'PLAYBACK_ONCE_FORWARD'), fps: num(msg, 'fps', 30), flip: [num(msg, 'flip_horizontal') > 0, num(msg, 'flip_vertical') > 0],
      frames: namesIn(msg).map((source, k): AtlasImage => {
        const place = { key: `${key}/${k}`, path: [...path, 'images', k] };
        const known = bySource.get(source);
        return known ? { ...known, ...place } : { ...place, image: '', name: rename(source), pivot: [0.5, 0.5], error: `File not found: ${source || 'no name'}${info ? ` is not in ${file}` : ''}` };
      }),
    }];
  });

  const names = new Map<string, number>();
  for (const n of [...images.map(i => i.name), ...animations.map(a => a.id)]) names.set(n, (names.get(n) ?? 0) + 1);
  for (const i of images) if (names.get(i.name)! > 1) i.error ??= `The name "${i.name}" is used more than once`;
  for (const a of animations) {
    const broken = a.frames.filter(f => !f.sprite).length;
    if (!a.id) a.error = 'The animation has no name';
    else if (names.get(a.id)! > 1) a.error = `The name "${a.id}" is used more than once`;
    else if (!a.frames.length) a.error = 'The animation has no frames';
    else if (broken) a.error = `${broken} of ${a.frames.length} frames are not in the .tpinfo`;
  }
  return { atlas: { images, animations, files: pages.length, pages: pages.length, packed: pages, ...(pages[0] && { page: [pages[0].w, pages[0].h] }), ...(problem && { problem }) }, nodes };
}

// ---- edits: frames are the names that images have in the .tpinfo

const namesIn = (animation: Message): string[] => all(animation, 'images').map(f => scalarOf(animation, f));
const animationAt = (text: string, path: Path): Message => {
  const m = all(parse(text.replace(/\r\n/g, '\n')), 'animations')[Number(path[1])]?.msg;
  if (!m) throw new Error('This animation no longer exists');
  return m;
};
export const frameNames = (text: string, path: Path): string[] => namesIn(animationAt(text, path));

/** Changes only the lines that differ. */
function setFrames(text: string, path: Path, names: string[]): string {
  const now = frameNames(text, path);
  const ops: Op[] = [];
  names.forEach((value, index) => {
    if (index >= now.length) ops.push({ op: 'add', path, name: 'images', value });
    else if (now[index] !== value) ops.push({ op: 'replace', path, name: 'images', index, value });
  });
  for (let i = now.length - 1; i >= names.length; i--) ops.push({ op: 'remove', path: [...path, 'images', i] });
  return applyOps(text, TPATLAS, ops);
}

/** `taken`: names of the images, which an animation must not have. */
export function addAnimation(text: string, sources: string[], taken: Iterable<string>): { text: string; key: string } {
  const names = [...sources].sort(natural);
  // walk_01, walk_02 -> walk
  let common = names[0] ?? '';
  while (common && !names.every(n => n.startsWith(common))) common = common.slice(0, -1);
  const base = common.replace(/[\d_\-. /]+$/, '') || 'animation';
  const used = new Set([...taken, ...all(parse(text.replace(/\r\n/g, '\n')), 'animations').map(f => str(f.msg, 'id'))]);
  let id = base;
  for (let n = 1; used.has(id); n++) id = `${base}_${n}`;
  const body = [`id: ${JSON.stringify(id)}`, ...names.map(n => `images: ${JSON.stringify(n)}`)].join('\n') + '\n';
  return { text: applyOp(text, TPATLAS, { op: 'add', path: [], name: 'animations', body }), key: `a:${id}` };
}
/** Puts frames in front of frame number `at`. */
export function addFrames(text: string, path: Path, sources: string[], at = Infinity): { text: string; keys: string[] } {
  const now = frameNames(text, path);
  const where = Math.min(at, now.length);
  return { text: setFrames(text, path, [...now.slice(0, where), ...sources, ...now.slice(where)]), keys: sources.map((_, i) => `a:${str(animationAt(text, path), 'id')}/${where + i}`) };
}
/** Moves frames in front of the frame that is number `at` now. */
export function moveFrames(text: string, path: Path, indices: number[], at: number): { text: string; keys: string[] } {
  const now = frameNames(text, path);
  const picked = [...new Set(indices)].sort((a, b) => a - b);
  const first = at - picked.filter(i => i < at).length;
  const rest = now.filter((_, i) => !picked.includes(i));
  return { text: setFrames(text, path, [...rest.slice(0, first), ...picked.map(i => now[i]), ...rest.slice(first)]), keys: picked.map((_, i) => `a:${str(animationAt(text, path), 'id')}/${first + i}`) };
}
export function removeItems(text: string, paths: Path[]): string {
  if (paths.some(p => p[0] === 'sprites')) throw new Error('Images are removed in TexturePacker. Only animations and their frames can be removed here');
  const whole = new Set(paths.filter(p => p.length === 2).map(p => Number(p[1])));
  const frames = new Map<number, number[]>();
  for (const p of paths) if (p.length === 4 && !whole.has(Number(p[1]))) frames.set(Number(p[1]), [...(frames.get(Number(p[1])) ?? []), Number(p[3])]);
  for (const [i, gone] of frames) text = setFrames(text, ['animations', i], frameNames(text, ['animations', i]).filter((_, k) => !gone.includes(k)));
  return [...whole].sort((a, b) => b - a).reduce((t, i) => applyOp(t, TPATLAS, { op: 'remove', path: ['animations', i] }), text);
}
