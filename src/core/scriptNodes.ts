// Resources as editor scripts see them: `editor.get`, `editor.tx.set`, `editor.tx.add` and the others, with the names that the Defold editor uses.
import { applyOp, applyOps, embeddedType, Path, resolve } from './edit';
import { eulerToQuat } from './gui';
import { goesToList, isSpineField, plainNode, setListed } from './spineNode';
import * as gui from './guiOps';
import * as scene from './sceneOps';
import { EMBEDDABLE, enumOf, extOf, FieldDef, fieldDef, fieldsOf, ROOT_TYPES } from './schema';
import { readMeta, readSettings, setSetting, splitList } from './settings';
import { all, decodeString, get as field, Message, num, parse, rawOf, scalarOf, str } from './textproto';

export type Lua = string | number | boolean | null | undefined | Lua[] | { [key: string]: Lua };
/** Something inside a file. An empty path is the file itself. */
export interface Node {
  file: string;
  path: Path;
}
export type Step =
  | { op: 'set'; path: Path; name: string; value: Lua }
  | { op: 'add'; path: Path; name: string; value: Lua }
  | { op: 'remove'; path: Path; name: string; child: Path }
  | { op: 'clear' | 'reset'; path: Path; name: string }
  | { op: 'reorder'; path: Path; name: string; children: Path[] };
/** What a property has: a value, or places of nodes. */
export type Got = { value: Lua } | { nodes: Path[] };

const COLLECTION = 'dmGameObjectDDF.CollectionDesc';
const PROTOTYPE = 'dmGameObjectDDF.PrototypeDesc';
const GUI = 'dmGuiDDF.SceneDesc';
const GUI_NODE = 'dmGuiDDF.NodeDesc';
const INSTANCES = ['instances', 'embedded_instances', 'collection_instances'];
const COMPONENTS = ['components', 'embedded_components'];

/** Names in scripts that are not those of the format, by type. */
const NAMES: Record<string, Record<string, string>> = {
  'dmGameObjectDDF.InstanceDesc': { path: 'prototype', scale: 'scale3' },
  'dmGameObjectDDF.EmbeddedInstanceDesc': { scale: 'scale3' },
  'dmGameObjectDDF.CollectionInstanceDesc': { path: 'collection', scale: 'scale3' },
  'dmGameObjectDDF.ComponentDesc': { path: 'component' },
  'dmGameSystemDDF.TileGrid': { tile_source: 'tile_set' },
  'dmGameSystemDDF.TileLayer': { visible: 'is_visible' },
  'dmPhysicsDDF.CollisionShape.Shape': { type: 'shape_type' },
};
const own = (type: string, name: string) => NAMES[type]?.[name] ?? name;
const shownName = (type: string, name: string) => Object.entries(NAMES[type] ?? {}).find(([, v]) => v === name)?.[0] ?? name;

const docOf = (text: string) => parse(text.replace(/\r\n/g, '\n'));
const isTable = (v: Lua): v is { [key: string]: Lua } => typeof v === 'object' && v !== null && !Array.isArray(v);
const listOf = (v: Lua, name: string): Lua[] => {
  if (Array.isArray(v)) return v;
  if (v === undefined || v === null || (isTable(v) && !Object.keys(v).length)) return [];
  throw new Error(`${name} has to be an array`);
};
const words = (v: string) => v.toLowerCase().replace(/_/g, '-');

function at(text: string, ext: string, path: Path): { msg: Message; type: string } {
  const found = resolve(docOf(text), ROOT_TYPES[ext] ?? '', path);
  if (!found) throw new Error('The node is no longer in the file');
  return found;
}
/** The settings of an embedded component are in a document of its own. */
function inner(type: string, msg: Message, path: Path): { msg: Message; type: string; path: Path } | undefined {
  const data = /\.Embedded(Component|Instance)Desc$/.test(type) ? field(msg, 'data') : undefined;
  return data && { msg: parse(decodeString(rawOf(msg, data))), type: embeddedType(type, msg), path: [...path, 'data', 0, '@'] };
}

const RAD = 180 / Math.PI;
function quatToEuler([x, y, z, w]: number[]): number[] {
  const l = Math.hypot(x, y, z, w) || 1;
  [x, y, z, w] = [x / l, y / l, z / l, w / l];
  const up = Math.max(-1, Math.min(1, 2 * (x * y + z * w)));
  const flat = Math.abs(up) > 0.9999999;
  return [
    flat ? 0 : Math.atan2(-2 * (y * z - x * w), 1 - 2 * (x * x + z * z)),
    flat ? Math.atan2(2 * (x * z + y * w), 1 - 2 * (x * x + y * y)) : Math.atan2(-2 * (x * z - y * w), 1 - 2 * (y * y + z * z)),
    Math.asin(up),
  ].map(r => Math.round(r * RAD * 1e4) / 1e4 + 0);
}

