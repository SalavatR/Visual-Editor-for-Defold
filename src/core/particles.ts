import { applyOp, applyOps, Op, Path, resolve } from './edit';
import { attributeValues, Look, lookOf } from './look';
import type { Frame, Resources } from './resources';
import { ROOT_TYPES } from './schema';
import { all, encodeString, formatFloat, get, Message, num, parse, rawOf, scalarOf, str, sub } from './textproto';
import type { SceneNode, Transform } from './scene';
import { bodyOf } from './sceneOps';
import { signature } from './compare';

const FX = ROOT_TYPES.particlefx;

/** What the page needs to draw the particles of one file. */
export interface ParticleInfo {
  path: string;
  /** Changes with the file and what it uses, so that the page knows when to simulate again. */
  version: string;
  emitters: { key: string; blend: string; frames: Frame[]; look?: Look }[];
  /** Seconds until everything has happened once. */
  length: number;
  loops: boolean;
}
/** The animation of an emitter as the engine wants it. */
export interface ParticleAnimation {
  playback: number;
  fps: number;
  flipX: boolean;
  flipY: boolean;
  /** Width and height of each frame. */
  sizes: [number, number][];
}
/** A piece of a simulation. One with the same name goes on where it stopped. */
export interface ParticleRequest {
  id: number;
  path: string;
  start: number;
  frames: number;
}
export interface ParticleRun {
  name: string;
  text: string;
  animations: ParticleAnimation[];
  limit: number;
  start: number;
  frames: number;
  fps: number;
}
export const FPS = 60;

const PLAYBACK = ['PLAYBACK_NONE', 'PLAYBACK_ONCE_FORWARD', 'PLAYBACK_ONCE_BACKWARD', 'PLAYBACK_LOOP_FORWARD', 'PLAYBACK_LOOP_BACKWARD', 'PLAYBACK_LOOP_PINGPONG', 'PLAYBACK_ONCE_PINGPONG'];

interface Read {
  info: ParticleInfo;
  animations: ParticleAnimation[];
  /** By emitter. */
  problems: (string | undefined)[];
}
export async function readParticles(res: Resources, root: Message, path: string): Promise<Read> {
  const emitters = all(root, 'emitters').flatMap(f => (f.msg ? [f.msg] : []));
  const keys = nodeKeys(emitters.map(m => str(m, 'id')));
  const problems: (string | undefined)[] = [];
  const animations = await Promise.all(emitters.map(async (m, i): Promise<ParticleAnimation & { frames: Frame[] }> => {
    try {
      const source = str(m, 'tile_source');
      if (!source) throw new Error('No image is set');
      const a = (await res.animations(source)).get(str(m, 'animation'));
      if (!a) throw new Error(`No animation "${str(m, 'animation')}" in ${source}`);
      const sizes = await Promise.all(a.frames.map(async f => {
        const s = f.tile ?? f.trim ?? f.rect;
        const size = s ? [s.w, s.h] as [number, number] : await res.imageSize(f.image);
        if (size === null) throw new Error(`File not found: ${f.image}`);
        return size ?? ([1, 1] as [number, number]);
      }));
      return { playback: Math.max(0, PLAYBACK.indexOf(a.playback)), fps: a.fps, flipX: a.flipX, flipY: a.flipY, sizes, frames: a.frames };
    } catch (e) {
      problems[i] = (e as Error).message;
      return { playback: 0, fps: 0, flipX: false, flipY: false, sizes: [], frames: [] };
    }
  }));
  const looks = await Promise.all(emitters.map(async m => {
    const path = str(m, 'material');
    // A missing file is the business of the check for broken references.
    const look = path ? await lookOf(res, path).catch(() => undefined) : undefined;
    const values = look && attributeValues(m);
    return look && { ...look, ...(values && { values }) };
  }));
  const specs = animations.map(({ frames: _, ...a }) => a);
  let hash = 0;
  for (const c of root.src + JSON.stringify(specs)) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) | 0;
  return {
    info: { path, version: String(hash), ...lengthOf(emitters), emitters: emitters.map((m, i) => ({ key: keys[i], blend: str(m, 'blend_mode', 'BLEND_MODE_ALPHA').replace('BLEND_MODE_', ''), frames: animations[i].frames, ...(looks[i] && { look: looks[i] }) })) },
    animations: specs, problems,
  };
}

