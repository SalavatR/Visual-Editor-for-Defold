// Reads binary skeletons (.skel) of Spine 4.2 into the structure of the JSON export, so that
// everything else works with both. Written from the layout of the file; no Spine Runtimes are used.

type Json = Record<string, any>;

const INHERIT = ['normal', 'onlyTranslation', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'];
const BLEND = ['normal', 'additive', 'multiply', 'screen'];
const MODES = ['hold', 'once', 'loop', 'pingpong', 'onceReverse', 'loopReverse', 'pingpongReverse'];
const byte = (n: number) => n.toString(16).padStart(2, '0');

class Input {
  private at = 0;
  private view: DataView;
  private utf8 = new TextDecoder();
  strings: string[] = [];
  constructor(private data: Uint8Array) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  }
  get left() {
    return this.data.length - this.at;
  }
  byte() {
    return this.view.getUint8(this.at++);
  }
  bool() {
    return this.byte() !== 0;
  }
  float() {
    this.at += 4;
    // As short as the number was, to keep the JSON small.
    return Number(this.view.getFloat32(this.at - 4).toPrecision(8));
  }
  floats(n: number) {
    return Array.from({ length: n }, () => this.float());
  }
  int32() {
    this.at += 4;
    return this.view.getInt32(this.at - 4);
  }
  int(): number {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const b = this.byte();
      value |= (b & 127) << shift;
      if (!(b & 128)) break;
    }
    return value >>> 0;
  }
  signed() {
    const v = this.int();
    return (v >>> 1) ^ -(v & 1);
  }
  list<T>(read: (i: number) => T, n = this.int()): T[] {
    if (n > this.data.length) throw new Error('The file is damaged');
    return Array.from({ length: n }, (_, i) => read(i));
  }
  string(): string | undefined {
    const n = this.int();
    if (!n) return undefined;
    if (n - 1 > this.left) throw new Error('The file is damaged');
    this.at += n - 1;
    return this.utf8.decode(this.data.subarray(this.at - n + 1, this.at));
  }
  /** A string from the shared list. */
  ref(): string | undefined {
    const n = this.int();
    return n ? this.strings[n - 1] : undefined;
  }
  color(channels = 4) {
    return Array.from({ length: channels }, () => byte(this.byte())).join('');
  }
}

/** Whether data is a binary skeleton rather than JSON. */
export const isSkel = (path: string) => /\.skel$/i.test(path);

export function readSkel(data: Uint8Array): Json {
  try {
    return read(new Input(data));
  } catch (e) {
    if (e instanceof RangeError) throw new Error('The file is damaged or incomplete');
    throw e;
  }
}