const isQuat = (def: FieldDef) => /Quat$/.test(def.ref ?? '');
/** The numbers of a vector; Point3 also has one that nobody uses. */
const partsOf = (def: FieldDef) => fieldsOf(def.ref ?? '').filter(f => f.name !== 'd');
const isVector = (def: FieldDef) => def.type === 'message' && !def.repeated && partsOf(def).length > 0 && partsOf(def).every(f => /^[xyzwrgba]$/.test(f.name));
/** Switches that are numbers in the format. */
const isSwitch = (def: FieldDef) => /^(is_visible|flip_(horizontal|vertical)|use_direction)$/.test(def.name);
/** Which numbers of a vector a script sees: a GUI keeps four for everything. */
const axesOf = (type: string, def: FieldDef) => {
  const names = partsOf(def).map(f => f.name);
  return type === GUI_NODE && !/color|outline|shadow|slice/.test(def.name) ? names.slice(0, 3) : names;
};

function readValue(msg: Message, type: string, def: FieldDef): Lua {
  if (def.repeated) return all(msg, def.name).map(f => (def.type === 'enum' ? words(scalarOf(msg, f)) : /string|bytes/.test(def.type) ? scalarOf(msg, f) : Number(scalarOf(msg, f))));
  if (isVector(def)) {
    const v = field(msg, def.name)?.msg;
    const fallback = def.name === 'scale3' && !v ? num(msg, 'scale', 1) : /^scale/.test(def.name) ? 1 : undefined;
    const numbers = partsOf(def).map(f => num(v, f.name, fallback ?? Number(f.default ?? 0)));
    return isQuat(def) ? quatToEuler(numbers) : numbers.slice(0, axesOf(type, def).length);
  }
  if (def.type === 'message') throw new Error(`${def.name} cannot be read as a value`);
  const raw = str(msg, def.name, String(def.default ?? ''));
  if (def.type === 'enum') return type === GUI_NODE && def.name === 'type' ? 'gui-node-' + words(raw) : words(raw);
  if (def.type === 'bool') return raw === 'true' || raw === '1';
  if (/string|bytes/.test(def.type)) return def.resource && !raw ? null : raw;
  return isSwitch(def) ? Number(raw) > 0 : Number(raw);
}

function enumValue(def: FieldDef, value: Lua): string {
  const wanted = String(value).replace(/^gui-node-/, '').replace(/-/g, '_').toUpperCase();
  const options = enumOf(def.ref ?? '').map(([name]) => name);
  if (options.length && !options.includes(wanted)) throw new Error(`"${value}" is not a value of ${def.name}. It can be ${options.map(o => `"${words(o)}"`).join(', ')}`);
  return wanted;
}

function writeValue(text: string, ext: string, path: Path, type: string, def: FieldDef, value: Lua): string {
  const root = ROOT_TYPES[ext];
  const set = (names: string[], v: string | number | boolean | null) => (text = applyOp(text, root, { op: 'set', path, names, value: v }));
  if (value === null || value === undefined) {
    const there = all(at(text, ext, path).msg, def.name).length;
    if (def.type !== 'message' && !def.repeated) return set([def.name], null);
    for (let i = there - 1; i >= 0; i--) text = applyOp(text, root, { op: 'remove', path: [...path, def.name, i] });
    return text;
  }
  if (def.repeated) {
    text = writeValue(text, ext, path, type, def, null);
    for (const v of listOf(value, def.name)) text = applyOp(text, root, { op: 'add', path, name: def.name, value: def.type === 'enum' ? enumValue(def, v) : (v as string | number) });
    return text;
  }
  if (isVector(def)) {
    const axes = axesOf(type, def);
    const count = isQuat(def) ? 3 : axes.length;
    if (!Array.isArray(value) || value.length !== count || !value.every(v => typeof v === 'number' && Number.isFinite(v))) throw new Error(`${shownName(type, def.name)} has to be an array of ${count} numbers`);
    const numbers = isQuat(def) ? eulerToQuat(...(value as [number, number, number])) : (value as number[]);
    partsOf(def).forEach((f, i) => numbers[i] !== undefined && set([def.name, f.name], numbers[i]));
    return text;
  }
  if (def.type === 'message') throw new Error(`${def.name} cannot be set`);
  if (def.type === 'enum') return set([def.name], enumValue(def, value));
  const wanted = def.type === 'bool' ? 'boolean' : /string|bytes/.test(def.type) ? 'string' : 'number';
  if (wanted === 'number' && typeof value === 'boolean') return set([def.name], value ? 1 : 0);
  if (typeof value !== wanted) throw new Error(`${shownName(type, def.name)} has to be a ${wanted}`);
  return set([def.name], value as string | number | boolean);
}

