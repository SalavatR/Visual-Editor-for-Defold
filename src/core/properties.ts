import { all, bool, get, Message, num, rawOf, scalarOf, str } from './textproto';
import { embeddedType, Path, resolve, Value } from './edit';
import { enumOf, extOf, extsFor, FieldDef, fieldDef, fieldsOf, ROOT_TYPES, schemaVersion } from './schema';
import { signature } from './compare';
import type { Inside } from './scene';
import { CurvePoint, pointsOf } from './particles';
import { Resources, ScriptProperty } from './resources';
import { parse } from './textproto';

export type FieldView = {
  name: string;
  label: string;
  /** Whether the file has an explicit value. */
  set: boolean;
  /** Differs from the template or the default layout. */
  overridden?: boolean;
  /** Its name when two versions are compared. */
  mark?: string;
  help?: string;
  color?: boolean;
  /** Several objects are selected, and they differ here. For vectors: in which numbers. */
  mixed?: boolean | boolean[];
} & (
  | { kind: 'number' | 'int'; value: number; def: number; each?: number[] }
  | { kind: 'bool'; value: boolean; def: boolean }
  | { kind: 'string' | 'text'; value: string; def: string; suggestions?: string[] }
  | { kind: 'resource'; value: string; def: string; exts: string[] }
  | { kind: 'enum'; value: string; def: string; options: [string, string][] }
  | { kind: 'vector'; components: string[]; value: number[]; def: number[]; axes?: string; each?: number[][] }
  | { kind: 'rotation'; value: number[]; each?: number[][] }
  | { kind: 'message'; section: Section }
  | { kind: 'list'; items: Value[]; item: 'number' | 'int' | 'string' | 'resource' | 'enum'; exts?: string[]; options?: [string, string][] }
  | { kind: 'messages'; items: Section[] }
  /** Not in the format of the Defold in use. */
  | { kind: 'unknown'; value: string }
  /** A value over time. `spread` is missing where the format has none. */
  | { kind: 'curve'; list: string; key: string; points: CurvePoint[]; spread?: number; mixedSpread?: boolean; each?: { points: CurvePoint[]; spread?: number }[] }
);
/** What a sound component plays. */
export interface SoundInfo {
  path: string;
  gain: number;
  pan: number;
  speed: number;
  loop: boolean;
}
export interface Section {
  title: string;
  path: Path;
  /** The other selected objects: what is changed here applies to them as well. */
  also?: Path[];
  fields: FieldView[];
  mark?: string;
  sound?: SoundInfo;
  /** Fingerprint of what the form does not show, such as the cells of a tile map. */
  rest?: string;
  script?: { props: (ScriptProperty & { override?: string; mixed?: boolean; each?: string[] })[]; componentId?: string; instance?: string };
}

const VECTORS: Record<string, string[]> = {
  'dmMath.Point3': ['x', 'y', 'z'],
  'dmMath.Vector3': ['x', 'y', 'z'],
  'dmMath.Vector3One': ['x', 'y', 'z'],
  'dmMath.Vector4': ['x', 'y', 'z', 'w'],
  'dmMath.Vector4One': ['x', 'y', 'z', 'w'],
  'dmMath.Vector4WOne': ['x', 'y', 'z', 'w'],
  'dmMath.Quat': ['x', 'y', 'z', 'w'],
};
/** Shown elsewhere in the UI, or not editable by hand. */
const HIDDEN: Record<string, string[]> = {
  'dmGameObjectDDF.CollectionDesc': ['instances', 'collection_instances', 'embedded_instances'],
  'dmGameObjectDDF.PrototypeDesc': ['components', 'embedded_components'],
  'dmGameObjectDDF.InstanceDesc': ['children', 'scale', 'component_properties'],
  'dmGameObjectDDF.EmbeddedInstanceDesc': ['children', 'scale', 'component_properties', 'data'],
  'dmGameObjectDDF.CollectionInstanceDesc': ['scale', 'instance_properties'],
  'dmGameObjectDDF.ComponentDesc': ['properties'],
  'dmGameObjectDDF.EmbeddedComponentDesc': ['type', 'data'],
  'dmGameSystemDDF.TileLayer': ['cell'],
  'dmGuiDDF.SceneDesc': ['nodes', 'layouts'],
  'dmGameSystemDDF.Atlas': ['images', 'animations'],
  'dmGameSystemDDF.AtlasAnimation': ['images'],
  'dmParticleDDF.ParticleFX': ['emitters', 'modifiers'],
  'dmParticleDDF.Emitter': ['properties', 'particle_properties', 'modifiers'],
  'dmParticleDDF.Modifier': ['properties'],
};

