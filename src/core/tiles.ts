import type { Message } from './textproto';
import { all, num, parse, str } from './textproto';
import { applyOp, applyOps, keepLineEndings, Op } from './edit';
import { Resources, TileGridInfo, tileInfo } from './resources';
import { ROOT_TYPES } from './schema';
import type { SceneNode } from './scene';

export interface TileSheet {
  image: string;
  size?: [number, number];
  info: TileGridInfo;
  columns: number;
  rows: number;
}
export interface TileLayer {
  id: string;
  z: number;
  visible: boolean;
  /** x, y, tile and flags of every cell. Flags: 1 flip x, 2 flip y, 4 rotate 90 clockwise. */
  cells: number[];
}
export interface TileAnimation {
  id: string;
  /** First and last tile, from zero. */
  from: number;
  to: number;
  playback: string;
  fps: number;
  flip: [boolean, boolean];
}
/** What the view of a tile map or a tile source shows. */
export interface Tiles {
  sheet?: TileSheet;
  problem?: string;
  /** Of a tile map. */
  layers?: TileLayer[];
  /** The last stroke that is in the file. */
  painted?: number;
  /** Of a tile source. */
  animations?: TileAnimation[];
  groups?: string[];
  /** Collision group of every tile, as far as given. */
  tileGroups?: string[];
}

const MAP = ROOT_TYPES.tilemap;
const SOURCE = ROOT_TYPES.tilesource;
const flagsOf = (m: Message | undefined) => (num(m, 'h_flip') ? 1 : 0) | (num(m, 'v_flip') ? 2 : 0) | (num(m, 'rotate90') ? 4 : 0);
export const cellsOf = (layer: Message | undefined): number[] => all(layer, 'cell').flatMap(c => [num(c.msg, 'x'), num(c.msg, 'y'), num(c.msg, 'tile'), flagsOf(c.msg)]);

const place = (key: string, sig: string): SceneNode => ({ key, id: key, kind: 'component', type: 'tile', t: { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }, sig, children: [] });

async function sheetOf(res: Resources, source: Message): Promise<{ sheet?: TileSheet; problem?: string }> {
  const info = tileInfo(source);
  const image = str(source, 'image') || str(source, 'collision');
  if (!image) return { problem: 'The tile source has no image' };
  if (info.w < 1 || info.h < 1) return { problem: 'Tiles need a width and a height' };
  const size = await res.imageSize(image);
  if (size === null) return { problem: `File not found: ${image}` };
  if (!size) return { problem: `The size of ${image} cannot be read` };
  const fit = (all: number, one: number) => Math.floor((all + info.spacing) / (info.spacing + info.margin * 2 + one));
  const [columns, rows] = [fit(size[0], info.w), fit(size[1], info.h)];
  if (columns < 1 || rows < 1) return { problem: `${image} is ${size[0]} × ${size[1]}, too small for a tile of ${info.w} × ${info.h}` };
  return { sheet: { image, size, info, columns, rows } };
}

/** `nodes` has an entry for every cell, to compare versions. */
export async function buildTileMap(res: Resources, root: Message): Promise<{ tiles: Tiles; nodes: SceneNode[] }> {
  const layers = all(root, 'layers').map((l): TileLayer => ({ id: str(l.msg, 'id'), z: num(l.msg, 'z'), visible: num(l.msg, 'is_visible', 1) !== 0, cells: cellsOf(l.msg) }));
  const path = str(root, 'tile_set');
  const found = path ? await res.message(path).then(m => sheetOf(res, m), e => ({ problem: (e as Error).message })) : { problem: 'Choose a tile source, under File on the right.' };
  const nodes = layers.flatMap(l => Array.from({ length: l.cells.length / 4 }, (_, i) => place(`c:${l.id}/${l.cells[i * 4]},${l.cells[i * 4 + 1]}`, `${l.cells[i * 4 + 2]},${l.cells[i * 4 + 3]}`)));
  // A cell that is there twice must not count as different.
  return { tiles: { ...found, layers }, nodes: [...new Map(nodes.map(n => [n.key, n])).values()] };
}

