import { all, bool, encodeString, formatFloat, get, Message, parse, str } from './textproto';
import { applyOp, applyOps, keepLineEndings, Op, Path } from './edit';
import { fieldNumber, FlatNode, NODE, overriddenFields } from './gui';
import { bodyOf } from './sceneOps';
import { goesToList, isSpineField, listsFields, plainNode, property, setListed } from './spineNode';
import { ROOT_TYPES } from './schema';

const GUI = ROOT_TYPES.gui;
const quote = (s: string) => encodeString(s);

interface Entry {
  id: string;
  parent: string;
  child: boolean;
  msg: Message;
}
const root = (text: string) => parse(text.replace(/\r\n/g, '\n'));
const entries = (owner: Message | undefined): Entry[] =>
  all(owner, 'nodes').map(f => ({ id: str(f.msg, 'id'), parent: str(f.msg, 'parent'), child: bool(f.msg, 'template_node_child'), msg: f.msg! }));
const idsOf = (paths: Path[]) => paths.filter(p => p[0] === 'node').map(p => String(p[1]));

function ownIndex(list: Entry[], id: string, action: string): number {
  const i = list.findIndex(n => n.id === id && !n.child);
  if (i < 0) throw new Error(id.includes('/') ? `"${id}" comes from a template. Open the template to ${action} it` : `No node "${id}" in the file`);
  return i;
}
/** The nodes with the given ids and everything below them, including what templates bring in. */
function subtree(list: Entry[], ids: string[]): Set<string> {
  const out = new Set(ids);
  for (let size = -1; size !== out.size; ) {
    size = out.size;
    for (const n of list) if (out.has(n.parent) || (n.child && [...out].some(o => n.id.startsWith(o + '/')))) out.add(n.id);
  }
  return out;
}
function uniqueId(taken: Set<string>, wanted: string): string {
  let id = wanted;
  const stem = wanted.replace(/\d+$/, '');
  for (let n = 1; taken.has(id); n++) id = stem + n;
  taken.add(id);
  return id;
}

// ---- values ----------------------------------------------------------------

/** Lists of named resources, and the node field that refers to each. */
const NAMED: Record<string, string> = { textures: 'texture', fonts: 'font', layers: 'layer', materials: 'material', particlefxs: 'particlefx', resources: 'spine_scene', spine_scenes: 'spine_scene' };