/** An effect that loops never ends: its length covers one round, and the last particles of it. */
function lengthOf(emitters: Message[]): { length: number; loops: boolean } {
  const most = (m: Message, key: string) => {
    const p = property(m, 'properties', key)?.msg;
    return Math.max(0, ...pointsOf(p).map(q => q[1])) + Math.abs(num(p, 'spread'));
  };
  const length = Math.max(0, ...emitters.map(m => num(m, 'start_delay') + num(m, 'start_delay_spread') + num(m, 'duration') + num(m, 'duration_spread') + most(m, 'EMITTER_KEY_PARTICLE_LIFE_TIME')));
  return { length: Number(Math.max(0.5, Math.min(MAX_SECONDS, length)).toFixed(2)), loops: emitters.some(m => str(m, 'mode') === 'PLAY_MODE_LOOP') };
}
/** Going to a moment means simulating everything before it. */
export const MAX_SECONDS = 60;

/** Particles that Defold allows on screen at once in this project. */
export async function particleLimit(res: Resources): Promise<number> {
  const part = /^\[particle_fx\]([^[]*)/m.exec((await res.source.readText('/game.project')) ?? '')?.[1] ?? '';
  return Math.max(1, Math.min(16384, Number(/^max_particle_count\s*=\s*(\d+)/m.exec(part)?.[1] ?? 1024)));
}

/** One piece of a simulation, as `ParticleBridge.java` writes it. */
export interface ParticleChunk {
  first: number;
  /** The effect ends with the last frame here. */
  over: boolean;
  /** By frame, then by emitter: where its particles start in `data`, and how many there are. */
  frames: { offset: number; count: number }[][];
  data: DataView;
}
/** Four corners with x y z u v, and a color. */
export const PARTICLE_BYTES = 84;
export function readChunk(bytes: Uint8Array): ParticleChunk {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [first, count, emitters, over] = [0, 4, 8, 12].map(o => data.getInt32(o, true));
  let at = 16;
  const frames = Array.from({ length: count }, () => Array.from({ length: emitters }, () => {
    const n = data.getInt32(at, true);
    const entry = { offset: at + 4, count: n };
    at += 4 + n * PARTICLE_BYTES;
    return entry;
  }));
  return { first, over: !!over, frames, data };
}

// ---- curves

/** x, y and the direction of the curve there. */
export type CurvePoint = [number, number, number, number];
export const pointsOf = (property: Message | undefined): CurvePoint[] =>
  all(property, 'points').map(p => [num(p.msg, 'x'), num(p.msg, 'y'), num(p.msg, 't_x', 1), num(p.msg, 't_y')]);

/** Value of a curve at 0..1, the same way the engine calculates it. */
export function curveAt(points: CurvePoint[], x: number): number {
  if (!points.length) return 0;
  if (points.length === 1) {
    const [px, py, tx, ty] = points[0];
    return py + ((x - px) * ty) / (tx || 1);
  }
  let i = 0;
  while (i < points.length - 2 && !(x >= points[i][0] && x < points[i + 1][0])) i++;
  const [a, b] = [points[i], points[i + 1]];
  const dx = b[0] - a[0] || 1e-6;
  const t = (x - a[0]) / dx;
  const [t0, t1] = [(dx * a[3]) / (a[2] || 1e-6), (dx * b[3]) / (b[2] || 1e-6)];
  return (2 * t ** 3 - 3 * t ** 2 + 1) * a[1] + (t ** 3 - 2 * t ** 2 + t) * t0 + (-2 * t ** 3 + 3 * t ** 2) * b[1] + (t ** 3 - t ** 2) * t1;
}

const property = (m: Message, list: string, key: string) => all(m, list).find(p => scalarOrKey(p.msg) === key);
const scalarOrKey = (m: Message | undefined) => {
  const f = get(m, 'key');
  return f ? scalarOf(m!, f) : '';
};

/** Changes a curve and touches only the numbers that differ. */
/** Without `points` only the spread changes. */
export function setCurve(text: string, path: Path, list: string, key: string, given: CurvePoint[] | undefined, spread?: number): string {
  const at = resolve(parse(text.replace(/\r\n/g, '\n')), FX, path);
  if (!at) throw new Error('The selected object is no longer in the file');
  const float = (n: number) => formatFloat(Number(n.toFixed(6)) + 0);
  const body = (p: CurvePoint) => ['x', 'y', 't_x', 't_y'].map((n, i) => `${n}: ${float(p[i])}\n`).join('');
  const index = all(at.msg, list).findIndex(p => scalarOrKey(p.msg) === key);
  const known = index < 0 ? [] : pointsOf(all(at.msg, list)[index].msg);
  const points: CurvePoint[] = given ?? (known.length ? known : [[0, 0, 1, 0]]);
  if (index < 0)
    return applyOp(text, FX, { op: 'add', path, name: list, body: `key: ${key}\n${points.map(p => `points {\n${body(p).replace(/^/gm, '  ').trimEnd()}\n}\n`).join('')}${spread ? `spread: ${float(spread)}\n` : ''}` });
  const old = all(at.msg, list)[index].msg!;
  const was = pointsOf(old);
  const own: Path = [...path, list, index];
  const ops: Op[] = [];
  points.forEach((p, i) => {
    if (!was[i]) ops.push({ op: 'add', path: own, name: 'points', body: body(p) });
    else ['x', 'y', 't_x', 't_y'].forEach((n, c) => Math.abs(was[i][c] - p[c]) > 1e-6 && ops.push({ op: 'set', path: [...own, 'points', i], names: [n], value: Number(p[c].toFixed(6)) + 0 }));
  });
  for (let i = was.length - 1; i >= points.length; i--) ops.push({ op: 'remove', path: [...own, 'points', i] });
  if (spread !== undefined && Math.abs(num(old, 'spread') - spread) > 1e-6) ops.push({ op: 'set', path: own, names: ['spread'], value: spread });
  return applyOps(text, FX, ops);
}

/** Gives an emitter a new size at its start; a curve keeps its form. */
export function resizeEmitter(text: string, path: Path, size: Partial<Record<'X' | 'Y' | 'Z', number>>): string {
  for (const [axis, value] of Object.entries(size)) {
    const at = resolve(readText(text), FX, path);
    if (!at) throw new Error('The selected object is no longer in the file');
    const key = `EMITTER_KEY_SIZE_${axis}`;
    const points = pointsOf(property(at.msg, 'properties', key)?.msg);
    const now = curveAt(points, 0);
    const f = value / now;
    const next: CurvePoint[] = !points.length ? [[0, value, 1, 0]] : Math.abs(now) > 1e-6 ? points.map(([x, y, tx, ty]) => [x, y * f, tx, ty * f]) : points.map(([x, y, tx, ty]) => [x, y + value, tx, ty]);
    text = setCurve(text, path, 'properties', key, next);
  }
  return text;
}

// ---- the effect as a tree

/** Keys of nodes with these ids: the same id again gets a number. */
function nodeKeys(ids: string[], under = ''): string[] {
  const seen = new Map<string, number>();
  return ids.map(id => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return `${under}/${id}${n > 1 ? '#' + n : ''}`;
  });
}
const vec = (m: Message | undefined): [number, number, number] => [num(m, 'x'), num(m, 'y'), num(m, 'z')];
const place = (m: Message): Transform => {
  const r = sub(m, 'rotation');
  return { p: vec(sub(m, 'position')), r: [num(r, 'x'), num(r, 'y'), num(r, 'z'), num(r, 'w', 1)], s: [1, 1, 1] };
};
const typeOf = (m: Message, prefix: string) => {
  const f = get(m, 'type');
  return f ? rawOf(m, f).replace(prefix, '').toLowerCase() : '';
};
const start = (m: Message, key: string) => curveAt(pointsOf(property(m, 'properties', key)?.msg), 0);
const modifierName = (type: string) => (type ? type[0].toUpperCase() + type.slice(1) : 'Modifier');