// ---- lists of nodes ----------------------------------------------------------

const ids = (msg: Message, names: string[]) => names.flatMap(n => all(msg, n).map((f, i) => ({ id: str(f.msg, 'id'), path: [n, i] as Path, msg: f.msg! })));

/** Where the items of a list are, or undefined when there is no such list. */
function items(text: string, ext: string, path: Path, name: string): Path[] | undefined {
  const { msg, type } = at(text, ext, path);
  if (name === 'children' && (type === COLLECTION || /\.(Embedded)?InstanceDesc$/.test(type))) {
    const list = ids(docOf(text), INSTANCES);
    if (type === COLLECTION) {
      const inside = new Set(list.flatMap(o => all(o.msg, 'children').map(c => scalarOf(o.msg, c))));
      return list.filter(o => !inside.has(o.id)).map(o => o.path);
    }
    return all(msg, 'children').flatMap(c => list.filter(o => o.id === scalarOf(msg, c)).map(o => o.path));
  }
  if (name === 'components') {
    const go = type === PROTOTYPE ? { msg, path } : type === 'dmGameObjectDDF.EmbeddedInstanceDesc' ? inner(type, msg, path) ?? { msg: parse(''), path } : undefined;
    return go && ids(go.msg, COMPONENTS).map(c => [...go.path, ...c.path]);
  }
  if (name === 'nodes' && (type === GUI || type === GUI_NODE)) {
    const parent = type === GUI ? '' : str(msg, 'id');
    return all(docOf(text), 'nodes').flatMap((f, i) => (str(f.msg, 'parent') === parent && !str(f.msg, 'id').includes('/') ? [['nodes', i] as Path] : []));
  }
  const owner = inner(type, msg, path) ?? { msg, type, path };
  if (name === 'shapes' && owner.type === ROOT_TYPES.collisionobject) {
    const shapes = field(owner.msg, 'embedded_collision_shape')?.msg;
    return all(shapes, 'shapes').map((_, i) => [...owner.path, 'embedded_collision_shape', 0, 'shapes', i]);
  }
  for (const o of [{ msg, type, path }, owner]) {
    const def = fieldDef(o.type, own(o.type, name));
    if (def?.repeated && (def.type === 'message' || (o.type === ROOT_TYPES.tilesource && name === 'collision_groups'))) return all(o.msg, def.name).map((_, i) => [...o.path, def.name, i]);
  }
  return undefined;
}

/** A tile source keeps its collision groups as mere names. */
const groupAt = (ext: string, path: Path) => (ext === 'tilesource' && path.length === 2 && path[0] === 'collision_groups' ? Number(path[1]) : undefined);

/** The field that a name stands for, and the message that has it. */
function find(text: string, ext: string, path: Path, name: string): { msg: Message; type: string; path: Path; def: FieldDef } | undefined {
  const { msg, type } = at(text, ext, path);
  const here = fieldDef(type, own(type, name));
  if (here && here.name !== 'data' && here.name !== 'children') return { msg, type, path, def: here };
  const o = inner(type, msg, path);
  const def = o && fieldDef(o.type, own(o.type, name));
  return def && { ...o!, def };
}

const typeName = (type: string, path: Path): string | undefined =>
  ({ 'dmGameObjectDDF.InstanceDesc': 'go-reference', 'dmGameObjectDDF.EmbeddedInstanceDesc': 'go', 'dmGameObjectDDF.CollectionInstanceDesc': 'collection-reference', 'dmGameObjectDDF.ComponentDesc': 'component-reference' })[type] ?? (path.length ? undefined : type && 'resource');

/** The picture of a sprite: newer files have a list of textures. */
const isSpriteImage = (text: string, ext: string, path: Path, name: string) => {
  if (name !== 'image') return undefined;
  const { msg, type } = at(text, ext, path);
  const o = inner(type, msg, path) ?? { msg, type, path };
  return o.type === ROOT_TYPES.sprite ? o : undefined;
};

const setting = (name: string) => [name.slice(0, name.indexOf('.')), name.slice(name.indexOf('.') + 1)];
function settingValue(text: string, name: string, metas: string[]): Lua {
  if (!name.includes('.')) return undefined;
  const meta = readMeta(metas).settings.get(name);
  const value = readSettings(text).get(name) ?? meta?.default;
  if (value === undefined) return meta ? (/^(string|resource)?$/.test(meta.type ?? '') ? null : undefined) : undefined;
  const one = String(value);
  if (Array.isArray(value)) return value;
  if (meta?.type === 'boolean' || meta?.type === 'bool') return one === '1';
  if (meta?.type === 'integer' || meta?.type === 'number') return Number(one);
  if (meta?.type === 'string_array' || meta?.type === 'comma-separated-list') return splitList(one);
  return meta?.type === 'resource' ? one.replace(/c$/, m => (meta['preserve-extension'] === '1' ? m : '')) || null : one;
}

