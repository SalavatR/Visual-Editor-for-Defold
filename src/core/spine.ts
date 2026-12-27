// Reads Spine 4.x JSON skeletons and calculates what one looks like at a moment of an
// animation. Written from the description of the file format; it does not use the Spine Runtimes.

type Json = Record<string, any>;
/** Column vectors (a, c) and (b, d), origin (x, y). */
export interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  x: number;
  y: number;
}
interface Bone {
  name: string;
  parent: number;
  length: number;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  shearY: number;
  inherit: string;
}
interface Slot {
  name: string;
  bone: number;
  color: number[];
  dark?: number[];
  attachment?: string;
  blend: string;
}
export interface Skeleton {
  bones: Bone[];
  slots: Slot[];
  boneIndex: Map<string, number>;
  slotIndex: Map<string, number>;
  skins: Map<string, Json>;
  animations: Map<string, Json>;
  constraints: { kind: 'ik' | 'transform'; order: number; data: Json }[];
  version: string;
  /** Features of the file that the preview leaves out. */
  unsupported: string[];
}
/** Triangles of one attachment. UVs are 0..1 over the whole image, v down. */
export interface SpinePart {
  region: string;
  positions: number[];
  uvs: number[];
  indices: number[];
  color: number[];
  /** The second color of a slot, which replaces black. */
  dark?: number[];
  blend: string;
}

const hex = (s: string | undefined): number[] => (s ? [0, 2, 4, 6].map(i => (i < s.length ? parseInt(s.slice(i, i + 2), 16) / 255 : 1)) : [1, 1, 1, 1]);
const RAD = Math.PI / 180;

export const parseSkeleton = (text: string): Skeleton => skeletonOf(JSON.parse(text) as Json);

export function skeletonOf(j: Json): Skeleton {
  if (!Array.isArray(j.bones)) throw new Error('Not a Spine skeleton');
  const version = String(j.skeleton?.spine ?? '');
  if (/^[123]\./.test(version)) throw new Error(`Spine ${version} files cannot be shown, only 4.x`);
  const boneIndex = new Map<string, number>(j.bones.map((b: Json, i: number) => [b.name, i]));
  const slots: Json[] = j.slots ?? [];
  const skins = Array.isArray(j.skins) ? j.skins : Object.entries(j.skins ?? {}).map(([name, attachments]) => ({ name, attachments }));
  return {
    version,
    bones: j.bones.map((b: Json): Bone => ({
      name: b.name, parent: b.parent === undefined ? -1 : boneIndex.get(b.parent) ?? -1, length: b.length ?? 0, x: b.x ?? 0, y: b.y ?? 0, rotation: b.rotation ?? 0,
      scaleX: b.scaleX ?? 1, scaleY: b.scaleY ?? 1, shearX: b.shearX ?? 0, shearY: b.shearY ?? 0, // The runtime of 4.2 knows only the new name of this field, also in files that use the old one.
      inherit: b.inherit ?? (/^4\.[01]\b/.test(version) ? b.transform : undefined) ?? 'normal',
    })),
    slots: slots.map((s): Slot => ({ name: s.name, bone: boneIndex.get(s.bone) ?? 0, color: hex(s.color), ...(s.dark && { dark: hex(s.dark).slice(0, 3) }), attachment: s.attachment, blend: s.blend ?? 'normal' })),
    boneIndex, slotIndex: new Map(slots.map((s, i) => [s.name, i])),
    skins: new Map(skins.map((s: Json) => [s.name, s])),
    animations: new Map(Object.entries((j.animations ?? {}) as Json)),
    constraints: (['ik', 'transform'] as const).flatMap(kind => ((j[kind] ?? []) as Json[]).map(data => ({ kind, order: data.order ?? 0, data }))).sort((a, b) => a.order - b.order),
    unsupported: [...(j.path?.length ? ['path constraints'] : []), ...(j.physics?.length ? ['physics'] : [])],
  };
}

const regionOf = (key: string, a: Json): string => a.path ?? a.name ?? key;
const sequenceName = (path: string, s: Json, index: number) => path + String((s.start ?? 1) + Math.max(0, Math.min((s.count ?? 1) - 1, index))).padStart(s.digits ?? 0, '0');

