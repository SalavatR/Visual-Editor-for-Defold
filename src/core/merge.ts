import { mergeSettings, sameSettings } from './mergeSettings';
import { applyOp, embeddedType, Path } from './edit';
import { FieldDef, fieldDef, fieldsOf, ROOT_TYPES } from './schema';
import type { SceneNode } from './scene';
import { all, bool, encodeString, Field, get, Message, parse, rawOf, scalarOf, str } from './textproto';

export type Side = 'ours' | 'theirs';
/** One object that both sides changed in ways that do not fit together. */
export interface Conflict {
  id: string;
  /** Lists and ids that lead to the object; empty for the file itself. */
  chain: [string, string][];
  title: string;
  /** What the sides disagree on. `undefined`: not there. */
  details: { label: string; base?: string; ours?: string; theirs?: string }[];
  /** Tiles that the choice is about, by their keys in the tile editor. */
  tiles?: string[];
}
export interface MergeResult {
  text: string;
  conflicts: Conflict[];
  /** What the result has and neither side had, such as a node without its parent. */
  problems: string[];
}

/** Values that only make sense as a whole. */
const WHOLE = /^dmMath\.|^dmPhysicsDDF\.CollisionShape$|Cell$/;
/** Defold works these out again from the image. */
const DERIVED = /^convex_hull_points$/;
/** Lists of things that people select and look at. */
const OBJECTS = new Set(['instances', 'embedded_instances', 'collection_instances', 'components', 'embedded_components', 'nodes', 'emitters', 'images', 'animations', 'layouts']);
/** Lists whose order shows in the game. */
const ORDERED = new Set(['nodes', 'images', 'layers', 'emitters']);
/** Lists of plain values where each side can add and remove on its own. */
const SETS = new Set(['children', 'overridden_fields', 'mask', 'tags', 'filter_tags', 'include_dirs', 'collision_groups']);
const KEYS = ['id', 'name', 'sampler', 'image', 'key', 'input', 'type', 'path', 'os'];

const isObject = (type: string, name: string) => OBJECTS.has(name) || (name === 'layers' && type === ROOT_TYPES.tilemap);
const isTile = (e: Entry | undefined) => !!e && e.id !== undefined && (/Cell$/.test(e.def?.ref ?? '') || e.name === 'convex_hulls');
const isEmbedded = (type: string, def: FieldDef | undefined, m: Message) => def?.name === 'data' && /Embedded/.test(type) && !!embeddedType(type, m);

function scalar(def: FieldDef | undefined, m: Message, f: Field): string {
  const v = scalarOf(m, f);
  if (def && /float|double|int|fixed/.test(def.type)) return String(def.type === 'float' ? Math.fround(Number(v)) : Number(v));
  if (def?.type === 'bool') return String(/^(true|t|1)$/i.test(v));
  return v;
}
function defaultOf(def: FieldDef): string {
  if (/float|double|int|fixed/.test(def.type)) return String(def.type === 'float' ? Math.fround(Number(def.default ?? 0)) : Number(def.default ?? 0));
  return def.type === 'bool' ? String(!!def.default) : String(def.default ?? '');
}
/** What a message says, whatever way it is written: defaults and missing fields are the same. */
function canon(m: Message | undefined, type: string): string {
  if (!m) return '';
  const names = [...new Set(m.fields.map(f => f.name))].sort();
  return names.map(name => {
    const def = fieldDef(type, name);
    const fields = def && !def.repeated ? [get(m, name)!] : all(m, name);
    return fields.map(f => canonField(m, type, def, f)).filter(Boolean).join('');
  }).join('');
}
function canonField(m: Message, type: string, def: FieldDef | undefined, f: Field): string {
  if (f.msg) {
    const inner = canon(f.msg, def?.ref ?? '');
    return !inner && def && !def.repeated && WHOLE.test(def.ref ?? '') ? '' : `${f.name}{${inner}}`;
  }
  if (isEmbedded(type, def, m)) return `${f.name}<${canon(parse(scalarOf(m, f)), embeddedType(type, m))}>`;
  const v = scalar(def, m, f);
  if (def && !def.repeated && v === defaultOf(def)) return '';
  return `${f.name}:${JSON.stringify(v)};`;
}