/** Superseded fields, shown only in files that still use them. */
const LEGACY: Record<string, string[]> = {
  'dmGameSystemDDF.SpriteDesc': ['tile_set'],
  'dmGameSystemDDF.LabelDesc': ['scale'],
  'dmModelDDF.ModelDesc': ['material', 'textures'],
  'dmGuiDDF.SceneDesc': ['spine_scenes'],
};

const label = (name: string) => {
  const s = name.replace(/^(scale)3$/, '$1').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/_/g, ' ');
  return s[0].toUpperCase() + s.slice(1);
};
const options = (ref: string): [string, string][] =>
  enumOf(ref).map(([v, text]) => {
    if (text !== v) return [v, text];
    // Strip the prefix shared by all values: BLEND_MODE_ALPHA -> Alpha
    const names = enumOf(ref).map(e => e[0]);
    let cut = names.length > 1 ? names[0].split('_').length - 1 : 0;
    while (cut > 0 && !names.every(n => n.startsWith(names[0].split('_').slice(0, cut).join('_') + '_'))) cut--;
    return [v, label(v.split('_').slice(cut).join('_').toLowerCase())];
  });

function view(msg: Message, type: string, path: Path, def: FieldDef): FieldView {
  const field = get(msg, def.name);
  const base = { name: def.name, label: label(def.name), set: !!field };
  const ref = def.ref ?? '';
  if (def.repeated) {
    if (def.type === 'message')
      return {
        ...base, kind: 'messages',
        items: all(msg, def.name).flatMap((f, i) => (f.msg ? [section(f.msg, ref, [...path, def.name, i], itemTitle(f.msg, def.name, i))] : [])),
      };
    const item = def.resource ? 'resource' : def.type === 'string' ? 'string' : def.type === 'enum' ? 'enum' : def.type === 'float' ? 'number' : 'int';
    return {
      ...base, kind: 'list', item,
      items: all(msg, def.name).map(f => (item === 'number' || item === 'int' ? Number(rawOf(msg, f)) : scalarOf(msg, f))),
      ...(item === 'resource' && { exts: extsFor(type, def.name) }),
      ...(item === 'enum' && { options: options(ref) }),
    };
  }
  switch (def.type) {
    case 'message': {
      // The fourth component of GUI vectors is unused; alpha has a field of its own.
      const components = type === 'dmGuiDDF.NodeDesc' && def.name !== 'slice9' ? VECTORS[ref]?.slice(0, def.name === 'size' ? 2 : 3) : VECTORS[ref];
      if (!components) return { ...base, kind: 'message', section: section(field?.msg ?? parse(''), ref, [...path, def.name, 0], base.label) };
      const defaults = components.map(c => Number(fieldDef(ref, c)?.default ?? 0));
      const value = components.map((c, i) => num(field?.msg, c, defaults[i]));
      if (ref === 'dmMath.Quat') return { ...base, kind: 'rotation', value };
      return { ...base, kind: 'vector', components, value, def: defaults, ...(/color|outline|shadow/.test(def.name) && components.length > 2 && ref.includes('Vector4') && { color: true }), ...(def.name === 'slice9' && { axes: 'LTRB' }) };
    }
    case 'enum':
      return { ...base, kind: 'enum', value: str(msg, def.name, String(def.default)), def: String(def.default), options: options(ref) };
    case 'bool':
      return { ...base, kind: 'bool', value: bool(msg, def.name, !!def.default), def: !!def.default };
    case 'string':
      return def.resource
        ? { ...base, kind: 'resource', value: str(msg, def.name, String(def.default)), def: String(def.default), exts: extsFor(type, def.name) }
        : { ...base, kind: def.name === 'text' ? 'text' : 'string', value: str(msg, def.name, String(def.default)), def: String(def.default) };
    default:
      // Numbers in the format, but only ever 0 or 1.
      if (/^(flip_(horizontal|vertical)|use_direction)$/.test(def.name)) return { ...base, kind: 'bool', value: num(msg, def.name) > 0, def: false };
      return { ...base, kind: /float|double/.test(def.type) ? 'number' : 'int', value: num(msg, def.name, Number(def.default)), def: Number(def.default) };
  }
}