/** Undefined when there is no such property. `metas` describe the settings of game.project. */
export function read(text: string, file: string, path: Path, name: string, metas: string[] = []): Got | undefined {
  const ext = extOf(file);
  if (!path.length && name === 'path') return { value: file };
  if (!path.length && name === 'text') return { value: text };
  if (ext === 'project') {
    const value = settingValue(text, name, metas);
    return value === undefined ? undefined : { value };
  }
  if (!ROOT_TYPES[ext]) return undefined;
  const group = groupAt(ext, path);
  if (group !== undefined) {
    const doc = docOf(text);
    const f = all(doc, 'collision_groups')[group];
    return name === 'id' && f ? { value: scalarOf(doc, f) } : undefined;
  }
  const nodes = items(text, ext, path, name);
  if (nodes) return { nodes };
  const { msg, type } = at(text, ext, path);
  if (name === 'type' && typeName(type, path)) return typeName(type, path) === 'resource' && fieldDef(type, 'type') ? { value: readValue(msg, type, fieldDef(type, 'type')!) } : { value: typeName(type, path) };
  if (name === 'tiles' && type === 'dmGameSystemDDF.TileLayer') return { value: { $tiles: all(msg, 'cell').flatMap(c => [num(c.msg, 'x'), num(c.msg, 'y'), num(c.msg, 'tile') + 1, num(c.msg, 'h_flip') + 2 * num(c.msg, 'v_flip') + 4 * num(c.msg, 'rotate90')]) } };
  const sprite = isSpriteImage(text, ext, path, name);
  if (sprite) return { value: str(all(sprite.msg, 'textures')[0]?.msg, 'texture') || str(sprite.msg, 'tile_set') || null };
  if (type === 'dmPhysicsDDF.CollisionShape.Shape' && /^(dimensions|diameter|height)$/.test(name)) {
    const sizes = shapeSizes(text, ext, path);
    const shape = str(msg, 'shape_type');
    if (shape === 'TYPE_BOX' && name === 'dimensions') return { value: sizes.map(s => s * 2) };
    if (shape !== 'TYPE_BOX' && name === 'diameter') return { value: sizes[0] * 2 };
    return shape === 'TYPE_CAPSULE' && name === 'height' ? { value: sizes[1] } : undefined;
  }
  if (type === GUI_NODE && isSpineField(name)) return { value: readValue(plainNode(msg), type, fieldDef(type, name)!) };
  const f = find(text, ext, path, name);
  if (!f || (f.def.type === 'message' && !isVector(f.def))) return undefined;
  if (f.type === 'dmPhysicsDDF.CollisionShape.Shape' && f.def.name === 'shape_type') return { value: 'shape-' + words(str(f.msg, 'shape_type')) };
  return { value: readValue(f.msg, f.type, f.def) };
}

/** Names that can be read here. */
export function names(text: string, file: string, path: Path, metas: string[] = []): string[] {
  const ext = extOf(file);
  if (ext === 'project') return [...new Set(['path', 'text', ...readMeta(metas).settings.keys(), ...readSettings(text).keys()])].sort();
  const candidates = ['path', 'text', 'type', 'children', 'components', 'shapes', 'tiles', 'image', 'dimensions', 'diameter', 'height'];
  if (ROOT_TYPES[ext] && groupAt(ext, path) === undefined) {
    const { msg, type } = at(text, ext, path);
    for (const t of [type, inner(type, msg, path)?.type ?? '']) candidates.push(...fieldsOf(t).filter(f => f.name !== 'data').map(f => shownName(t, f.name)));
  } else candidates.push('id');
  return [...new Set(candidates)].filter(n => read(text, file, path, n) !== undefined).sort();
}

export const canAdd = (text: string, file: string, path: Path, name: string): boolean =>
  !!ROOT_TYPES[extOf(file)] && groupAt(extOf(file), path) === undefined && (items(text, extOf(file), path, name) !== undefined);
export function canSet(text: string, file: string, path: Path, name: string, metas: string[] = []): boolean {
  if (name === 'path' && !path.length) return false;
  if (name === 'type' && typeName(ROOT_TYPES[extOf(file)] ? at(text, extOf(file), path).type : '', path)) return false;
  const got = read(text, file, path, name, metas);
  return got !== undefined && 'value' in got;
}

// ---- changes -----------------------------------------------------------------