/** Renames a texture, font and so on together with every use of it in this file. */
function renameNamed(text: string, list: string, index: number, name: string): string {
  const doc = root(text);
  const old = str(all(doc, list)[index]?.msg, 'name');
  if (!name || /\//.test(name)) throw new Error('A name cannot be empty or contain "/"');
  if (old === name) return text;
  if (all(doc, list).some(f => str(f.msg, 'name') === name)) throw new Error(`Name "${name}" is already used`);
  const field = NAMED[list];
  const ops: Op[] = [{ op: 'set', path: [list, index], names: ['name'], value: name }];
  const visit = (owner: Message | undefined, at: Path) =>
    entries(owner).forEach((n, i) => {
      const v = str(plainNode(n.msg), field);
      const mine = old && (v === old || (list === 'textures' && v.startsWith(old + '/')));
      if (mine && goesToList(n.msg, field, doc)) ops.push({ op: 'set', path: [...at, 'nodes', i, 'custom_properties', all(n.msg, 'custom_properties').findIndex(p => str(p.msg, 'id') === field)], names: ['string'], value: name });
      else if (mine) ops.push({ op: 'set', path: [...at, 'nodes', i], names: [field], value: name + v.slice(old.length) });
    });
  visit(doc, []);
  all(doc, 'layouts').forEach((l, i) => visit(l.msg, ['layouts', i]));
  return applyOps(text, GUI, ops);
}

/** Changes a value that is inherited from a template, or that applies to one layout only. */
function overrideValue(text: string, layout: string, node: FlatNode, op: Extract<Op, { op: 'set' }>): string {
  const [name] = op.names;
  let owner: Path = [];
  if (layout) {
    const at = all(root(text), 'layouts').findIndex(l => str(l.msg, 'name') === layout);
    if (at < 0) throw new Error(`No layout "${layout}" in the file`);
    owner = ['layouts', at];
  }
  const holder = () => (layout ? all(root(text), 'layouts')[owner[1] as number].msg! : root(text));
  const find = () => entries(holder()).findIndex(n => n.id === node.id);
  if (find() < 0) {
    if (op.value === null && op.names.length === 1) return text;
    const body = `type: ${str(node.msg, 'type', 'TYPE_BOX')}\nid: ${quote(node.id)}\n${node.parent ? `parent: ${quote(node.parent)}\n` : ''}${node.inherited ? 'template_node_child: true\n' : ''}`;
    text = applyOp(text, GUI, { op: 'add', path: owner, name: 'nodes', body });
  }
  const path: Path = [...owner, 'nodes', find()];
  const entry = () => entries(holder())[path[path.length - 1] as number].msg;
  if (isSpineField(name) && (op.value === null ? !overriddenFields(entry()).has(name) : goesToList(entry(), name, root(text)))) return setListed(text, GUI, path, entry(), name, op.value);
  const names = overriddenFields(entry());
  if (!names.has(name)) {
    // A leftover value without the override mark has no meaning.
    if (get(entry(), name)) text = applyOp(text, GUI, { op: 'remove', path: [...path, name, 0] });
    // Changing one component must keep the inherited others.
    const inherited = get(node.msg, name);
    if (op.names.length > 1 && inherited?.msg) text = applyOp(text, GUI, { op: 'add', path, name, body: bodyOf(inherited.msg) });
  }
  if (op.value === null && op.names.length === 1) {
    names.delete(name);
    if (get(entry(), name)) text = applyOp(text, GUI, { op: 'remove', path: [...path, name, 0] });
  } else {
    names.add(name);
    text = applyOp(text, GUI, { op: 'set', path, names: op.names, value: op.value });
  }
  const numbers = [...names].map(fieldNumber).filter(Boolean).sort((a, b) => a - b);
  const now = all(entry(), 'overridden_fields');
  for (let i = now.length - 1; i >= 0; i--) text = applyOp(text, GUI, { op: 'remove', path: [...path, 'overridden_fields', i] });
  return applyOps(text, GUI, numbers.map(value => ({ op: 'add', path, name: 'overridden_fields', value })));
}

/** Applies edits from the properties panel or the view. Nodes are addressed as `['node', id, ...]`. */
export function edit(text: string, layout: string, flat: FlatNode[], ops: Op[]): string {
  for (const op of ops) {
    if (op.path[0] !== 'node') {
      const [list, index] = op.path;
      text = op.op === 'set' && op.path.length === 2 && op.names[0] === 'name' && NAMED[list]
        ? renameNamed(text, String(list), Number(index), String(op.value ?? ''))
        : applyOp(text, GUI, op);
      continue;
    }
    const id = String(op.path[1]);
    const node = flat.find(n => n.id === id);
    if (!node) throw new Error(`No node "${id}" in the file`);
    if (!layout && !node.inherited) {
      const list = entries(root(text));
      const at = ownIndex(list, id, 'change');
      if (op.op === 'set' && op.path.length === 2 && goesToList(list[at].msg, op.names[0], root(text))) text = setListed(text, GUI, ['nodes', at], list[at].msg, op.names[0], op.value);
      else text = applyOp(text, GUI, { ...op, path: ['nodes', at, ...op.path.slice(2)] });
    } else if (op.op === 'set' && op.path.length === 2) text = overrideValue(text, layout, node, op);
    else throw new Error(node.inherited ? 'This value can only be changed in the template' : 'This value can only be changed in the default layout');
  }
  return text;
}

// ---- structure -------------------------------------------------------------

/** Runs over the node lists of the scene and of every layout. */
function everywhere(text: string, change: (list: Entry[], at: Path) => Op[]): string {
  const doc = root(text);
  return applyOps(text, GUI, [...change(entries(doc), []), ...all(doc, 'layouts').flatMap((l, i) => change(entries(l.msg), ['layouts', i]))]);
}

export function rename(text: string, id: string, next: string): string {
  if (id === next) return text;
  if (!next) throw new Error('Id cannot be empty');
  if (next.includes('/')) throw new Error('Id cannot contain "/"');
  const list = entries(root(text));
  ownIndex(list, id, 'rename');
  if (list.some(n => n.id === next)) throw new Error(`Id "${next}" is already used`);
  const template = str(list.find(n => n.id === id)!.msg, 'type') === 'TYPE_TEMPLATE';
  const map = (v: string) => (v === id ? next : template && v.startsWith(id + '/') ? next + v.slice(id.length) : v);
  return everywhere(text, (nodes, at) =>
    nodes.flatMap((n, i): Op[] => {
      const path = [...at, 'nodes', i];
      return (['id', 'parent'] as const).flatMap((k): Op[] => (map(n[k]) !== n[k] ? [{ op: 'set', path, names: [k], value: map(n[k]) }] : []));
    }));
}

export function remove(text: string, paths: Path[]): string {
  const list = entries(root(text));
  const ids = idsOf(paths);
  const doomed = subtree(list, ids);
  // A child selected along with its template disappears anyway.
  for (const id of ids) if (![...ids].some(o => o !== id && doomed.has(id) && id.startsWith(o + '/'))) ownIndex(list, id, 'delete');
  return everywhere(text, (nodes, at) => nodes.flatMap((n, i): Op[] => (doomed.has(n.id) ? [{ op: 'remove', path: [...at, 'nodes', i] }] : [])).reverse());
}

/** Puts the node blocks into a new order. Everything between the blocks stays where it is. */
function reorder(text: string, order: number[]): string {
  return keepLineEndings(text, src => {
    const slots = all(parse(src), 'nodes');
    let out = '';
    let at = 0;
    slots.forEach((slot, i) => {
      const from = slots[order[i]];
      out += src.slice(at, slot.start) + src.slice(from.start, from.end);
      at = slot.end;
    });
    return out + src.slice(at);
  });
}

/** Moves nodes, with everything below them, right before or after the block of `anchor`. */
function moveBlock(text: string, id: string, anchor: string | undefined, before: boolean): string {
  const list = entries(root(text));
  const moving = subtree(list, [id]);
  const order = list.map((_, i) => i);
  const block = order.filter(i => moving.has(list[i].id));
  const rest = order.filter(i => !moving.has(list[i].id));
  const near = anchor === undefined ? new Set<string>() : before ? new Set([anchor]) : subtree(list, [anchor]);
  const hits = rest.flatMap((i, at) => (near.has(list[i].id) ? [at] : []));
  const at = !hits.length ? rest.length : before ? hits[0] : hits[hits.length - 1] + 1;
  return reorder(text, [...rest.slice(0, at), ...block, ...rest.slice(at)]);
}

/** Later siblings are drawn on top, so the order in the file matters. */
export function moveBy(text: string, id: string, by: -1 | 1): string {
  const list = entries(root(text));
  const { parent } = list[ownIndex(list, id, 'move')];
  const siblings = list.filter(n => n.parent === parent && !n.child).map(n => n.id);
  const other = siblings[siblings.indexOf(id) + by];
  return other === undefined ? text : moveBlock(text, id, other, by < 0);
}

function checkParent(list: Entry[], parent: string) {
  const at = ownIndex(list, parent, 'add nodes to');
  if (str(list[at].msg, 'type') === 'TYPE_TEMPLATE') throw new Error('A template node cannot have other children. Add them in the template');
}

export function reparent(text: string, id: string, parent: string | null): string {
  const list = entries(root(text));
  const at = ownIndex(list, id, 'move');
  if (parent !== null) {
    checkParent(list, parent);
    if (subtree(list, [id]).has(parent)) throw new Error('A node cannot be moved into itself');
  }
  if (list[at].parent === (parent ?? '')) return text;
  const out = everywhere(text, (nodes, where) => nodes.flatMap((n, i): Op[] => (n.id === id ? [{ op: 'set', path: [...where, 'nodes', i], names: ['parent'], value: parent }] : [])));
  return moveBlock(out, id, parent ?? undefined, false);
}

export type GuiKind = 'box' | 'text' | 'pie' | 'template' | 'particlefx' | 'spine';
export type ResourceList = 'textures' | 'fonts' | 'materials' | 'particlefxs' | 'resources';
const PATH_FIELD: Record<ResourceList, string> = { textures: 'texture', fonts: 'font', materials: 'material', particlefxs: 'particlefx', resources: 'path' };

/** Makes a file available to nodes under a name, reusing the entry if it is already there. */
export function addResource(text: string, list: ResourceList, path: string): { text: string; name: string } {
  const items = all(root(text), list);
  const known = items.find(f => str(f.msg, PATH_FIELD[list]) === path);
  if (known) return { text, name: str(known.msg, 'name') };
  const name = uniqueId(new Set(items.map(f => str(f.msg, 'name'))), path.replace(/^.*\//, '').replace(/\.[^.]*$/, ''));
  return { text: applyOp(text, GUI, { op: 'add', path: [], name: list, body: `name: ${quote(name)}\n${PATH_FIELD[list]}: ${quote(path)}\n` }), name };
}

export function addLayer(text: string): string {
  const name = uniqueId(new Set(all(root(text), 'layers').map(f => str(f.msg, 'name'))), 'layer');
  return applyOp(text, GUI, { op: 'add', path: [], name: 'layers', body: `name: ${quote(name)}\n` });
}
export const addLayout = (text: string, name: string) => applyOp(text, GUI, { op: 'add', path: [], name: 'layouts', body: `name: ${quote(name)}\n` });
export function removeLayout(text: string, name: string): string {
  const at = all(root(text), 'layouts').findIndex(l => str(l.msg, 'name') === name);
  return at < 0 ? text : applyOp(text, GUI, { op: 'remove', path: ['layouts', at] });
}

export function add(text: string, kind: GuiKind, resource: string | undefined, parent: string | null, at?: number[]): { text: string; id: string } {
  const list = entries(root(text));
  if (parent !== null) checkParent(list, parent);
  let name = '';
  if (kind === 'particlefx' || kind === 'spine') ({ text, name } = addResource(text, kind === 'spine' ? 'resources' : 'particlefxs', resource!));
  if (kind === 'text') {
    name = str(all(root(text), 'fonts')[0]?.msg, 'name');
    if (!name) ({ text, name } = addResource(text, 'fonts', '/builtins/fonts/default.font'));
  }
  const id = uniqueId(new Set(list.map(n => n.id)), resource ? resource.replace(/^.*\//, '').replace(/\.[^.]*$/, '') : kind);
  const place = parent === null && at ? ['x', 'y'].flatMap((a, i) => (at[i] ? [`  ${a}: ${formatFloat(at[i])}\n`] : [])).join('') : '';
  const asList = listsFields(root(text));
  // In the order of field numbers, as Defold writes them.
  const body = [
    place && `position {\n${place}}`,
    ['box', 'text', 'pie'].includes(kind) && 'size {\n  x: 200.0\n  y: 100.0\n}',
    `type: ${kind === 'spine' ? 'TYPE_CUSTOM' : 'TYPE_' + kind.toUpperCase()}`,
    kind === 'text' && `text: "<text>"\nfont: ${quote(name)}`,
    `id: ${quote(id)}`,
    parent !== null && `parent: ${quote(parent)}`,
    'inherit_alpha: true',
    kind === 'template' && `template: ${quote(resource!)}`,
    kind === 'spine' && !asList && `spine_scene: ${quote(name)}`,
    kind === 'particlefx' && `particlefx: ${quote(name)}`,
    kind === 'spine' && 'custom_type: 405028931\ncustom_type_name: "Spine"',
    kind === 'spine' && asList && `custom_properties {\n${property('spine_scene', name).trim().replace(/^/gm, '  ')}\n}`,
  ].filter(Boolean).join('\n');
  return { text: applyOp(text, GUI, { op: 'add', path: [], name: 'nodes', body: body + '\n' }), id };
}

/** Copied nodes, parents before children. */
export type GuiClip = { id: string; parent: string; body: string }[];

export function copy(text: string, paths: Path[]): GuiClip {
  const list = entries(root(text));
  const ids = idsOf(paths);
  const wanted = subtree(list, ids);
  for (const id of ids) ownIndex(list, id, 'copy');
  return list.filter(n => wanted.has(n.id)).map(n => ({ id: n.id, parent: n.parent, body: bodyOf(n.msg) }));
}

/** `parent` undefined keeps the parents of the originals, for duplicates. */
export function paste(text: string, clip: GuiClip, parent?: string | null): { text: string; ids: string[] } {
  const list = entries(root(text));
  if (parent) checkParent(list, parent);
  const taken = new Set(list.map(n => n.id));
  const renamed = new Map(clip.filter(c => !c.id.includes('/')).map(c => [c.id, uniqueId(taken, c.id)]));
  const map = (id: string) => {
    const [head, ...rest] = id.split('/');
    const next = renamed.get(head);
    return next === undefined ? undefined : [next, ...rest].join('/');
  };
  const roots: string[] = [];
  for (const c of clip) {
    const id = map(c.id)!;
    const inner = c.parent ? map(c.parent) : undefined;
    if (inner === undefined) roots.push(id);
    const up = inner ?? (parent === undefined ? c.parent : parent);
    const body = applyOps(c.body, NODE, [{ op: 'set', path: [], names: ['id'], value: id }, { op: 'set', path: [], names: ['parent'], value: up || null }]);
    text = applyOp(text, GUI, { op: 'add', path: [], name: 'nodes', body });
  }
  return { text, ids: roots };
}