export function itemTitle(m: Message, field: string, index: number): string {
  for (const k of ['id', 'name', 'sampler', 'image', 'input', 'key']) {
    const f = get(m, k);
    if (f && !f.msg) return scalarOf(m, f).replace(/^.*\//, '');
  }
  return `${label(field)} ${index + 1}`;
}

export function section(msg: Message, type: string, path: Path, title: string): Section {
  const hidden = [...(HIDDEN[type] ?? []), ...(LEGACY[type] ?? []).filter(n => !get(msg, n))];
  const unseen = type === 'dmGameSystemDDF.TileLayer' ? { rest: signature(msg, msg.fields.map(f => f.name).filter(n => n !== 'cell')) } : {};
  return { title, path, ...unseen, fields: fieldsOf(type).filter(f => !f.runtime && !hidden.includes(f.name)).map(f => view(msg, type, path, f)).concat(unknown(msg, type)) };
}

/** What the file has but the format does not: written by another version of Defold. */
function unknown(msg: Message, type: string): FieldView[] {
  const known = new Set(fieldsOf(type).map(f => f.name));
  if (!known.size) return [];
  const v = schemaVersion();
  const engine = type.startsWith('dm');
  return [...new Set(msg.fields.map(f => f.name))].filter(n => !known.has(n)).map(name => ({
    kind: 'unknown', name, label: label(name), set: true, value: all(msg, name).map(f => (f.msg ? '{ … }' : scalarOf(msg, f))).join(', '),
    help: `${engine ? `Defold${v && ` ${v}`} has no field "${name}" here` : `The editor does not know the field "${name}"`}. It stays in the file until you remove it.`,
  }));
}

function curves(msg: Message, list: string, keys: string, spread: boolean): FieldView[] {
  return enumOf(keys).filter(([k]) => !k.endsWith('_COUNT')).map(([key, text]): FieldView => {
    const own = all(msg, list).find(p => str(p.msg, 'key') === key)?.msg;
    return { kind: 'curve', name: key, label: text, set: !!own, list, key, points: pointsOf(own), ...(spread && { spread: num(own, 'spread') }) };
  });
}

function soundOf(m: Message): { sound?: SoundInfo } {
  const path = str(m, 'sound');
  return path ? { sound: { path, gain: num(m, 'gain', 1), pan: num(m, 'pan'), speed: num(m, 'speed', 1), loop: num(m, 'looping') > 0 } } : {};
}

const overrides = (m: Message | undefined) => new Map(all(m, 'properties').map(p => [str(p.msg, 'id'), str(p.msg, 'value')]));
const withOverrides = (props: ScriptProperty[], over: Map<string, string>) => props.map(p => ({ ...p, override: over.get(p.id) }));

/** Everything the properties panel shows for one node. */
export async function describe(res: Resources, root: Message, rootType: string, path: Path): Promise<Section[]> {
  const at = resolve(root, rootType, path);
  if (!at) return [];
  const { msg, type } = at;
  const spine = async (m: Message, s: Section) => {
    const names = await res.spine(str(m, 'spine_scene')).catch(() => undefined);
    for (const f of s.fields) if (names && f.kind === 'string' && /^(default_animation|skin)$/.test(f.name)) f.suggestions = f.name === 'skin' ? names.skins : names.animations;
  };
  const model = async (m: Message, s: Section) => {
    const field = s.fields.find(f => f.name === 'default_animation' && f.kind === 'string');
    const clips = field && str(m, 'animations') ? await res.clips(str(m, 'animations')).catch(() => undefined) : undefined;
    if (field && clips) Object.assign(field, { suggestions: clips.map(c => c.name) });
  };
  const out = [section(msg, type, path, path.length ? str(msg, 'id') || itemTitle(msg, String(path[path.length - 2]), Number(path[path.length - 1])) : 'File')];
  if (type === 'dmParticleDDF.Emitter') {
    out[0].fields.push(...curves(msg, 'properties', 'dmParticleDDF.EmitterKey', true), ...curves(msg, 'particle_properties', 'dmParticleDDF.ParticleKey', false));
    const source = str(msg, 'tile_source');
    const names = source ? await res.animations(source).catch(() => undefined) : undefined;
    for (const f of out[0].fields) if (f.name === 'animation' && f.kind === 'string' && names) f.suggestions = [...names.keys()];
  }
  if (type === 'dmParticleDDF.Modifier') {
    const kind = str(msg, 'type');
    out[0].title = label(kind.replace('MODIFIER_TYPE_', '').toLowerCase() || 'modifier');
    const far = /RADIAL|VORTEX/.test(kind);
    // Max distance has a spread in the format, but the engine does not use it.
    out[0].fields = out[0].fields.filter(f => far || kind.endsWith('DRAG') || f.name !== 'use_direction');
    out[0].fields.push(...curves(msg, 'properties', 'dmParticleDDF.ModifierKey', true).filter(f => far || f.name !== 'MODIFIER_KEY_MAX_DISTANCE').map(f => (f.name === 'MODIFIER_KEY_MAX_DISTANCE' ? { ...f, spread: undefined } : f)));
  }
  if (type === 'dmSoundDDF.SoundDesc') Object.assign(out[0], soundOf(msg));
  if (type === 'dmGameObjectDDF.ComponentDesc' && extOf(str(msg, 'component')) === 'sound') Object.assign(out[0], soundOf(await res.message(str(msg, 'component')).catch(() => parse(''))));
  if (type === 'Spine.SpineModelDesc') await spine(msg, out[0]);
  if (type === 'dmModelDDF.ModelDesc') await model(msg, out[0]);
  if (type === 'dmGameObjectDDF.EmbeddedComponentDesc') {
    const dataPath: Path = [...path, 'data', 0, '@'];
    const inner = resolve(root, rootType, dataPath);
    const kind = str(msg, 'type');
    if (inner && embeddedType(type, msg)) {
      const s = section(inner.msg, inner.type, dataPath, label(kind));
      if (kind === 'spinemodel') await spine(inner.msg, s);
      if (kind === 'model') await model(inner.msg, s);
      if (kind === 'sound') Object.assign(s, soundOf(inner.msg));
      if (kind === 'sprite') await suggestAnimations(res, inner.msg, s);
      out.push(s);
    }
  } else if (type === 'dmGameObjectDDF.ComponentDesc' && extOf(str(msg, 'component')) === 'script') {
    const props = await res.scriptProperties(str(msg, 'component'));
    if (props.length) out.push({ title: 'Script properties', path, fields: [], script: { props: withOverrides(props, overrides(msg)) } });
  } else if (type === 'dmGameObjectDDF.InstanceDesc') {
    // Script properties of the referenced object, overridden per instance.
    const proto = await res.message(str(msg, 'prototype')).catch(() => undefined);
    for (const c of all(proto, 'components')) {
      const file = str(c.msg, 'component');
      if (extOf(file) !== 'script') continue;
      const id = str(c.msg, 'id');
      const own = overrides(c.msg);
      const props = (await res.scriptProperties(file)).map(p => ({ ...p, value: own.get(p.id) ?? p.value }));
      const here = all(msg, 'component_properties').find(p => str(p.msg, 'id') === id)?.msg;
      if (props.length) out.push({ title: id, path, fields: [], script: { componentId: id, props: withOverrides(props, overrides(here)) } });
    }
  }
  return out;
}

const named = (m: Message | undefined, field: string, id: string) => all(m, field).find(f => str(f.msg, 'id') === id)?.msg;

/** The script properties of something in a referenced file, with what the open file overrides. */
export async function describeInside(res: Resources, root: Message, rootType: string, inside: Inside): Promise<Section[]> {
  const { path, instance, component } = inside;
  if (instance === undefined) {
    const sections = (await describe(res, root, rootType, path)).filter(s => s.script);
    return component === undefined ? sections : sections.filter(s => s.script!.componentId === component);
  }
  // From the open file inwards. What is further out wins, as when Defold builds the collection.
  let at = resolve(root, rootType, path)?.msg;
  const ids = instance.split('/');
  const layers: (Message | undefined)[] = [];
  for (let i = 0; i < ids.length && at; i++) {
    layers.push(named(at, 'instance_properties', ids.slice(i).join('/')));
    const file = await res.message(str(at, 'collection')).catch(() => undefined);
    at = i < ids.length - 1 ? named(file, 'collection_instances', ids[i]) : named(file, 'instances', ids[i]) ?? named(file, 'embedded_instances', ids[i]);
  }
  if (!at) return [];
  const data = get(at, 'data');
  const object = get(at, 'prototype') ? await res.message(str(at, 'prototype')).catch(() => undefined) : parse(data ? scalarOf(at, data) : '');
  const out: Section[] = [];
  for (const c of all(object, 'components')) {
    const [id, file] = [str(c.msg, 'id'), str(c.msg, 'component')];
    if (extOf(file) !== 'script' || (component !== undefined && id !== component)) continue;
    const below = [...layers.slice(1).map(l => named(l, 'properties', id)), named(at, 'component_properties', id), c.msg].map(overrides);
    const props = (await res.scriptProperties(file)).map(p => ({ ...p, value: below.find(o => o.has(p.id))?.get(p.id) ?? p.value }));
    if (props.length) out.push({ title: id, path, fields: [], script: { componentId: id, instance, props: withOverrides(props, overrides(named(layers[0], 'properties', id))) } });
  }
  return out;
}

async function suggestAnimations(res: Resources, sprite: Message, s: Section) {
  const texture = str(all(sprite, 'textures')[0]?.msg, 'texture') || str(sprite, 'tile_set');
  const frames = texture ? await res.frames(texture).catch(() => undefined) : undefined;
  for (const f of s.fields) if (f.name === 'default_animation' && f.kind === 'string' && frames) f.suggestions = [...frames.keys()];
}

/** Path of the document new components go into when `path` is selected. */
export function componentTarget(root: Message, rootType: string, path: Path | undefined): Path | undefined {
  if (rootType === ROOT_TYPES.go) return [];
  const i = path ? path.indexOf('embedded_instances') : -1;
  return i === 0 && path && resolve(root, rootType, path.slice(0, 2)) ? [...path.slice(0, 2), 'data', 0, '@'] : undefined;
}