/** One line for people. */
function show(m: Message | undefined, type: string, def: FieldDef | undefined, fields: Field[]): string | undefined {
  if (!m || !fields.length) return undefined;
  const short = (s: string) => (s.length > 80 ? s.slice(0, 77) + '…' : s);
  const one = (f: Field): string => {
    if (!f.msg) return scalar(def, m, f).replace(/^[A-Z]+(_[A-Z\d]+)+$/, v => v.toLowerCase().replace(/_/g, ' '));
    const ref = def?.ref ?? '';
    const list = fieldsOf(ref);
    // The fourth number of GUI vectors has no meaning.
    const axes = type === 'dmGuiDDF.NodeDesc' && /^(position|rotation|scale|size)$/.test(f.name) ? /^[xyz]$/ : /^[xyzw]$/;
    if (/^dmMath\./.test(ref)) return list.filter(d => axes.test(d.name)).map(d => { const v = get(f.msg, d.name); return String(Number((v ? Number(rawOf(f.msg!, v)) : Number(d.default ?? 0)).toFixed(4))); }).join(', ');
    return KEYS.map(k => str(f.msg, k)).find(Boolean) ?? (canon(f.msg, ref) ? 'set' : 'empty');
  };
  return short(fields.length > 6 ? `${fields.length} values` : fields.map(one).join(', '));
}

interface Entry {
  key: string;
  name: string;
  def?: FieldDef;
  /** Set for one element of a list. */
  id?: string;
  fields: Field[];
}
/** A message as a list of things that can be merged on their own. */
function entriesOf(m: Message | undefined, type: string, hulls = false): Map<string, Entry> {
  const out = new Map<string, Entry>();
  if (!m) return out;
  const lists = new Map<string, { list: Field[]; seen?: Map<string, number> }>();
  for (const f of m.fields) {
    const def = fieldDef(type, f.name);
    // Collision shapes belong to tiles by their order.
    const id = (g: Field) => (hulls && f.name === 'convex_hulls' ? String(all(m, f.name).indexOf(g)) : /Cell$/.test(def?.ref ?? '') ? `${str(g.msg, 'x')},${str(g.msg, 'y')}` : KEYS.map(k => (fieldDef(def?.ref ?? '', k) ? str(g.msg, k) : '')).find(Boolean));
    let known = lists.get(f.name);
    if (!known) {
      const list = all(m, f.name);
      const keyed = def?.repeated && def.type === 'message' && list.every(g => id(g) !== undefined && g.listEnd === undefined);
      lists.set(f.name, (known = { list, ...(keyed && { seen: new Map() }) }));
    }
    const { list, seen } = known;
    if (seen) {
      const own = id(f)!;
      const n = (seen.get(own) ?? 0) + 1;
      seen.set(own, n);
      const name = n > 1 ? `${own}#${n}` : own;
      out.set(`${f.name}[${name}]`, { key: `${f.name}[${name}]`, name: f.name, def, id: name, fields: [f] });
      continue;
    }
    // The last one counts when a field that should be there once is repeated.
    out.set(f.name, { key: f.name, name: f.name, def, fields: def && !def.repeated ? [get(m, f.name)!] : list });
  }
  return out;
}

const pad = (depth: number) => '  '.repeat(depth);
/** The text of an entry as it stands in the file, without the indentation in front. */
const textOf = (m: Message, e: Entry, depth: number): string =>
  e.fields[0].listEnd !== undefined ? m.src.slice(e.fields[0].start, e.fields[0].listEnd) : e.fields.map(f => m.src.slice(f.start, f.end)).join('\n' + pad(depth));

class Merger {
  readonly conflicts = new Map<string, Conflict>();
  constructor(private choices: Record<string, Side>) {}