function shapeSizes(text: string, ext: string, path: Path): number[] {
  const list = at(text, ext, path.slice(0, -2)).msg;
  const { msg } = at(text, ext, path);
  const data = all(list, 'data').map(f => Number(scalarOf(list, f)));
  return data.slice(num(msg, 'index'), num(msg, 'index') + num(msg, 'count'));
}
function setShapeSize(text: string, ext: string, path: Path, name: string, value: Lua): string {
  const { msg } = at(text, ext, path);
  const sizes = name === 'dimensions' ? listOf(value, name).map(v => Number(v) / 2) : [name === 'diameter' ? Number(value) / 2 : Number(value)];
  const from = num(msg, 'index') + (name === 'height' ? 1 : 0);
  if (sizes.some(s => !Number.isFinite(s) || s < 0) || (name === 'dimensions' && sizes.length !== 3)) throw new Error(`${name} is not a size`);
  return applyOps(text, ROOT_TYPES[ext], sizes.map((v, i) => ({ op: 'replace', path: path.slice(0, -2), name: 'data', index: from + i, value: v })));
}

function set(text: string, file: string, path: Path, name: string, value: Lua, metas: string[]): string {
  const ext = extOf(file);
  if (name === 'text' && !path.length) {
    if (typeof value !== 'string') throw new Error('text has to be a string');
    return value;
  }
  if (ext === 'project') {
    if (!name.includes('.')) throw new Error(`"${name}" is not a setting`);
    const [category, key] = setting(name);
    const plain = value === undefined || value === null ? null : Array.isArray(value) ? value.map(String) : typeof value === 'boolean' ? (value ? '1' : '0') : String(value);
    return setSetting(text, category, key, plain, metas);
  }
  const group = groupAt(ext, path);
  if (group !== undefined && name === 'id') return applyOp(text, ROOT_TYPES[ext], { op: 'replace', path: [], name: 'collision_groups', index: group, value: String(value) });
  const list = items(text, ext, path, name);
  if (list) {
    text = change(text, file, { op: 'clear', path, name }, metas);
    for (const v of listOf(value, name)) text = change(text, file, { op: 'add', path, name, value: v }, metas);
    return text;
  }
  const { msg, type } = at(text, ext, path);
  if (name === 'type' && typeName(type, path) !== undefined && typeName(type, path) !== 'resource') throw new Error('type cannot be changed');
  // Others point to these by their name.
  if (name === 'id' && /\.(Embedded|Collection)?InstanceDesc$|ComponentDesc$/.test(type)) return scene.rename(text, ROOT_TYPES[ext], path, String(value));
  if (type === GUI_NODE && goesToList(msg, name, docOf(text))) {
    const wanted = name === 'spine_create_bones' ? 'boolean' : 'string';
    if (value !== null && value !== undefined && typeof value !== wanted) throw new Error(`${name} has to be a ${wanted}`);
    return setListed(text, GUI, path, msg, name, (value ?? null) as string | boolean | null);
  }
  if (name === 'id' && type === GUI_NODE) return gui.rename(text, str(msg, 'id'), String(value));
  if (ext === 'gui' && name === 'name' && path.length === 2) return gui.edit(text, '', [], [{ op: 'set', path, names: ['name'], value: String(value) }]);
  if (name === 'tiles' && type === 'dmGameSystemDDF.TileLayer') {
    const cells = isTable(value) ? (value.$tiles as number[] | undefined) : undefined;
    if (!cells) throw new Error('tiles have to be made with tilemap.tiles');
    for (let i = all(msg, 'cell').length - 1; i >= 0; i--) text = applyOp(text, ROOT_TYPES[ext], { op: 'remove', path: [...path, 'cell', i] });
    const bodies: string[] = [];
    for (let i = 0; i < cells.length; i += 4) bodies.push(['x', 'y', 'tile', 'h_flip', 'v_flip', 'rotate90'].map((k, n) => `${k}: ${n < 3 ? cells[i + n] - (n === 2 ? 1 : 0) : (cells[i + 3] >> (n - 3)) & 1}\n`).filter((_, n) => n < 3 || (cells[i + 3] >> (n - 3)) & 1).join(''));
    return applyOps(text, ROOT_TYPES[ext], bodies.map(body => ({ op: 'add', path, name: 'cell', body })));
  }
  if (type === 'dmPhysicsDDF.CollisionShape.Shape' && /^(dimensions|diameter|height)$/.test(name)) {
    if (!read(text, file, path, name)) throw new Error(`This shape has no ${name}`);
    return setShapeSize(text, ext, path, name, value);
  }
  const sprite = isSpriteImage(text, ext, path, name);
  if (sprite) {
    if (value !== null && value !== undefined && typeof value !== 'string') throw new Error('image has to be a string');
    if (!fieldDef(sprite.type, 'textures')) return applyOp(text, ROOT_TYPES[ext], { op: 'set', path: sprite.path, names: ['tile_set'], value: value ?? '' });
    if (all(sprite.msg, 'tile_set').length) text = applyOp(text, ROOT_TYPES[ext], { op: 'set', path: sprite.path, names: ['tile_set'], value: null });
    if (all(sprite.msg, 'textures').length) return applyOp(text, ROOT_TYPES[ext], { op: 'set', path: [...sprite.path, 'textures', 0], names: ['texture'], value: value ?? '' });
    return applyOp(text, ROOT_TYPES[ext], { op: 'add', path: sprite.path, name: 'textures', body: `sampler: "texture_sampler"\ntexture: ${JSON.stringify(value ?? '')}\n` });
  }
  const f = find(text, ext, path, name);
  if (!f) throw new Error(`"${name}" is not a property of ${file}`);
  return writeValue(text, ext, f.path, f.type, f.def, value);
}