function modifiers(m: Message, path: Path, key: string): SceneNode[] {
  const list = all(m, 'modifiers');
  const count = new Map<string, number>();
  const names = list.map(f => {
    const name = modifierName(f.msg ? typeOf(f.msg, 'MODIFIER_TYPE_') : '');
    const n = (count.get(name) ?? 0) + 1;
    count.set(name, n);
    return n > 1 ? `${name} ${n}` : name;
  });
  return list.flatMap((f, i): SceneNode[] => {
    if (!f.msg) return [];
    const type = typeOf(f.msg, 'MODIFIER_TYPE_');
    return [{
      key: `${key}/~${names[i]}`, id: names[i], kind: 'node', type: 'modifier', t: place(f.msg), path: [...path, 'modifiers', i], sig: signature(f.msg, []), children: [],
      visual: { kind: 'modifier', modifier: type, negative: start(f.msg, 'MODIFIER_KEY_MAGNITUDE') < 0, ...(/radial|vortex/.test(type) && { reach: start(f.msg, 'MODIFIER_KEY_MAX_DISTANCE') }) },
    }];
  });
}

export async function buildParticles(res: Resources, root: Message, self: string): Promise<{ nodes: SceneNode[]; particles: ParticleInfo }> {
  const { info, problems } = await readParticles(res, root, self);
  const nodes = all(root, 'emitters').filter(f => f.msg).map((f, i): SceneNode => {
    const m = f.msg!;
    const key = info.emitters[i].key;
    return {
      key, id: str(m, 'id'), kind: 'node', type: 'emitter', t: place(m), path: ['emitters', i], sig: signature(m, ['modifiers']),
      visual: { kind: 'emitter', shape: typeOf(m, 'EMITTER_TYPE_'), size: [start(m, 'EMITTER_KEY_SIZE_X'), start(m, 'EMITTER_KEY_SIZE_Y'), start(m, 'EMITTER_KEY_SIZE_Z')], ...(info.emitters[i].look && { look: info.emitters[i].look }) },
      ...((problems[i] || (str(m, 'id') && /#\d+$/.test(key))) && { error: problems[i] ?? `Duplicate id "${str(m, 'id')}"` }),
      children: modifiers(m, ['emitters', i], key),
    };
  });
  return { nodes: [...nodes, ...modifiers(root, [], '')], particles: info };
}

// ---- changes

const quote = (s: string) => encodeString(s);
const readText = (text: string) => parse(text.replace(/\r\n/g, '\n'));
const isEmitter = (path: Path) => path[path.length - 2] === 'emitters';
/** The list of modifiers that belongs to a selection: the emitter's, or the one of the whole effect. */
export const modifierOwner = (path: Path | undefined): Path => (path?.[0] === 'emitters' ? path.slice(0, 2) : []);

function uniqueId(root: Message, wanted: string): string {
  const taken = new Set(all(root, 'emitters').map(f => str(f.msg, 'id')));
  if (!taken.has(wanted)) return wanted;
  const stem = wanted.replace(/\d+$/, '');
  let n = 1;
  while (taken.has(stem + n)) n++;
  return stem + n;
}
const curve = (key: string, y: number) => `key: ${key}\npoints {\n  x: 0.0\n  y: ${formatFloat(y)}\n}\n`;
const block = (name: string, body: string) => `${name} {\n${body.replace(/^(?=.)/gm, '  ')}}\n`;

/** The new item's place; ids are what the outline calls it. */
export interface Added {
  text: string;
  paths: Path[];
}
export function addEmitter(text: string, type: string, at?: number[]): Added {
  const root = readText(text);
  const values: [string, number][] = [
    ['SPAWN_RATE', 50], ['SIZE_X', type === 'EMITTER_TYPE_2DCONE' || type === 'EMITTER_TYPE_CONE' ? 8 : 100], ['SIZE_Y', type === 'EMITTER_TYPE_BOX' ? 100 : 12], ['PARTICLE_LIFE_TIME', 2],
    ['PARTICLE_SPEED', 100], ['PARTICLE_SIZE', 20], ['PARTICLE_RED', 1], ['PARTICLE_GREEN', 1], ['PARTICLE_BLUE', 1], ['PARTICLE_ALPHA', 1],
  ];
  const position = ['x', 'y'].flatMap((a, i) => (at?.[i] ? [`${a}: ${formatFloat(at[i])}\n`] : [])).join('');
  const body = [
    `id: ${quote(uniqueId(root, 'emitter'))}\nmode: PLAY_MODE_LOOP\nduration: 1.0\nspace: EMISSION_SPACE_WORLD\n`,
    position && block('position', position),
    'tile_source: "/builtins/graphics/particle_blob.tilesource"\nanimation: "anim"\nmaterial: "/builtins/materials/particlefx.material"\nblend_mode: BLEND_MODE_ADD\nmax_particle_count: 128\n',
    `type: ${type}\n`,
    ...values.map(([k, v]) => block('properties', curve('EMITTER_KEY_' + k, v))),
    ...['SCALE', 'RED', 'GREEN', 'BLUE'].map(k => block('particle_properties', curve('PARTICLE_KEY_' + k, 1))),
    // Fades in quickly and out slowly.
    block('particle_properties', `key: PARTICLE_KEY_ALPHA\n${[[0, 0, 0.0995, 0.995], [0.1, 1, 1, 0], [1, 0, 0.6, -0.8]].map(p => block('points', ['x', 'y', 't_x', 't_y'].map((n, i) => `${n}: ${formatFloat(p[i])}\n`).join(''))).join('')}`),
  ].join('');
  return { text: applyOp(text, FX, { op: 'add', path: [], name: 'emitters', body }), paths: [['emitters', all(root, 'emitters').length]] };
}
export function addModifier(text: string, owner: Path, type: string): Added {
  const kind = type.replace('MODIFIER_TYPE_', '');
  const far = kind === 'RADIAL' || kind === 'VORTEX';
  const body = `type: ${type}\nuse_direction: 0\n${block('properties', curve('MODIFIER_KEY_MAGNITUDE', { ACCELERATION: -100, DRAG: 1 }[kind] ?? 100))}${far ? block('properties', curve('MODIFIER_KEY_MAX_DISTANCE', 1000)) : ''}`;
  return append(text, owner, 'modifiers', [body]);
}
function append(text: string, owner: Path, name: string, bodies: string[]): Added {
  const at = resolve(readText(text), FX, owner);
  if (!at) throw new Error('The selected object is no longer in the file');
  const first = all(at.msg, name).length;
  return {
    text: applyOps(text, FX, bodies.map((body): Op => ({ op: 'add', path: owner, name, body }))),
    paths: bodies.map((_, i) => [...owner, name, first + i]),
  };
}

export function renameEmitter(text: string, path: Path, id: string): string {
  if (!isEmitter(path)) throw new Error('Modifiers have no id');
  if (!id) throw new Error('Id cannot be empty');
  const root = readText(text);
  if (all(root, 'emitters').some((f, i) => i !== path[1] && str(f.msg, 'id') === id)) throw new Error(`Id "${id}" is already used`);
  return applyOp(text, FX, { op: 'set', path, names: ['id'], value: id });
}
export function removeItems(text: string, paths: Path[]): string {
  const list = paths.filter(p => !paths.some(o => o.length < p.length && o.every((v, i) => v === p[i])));
  // From the end, so that the places of the others stay valid.
  list.sort((a, b) => Number(b[b.length - 1]) - Number(a[a.length - 1]));
  return applyOps(text, FX, list.map((path): Op => ({ op: 'remove', path })));
}

export type ParticleClip = { kind: 'emitters' | 'modifiers'; id: string; body: string }[];
export function copyItems(text: string, paths: Path[]): ParticleClip {
  const root = readText(text);
  const kind = paths.some(isEmitter) ? 'emitters' : 'modifiers';
  return paths.filter(p => p[p.length - 2] === kind).flatMap(p => {
    const at = resolve(root, FX, p);
    return at ? [{ kind, id: str(at.msg, 'id'), body: bodyOf(at.msg) }] : [];
  });
}
export function pasteItems(text: string, clip: ParticleClip, target: Path | undefined): Added {
  if (!clip.length) return { text, paths: [] };
  if (clip[0].kind === 'modifiers') return append(text, modifierOwner(target), 'modifiers', clip.map(c => c.body));
  const paths: Path[] = [];
  let out = text;
  for (const c of clip) {
    const body = applyOp(c.body, 'dmParticleDDF.Emitter', { op: 'set', path: [], names: ['id'], value: uniqueId(readText(out), c.id) });
    const added = append(out, [], 'emitters', [body]);
    out = added.text;
    paths.push(...added.paths);
  }
  return { text: out, paths };
}
/** Emitters are drawn in the order of the file. */
export function moveItem(text: string, path: Path, by: -1 | 1): Added {
  const [owner, name, index] = [path.slice(0, -2), String(path[path.length - 2]), Number(path[path.length - 1])];
  const at = resolve(readText(text), FX, owner);
  const list = all(at?.msg, name);
  const [a, b] = by < 0 ? [index - 1, index] : [index, index + 1];
  if (!at || !list[a]?.msg || !list[b]?.msg) return { text, paths: [path] };
  const lines = text.includes('\r\n');
  const src = lines ? text.replace(/\r\n/g, '\n') : text;
  const [x, y] = [list[a], list[b]];
  const out = src.slice(0, x.start) + src.slice(y.start, y.end) + src.slice(x.end, y.start) + src.slice(x.start, x.end) + src.slice(y.end);
  return { text: lines ? out.replace(/\n/g, '\r\n') : out, paths: [[...owner, name, index + by]] };
}
/** Moves a modifier to another emitter, or to the whole effect. */
export function moveModifier(text: string, path: Path, target: Path | null): Added {
  if (isEmitter(path)) throw new Error('Emitters cannot be put into each other');
  const owner = modifierOwner(target ?? undefined);
  if (JSON.stringify(owner) === JSON.stringify(path.slice(0, -2))) return { text, paths: [path] };
  const clip = copyItems(text, [path]);
  const added = append(text, owner, 'modifiers', clip.map(c => c.body));
  return { text: removeItems(added.text, [path]), paths: added.paths };
}
