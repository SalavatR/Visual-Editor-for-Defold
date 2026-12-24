import type { Shape } from './scene';
import { all, encodeString, formatFloat, get, Message, parse, scalarOf, str } from './textproto';
import { applyOp, applyOps, Op, Path, resolve } from './edit';
import { EMBEDDABLE, ROOT_TYPES } from './schema';

const INSTANCE_FIELDS = ['instances', 'embedded_instances', 'collection_instances'];
const COMPONENT_FIELDS = ['components', 'embedded_components'];

export type NewNode =
  | { what: 'go' }
  | { what: 'goFile'; resource: string }
  | { what: 'collectionFile'; resource: string }
  | { what: 'componentFile'; resource: string }
  | { what: 'component'; type: string };

/** Nodes copied from a file. Bodies hold the message's fields without outer indentation. */
export type Clip = { field: string; id: string; body: string; children: string[] }[];

const isInstance = (path: Path) => INSTANCE_FIELDS.includes(path[path.length - 2] as string);
const quote = (s: string) => encodeString(s);

const idsIn = (m: Message, fields: string[]) => new Set(fields.flatMap(n => all(m, n).map(f => str(f.msg, 'id'))));

function uniqueId(taken: Set<string>, wanted: string): string {
  let id = wanted;
  if (taken.has(id)) {
    const stem = wanted.replace(/\d+$/, '');
    for (let n = 1; taken.has(id); n++) id = stem + n;
  }
  taken.add(id);
  return id;
}