function setAll(text: string, file: string, path: Path, props: { [key: string]: Lua }, metas: string[], skip: string[]): string {
  // The id comes first, so that a mistake in it leaves the other messages clear.
  for (const [k, v] of Object.entries(props).sort(([a], [b]) => Number(b === 'id') - Number(a === 'id'))) if (!skip.includes(k)) text = set(text, file, path, k, v, metas);
  return text;
}

function add(text: string, file: string, path: Path, name: string, value: Lua, metas: string[]): string {
  const ext = extOf(file);
  const root = ROOT_TYPES[ext];
  const before = root ? items(text, ext, path, name) : undefined;
  if (!before) throw new Error(`Nothing can be added to "${name}" of ${file}`);
  if (!isTable(value)) throw new Error(`What is added to ${name} has to be a table with properties`);
  const { msg, type } = at(text, ext, path);
  const kind = typeof value.type === 'string' ? value.type : undefined;
  const pathOf = (list: string[], id: string, under: Path = []): Path => [...under, ...ids(at(text, ext, under).msg, list).find(o => o.id === id)!.path];

  if (name === 'children') {
    const parent = type === COLLECTION ? null : path;
    const resource = typeof value.path === 'string' ? value.path : undefined;
    if (kind !== 'go' && kind !== 'go-reference' && kind !== 'collection-reference') throw new Error('type has to be "go", "go-reference" or "collection-reference"');
    if (kind !== 'go' && !resource) throw new Error(`A ${kind} needs a path`);
    const added = scene.add(text, root, parent, kind === 'go' ? { what: 'go' } : { what: kind === 'go-reference' ? 'goFile' : 'collectionFile', resource: resource! });
    text = added.text;
    return setAll(text, file, pathOf(INSTANCES, added.id), value, metas, ['type', ...(kind === 'go' ? [] : ['path'])]);
  }
  if (name === 'components') {
    const target: Path = type === PROTOTYPE ? path : [...path, 'data', 0, '@'];
    if (!kind) throw new Error('A component needs a type, such as "sprite" or "component-reference"');
    if (kind === 'component-reference' && typeof value.path !== 'string') throw new Error('A component-reference needs a path');
    if (kind !== 'component-reference' && !(kind in EMBEDDABLE)) throw new Error(`"${kind}" cannot be added as a component`);
    const added = scene.add(text, root, target, kind === 'component-reference' ? { what: 'componentFile', resource: value.path as string } : { what: 'component', type: kind });
    text = added.text;
    return setAll(text, file, pathOf(COMPONENTS, added.id, target), value, metas, ['type', ...(kind === 'component-reference' ? ['path'] : [])]);
  }
  if (name === 'nodes') {
    const what = /^gui-node-type-(box|text|pie|template|particlefx|spine)$/.exec(kind ?? '')?.[1] as gui.GuiKind | undefined;
    if (!what) throw new Error('A node needs a type, such as "gui-node-type-box"');
    const needs = { template: 'template', particlefx: 'particlefx', spine: 'spine_scene' }[what as string];
    // A particle effect is named; it has to be among the resources of the GUI.
    if (needs === 'template' && typeof value.template !== 'string') throw new Error('A template node needs a template');
    const parent = type === GUI ? null : str(msg, 'id');
    const added = needs && needs !== 'template' ? undefined : gui.add(text, what, needs ? (value.template as string) : undefined, parent);
    let id: string;
    if (added) ({ text, id } = added);
    else {
      const taken = new Set(all(docOf(text), 'nodes').map(n => str(n.msg, 'id')));
      id = what;
      for (let n = 1; taken.has(id); n++) id = what + n;
      text = applyOp(text, GUI, { op: 'add', path: [], name: 'nodes', body: `type: TYPE_${what === 'spine' ? 'CUSTOM' : what.toUpperCase()}\nid: "${id}"\n${parent === null ? '' : `parent: ${JSON.stringify(parent)}\n`}inherit_alpha: true\n${what === 'spine' ? 'custom_type: 405028931\ncustom_type_name: "Spine"\n' : ''}` });
    }
    const index = all(docOf(text), 'nodes').findIndex(n => str(n.msg, 'id') === id);
    return setAll(text, file, ['nodes', index], value, metas, ['type', ...(needs === 'template' ? ['template'] : [])]);
  }
  const place = inner(type, msg, path) ?? { msg, type, path };
  if (name === 'shapes') {
    const shape = /^shape-type-(box|sphere|capsule)$/.exec(kind ?? '')?.[1] as scene.ShapeKind | undefined;
    if (!shape) throw new Error('A shape needs a type: "shape-type-box", "shape-type-sphere" or "shape-type-capsule"');
    if (place.path === path) {
      // A file of its own: the same as inside a game object.
      const wrapped = scene.addShape(applyOp('', PROTOTYPE, { op: 'add', path: [], name: 'embedded_components', body: `id: "x"\ntype: "collisionobject"\ndata: ${JSON.stringify(text.replace(/\r\n/g, '\n'))}\n` }), PROTOTYPE, ['embedded_components', 0], shape);
      const owner = parse(wrapped).fields[0].msg!;
      text = decodeString(rawOf(owner, field(owner, 'data')!));
    } else text = scene.addShape(text, root, path, shape);
    return setAll(text, file, items(text, ext, path, 'shapes')!.pop()!, value, metas, ['type']);
  }
  const owner = fieldDef(type, own(type, name)) ? { type, path } : place;
  const def = fieldDef(owner.type, own(owner.type, name))!;
  if (def.type !== 'message') return applyOp(text, root, { op: 'add', path: owner.path, name: def.name, value: String(value.id ?? '') });
  if (value.id === undefined && value.name === undefined) {
    // Something to tell them apart by.
    const key = ['id', 'name'].find(k => fieldDef(def.ref!, k)?.type === 'string');
    const stem = def.name.replace(/s$/, '');
    const taken = new Set(before.map(p => str(at(text, ext, p).msg, key ?? '')));
    let free = stem;
    for (let n = 1; taken.has(free); n++) free = stem + n;
    if (key) value = { ...value, [key]: free };
  }
  text = applyOp(text, root, { op: 'add', path: owner.path, name: def.name, body: '' });
  const index = all(at(text, ext, owner.path).msg, def.name).length - 1;
  return setAll(text, file, [...owner.path, def.name, index], value as { [key: string]: Lua }, metas, []);
}