/** Names of all images the skeleton can show. */
export function regions(skeleton: Skeleton): string[] {
  const out = new Set<string>();
  for (const skin of skeleton.skins.values())
    for (const slot of Object.values((skin.attachments ?? {}) as Json))
      for (const [key, a] of Object.entries(slot as Json)) {
        if (!['region', 'mesh', 'linkedmesh'].includes(a.type ?? 'region')) continue;
        const name = regionOf(key, a);
        if (a.sequence) for (let i = 0; i < (a.sequence.count ?? 1); i++) out.add(sequenceName(name, a.sequence, i));
        else out.add(name);
      }
  return [...out];
}

// ---- timelines -------------------------------------------------------------

/** Value of a bezier curve given by absolute points, at time x. */
function bezier(x: number, x0: number, y0: number, c: number[], x1: number, y1: number): number {
  const at = (t: number, p0: number, p1: number, p2: number, p3: number) => {
    const u = 1 - t;
    return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
  };
  let [low, high] = [0, 1];
  for (let i = 0; i < 18; i++) {
    const mid = (low + high) / 2;
    if (at(mid, x0, c[0], c[2], x1) < x) low = mid;
    else high = mid;
  }
  return at((low + high) / 2, y0, c[1], c[3], y1);
}
/** The key frame in effect, or undefined before the first one. */
function frameAt(frames: Json[], time: number): number | undefined {
  let found: number | undefined;
  for (let i = 0; i < frames.length && (frames[i].time ?? 0) <= time + 1e-6; i++) found = i;
  return found;
}
/** Channel number `channel` of a timeline; undefined before its first key. */
function sample(frames: Json[] | undefined, time: number, value: (f: Json) => number, channel = 0): number | undefined {
  if (!frames) return undefined;
  const i = frameAt(frames, time);
  if (i === undefined) return undefined;
  const [f, next] = [frames[i], frames[i + 1]];
  const from = value(f);
  if (!next || f.curve === 'stepped') return from;
  const [t0, t1] = [f.time ?? 0, next.time ?? 0];
  const to = value(next);
  if (Array.isArray(f.curve) && f.curve.length >= channel * 4 + 4) return bezier(time, t0, from, f.curve.slice(channel * 4, channel * 4 + 4), t1, to);
  return from + ((to - from) * (time - t0)) / (t1 - t0 || 1);
}