export async function buildTileSource(res: Resources, root: Message): Promise<{ tiles: Tiles; nodes: SceneNode[] }> {
  const tileGroups = all(root, 'convex_hulls').map(h => str(h.msg, 'collision_group'));
  return {
    tiles: {
      ...(await sheetOf(res, root)),
      animations: all(root, 'animations').map(({ msg: a }) => ({
        id: str(a, 'id'), from: num(a, 'start_tile', 1) - 1, to: num(a, 'end_tile', 1) - 1, playback: str(a, 'playback', 'PLAYBACK_ONCE_FORWARD'), fps: num(a, 'fps', 30), flip: [num(a, 'flip_horizontal') > 0, num(a, 'flip_vertical') > 0],
      })),
      groups: all(root, 'collision_groups').map(f => root.src.slice(f.valueStart, f.valueEnd).replace(/^["']|["']$/g, '')),
      tileGroups,
    },
    nodes: tileGroups.flatMap((g, i) => (g ? [place(`g:${i}`, g)] : [])),
  };
}

export interface HullJob {
  path: string;
  image: Uint8Array;
  info: TileGridInfo;
}
/** What Defold needs to work out the collision outlines; nothing without a collision image. */
export async function hullJob(res: Resources, root: Message): Promise<HullJob | undefined> {
  const path = str(root, 'collision');
  const info = tileInfo(root);
  if (!path || info.w < 1 || info.h < 1) return undefined;
  const image = await res.source.readBytes(path);
  if (!image) throw new Error(`File not found: ${path}`);
  return { path, image, info };
}
/** Points of every tile as x, y from its bottom left, at the middle of pixels. */
export function readHulls(data: Uint8Array): number[][] {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 4;
  return Array.from({ length: data.byteLength ? v.getInt32(0) : 0 }, () => {
    const points = Array.from({ length: v.getInt32(at) * 2 }, (_, i) => v.getFloat32(at + 4 + i * 4));
    at += 4 + points.length * 4;
    return points;
  });
}

// ---- edits

/** Puts tiles into a layer: x, y, tile and flags of each; a negative tile clears the cell. */
export function paint(text: string, layer: number, cells: number[]): string {
  const want = new Map<string, number[]>();
  for (let i = 0; i < cells.length; i += 4) want.set(`${cells[i]},${cells[i + 1]}`, cells.slice(i, i + 4));
  return keepLineEndings(text, src => {
    const field = all(parse(src), 'layers')[layer];
    if (!field?.msg) throw new Error('This layer no longer exists');
    const { msg } = field;
    const inside = '  ';
    /** `old` tells whether zeros were written out, as older versions of Defold do. */
    const write = ([x, y, tile, flags]: number[], old?: Message) => {
      const flag = (name: string, bit: number) => (flags & bit ? [`${name}: 1`] : old && all(old, name).length ? [`${name}: 0`] : []);
      return `cell {\n${[`x: ${x}`, `y: ${y}`, `tile: ${tile}`, ...flag('h_flip', 1), ...flag('v_flip', 2), ...flag('rotate90', 4)].map(l => `${inside}  ${l}\n`).join('')}${inside}}`;
    };
    const line = (start: number, end: number): [number, number] => {
      while (start > 0 && /[ \t]/.test(src[start - 1])) start--;
      while (/[ \t]/.test(src[end] ?? '')) end++;
      return (start === 0 || src[start - 1] === '\n') && src[end] === '\n' ? [start, end + 1] : [start, end];
    };
    const edits: { at: number; to: number; text: string }[] = [];
    const known: { y: number; x: number; start: number; end: number }[] = [];
    for (const c of all(msg, 'cell')) {
      if (!c.msg) continue;
      const [x, y] = [num(c.msg, 'x'), num(c.msg, 'y')];
      const now = want.get(`${x},${y}`);
      const [start, end] = line(c.start, c.end);
      if (now) {
        // A second entry for the same cell goes away.
        const done = now.length > 4;
        if (done || now[2] < 0) {
          edits.push({ at: start, to: end, text: '' });
          now[4] = 1;
          continue;
        }
        now[4] = 1;
        if (num(c.msg, 'tile') !== now[2] || flagsOf(c.msg) !== now[3]) edits.push({ at: c.start, to: c.end, text: write(now, c.msg) });
      }
      known.push({ y, x, start, end });
    }
    const added = [...want.values()].filter(c => c.length === 4 && c[2] >= 0).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    if (added.length) {
      const cellFields = all(msg, 'cell');
      const last = cellFields.length ? cellFields[cellFields.length - 1] : msg.fields[msg.fields.length - 1];
      // Rows from below, and in a row from the left: the order in which Defold writes them.
      const sorted = known.every((c, i) => !i || known[i - 1].y < c.y || (known[i - 1].y === c.y && known[i - 1].x <= c.x));
      let k = 0;
      for (const c of added) {
        while (sorted && k < known.length && (known[k].y < c[1] || (known[k].y === c[1] && known[k].x < c[0]))) k++;
        const body = `${inside}${write(c)}\n`;
        if (sorted && k < known.length) edits.push({ at: known[k].start, to: known[k].start, text: body });
        else if (last) edits.push({ at: last.end, to: last.end, text: '\n' + body.slice(0, -1) });
        else edits.push({ at: msg.bodyEnd, to: msg.bodyEnd, text: `\n${body}` });
      }
    }
    // In the order of the text; those at the same place stay as they came.
    const list = edits.map((e, i) => ({ ...e, i })).sort((a, b) => a.at - b.at || a.to - b.to || a.i - b.i);
    let out = '';
    let from = 0;
    for (const e of list) {
      out += src.slice(from, e.at) + e.text;
      from = Math.max(from, e.to);
    }
    return out + src.slice(from);
  });
}

/** Gives tiles a collision group; an empty name takes it away. */
export function setGroup(text: string, tiles: number[], group: string): string {
  const root = parse(text.replace(/\r\n/g, '\n'));
  const hulls = all(root, 'convex_hulls');
  const ops: Op[] = [];
  // Entries belong to tiles by their order. Defold works out the shapes itself.
  const last = group ? Math.max(...tiles) : -1;
  const wanted = new Set(tiles);
  for (let i = hulls.length; i <= last; i++) ops.push({ op: 'add', path: [], name: 'convex_hulls', body: `index: 0\ncount: 0\ncollision_group: ${JSON.stringify(wanted.has(i) ? group : '')}\n` });
  for (const i of wanted) if (i < hulls.length && str(hulls[i].msg, 'collision_group') !== group) ops.push({ op: 'set', path: ['convex_hulls', i], names: ['collision_group'], value: group });
  if (group && !all(root, 'collision_groups').some(f => root.src.slice(f.valueStart, f.valueEnd) === JSON.stringify(group))) ops.push({ op: 'add', path: [], name: 'collision_groups', value: group });
  return applyOps(text, SOURCE, ops);
}

export function addTileAnimation(text: string, from: number, to: number): string {
  const taken = new Set(all(parse(text.replace(/\r\n/g, '\n')), 'animations').map(a => str(a.msg, 'id')));
  let id = 'animation';
  for (let n = 1; taken.has(id); n++) id = `animation_${n}`;
  return applyOp(text, SOURCE, { op: 'add', path: [], name: 'animations', body: `id: ${JSON.stringify(id)}\nstart_tile: ${from + 1}\nend_tile: ${to + 1}\nplayback: PLAYBACK_LOOP_FORWARD\n` });
}
export const showLayer = (text: string, layer: number, visible: boolean): string => applyOp(text, MAP, { op: 'set', path: ['layers', layer], names: ['is_visible'], value: visible ? 1 : 0 });