function removeItems(text: string, file: string, list: Path[]): string {
  const ext = extOf(file);
  if (!list.length) return text;
  const last = list[0][list[0].length - 2];
  if (INSTANCES.includes(String(last)) || COMPONENTS.includes(String(last))) return scene.remove(text, ROOT_TYPES[ext], list);
  if (ext === 'gui' && last === 'nodes') return gui.remove(text, list.map(p => ['node', str(at(text, ext, p).msg, 'id')]));
  if (last === 'shapes') {
    for (const p of [...list].sort((a, b) => Number(b[b.length - 1]) - Number(a[a.length - 1]))) {
      const owner = p.slice(0, -2);
      const { msg } = at(text, ext, p);
      const [index, count] = [num(msg, 'index'), num(msg, 'count')];
      text = applyOp(text, ROOT_TYPES[ext], { op: 'remove', path: p });
      for (let i = index + count - 1; i >= index; i--) text = applyOp(text, ROOT_TYPES[ext], { op: 'remove', path: [...owner, 'data', i] });
      // The sizes of the others have moved up.
      all(at(text, ext, owner).msg, 'shapes').forEach((s, i) => {
        if (num(s.msg, 'index') > index) text = applyOp(text, ROOT_TYPES[ext], { op: 'set', path: [...owner, 'shapes', i], names: ['index'], value: num(s.msg, 'index') - count });
      });
    }
    return text;
  }
  for (const p of [...list].sort((a, b) => Number(b[b.length - 1]) - Number(a[a.length - 1]))) text = applyOp(text, ROOT_TYPES[ext], { op: 'remove', path: p });
  return text;
}