  /** Tiles that are in conflict, as patches of neighbours: the first tile of its patch for each. */
  private patches(type: string, [b, o, t]: (Message | undefined)[], [eb, eo, et]: Map<string, Entry>[]): Map<string, string> {
    const open = new Set<string>();
    const say = (m: Message | undefined, x: Entry | undefined) => (m && x ? canonField(m, type, x.def, x.fields[0]) : '');
    for (const e of new Map([...eo, ...et]).values()) {
      if (!isTile(e)) continue;
      const [sb, so, st] = [say(b, eb.get(e.key)), say(o, eo.get(e.key)), say(t, et.get(e.key))];
      if (so !== st && so !== sb && st !== sb) open.add(e.id!);
    }
    const out = new Map<string, string>();
    for (const first of open) {
      if (out.has(first)) continue;
      out.set(first, first);
      const list = [first];
      for (let i = 0; i < list.length; i++) {
        const [x, y] = list[i].split(',').map(Number);
        const near = y === undefined ? [`${x - 1}`, `${x + 1}`] : [-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => `${x + dx},${y + dy}`));
        for (const n of near) if (open.has(n) && !out.has(n)) out.set(n, first), list.push(n);
      }
    }
    return out;
  }

  private conflict(chain: [string, string][], detail: Conflict['details'][number], tile?: string): Side {
    const id = JSON.stringify(chain);
    let c = this.conflicts.get(id);
    if (!c) {
      const names = chain.filter(l => l[0] !== 'layouts').map(l => (l[0] === 'images' ? l[1].replace(/^.*\//, '') : l[0] === 'tiles' ? `tiles at ${l[1].replace(',', ', ')}` : l[1]));
      const layout = chain.find(l => l[0] === 'layouts');
      this.conflicts.set(id, (c = { id, chain, title: (names.join(' / ') || (layout ? 'Layout' : 'File')) + (layout ? ` (${layout[1]})` : ''), details: [] }));
    }
    c.details.push(detail);
    if (tile !== undefined) (c.tiles ??= []).push(tile);
    return this.choices[id] ?? 'ours';
  }

  /** The merged fields of a message, each as text. */
  body(type: string, b: Message | undefined, o: Message, t: Message, chain: [string, string][], label: string, depth: number): string[] {
    // When one side has fewer tiles than before, the image was changed: then the list stays whole.
    const [nb, no, nt] = [b, o, t].map(m => all(m, 'convex_hulls').length);
    const hulls = type === ROOT_TYPES.tilesource && no >= nb && nt >= nb;
    const [eb, eo, et] = [entriesOf(b, type, hulls), entriesOf(o, type, hulls), entriesOf(t, type, hulls)];
    const patches = this.patches(type, [b, o, t], [eb, eo, et]);
    const texts = new Map<string, string>();
    for (const key of new Set([...eo.keys(), ...et.keys()])) {
      const text = this.entry(type, [b, o, t], [eb.get(key), eo.get(key), et.get(key)], chain, label, depth, patches);
      if (text !== undefined) texts.set(key, text);
    }
    return this.order([eb, eo, et], texts, chain, label).map(k => texts.get(k)!);
  }

  private entry(type: string, [b, o, t]: [Message | undefined, Message, Message], [eb, eo, et]: (Entry | undefined)[], chain: [string, string][], label: string, depth: number, patches: Map<string, string>): string | undefined {
    const e = (eo ?? et)!;
    const { def, name } = e;
    const ref = def?.ref ?? '';
    // An element that is there but says nothing still differs from one that is not.
    const say = (m: Message | undefined, x: Entry | undefined) => (m && x ? x.fields.map(f => canonField(m, type, def, f)).join('') : '');
    const [sb, so, st] = [say(b, eb), say(o, eo), say(t, et)];
    const ours = eo && textOf(o, eo, depth);
    const theirs = et && textOf(t, et, depth);
    if (so === st || st === sb) return ours;
    if (so === sb) return theirs;
    if (type === ROOT_TYPES.tilesource && DERIVED.test(name)) return ours;
    if (isTile(e)) {
      const tile = (x: Entry | undefined) => {
        const m = x?.fields[0].msg;
        if (!m) return undefined;
        if (name === 'convex_hulls') return str(m, 'collision_group') || 'no group';
        const turned = ['h_flip', 'v_flip', 'rotate90'].filter(f => Number(str(m, f)) > 0).map(f => ({ h_flip: 'flipped x', v_flip: 'flipped y', rotate90: 'turned' })[f]);
        return [`tile ${Number(str(m, 'tile') || 0) + 1}`, ...turned].join(', ');
      };
      const patch: [string, string][] = [...chain, ['tiles', patches.get(e.id!) ?? e.id!]];
      const layer = chain[chain.length - 1]?.[1] ?? '';
      const side = this.conflict(patch, { label: name === 'convex_hulls' ? `tile ${Number(e.id) + 1}` : e.id!.replace(',', ', '), base: tile(eb), ours: tile(eo), theirs: tile(et) }, name === 'convex_hulls' ? `g:${e.id}` : `c:${layer}/${e.id}`);
      return side === 'ours' ? ours : theirs;
    }

    const inner: [string, string][] = e.id !== undefined && isObject(type, name) ? [...chain, [name, e.id]] : chain;
    const own = e.id === undefined ? name : isObject(type, name) ? '' : `${name} ${e.id}`;
    const path = inner !== chain ? '' : [label, own].filter(Boolean).join(' › ');
    if (eo && et) {
      const [fo, ft, fb] = [eo.fields[0], et.fields[0], eb?.fields[0]];
      if (fo.msg && ft.msg && eo.fields.length === 1 && et.fields.length === 1 && (!def?.repeated || e.id !== undefined) && !WHOLE.test(ref)) {
        const list = this.body(ref, fb?.msg, fo.msg, ft.msg, inner, path, depth + 1);
        const head = o.src.slice(fo.start, fo.valueStart);
        return `${head}{\n${list.map(l => pad(depth + 1) + l + '\n').join('')}${pad(depth)}}`;
      }
      if (isEmbedded(type, def, o) && embeddedType(type, o) === embeddedType(type, t)) {
        const docs = [b && fb ? scalarOf(b, fb) : '', scalarOf(o, fo), scalarOf(t, ft)].map(parse);
        const list = this.body(embeddedType(type, o), docs[0], docs[1], docs[2], inner, path, 0);
        // Only text in the file itself is broken into lines.
        const split = o.src.slice(fo.valueStart, fo.valueEnd).includes('\n') || t.src.slice(ft.valueStart, ft.valueEnd).includes('\n');
        return o.src.slice(fo.start, fo.valueStart) + encodeString(list.map(l => l + '\n').join(''), split ? pad(depth) : undefined);
      }
      if (SETS.has(name) && fo.listEnd === undefined && ft.listEnd === undefined) {
        const values = (m: Message | undefined, x: Entry | undefined) => (m && x ? x.fields.map(f => scalar(def, m, f)) : []);
        const [vb, vo, vt] = [values(b, eb), values(o, eo), values(t, et)];
        const list = [
          ...eo.fields.filter((_, i) => vt.includes(vo[i]) || !vb.includes(vo[i])).map(f => o.src.slice(f.start, f.end)),
          ...et.fields.filter((_, i) => !vo.includes(vt[i]) && !vb.includes(vt[i])).map(f => t.src.slice(f.start, f.end)),
        ];
        return list.length ? list.join('\n' + pad(depth)) : undefined;
      }
    }
    const gone = (x: Entry | undefined, m: Message | undefined) => (e.id !== undefined && x ? (eb ? 'changed' : 'added') : show(m, type, def, x?.fields ?? []));
    const missing = e.id !== undefined || def?.repeated || def?.type === 'message' ? undefined : def && defaultOf(def);
    const side = this.conflict(inner, { label: path, base: e.id !== undefined ? undefined : show(b, type, def, eb?.fields ?? []) ?? missing, ours: gone(eo, o) ?? missing, theirs: gone(et, t) ?? missing });
    return side === 'ours' ? ours : theirs;
  }

  private order([eb, eo, et]: Map<string, Entry>[], texts: Map<string, string>, chain: [string, string][], label: string): string[] {
    const keep = (e: Map<string, Entry>) => [...e.keys()].filter(k => texts.has(k));
    const [o, t] = [keep(eo), keep(et)];
    let lead = o;
    let other = t;
    for (const name of ORDERED) {
      const common = (e: Map<string, Entry>) => [...e.values()].filter(x => x.name === name && x.id !== undefined && eb.has(x.key) && eo.has(x.key) && et.has(x.key)).map(x => x.key).join('\n');
      const [cb, co, ct] = [common(eb), common(eo), common(et)];
      if (co === ct || ct === cb) continue;
      const side = co === cb ? 'theirs' : this.conflict(chain, { label: [label, `order of ${name}`].filter(Boolean).join(' › '), ours: 'one order', theirs: 'another order' });
      if (side === 'theirs') [lead, other] = [t, o];
    }
    const out = [...lead];
    const has = new Set(lead);
    const known = new Set(other);
    const nameOf = (k: string) => k.replace(/\[[^]*$/, '');
    const placeOf = new Map(other.map((k, i) => [k, i]));
    const moved = lead.filter(k => known.has(k)).join('\n') !== other.filter(k => has.has(k)).join('\n');
    other.forEach((key, i) => {
      if (has.has(key)) return;
      let at = i > 0 ? out.indexOf(other[i - 1]) + 1 : 0;
      // When the lead has another order, what comes last on one side should not end up below what the other side moved.
      if (moved) {
        let off = 0;
        let best = 0;
        for (let j = at, to = at; j < out.length; j++) {
          const p = placeOf.get(out[j]);
          if (p !== undefined) off += p < i ? -1 : 1;
          if (off < best) [best, to] = [off, j + 1];
          if (j === out.length - 1) at = to;
        }
      }
      // What both sides added in the same place: first one, then the other.
      while (at < out.length && !known.has(out[at]) && nameOf(out[at]) === nameOf(key)) at++;
      out.splice(at, 0, key);
      has.add(key);
    });
    // Tiles stay in the order in which Defold writes them: rows from below, each from the left.
    const place = (k: string) => (eo.get(k) ?? et.get(k))!.id!.split(',').map(Number);
    const after = (p: string, q: string) => { const [[x, y], [u, v]] = [place(p), place(q)]; return y - v || x - u; };
    const cells = (list: string[]) => list.filter(k => /Cell$/.test((eo.get(k) ?? et.get(k))!.def?.ref ?? ''));
    const sorted = (list: string[]) => list.every((k, i) => !i || after(list[i - 1], k) <= 0);
    if (cells(out).length && sorted(cells(o)) && sorted(cells(t))) {
      const list = cells(out).sort(after);
      const at = new Set(list);
      let n = 0;
      return out.map(k => (at.has(k) ? list[n++] : k));
    }
    return out;
  }
}

/** Mistakes that only show when the parts of a file are looked at together. */
function problemsOf(root: Message, type: string): string[] {
  const out: string[] = [];
  const parents = new Map<string, string>();
  const ids = new Set<string>();
  const add = (id: string) => (ids.has(id) ? out.push(`“${id}” is there twice`) : ids.add(id));
  if (type === ROOT_TYPES.collection) {
    const list = ['instances', 'embedded_instances', 'collection_instances'].flatMap(n => all(root, n));
    for (const f of list) add(str(f.msg, 'id'));
    for (const f of list) for (const c of all(f.msg, 'children')) {
      const child = scalarOf(f.msg!, c);
      if (!ids.has(child)) out.push(`“${str(f.msg, 'id')}” has a missing child “${child}”`);
      else if (parents.has(child)) out.push(`“${child}” has two parents, “${parents.get(child)}” and “${str(f.msg, 'id')}”`);
      else parents.set(child, str(f.msg, 'id'));
    }
  } else if (type === ROOT_TYPES.gui) {
    const names = (list: string) => new Set(all(root, list).map(f => str(f.msg, 'name')));
    const lists = { texture: names('textures'), font: names('fonts'), layer: names('layers'), material: names('materials') };
    const nodes = all(root, 'nodes');
    for (const f of nodes) add(str(f.msg, 'id'));
    for (const { msg } of nodes) {
      const [id, parent] = [str(msg, 'id'), str(msg, 'parent')];
      if (parent) parents.set(id, parent);
      // Nodes of a template get their parent from the template, and may use what only the template declares.
      if (bool(msg, 'template_node_child')) continue;
      if (parent && !ids.has(parent)) out.push(`“${id}” has a missing parent “${parent}”`);
      for (const [field, known] of Object.entries(lists)) {
        const name = str(msg, field).split('/')[0];
        if (name && !known.has(name)) out.push(`“${id}” uses the ${field} “${name}”, which is not in the file`);
      }
    }
  }
  for (const id of parents.keys()) {
    const seen = new Set([id]);
    for (let up = parents.get(id); up; up = parents.get(up)) {
      if (up === id) out.push(`“${id}” is inside itself`);
      if (seen.has(up)) break;
      seen.add(up);
    }
  }
  return out;
}

/** Merges two versions of a file object by object. Conflicts without a choice keep our side. */
export function merge(ext: string, base: string, ours: string, theirs: string, choices: Record<string, Side> = {}): MergeResult {
  if (ext === 'project') return mergeSettings(base, ours, theirs, choices);
  const type = ROOT_TYPES[ext];
  const [b, o, t] = [base, ours, theirs].map(s => parse(s.replace(/\r\n/g, '\n')));
  const m = new Merger(choices);
  const [cb, co, ct] = [b, o, t].map(x => canon(x, type));
  let text = co === ct || ct === cb ? o.src : co === cb ? t.src : m.body(type, b, o, t, [], '', 0).map(l => l + '\n').join('');
  if (type === ROOT_TYPES.collection) text = tidyChildren(text, type);
  const known = new Set([...problemsOf(o, type), ...problemsOf(t, type)]);
  return { text, conflicts: [...m.conflicts.values()], problems: problemsOf(parse(text), type).filter(p => !known.has(p)) };
}

/** Objects that one side deleted may still be named by the parent that the other side changed. */
function tidyChildren(text: string, type: string): string {
  const root = parse(text);
  const lists = ['instances', 'embedded_instances', 'collection_instances'];
  const ids = new Set(lists.flatMap(n => all(root, n).map(f => str(f.msg, 'id'))));
  const gone: Path[] = [];
  for (const n of lists) all(root, n).forEach((f, i) => all(f.msg, 'children').forEach((c, j) => !ids.has(scalarOf(f.msg!, c)) && gone.push([n, i, 'children', j])));
  for (const path of gone.reverse()) text = applyOp(text, type, { op: 'remove', path });
  return text;
}

/** Whether two files say the same, however they are written. */
export const sameContent = (ext: string, a: string, b: string): boolean => ext === 'project' ? sameSettings(a, b) : canon(parse(a.replace(/\r\n/g, '\n')), ROOT_TYPES[ext]) === canon(parse(b.replace(/\r\n/g, '\n')), ROOT_TYPES[ext]);

/** The object of a conflict in the scene of one side, or the closest thing around it. */
export function locate(nodes: SceneNode[], chain: Conflict['chain']): string | undefined {
  let list = nodes;
  let found: SceneNode | undefined;
  const search = (within: SceneNode[], field: string, id: string): SceneNode | undefined => {
    for (const n of within) {
      const own = n.path?.[n.path.length - 2];
      const same = field === 'nodes' ? n.path?.[0] === 'node' && n.path[1] === id : own === field && (n.id === id || n.key === `${field[0]}:${id}`);
      const hit = same ? n : search(n.children, field, id);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const [field, id] of chain) {
    if (field === 'settings') return id;
    if (field === 'layouts') continue;
    const next = search(list, field, id);
    if (!next) break;
    found = next;
    list = next.children;
  }
  return found?.key;
}
