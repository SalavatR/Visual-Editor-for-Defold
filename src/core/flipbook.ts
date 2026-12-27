// Animations of sprites and GUI nodes that change from picture to picture.
import type { Frame, Resources } from './resources';
import type { SceneNode } from './scene';

/** An animation with everything needed to play it. Scenes keep one for all objects that show it. */
export interface Flipbook {
  frames: Frame[];
  /** For sprites with several textures: the picture of each other texture, frame by frame. */
  more?: (Frame | null)[][];
  playback: string;
  fps: number;
}
/** What an object plays. */
export interface Flip {
  /** Name of the animation in the list of the scene. */
  of: string;
  /** Where it starts, 0..1. */
  offset?: number;
  rate?: number;
}

/** The first name of a picture. Atlases are long and sprites are many: ask only when it matters. */
export function nameOf(frames: Map<string, Frame>, frame: Frame): string {
  const place = JSON.stringify([frame.rect, frame.tile]);
  for (const [name, f] of frames) if (f.image === frame.image && JSON.stringify([f.rect, f.tile]) === place) return name;
  return '';
}

/** Undefined for what stands still. `of`: the atlas, the animation, then the atlases of the other textures. */
function flipbook(res: Resources, of: string): Promise<Flipbook | undefined> {
  return res.derived('flip:' + of, async () => {
    const [path, id, ...others] = JSON.parse(of) as string[];
    const a = (await res.animations(path)).get(id);
    if (!a || a.frames.length < 2 || !(a.fps > 0) || /NONE/.test(a.playback)) return undefined;
    const all = await res.frames(path);
    // Turned like the picture that stands still.
    const { flipX, flipY } = all.get(id) ?? {};
    const pivots = await res.pivots(path, id);
    const frames = a.frames.map((f, i): Frame => ({ ...f, ...(pivots[i] && { pivot: pivots[i] }), ...(flipX && { flipX }), ...(flipY && { flipY }) }));
    const book = { frames, playback: a.playback, fps: a.fps };
    if (!others.length) return book;
    const names = a.frames.map(f => nameOf(all, f));
    const more = await Promise.all(others.map(async o => {
      const list = await res.frames(o).catch(() => undefined);
      return names.map(n => list?.get(n) ?? null);
    }));
    return { ...book, more };
  });
}

/** For an object that shows an animation; undefined when there is nothing to play. */
export async function flipOf(res: Resources, path: string, id: string, { offset = 0, rate = 1, others = [] as string[] } = {}): Promise<Flip | undefined> {
  const of = JSON.stringify([path, id, ...others]);
  if (!(rate > 0) || !(await flipbook(res, of).catch(() => undefined))) return undefined;
  return { of, ...(offset && { offset: Math.min(1, Math.max(0, offset)) }), ...(rate !== 1 && { rate }) };
}

/** The animations that the objects of a scene play, each one once. */
export async function flipbooksOf(res: Resources, nodes: SceneNode[]): Promise<Record<string, Flipbook> | undefined> {
  const names = new Set<string>();
  const walk = (list: SceneNode[]) => list.forEach(({ visual: v, children }) => {
    if ((v?.kind === 'sprite' || v?.kind === 'gui') && v.flip) names.add(v.flip.of);
    if (v?.kind === 'guiScene') walk(v.nodes);
    walk(children);
  });
  walk(nodes);
  if (!names.size) return undefined;
  const found = await Promise.all([...names].map(async n => [n, await flipbook(res, n)] as const));
  return Object.fromEntries(found.flatMap(([n, b]) => (b ? [[n, b]] : [])));
}

/**
 * The frame on show after some seconds, by the rules of the engine. What plays once stays at its end.
 * Going there and back, sprites show the outer frames once and GUI nodes twice.
 */
export function flipAt({ frames: { length: n }, playback, fps }: Pick<Flipbook, 'frames' | 'playback' | 'fps'>, { offset = 0, rate = 1 }: Pick<Flip, 'offset' | 'rate'>, seconds: number, gui = false): number {
  const back = /PINGPONG/.test(playback);
  const length = !back ? n : gui ? n * 2 : Math.max(1, n * 2 - 2);
  // A little more, because 0.1 s at 30 frames is not quite 3.
  const step = Math.floor((back ? offset / 2 : offset) * length + seconds * fps * rate + 1e-6);
  const at = /ONCE/.test(playback) ? Math.min(length - 1, step) : step % length;
  if (/BACKWARD/.test(playback)) return n - 1 - at;
  return at < n ? at : gui ? length - 1 - at : length - at;
}