function change(text: string, file: string, step: Step, metas: string[]): string {
  const { path, name } = step;
  switch (step.op) {
    case 'set': return set(text, file, path, name, step.value, metas);
    case 'add': return add(text, file, path, name, step.value, metas);
    case 'reset': return set(text, file, path, name, null, metas);
    case 'clear':
    case 'remove': {
      const list = ROOT_TYPES[extOf(file)] ? items(text, extOf(file), path, name) : undefined;
      if (!list) throw new Error(`"${name}" of ${file} is not a list`);
      if (step.op === 'clear') return removeItems(text, file, list);
      const { child } = step as { child: Path };
      if (!list.some(p => same(p, child))) throw new Error(`The node is not in "${name}"`);
      return removeItems(text, file, [child]);
    }
    case 'reorder': {
      const list = items(text, extOf(file), path, name);
      const order = step.children;
      if (!list || order.length !== list.length || !list.every(p => order.some(o => same(o, p)))) throw new Error(`The new order has to have the same nodes as "${name}"`);
      // Blocks of the same field trade places; those of other fields stay where they are.
      for (const kind of new Set(list.map(p => String(p[p.length - 2])))) {
        const slots = list.filter(p => p[p.length - 2] === kind).map(p => Number(p[p.length - 1])).sort((a, b) => a - b);
        const wanted = order.filter(p => p[p.length - 2] === kind).map(p => Number(p[p.length - 1]));
        text = permute(text, extOf(file), list[0].slice(0, -2), kind, slots, wanted);
      }
      return text;
    }
  }
}
function permute(text: string, ext: string, owner: Path, name: string, slots: number[], wanted: number[]): string {
  const bodies = wanted.map(i => {
    const { msg } = at(text, ext, owner);
    const f = all(msg, name)[i];
    return f.msg ? { body: scene.bodyOf(f.msg) } : { value: scalarOf(msg, f) };
  });
  const root = ROOT_TYPES[ext];
  const total = all(at(text, ext, owner).msg, name).length;
  const rest = Array.from({ length: total }, (_, i) => {
    const slot = slots.indexOf(i);
    if (slot >= 0) return bodies[slot];
    const { msg } = at(text, ext, owner);
    const f = all(msg, name)[i];
    return f.msg ? { body: scene.bodyOf(f.msg) } : { value: scalarOf(msg, f) };
  });
  for (let i = total - 1; i >= 0; i--) text = applyOp(text, root, { op: 'remove', path: [...owner, name, i] });
  return applyOps(text, root, rest.map(r => ({ op: 'add', path: owner, name, ...r })));
}

export const same = (a: Path, b: Path) => a.length === b.length && a.every((v, i) => v === b[i]);

/** What tells an item from its neighbors: the start of the path, and its id. */
function identity(text: string, ext: string, path: Path): string | undefined {
  if (!path.length) return '';
  if (path[path.length - 1] === '@') {
    const up = identity(text, ext, path.slice(0, -3));
    return up === undefined ? undefined : `${up}/@`;
  }
  const list = path.slice(0, -2);
  const up = identity(text, ext, list);
  const { msg } = at(text, ext, list);
  const [name, index] = path.slice(-2) as [string, number];
  const field = all(msg, name)[index];
  if (up === undefined || !field) return undefined;
  const key = (f: typeof field) => (f.msg ? str(f.msg, 'id') || str(f.msg, 'name') || scene.bodyOf(f.msg) : scalarOf(msg, f));
  // The n-th of those that look the same.
  return `${up}/${name}/${all(msg, name).slice(0, index).filter(f => key(f) === key(field)).length}:${key(field)}`;
}

/** Makes one change. `follow` are places of nodes that scripts hold; what is gone becomes undefined. */
export function apply(text: string, file: string, step: Step, metas: string[] = [], follow: Path[] = []): { text: string; follow: (Path | undefined)[] } {
  const ext = extOf(file);
  const out = change(text, file, step, metas);
  // Only these move other nodes to another place.
  if (!ROOT_TYPES[ext] || !follow.length || (step.op !== 'remove' && step.op !== 'clear' && step.op !== 'reorder' && step.name !== 'text' && !(step.op === 'set' && items(text, ext, step.path, step.name)))) return { text: out, follow };
  const lists = new Map<string, Map<string, Path>>();
  const locate = (path: Path): Path | undefined => {
    if (!path.length) return path;
    if (path[path.length - 1] === '@') {
      const up = locate(path.slice(0, -3));
      return up && [...up, ...path.slice(-3)];
    }
    const before = identity(text, ext, path);
    const up = locate(path.slice(0, -2));
    if (!up || before === undefined) return undefined;
    const name = path[path.length - 2] as string;
    const key = JSON.stringify([up, name]);
    let known = lists.get(key);
    if (!known) {
      known = new Map();
      const owner = resolve(docOf(out), ROOT_TYPES[ext], up);
      const count = all(owner?.msg, name).length;
      for (let i = 0; i < count; i++) known.set(identity(out, ext, [...up, name, i])!, [...up, name, i]);
      lists.set(key, known);
    }
    return known.get(before);
  };
  return { text: out, follow: follow.map(locate) };
}