function read(o: Input): Json {
  o.int32(), o.int32();
  const version = o.string() ?? '';
  if (!/^4\.2\b/.test(version)) throw new Error(/^\d+\.\d+/.test(version) ? `Binary skeletons of Spine ${version} cannot be shown, only of 4.2` : 'Not a binary Spine skeleton');
  const [x, y, width, height, referenceScale] = o.floats(5);
  const extra = o.bool();
  const skeleton: Json = { spine: version, x, y, width, height, referenceScale };
  if (extra) Object.assign(skeleton, { fps: o.float(), images: o.string(), audio: o.string() });
  o.strings = o.list(() => o.string() ?? '');

  const bones: Json[] = o.list(i => {
    const name = o.string();
    const parent = i ? o.int() : undefined;
    const [rotation, bx, by, scaleX, scaleY, shearX, shearY, length] = o.floats(8);
    const bone: Json = { name, parent, rotation, x: bx, y: by, scaleX, scaleY, shearX, shearY, length, inherit: INHERIT[o.int()], skin: o.bool() };
    if (extra) Object.assign(bone, { color: o.color(), icon: o.string(), visible: o.bool() });
    return bone;
  });
  const boneName = (i: number): string => bones[i]?.name;
  for (const b of bones) if (b.parent !== undefined) b.parent = boneName(b.parent);

  const slots: Json[] = o.list(() => {
    const slot: Json = { name: o.string(), bone: boneName(o.int()), color: o.color() };
    // The first of the four bytes is not used.
    const dark = o.color();
    if (dark !== 'ffffffff') slot.dark = dark.slice(2);
    slot.attachment = o.ref();
    slot.blend = BLEND[o.int()];
    if (extra) slot.visible = o.bool();
    return slot;
  });
  const slotName = (i: number): string => slots[i]?.name;
  const names = () => o.list(() => boneName(o.int()));

  const ik: Json[] = o.list(() => {
    const c: Json = { name: o.string(), order: o.int(), bones: names(), target: boneName(o.int()) };
    const f = o.byte();
    Object.assign(c, { skin: !!(f & 1), bendPositive: !!(f & 2), compress: !!(f & 4), stretch: !!(f & 8), uniform: !!(f & 16) });
    c.mix = f & 32 ? (f & 64 ? o.float() : 1) : 0;
    c.softness = f & 128 ? o.float() : 0;
    return c;
  });
  const transform: Json[] = o.list(() => {
    const c: Json = { name: o.string(), order: o.int(), bones: names(), target: boneName(o.int()) };
    let f = o.byte();
    Object.assign(c, { skin: !!(f & 1), local: !!(f & 2), relative: !!(f & 4) });
    ['rotation', 'x', 'y', 'scaleX', 'scaleY'].forEach((k, i) => (c[k] = f & (8 << i) ? o.float() : 0));
    f = o.byte();
    c.shearY = f & 1 ? o.float() : 0;
    ['mixRotate', 'mixX', 'mixY', 'mixScaleX', 'mixScaleY', 'mixShearY'].forEach((k, i) => (c[k] = f & (2 << i) ? o.float() : 0));
    return c;
  });
  const path: Json[] = o.list(() => {
    const c: Json = { name: o.string(), order: o.int(), skin: o.bool(), bones: names(), target: slotName(o.int()) };
    const f = o.byte();
    c.positionMode = ['fixed', 'percent'][f & 1];
    c.spacingMode = ['length', 'fixed', 'percent', 'proportional'][(f >> 1) & 3];
    c.rotateMode = ['tangent', 'chain', 'chainScale'][(f >> 3) & 3];
    c.rotation = f & 128 ? o.float() : 0;
    for (const k of ['position', 'spacing', 'mixRotate', 'mixX', 'mixY']) c[k] = o.float();
    return c;
  });
  const physics: Json[] = o.list(() => {
    const c: Json = { name: o.string(), order: o.int(), bone: boneName(o.int()) };
    let f = o.byte();
    c.skin = !!(f & 1);
    ['x', 'y', 'rotate', 'scaleX', 'shearX'].forEach((k, i) => (c[k] = f & (2 << i) ? o.float() : 0));
    c.limit = f & 64 ? o.float() : 5000;
    c.fps = o.byte();
    for (const k of ['inertia', 'strength', 'damping']) c[k] = o.float();
    // The file holds one divided by the mass.
    c.mass = f & 128 ? 1 / o.float() : 1;
    for (const k of ['wind', 'gravity']) c[k] = o.float();
    f = o.byte();
    ['inertia', 'strength', 'damping', 'mass', 'wind', 'gravity', 'mix'].forEach((k, i) => (c[k + 'Global'] = !!(f & (1 << i))));
    c.mix = f & 128 ? o.float() : 1;
    return c;
  });

  // ---- skins

  const skins: Json[] = [];
  const linked: Json[] = [];
  const vertices = (weighted: boolean) => {
    const count = o.int();
    if (!weighted) return { count, list: o.floats(count * 2) };
    const list: number[] = [];
    for (let i = 0; i < count; i++) {
      const n = o.int();
      list.push(n);
      for (let k = 0; k < n; k++) list.push(o.int(), ...o.floats(3));
    }
    return { count, list };
  };
  const attachment = (key: string): Json => {
    const f = o.byte();
    const name = f & 8 ? o.ref() : key;
    const own = name === key ? {} : { name };
    const color = () => {
      if (extra) o.color();
    };
    const look = () => ({
      ...own, ...(f & 16 && { path: o.ref() }), ...(f & 32 && { color: o.color() }),
      ...(f & 64 && { sequence: { count: o.int(), start: o.int(), digits: o.int(), setup: o.int() } }),
    });
    switch (f & 7) {
      case 0: {
        const a: Json = { ...look(), rotation: f & 128 ? o.float() : 0 };
        for (const k of ['x', 'y', 'scaleX', 'scaleY', 'width', 'height']) a[k] = o.float();
        return a;
      }
      case 1: {
        const v = vertices(!!(f & 16));
        color();
        return { type: 'boundingbox', ...own, vertexCount: v.count, vertices: v.list };
      }
      case 2: {
        const a: Json = { type: 'mesh', ...look(), hull: o.int() };
        const v = vertices(!!(f & 128));
        a.uvs = o.floats(v.count * 2);
        a.triangles = o.list(() => o.int(), (v.count * 2 - a.hull - 2) * 3);
        a.vertices = v.list;
        if (extra) Object.assign(a, { edges: o.list(() => o.int()), width: o.float(), height: o.float() });
        return a;
      }
      case 3: {
        const a: Json = { type: 'linkedmesh', ...look(), timelines: !!(f & 128), skin: o.int(), parent: o.ref() };
        linked.push(a);
        if (extra) Object.assign(a, { width: o.float(), height: o.float() });
        return a;
      }
      case 4: {
        const v = vertices(!!(f & 64));
        const lengths = o.floats(Math.floor(v.count / 3));
        color();
        return { type: 'path', ...own, closed: !!(f & 16), constantSpeed: !!(f & 32), vertexCount: v.count, vertices: v.list, lengths };
      }
      case 5: {
        const [rotation, px, py] = o.floats(3);
        color();
        return { type: 'point', ...own, rotation, x: px, y: py };
      }
      case 6: {
        const end = slotName(o.int());
        const v = vertices(!!(f & 16));
        color();
        return { type: 'clipping', ...own, end, vertexCount: v.count, vertices: v.list };
      }
      default:
        throw new Error('The file is damaged');
    }
  };
  const attachments = (count: number) => Object.fromEntries(o.list(() => [slotName(o.int()), Object.fromEntries(o.list(() => {
    const key = o.ref() ?? '';
    return [key, attachment(key)];
  }))], count));
  const shared = o.int();
  if (shared) skins.push({ name: 'default', attachments: attachments(shared) });
  o.list(() => {
    const skin: Json = { name: o.string() };
    if (extra) skin.color = o.color();
    skin.bones = names();
    for (const [k, all] of Object.entries({ ik, transform, path, physics })) skin[k] = o.list(() => all[o.int()]?.name);
    skin.attachments = attachments(o.int());
    skins.push(skin);
  });
  for (const a of linked) a.skin = skins[a.skin]?.name;

  const events: [string, Json][] = o.list(() => {
    const name = o.string() ?? '';
    const e: Json = { int: o.signed(), float: o.float(), string: o.string(), audio: o.string() };
    if (e.audio) Object.assign(e, { volume: o.float(), balance: o.float() });
    return [name, e];
  });

  // ---- animations

  /** Keys with a curve to the next one, over `n` channels. */
  const keys = (key: () => Json, n: number): Json[] => {
    const count = o.int();
    o.int();
    const out: Json[] = [];
    for (let i = 0; i < count; i++) {
      out.push({ time: o.float(), ...key() });
      if (!i) continue;
      const kind = o.byte();
      if (kind === 1) out[i - 1].curve = 'stepped';
      else if (kind === 2) out[i - 1].curve = o.floats(n * 4);
    }
    return out;
  };
  const values = (...fields: string[]) => keys(() => Object.fromEntries(fields.map(f => [f, o.float()])), fields.length);
  /** Several timelines of one thing, by name. */
  const lines = (read: (kind: number) => [string, Json[]]) => Object.fromEntries(o.list(() => read(o.byte())));
  const plain = (key: () => Json): Json[] => o.list(() => ({ time: o.float(), ...key() }));

  const animations = Object.fromEntries(o.list(() => {
    const name = o.string() ?? '';
    const a: Json = {};
    o.int();
    a.slots = Object.fromEntries(o.list(() => [slotName(o.int()), lines(kind => {
      switch (kind) {
        case 0: return ['attachment', plain(() => ({ name: o.ref() ?? null }))];
        case 1: return ['rgba', keys(() => ({ color: o.color() }), 4)];
        case 2: return ['rgb', keys(() => ({ color: o.color(3) }), 3)];
        case 3: return ['rgba2', keys(() => ({ light: o.color(), dark: o.color(3) }), 7)];
        case 4: return ['rgb2', keys(() => ({ light: o.color(3), dark: o.color(3) }), 6)];
        case 5: return ['alpha', keys(() => ({ value: o.byte() / 255 }), 1)];
        default: throw new Error('The file is damaged');
      }
    })]));
    a.bones = Object.fromEntries(o.list(() => [boneName(o.int()), lines(kind => {
      if (kind === 10) return ['inherit', plain(() => ({ inherit: INHERIT[o.byte()] }))];
      const line = ['rotate', 'translate', 'translatex', 'translatey', 'scale', 'scalex', 'scaley', 'shear', 'shearx', 'sheary'][kind];
      if (!line) throw new Error('The file is damaged');
      return [line, /^(translate|scale|shear)$/.test(line) ? values('x', 'y') : values('value')];
    })]));
    a.ik = Object.fromEntries(o.list(() => {
      const target = ik[o.int()]?.name;
      const count = o.int();
      o.int();
      const out: Json[] = [];
      for (let i = 0; i < count; i++) {
        const f = o.byte();
        out.push({ time: o.float(), mix: f & 1 ? (f & 2 ? o.float() : 1) : 0, softness: f & 4 ? o.float() : 0, bendPositive: !!(f & 8), compress: !!(f & 16), stretch: !!(f & 32) });
        if (i && f & 64) out[i - 1].curve = 'stepped';
        else if (i && f & 128) out[i - 1].curve = o.floats(8);
      }
      return [target, out];
    }));
    a.transform = Object.fromEntries(o.list(() => [transform[o.int()]?.name, values('mixRotate', 'mixX', 'mixY', 'mixScaleX', 'mixScaleY', 'mixShearY')]));
    a.path = Object.fromEntries(o.list(() => [path[o.int()]?.name, lines(kind => (kind === 2 ? ['mix', values('mixRotate', 'mixX', 'mixY')] : [['position', 'spacing'][kind], values('value')]))]));
    // Without a name, a timeline is for all constraints.
    a.physics = Object.fromEntries(o.list(() => [physics[o.int() - 1]?.name ?? '', lines(kind => (kind === 8 ? ['reset', plain(() => ({}))] : [['inertia', 'strength', 'damping', '', 'mass', 'wind', 'gravity', 'mix'][kind], values('value')]))]));
    a.attachments = Object.fromEntries(o.list(() => [skins[o.int()]?.name, Object.fromEntries(o.list(() => [slotName(o.int()), Object.fromEntries(o.list(() => {
      const key = o.ref() ?? '';
      const kind = o.byte();
      if (kind === 1) return [key, { sequence: plain(() => {
        const both = o.int32();
        return { mode: MODES[both & 15], index: both >> 4, delay: o.float() };
      }) }];
      const count = o.int();
      o.int();
      const deform: Json[] = [{ time: o.float() }];
      for (let i = 0; i < count; i++) {
        const n = o.int();
        if (n) Object.assign(deform[i], { offset: o.int(), vertices: o.floats(n) });
        if (i === count - 1) break;
        deform.push({ time: o.float() });
        const curve = o.byte();
        if (curve === 1) deform[i].curve = 'stepped';
        else if (curve === 2) deform[i].curve = o.floats(4);
      }
      return [key, { deform }];
    }))]))]));
    a.drawOrder = plain(() => {
      const offsets = o.list(() => ({ slot: slotName(o.int()), offset: o.int() | 0 }));
      return offsets.length ? { offsets } : {};
    });
    a.events = plain(() => {
      const [event, def] = events[o.int()] ?? ['', {}];
      const e: Json = { name: event, int: o.signed(), float: o.float(), string: o.string() ?? def.string };
      if (def.audio) Object.assign(e, { volume: o.float(), balance: o.float() });
      return e;
    });
    for (const k of Object.keys(a)) if (!(Array.isArray(a[k]) ? a[k].length : Object.keys(a[k]).length)) delete a[k];
    return [name, a];
  }));
  if (o.left) throw new Error('The file has more data than expected');
  // Everything left out is undefined here and missing in the text.
  return { skeleton, bones, slots, ik, transform, path, physics, skins, events: Object.fromEntries(events), animations };
}