export interface AnimationInfo {
  name: string;
  duration: number;
  events: { name: string; time: number }[];
}
export interface BoneInfo {
  name: string;
  depth: number;
}
/** Every bone right after the one it hangs on, or its siblings; files only have parents somewhere before their children. */
function boneTree(bones: Bone[]): BoneInfo[] {
  const below = new Map<number, number[]>();
  bones.forEach((b, i) => below.set(b.parent, [...(below.get(b.parent) ?? []), i]));
  const walk = (parent: number, depth: number): BoneInfo[] => (below.get(parent) ?? []).flatMap(i => [{ name: bones[i].name, depth }, ...walk(i, depth + 1)]);
  return walk(-1, 0);
}
/** What there is to choose from in a skeleton. */
export function contents(s: Skeleton): { animations: AnimationInfo[]; skins: string[]; skin: string; bones: number; slots: number; version: string; tree: BoneInfo[]; empty?: string } {
  const skins = [...s.skins.keys()];
  const filled = (name: string) => Object.keys((s.skins.get(name)?.attachments ?? {}) as Json).length > 0;
  return {
    animations: [...s.animations].map(([name, a]) => ({ name, duration: duration(a), events: ((a.events ?? []) as Json[]).map(e => ({ name: String(e.name), time: e.time ?? 0 })) })),
    // Next to other skins, the default one has only what they share.
    skins, skin: skins.find(s => s !== 'default' && filled(s)) ?? skins[0] ?? '',
    bones: s.bones.length, slots: s.slots.length, version: s.version,
    tree: boneTree(s.bones),
    empty: skins.find(n => n !== 'default' && !filled(n)),
  };
}
/** Finds the images of a skeleton in its atlas; folders in a name are optional. */
export function matchRegions<T>(regions: string[], images: Map<string, T>): { frames: Record<string, T>; missing: string[] } {
  const found = regions.map(r => [r, images.get(r) ?? images.get(r.replace(/^.*\//, ''))] as const);
  return { frames: Object.fromEntries(found.filter(f => f[1])) as Record<string, T>, missing: found.filter(f => !f[1]).map(f => f[0]) };
}

export function duration(animation: Json | undefined): number {
  let end = 0;
  const visit = (v: unknown) => {
    if (Array.isArray(v)) for (const f of v) end = Math.max(end, (f as Json)?.time ?? 0);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  visit(animation);
  return end;
}

// ---- bones -----------------------------------------------------------------

const multiply = (p: Matrix, m: Matrix): Matrix => ({
  a: p.a * m.a + p.b * m.c, b: p.a * m.b + p.b * m.d, c: p.c * m.a + p.d * m.c, d: p.c * m.b + p.d * m.d,
  x: p.a * m.x + p.b * m.y + p.x, y: p.c * m.x + p.d * m.y + p.y,
});
function invert(m: Matrix): Matrix | undefined {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return undefined;
  const [a, b, c, d] = [m.d / det, -m.b / det, -m.c / det, m.a / det];
  return { a, b, c, d, x: -(a * m.x + b * m.y), y: -(c * m.x + d * m.y) };
}
const rotation = (angle: number): Matrix => ({ a: Math.cos(angle), b: -Math.sin(angle), c: Math.sin(angle), d: Math.cos(angle), x: 0, y: 0 });

function localMatrix(b: Bone, turn = b.rotation): Matrix {
  const [x, y] = [(turn + b.shearX) * RAD, (turn + 90 + b.shearY) * RAD];
  return { a: Math.cos(x) * b.scaleX, b: Math.cos(y) * b.scaleY, c: Math.sin(x) * b.scaleX, d: Math.sin(y) * b.scaleY, x: b.x, y: b.y };
}
function worldMatrix(b: Bone, p: Matrix | undefined): Matrix {
  const local = localMatrix(b);
  if (!p) return local;
  const full = multiply(p, local);
  const at = { x: full.x, y: full.y };
  switch (b.inherit) {
    case 'onlyTranslation':
      return { ...local, ...at };
    case 'noRotationOrReflection': {
      // Keep how much the parent stretches along its axes, but not where the axes point.
      const angle = Math.atan2(p.c, p.a);
      const sx = Math.hypot(p.a, p.c);
      const sy = sx ? Math.abs(p.a * p.d - p.b * p.c) / sx : Math.hypot(p.b, p.d);
      return { ...multiply(multiply(multiply(rotation(angle), { a: sx, b: 0, c: 0, d: sy, x: 0, y: 0 }), rotation(-angle)), local), ...at };
    }
    case 'noScale':
    case 'noScaleOrReflection': {
      // The bone's own direction, turned by the parent but not stretched.
      const [cos, sin] = [Math.cos(b.rotation * RAD), Math.sin(b.rotation * RAD)];
      const angle = Math.atan2(p.c * cos + p.d * sin, p.a * cos + p.b * sin);
      const flip = b.inherit === 'noScale' && p.a * p.d - p.b * p.c < 0 ? -1 : 1;
      const axes = rotation(angle);
      return { ...multiply({ ...axes, b: axes.b * flip, d: axes.d * flip }, localMatrix(b, 0)), ...at };
    }
    default:
      return full;
  }
}

class Pose {
  world: Matrix[] = [];
  constructor(private s: Skeleton, private bones: Bone[]) {
    // Parents always come before their children in the file.
    bones.forEach((b, i) => (this.world[i] = worldMatrix(b, this.world[b.parent])));
  }
  /** Puts a bone elsewhere and takes everything attached to it along. */
  move(index: number, next: Matrix) {
    const inverse = invert(this.world[index]);
    this.world[index] = next;
    if (!inverse) return;
    const change = multiply(next, inverse);
    const moved = new Set([index]);
    for (let i = index + 1; i < this.bones.length; i++)
      if (moved.has(this.bones[i].parent)) {
        moved.add(i);
        this.world[i] = multiply(change, this.world[i]);
      }
  }
  private turn(index: number, angle: number, stretch = 1) {
    const w = this.world[index];
    const r = multiply(rotation(angle), { ...w, a: w.a * stretch, c: w.c * stretch, x: 0, y: 0 });
    this.move(index, { ...r, x: w.x, y: w.y });
  }

  ik(data: Json, mix: number, bend: number, stretch: boolean, compress: boolean) {
    const target = this.world[this.s.boneIndex.get(data.target) ?? -1];
    const chain = ((data.bones ?? []) as string[]).map(n => this.s.boneIndex.get(n) ?? -1);
    if (!target || !mix || chain.includes(-1)) return;
    const wrap = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
    const [first, second] = chain;
    const w = this.world[first];
    const toTarget = Math.atan2(target.y - w.y, target.x - w.x);
    const distance = Math.hypot(target.x - w.x, target.y - w.y);
    if (second === undefined) {
      const length = this.bones[first].length * Math.hypot(w.a, w.c);
      const fits = length > 0 && ((compress && distance < length) || (stretch && distance > length));
      return this.turn(first, wrap(toTarget - Math.atan2(w.c, w.a)) * mix, fits ? 1 + (distance / length - 1) * mix : 1);
    }
    // Two bones and the line to the target form a triangle with known sides.
    const joint = this.world[second];
    const upper = Math.hypot(joint.x - w.x, joint.y - w.y);
    const lower = this.bones[second].length * Math.hypot(joint.a, joint.c);
    if (!upper || !lower) return;
    const mirrored = w.a * w.d - w.b * w.c < 0 ? -1 : 1;
    const cos = Math.max(-1, Math.min(1, (upper * upper + distance * distance - lower * lower) / (2 * upper * distance || 1)));
    this.turn(first, wrap(toTarget - Math.acos(cos) * bend * mirrored - Math.atan2(joint.y - w.y, joint.x - w.x)) * mix);
    const now = this.world[second];
    this.turn(second, wrap(Math.atan2(target.y - now.y, target.x - now.x) - Math.atan2(now.c, now.a)) * mix);
  }

  transform(data: Json, mix: Record<string, number>) {
    const t = this.world[this.s.boneIndex.get(data.target) ?? -1];
    if (!t) return;
    const at = multiply(t, { a: 1, b: 0, c: 0, d: 1, x: data.x ?? 0, y: data.y ?? 0 });
    const mirrored = t.a * t.d - t.b * t.c < 0 ? -1 : 1;
    for (const name of (data.bones ?? []) as string[]) {
      const index = this.s.boneIndex.get(name) ?? -1;
      const w = this.world[index];
      if (!w) continue;
      const wrap = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
      const goal = Math.atan2(t.c, t.a) + (data.rotation ?? 0) * RAD * mirrored;
      let next = multiply(rotation(wrap(data.relative ? goal : goal - Math.atan2(w.c, w.a)) * mix.rotate), { ...w, x: 0, y: 0 });
      const scale = (own: number, other: number, m: number, offset: number) => (!m || !own ? 1 : data.relative ? 1 + (other - 1 + offset) * m : 1 + (other / own + offset / own - 1) * m);
      const [kx, ky] = [scale(Math.hypot(w.a, w.c), Math.hypot(t.a, t.c), mix.scaleX, data.scaleX ?? 0), scale(Math.hypot(w.b, w.d), Math.hypot(t.b, t.d), mix.scaleY, data.scaleY ?? 0)];
      next = { a: next.a * kx, b: next.b * ky, c: next.c * kx, d: next.d * ky, x: w.x + (data.relative ? at.x : at.x - w.x) * mix.x, y: w.y + (data.relative ? at.y : at.y - w.y) * mix.y };
      this.move(index, next);
    }
  }
}

// ---- drawing ---------------------------------------------------------------

/** The skeleton at `time` of an animation, back to front. Without an animation: its setup pose. */
export function pose(s: Skeleton, skinName: string, animationName: string, time: number): SpinePart[] {
  const animation = s.animations.get(animationName);
  const skin = s.skins.get(skinName);
  const fallback = s.skins.get('default');
  const attachment = (slot: string, key: string): { a: Json; skin: string } | undefined => {
    for (const k of [skin, fallback]) if (k?.attachments?.[slot]?.[key]) return { a: k.attachments[slot][key], skin: k.name };
    return undefined;
  };

  const bones = s.bones.map(b => {
    const t = animation?.bones?.[b.name] as Record<string, Json[]> | undefined;
    if (!t) return b;
    const pair = (both: string, axis: 'x' | 'y', def: number) => sample(t[both], time, f => f[axis] ?? def, axis === 'x' ? 0 : 1) ?? sample(t[both + axis], time, f => f.value ?? def) ?? def;
    const inherit = t.inherit && frameAt(t.inherit, time);
    return {
      ...b, rotation: b.rotation + (sample(t.rotate, time, f => f.value ?? 0) ?? 0), x: b.x + pair('translate', 'x', 0), y: b.y + pair('translate', 'y', 0),
      scaleX: b.scaleX * pair('scale', 'x', 1), scaleY: b.scaleY * pair('scale', 'y', 1), shearX: b.shearX + pair('shear', 'x', 0), shearY: b.shearY + pair('shear', 'y', 0),
      ...(inherit !== undefined && { inherit: t.inherit[inherit].inherit ?? 'normal' }),
    };
  });
  const p = new Pose(s, bones);
  for (const { kind, data } of s.constraints) {
    if (data.skin && !skin?.[kind]?.includes(data.name)) continue;
    const frames = animation?.[kind]?.[data.name] as Json[] | undefined;
    if (kind === 'ik') {
      const key = frames && frameAt(frames, time);
      const now = key === undefined ? data : frames![key];
      p.ik(data, sample(frames, time, f => f.mix ?? 1) ?? data.mix ?? 1, now.bendPositive === false ? -1 : 1, !!now.stretch, !!now.compress);
    } else {
      const get = (name: string, fallbackName: string | undefined, channel: number) => {
        const of = (f: Json) => f[name] ?? (fallbackName ? f[fallbackName] : undefined) ?? 1;
        return sample(frames, time, of, channel) ?? of(data);
      };
      p.transform(data, { rotate: get('mixRotate', undefined, 0), x: get('mixX', undefined, 1), y: get('mixY', 'mixX', 2), scaleX: get('mixScaleX', undefined, 3), scaleY: get('mixScaleY', 'mixScaleX', 4) });
    }
  }

  const out: SpinePart[] = [];
  let clip: { triangles: number[][]; end: string } | undefined;
  for (const index of drawOrder(s, animation?.drawOrder ?? animation?.draworder, time)) {
    const slot = s.slots[index];
    const lines = animation?.slots?.[slot.name] as Record<string, Json[]> | undefined;
    const key = lines?.attachment && frameAt(lines.attachment, time);
    const name: string | undefined = key === undefined ? slot.attachment : lines!.attachment[key].name;
    const found = name ? attachment(slot.name, name) : undefined;
    if (found && name) {
      const { a } = found;
      const type = a.type ?? 'region';
      // Linked meshes borrow the shape of another mesh, and by default its animation.
      let shape = found;
      let shapeKey = name;
      for (let hops = 0; shape.a.type === 'linkedmesh' && hops < 8; hops++) {
        const source = s.skins.get(shape.a.skin ?? 'default')?.attachments?.[shape.a.slot ?? slot.name]?.[shape.a.parent];
        if (!source) break;
        shapeKey = shape.a.parent;
        shape = { a: source, skin: shape.a.skin ?? 'default' };
      }
      const moves = a.type === 'linkedmesh' && a.timelines === false ? { skin: found.skin, key: name } : { skin: shape.skin, key: shapeKey };
      const special = animation?.attachments?.[moves.skin]?.[slot.name]?.[moves.key] as Record<string, Json[]> | undefined;
      const world = p.world[slot.bone];
      if (type === 'clipping') clip = { triangles: triangulate(vertices(a, a.vertexCount * 2, world, p.world, special?.deform, time)), end: a.end ?? '' };
      else if (type === 'region' || shape.a.type === 'mesh') {
        const color = slotColor(slot, lines, time).map((v, i) => v * hex(a.color)[i]);
        let region = regionOf(name, a);
        if (a.sequence) region = sequenceName(region, a.sequence, sequenceIndex(a.sequence, animation?.attachments?.[found.skin]?.[slot.name]?.[name]?.sequence, time));
        const dark = slot.dark && { dark: darkColor(slot.dark, lines, time) };
        const part: SpinePart = type === 'region'
          ? { region, ...regionShape(a, world), color, ...dark, blend: slot.blend }
          : { region, positions: vertices(shape.a, shape.a.uvs.length, world, p.world, special?.deform, time), uvs: shape.a.uvs, indices: shape.a.triangles, color, ...dark, blend: slot.blend };
        if (color[3] > 0) out.push(clip ? clipPart(part, clip.triangles) : part);
      }
    }
    if (clip && clip.end === slot.name) clip = undefined;
  }
  return out.filter(part => part.indices.length);
}

function slotColor(slot: Slot, lines: Record<string, Json[]> | undefined, time: number): number[] {
  if (!lines) return slot.color;
  const channel = (i: number) => {
    const from = (frames: Json[] | undefined, field: string) => sample(frames, time, f => hex(f[field])[i], i);
    if (i === 3) return from(lines.rgba, 'color') ?? from(lines.rgba2, 'light') ?? sample(lines.alpha, time, f => f.value ?? 1);
    return from(lines.rgba, 'color') ?? from(lines.rgb, 'color') ?? from(lines.rgba2, 'light') ?? from(lines.rgb2, 'light');
  };
  return slot.color.map((v, i) => Math.min(1, Math.max(0, channel(i) ?? v)));
}

function darkColor(dark: number[], lines: Record<string, Json[]> | undefined, time: number): number[] {
  return dark.map((v, i) => {
    // The channels of the light color come first in the curves.
    const from = (frames: Json[] | undefined, before: number) => sample(frames, time, f => hex(f.dark)[i], before + i);
    return Math.min(1, Math.max(0, from(lines?.rgba2, 4) ?? from(lines?.rgb2, 3) ?? v));
  });
}

function regionShape(a: Json, w: Matrix) {
  const [cos, sin] = [Math.cos((a.rotation ?? 0) * RAD), Math.sin((a.rotation ?? 0) * RAD)];
  const [hw, hh] = [((a.width ?? 0) / 2) * (a.scaleX ?? 1), ((a.height ?? 0) / 2) * (a.scaleY ?? 1)];
  const positions = [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]].flatMap(([x, y]) => {
    const [lx, ly] = [(a.x ?? 0) + x * cos - y * sin, (a.y ?? 0) + x * sin + y * cos];
    return [w.a * lx + w.b * ly + w.x, w.c * lx + w.d * ly + w.y];
  });
  return { positions, uvs: [0, 0, 1, 0, 1, 1, 0, 1], indices: [0, 3, 2, 0, 2, 1] };
}

/** World positions of a mesh or clipping polygon. `size` is the number of coordinates without weights. */
function vertices(a: Json, size: number, own: Matrix, world: Matrix[], deform: Json[] | undefined, time: number): number[] {
  const source: number[] = a.vertices;
  const offsets = deformAt(deform, time);
  const at = (i: number) => offsets?.(i) ?? 0;
  const out: number[] = [];
  if (source.length === size) {
    for (let i = 0; i < size; i += 2) {
      const [x, y] = [source[i] + at(i), source[i + 1] + at(i + 1)];
      out.push(own.a * x + own.b * y + own.x, own.c * x + own.d * y + own.y);
    }
    return out;
  }
  // Weighted: a count, then bone, x, y and weight for each influence.
  for (let i = 0, k = 0; i < source.length; ) {
    let [x, y] = [0, 0];
    for (let n = source[i++]; n > 0; n--, i += 4, k += 2) {
      const w = world[source[i]];
      const [lx, ly, weight] = [source[i + 1] + at(k), source[i + 2] + at(k + 1), source[i + 3]];
      if (!w) continue;
      x += (w.a * lx + w.b * ly + w.x) * weight;
      y += (w.c * lx + w.d * ly + w.y) * weight;
    }
    out.push(x, y);
  }
  return out;
}
function deformAt(frames: Json[] | undefined, time: number): ((i: number) => number) | undefined {
  const at = frames && frameAt(frames, time);
  if (!frames || at === undefined) return undefined;
  const value = (f: Json | undefined, i: number): number => f?.vertices?.[i - (f.offset ?? 0)] ?? 0;
  const [f, next] = [frames[at], frames[at + 1]];
  if (!next || f.curve === 'stepped') return i => value(f, i);
  const [t0, t1] = [f.time ?? 0, next.time ?? 0];
  const mix = Array.isArray(f.curve) ? bezier(time, t0, 0, f.curve, t1, 1) : (time - t0) / (t1 - t0 || 1);
  return i => value(f, i) + (value(next, i) - value(f, i)) * mix;
}

function sequenceIndex(s: Json, frames: Json[] | undefined, time: number): number {
  const at = frames && frameAt(frames, time);
  if (!frames || at === undefined) return s.setup ?? 0;
  // A key without a delay keeps the one before it.
  const delay = frames.slice(0, at + 1).reduce((d, f) => f.delay ?? d, 0);
  const f = frames[at];
  const count = s.count ?? 1;
  const mode: string = f.mode ?? 'hold';
  let i = (f.index ?? 0) + (mode === 'hold' || !delay ? 0 : Math.floor((time - (f.time ?? 0)) / delay + 1e-4));
  if (/^loop/.test(mode)) i %= count;
  else if (/^pingpong/.test(mode)) {
    const cycle = Math.max(1, count * 2 - 2);
    i %= cycle;
    if (i >= count) i = cycle - i;
  }
  i = Math.min(i, count - 1);
  return /Reverse$/.test(mode) ? count - 1 - i : i;
}

function drawOrder(s: Skeleton, frames: Json[] | undefined, time: number): number[] {
  const plain = s.slots.map((_, i) => i);
  const at = frames && frameAt(frames, time);
  const offsets = at === undefined ? undefined : (frames![at].offsets as { slot: string; offset: number }[] | undefined);
  if (!offsets) return plain;
  // Listed slots go to their own place plus an offset, the others fill the gaps in order.
  const out: (number | undefined)[] = plain.map(() => undefined);
  const moved = new Set<number>();
  for (const o of offsets) {
    const i = s.slotIndex.get(o.slot);
    if (i === undefined) continue;
    moved.add(i);
    out[i + o.offset] = i;
  }
  const rest = plain.filter(i => !moved.has(i));
  return out.map(i => i ?? rest.shift()!).filter(i => i !== undefined);
}

// ---- clipping --------------------------------------------------------------

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Cuts a simple polygon into counterclockwise triangles by clipping ears. */
export function triangulate(points: number[]): number[][] {
  let list = Array.from({ length: points.length / 2 }, (_, i) => [points[i * 2], points[i * 2 + 1]]);
  const area = list.reduce((n, [x, y], i) => n + x * list[(i + 1) % list.length][1] - y * list[(i + 1) % list.length][0], 0);
  if (area < 0) list.reverse();
  const out: number[][] = [];
  while (list.length > 3) {
    const n = list.length;
    const ear = list.findIndex(([x, y], i) => {
      const [[px, py], [nx, ny]] = [list[(i + n - 1) % n], list[(i + 1) % n]];
      if (cross(px, py, x, y, nx, ny) <= 0) return false;
      return !list.some(([qx, qy], k) => k !== i && k !== (i + n - 1) % n && k !== (i + 1) % n && cross(px, py, x, y, qx, qy) >= 0 && cross(x, y, nx, ny, qx, qy) >= 0 && cross(nx, ny, px, py, qx, qy) >= 0);
    });
    const i = Math.max(0, ear);
    if (ear >= 0) out.push([...list[(i + n - 1) % n], ...list[i], ...list[(i + 1) % n]]);
    list = list.filter((_, k) => k !== i);
  }
  if (list.length === 3) out.push(list.flat());
  return out;
}

function clipPart(part: SpinePart, clips: number[][]): SpinePart {
  const out: SpinePart = { ...part, positions: [], uvs: [], indices: [] };
  for (let i = 0; i < part.indices.length; i += 3)
    for (const c of clips) {
      let polygon = part.indices.slice(i, i + 3).map(k => [part.positions[k * 2], part.positions[k * 2 + 1], part.uvs[k * 2], part.uvs[k * 2 + 1]]);
      for (let e = 0; e < 6 && polygon.length; e += 2) {
        const [ax, ay, bx, by] = [c[e], c[e + 1], c[(e + 2) % 6], c[(e + 3) % 6]];
        const side = (p: number[]) => cross(ax, ay, bx, by, p[0], p[1]);
        polygon = polygon.flatMap((p, k) => {
          const q = polygon[(k + 1) % polygon.length];
          const [sp, sq] = [side(p), side(q)];
          const keep = sp >= 0 ? [p] : [];
          return sp >= 0 !== sq >= 0 ? [...keep, p.map((v, n) => v + ((q[n] - v) * sp) / (sp - sq))] : keep;
        });
      }
      const base = out.positions.length / 2;
      for (const v of polygon) {
        out.positions.push(v[0], v[1]);
        out.uvs.push(v[2], v[3]);
      }
      for (let k = 2; k < polygon.length; k++) out.indices.push(base, base + k - 1, base + k);
    }
  return out;
}