function checkId(id: string) {
  if (!id) throw new Error('Id cannot be empty');
  if (/[\/#:]/.test(id)) throw new Error('Id cannot contain "/", "#" or ":"');
}

/** The fields of a message as text, without the indentation they had in the file. */
export function bodyOf(m: Message): string {
  const body = m.src.slice(m.bodyStart, m.bodyEnd).replace(/^[ \t]*\n/, '').replace(/\s*$/, '\n');
  const indent = /^[ \t]*/.exec(body)![0];
  return indent ? body.replace(new RegExp('^' + indent, 'gm'), '') : body;
}

function container(text: string, rootType: string, path: Path): Message {
  const r = resolve(parse(text.replace(/\r\n/g, '\n')), rootType, path);
  if (!r) throw new Error('The selected object is no longer in the file');
  return r.msg;
}

/** Rewrites `children` lists of every instance. `map` returns the new id, or null to drop it. */
function mapChildren(text: string, rootType: string, map: (child: string, owner: string) => string | null): string {
  const ops: Op[] = [];
  const root = container(text, rootType, []);
  for (const field of ['instances', 'embedded_instances'])
    all(root, field).forEach((f, i) => {
      const children = all(f.msg, 'children');
      // Backwards, so that removals do not shift the indices still to come.
      for (let c = children.length - 1; c >= 0; c--) {
        const was = scalarOf(f.msg!, children[c]);
        const now = map(was, str(f.msg, 'id'));
        if (now === null) ops.push({ op: 'remove', path: [field, i, 'children', c] });
        else if (now !== was) ops.push({ op: 'replace', path: [field, i], name: 'children', index: c, value: now });
      }
    });
  return applyOps(text, rootType, ops);
}

export function rename(text: string, rootType: string, path: Path, id: string): string {
  checkId(id);
  const parent = container(text, rootType, path.slice(0, -2));
  const old = str(container(text, rootType, path), 'id');
  if (old === id) return text;
  if (idsIn(parent, isInstance(path) ? INSTANCE_FIELDS : COMPONENT_FIELDS).has(id)) throw new Error(`Id "${id}" is already used`);
  const out = applyOp(text, rootType, { op: 'set', path, names: ['id'], value: id });
  return isInstance(path) ? mapChildren(out, rootType, c => (c === old ? id : c)) : out;
}

function childMap(root: Message): Map<string, string[]> {
  return new Map(['instances', 'embedded_instances'].flatMap(n => all(root, n).map(f => [str(f.msg, 'id'), all(f.msg, 'children').map(c => scalarOf(f.msg!, c))] as const)));
}

function descendants(children: Map<string, string[]>, id: string, into = new Set<string>()): Set<string> {
  for (const c of children.get(id) ?? [])
    if (!into.has(c)) {
      into.add(c);
      descendants(children, c, into);
    }
  return into;
}

/** Deletes nodes; game objects go together with their child objects, as in Defold. */
export function remove(text: string, rootType: string, paths: Path[]): string {
  const doomed = new Map<string, Path>();
  const root = container(text, rootType, []);
  const children = childMap(root);
  const ids = new Set<string>();
  for (const p of paths) {
    doomed.set(JSON.stringify(p), p);
    if (!isInstance(p)) continue;
    const id = str(container(text, rootType, p), 'id');
    ids.add(id);
    descendants(children, id, ids);
  }
  for (const n of INSTANCE_FIELDS)
    all(root, n).forEach((f, i) => {
      if (ids.has(str(f.msg, 'id'))) doomed.set(JSON.stringify([n, i]), [n, i]);
    });
  // Skip whatever disappears with its owner, then delete from the end to keep indices valid.
  const list = [...doomed.values()].filter(p => ![...doomed.values()].some(o => o.length < p.length && o.every((v, i) => v === p[i])));
  list.sort((a, b) => (b[b.length - 1] as number) - (a[a.length - 1] as number));
  let out = text;
  for (const path of list) out = applyOp(out, rootType, { op: 'remove', path });
  return ids.size ? mapChildren(out, rootType, c => (ids.has(c) ? null : c)) : out;
}

export function reparent(text: string, rootType: string, path: Path, newParent: Path | null): string {
  if (!isInstance(path)) throw new Error('Only game objects and collections can be re-parented');
  const root = container(text, rootType, []);
  const id = str(container(text, rootType, path), 'id');
  if (newParent) {
    if (newParent[0] === 'collection_instances') throw new Error('A collection instance cannot have children');
    const target = str(container(text, rootType, newParent), 'id');
    if (target === id || descendants(childMap(root), id).has(target)) throw new Error('An object cannot be moved into itself');
  }
  const out = mapChildren(text, rootType, c => (c === id ? null : c));
  return newParent ? applyOp(out, rootType, { op: 'add', path: newParent, name: 'children', value: id }) : out;
}

const position = (p?: number[]) => {
  const lines = ['x', 'y', 'z'].flatMap((a, i) => (p?.[i] ? [`  ${a}: ${formatFloat(p[i])}\n`] : []));
  return lines.length ? `position {\n${lines.join('')}}\n` : '';
};

/**
 * Adds a node. `target` is the document holding components (for component nodes)
 * or the parent game object (for instances), null for the top level.
 */
export function add(text: string, rootType: string, target: Path | null, node: NewNode, at?: number[]): { text: string; id: string } {
  if (node.what === 'component' || node.what === 'componentFile') {
    const path = target ?? [];
    const taken = idsIn(container(text, rootType, path), COMPONENT_FIELDS);
    if (node.what === 'componentFile') {
      const id = uniqueId(taken, node.resource.replace(/^.*\//, '').replace(/\.[^.]*$/, ''));
      const body = `id: ${quote(id)}\ncomponent: ${quote(node.resource)}\n`;
      return { text: applyOp(text, rootType, { op: 'add', path, name: 'components', body }), id };
    }
    const data = EMBEDDABLE[node.type];
    if (data === undefined) throw new Error(`Cannot embed a "${node.type}" component`);
    const id = uniqueId(taken, node.type);
    const filled = encodeString(data.replace('{{NAME}}', id), path.length ? undefined : '');
    return { text: applyOp(text, rootType, { op: 'add', path, name: 'embedded_components', body: `id: ${quote(id)}\ntype: ${quote(node.type)}\ndata: ${filled}\n` }), id };
  }
  if (rootType !== ROOT_TYPES.collection) throw new Error('Game objects can only be added to a collection');
  const taken = idsIn(container(text, rootType, []), INSTANCE_FIELDS);
  let id: string;
  let out: string;
  if (node.what === 'go') {
    id = uniqueId(taken, 'go');
    out = applyOp(text, rootType, { op: 'add', path: [], name: 'embedded_instances', body: `id: ${quote(id)}\ndata: ""\n${position(at)}` });
  } else {
    id = uniqueId(taken, node.resource.replace(/^.*\//, '').replace(/\.[^.]*$/, ''));
    const isGo = node.what === 'goFile';
    out = applyOp(text, rootType, {
      op: 'add', path: [], name: isGo ? 'instances' : 'collection_instances',
      body: `id: ${quote(id)}\n${isGo ? 'prototype' : 'collection'}: ${quote(node.resource)}\n${position(at)}`,
    });
  }
  if (target) out = applyOp(out, rootType, { op: 'add', path: target, name: 'children', value: id });
  return { text: out, id };
}

/** Copies nodes, including child objects. Everything must come from the same kind of container. */
export function copy(text: string, rootType: string, paths: Path[]): Clip {
  const root = container(text, rootType, []);
  const wanted = new Map(paths.map(p => [JSON.stringify(p), p]));
  if (paths.length && isInstance(paths[0])) {
    const children = childMap(root);
    const ids = new Set(paths.filter(isInstance).map(p => str(container(text, rootType, p), 'id')));
    for (const id of [...ids]) descendants(children, id, ids);
    for (const n of INSTANCE_FIELDS)
      all(root, n).forEach((f, i) => {
        if (ids.has(str(f.msg, 'id'))) wanted.set(JSON.stringify([n, i]), [n, i]);
      });
  }
  return [...wanted.values()]
    .filter(p => !paths.length || isInstance(p) === isInstance(paths[0]))
    .map(p => {
      const m = container(text, rootType, p);
      return {
        field: p[p.length - 2] as string,
        id: str(m, 'id'),
        body: bodyOf(m),
        children: all(m, 'children').map(c => scalarOf(m, c)),
      };
    });
}

export function paste(text: string, rootType: string, target: Path | null, clip: Clip): { text: string; ids: string[] } {
  if (!clip.length) return { text, ids: [] };
  const instances = INSTANCE_FIELDS.includes(clip[0].field);
  if (instances && rootType !== ROOT_TYPES.collection) throw new Error('Game objects can only be pasted into a collection');
  const path = instances ? [] : target ?? [];
  const taken = idsIn(container(text, rootType, path), instances ? INSTANCE_FIELDS : COMPONENT_FIELDS);
  const renamed = new Map(clip.map(c => [c.id, uniqueId(taken, c.id)]));
  const inner = new Set(clip.flatMap(c => c.children));
  let out = text;
  for (const c of clip) {
    const type = { instances: 'InstanceDesc', embedded_instances: 'EmbeddedInstanceDesc', collection_instances: 'CollectionInstanceDesc', components: 'ComponentDesc', embedded_components: 'EmbeddedComponentDesc' }[c.field];
    let body = applyOp(c.body, `dmGameObjectDDF.${type}`, { op: 'set', path: [], names: ['id'], value: renamed.get(c.id)! });
    c.children.forEach((child, index) => {
      body = applyOp(body, `dmGameObjectDDF.${type}`, { op: 'replace', path: [], name: 'children', index, value: renamed.get(child) ?? child });
    });
    // Embedded data is laid out differently at the top level and inside another string.
    const m = parse(body);
    const data = get(m, 'data');
    if (data) body = body.slice(0, data.valueStart) + encodeString(scalarOf(m, data), path.length ? undefined : '') + body.slice(data.valueEnd);
    out = applyOp(out, rootType, { op: 'add', path, name: c.field, body });
  }
  const roots = clip.filter(c => !inner.has(c.id)).map(c => renamed.get(c.id)!);
  if (instances && target) for (const id of roots) out = applyOp(out, rootType, { op: 'add', path: target, name: 'children', value: id });
  return { text: out, ids: roots };
}

/**
 * Overrides a script property, or drops the override with `null`. `componentId` is set
 * when `path` is an instance and the property belongs to one of its components, `instance`
 * when `path` is a collection and the property belongs to an object somewhere inside.
 */
export function setScriptProperty(
  text: string, rootType: string, path: Path, componentId: string | undefined, prop: { id: string; type: string }, value: string | null, instance?: string,
): string {
  let owner = path;
  let out = text;
  const count = (name: string) => all(container(out, rootType, owner), name).length;
  const steps: [string, string][] = instance === undefined ? [] : [['instance_properties', instance]];
  if (componentId !== undefined) steps.push([instance === undefined ? 'component_properties' : 'properties', componentId]);
  for (const [name, id] of steps) {
    let index = all(container(out, rootType, owner), name).findIndex(f => str(f.msg, 'id') === id);
    if (index < 0) {
      if (value === null) return text;
      index = count(name);
      out = applyOp(out, rootType, { op: 'add', path: owner, name, body: `id: ${quote(id)}\n` });
    }
    owner = [...owner, name, index];
  }
  const index = all(container(out, rootType, owner), 'properties').findIndex(f => str(f.msg, 'id') === prop.id);
  if (value !== null)
    return index < 0
      ? applyOp(out, rootType, { op: 'add', path: owner, name: 'properties', body: `id: ${quote(prop.id)}\nvalue: ${quote(value)}\ntype: ${prop.type}\n` })
      : applyOp(out, rootType, { op: 'set', path: [...owner, 'properties', index], names: ['value'], value });
  if (index < 0) return out;
  out = applyOp(out, rootType, { op: 'remove', path: [...owner, 'properties', index] });
  // Entries that say nothing any more go too.
  for (; owner.length > path.length && !count('properties'); owner = owner.slice(0, -2)) out = applyOp(out, rootType, { op: 'remove', path: owner });
  return out;
}

const SHAPES = { box: ['TYPE_BOX', [16, 16, 16]], sphere: ['TYPE_SPHERE', [16]], capsule: ['TYPE_CAPSULE', [16, 32]] } as const;
export type ShapeKind = keyof typeof SHAPES;

/** Adds a collision shape to a collision object component. Sizes live in one shared `data` array. */
export function addShape(text: string, rootType: string, component: Path, kind: ShapeKind): string {
  const path: Path = [...component, 'data', 0, '@'];
  const [type, sizes] = SHAPES[kind];
  let out = text;
  if (!get(container(text, rootType, path), 'embedded_collision_shape')) out = applyOp(out, rootType, { op: 'add', path, name: 'embedded_collision_shape', body: '\n' });
  const shape: Path = [...path, 'embedded_collision_shape', 0];
  const index = all(container(out, rootType, shape), 'data').length;
  return applyOps(out, rootType, [
    { op: 'add', path: shape, name: 'shapes', body: `shape_type: ${type}\nposition {\n}\nrotation {\n}\nindex: ${index}\ncount: ${sizes.length}\n` },
    ...sizes.map((value): Op => ({ op: 'add', path: shape, name: 'data', value })),
  ]);
}

/** Half the width and height of a shape as seen from the front. */
export function shapeHalf(s: Shape): [number, number] {
  const [a = 0, b = 0] = s.data;
  return s.type === 'box' ? [a, b] : s.type === 'sphere' ? [a, a] : [a, a + b / 2];
}
/** The sizes that a shape has to have to look that big. Null keeps a side; the ends of a capsule stay round. */
export function shapeData(s: Shape, x: number | null, y: number | null): number[] {
  const [a = 0, b = 0, ...more] = s.data;
  if (s.type === 'sphere') return [x ?? y ?? a];
  if (s.type === 'box') return [x ?? a, y ?? b, ...more];
  const r = x ?? a;
  return [r, y === null ? b : Math.max(0, (y - r) * 2)];
}
/** `component` is the collision object that holds the shape. */
export function resizeShape(component: Path, s: Shape, data: number[], position: number[]): Op[] {
  const list: Path = [...component, 'data', 0, '@', 'embedded_collision_shape', 0];
  const tidy = (n: number) => Number(n.toFixed(4)) + 0;
  return [
    ...data.flatMap((v, i): Op[] => (Math.abs(v - s.data[i]) > 1e-5 ? [{ op: 'replace', path: list, name: 'data', index: s.at + i, value: tidy(v) }] : [])),
    ...['x', 'y', 'z'].flatMap((k, i): Op[] => (Math.abs(position[i] - s.t.p[i]) > 1e-4 ? [{ op: 'set', path: [...list, 'shapes', s.n], names: ['position', k], value: tidy(position[i]) }] : [])),
  ];
}
