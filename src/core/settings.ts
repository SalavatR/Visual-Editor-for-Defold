// game.project: `[category]` lines and `key = value` lines. What the settings mean comes from
// the installed Defold (meta.properties) and from extensions (ext.properties).
import type { LibraryVersion } from './libraries';
import type { SceneNode } from './scene';

export type SettingType = 'string' | 'integer' | 'number' | 'bool' | 'resource' | 'list';
export interface Setting {
  category: string;
  key: string;
  label: string;
  type: SettingType;
  help: string;
  /** As in the file; undefined when it is not set there. */
  value?: string | string[];
  def: string;
  options?: [string, string][];
  exts: string[];
  minimum?: number;
  maximum?: number;
  deprecated?: boolean;
  /** Neither Defold nor an extension describes it. */
  unknown?: boolean;
  problem?: string;
}
export interface SettingsForm {
  groups: { title: string; categories: { name: string; title: string; help: string; settings: Setting[] }[] }[];
  problems: string[];
  /** Whether the libraries in `project.dependencies` are there. */
  fetched: Record<string, boolean>;
  /** What is known about newer versions of them, after the user asked. */
  versions?: Record<string, LibraryVersion>;
  checking?: boolean;
}
interface Line {
  category: string;
  key: string;
  /** For `key#0`. */
  listed: boolean;
  index: number;
  value: string;
  /** Index of the line. */
  at: number;
}
type Meta = Record<string, string>;

const words = (key: string) => key.split(/[_.\s-]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');

function read(text: string): { lines: Line[]; headers: { name: string; at: number }[]; invalid: number[] } {
  const lines: Line[] = [];
  const headers: { name: string; at: number }[] = [];
  const invalid: number[] = [];
  text.split('\n').forEach((raw, at) => {
    const line = raw.trim();
    if (!line) return;
    const header = /^\[([^\]]*)\]/.exec(line);
    if (header) return void headers.push({ name: header[1], at });
    const m = /^([^=]+)=(.*)$/.exec(line);
    const [key, index] = m ? m[1].trim().split('#') : [];
    if (!m || !key || !headers.length) return void invalid.push(at + 1);
    lines.push({ category: headers[headers.length - 1].name, key, listed: index !== undefined, index: Number(index) || 0, value: m[2].trim(), at });
  });
  return { lines, headers, invalid };
}

/** Addresses of the libraries of a project. */
export const dependenciesOf = (text: string): string[] => read(text).lines.filter(l => l.category === 'project' && l.key === 'dependencies').sort((a, b) => a.index - b.index).flatMap(l => (l.listed ? [l.value] : splitList(l.value))).filter(Boolean);

/** The same with more settings files on top of game.project, in the order they are applied: as in Bob, the last list replaces the others. */
export const layeredDependencies = (texts: string[]): string[] => texts.reduce<string[]>((now, t) => (read(t).lines.some(l => l.category === 'project' && l.key === 'dependencies') ? dependenciesOf(t) : now), []);

/** Every setting as it is in the file, by `category.key`. */
export function readSettings(text: string): Map<string, string | string[]> {
  const out = new Map<string, string | string[]>();
  for (const { category, key, listed, value } of read(text).lines) {
    const id = `${category}.${key}`;
    const old = out.get(id);
    if (listed) out.set(id, [...(Array.isArray(old) ? old : []), value]);
    // Addresses can also stand in one line.
    else out.set(id, id === 'project.dependencies' ? splitList(value) : value);
  }
  return out;
}

/** Splits at commas; an element with a comma or quote in it is quoted. */
export function splitList(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\s*(?:"((?:[^"\\]|\\.)*)"|([^,]*))\s*(?:,|$)/g)) {
    const v = m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2].trim();
    if (v) out.push(v);
  }
  return out;
}
const joinList = (items: string[]) => items.map(i => (/[,"]/.test(i) ? `"${i.replace(/["\\]/g, '\\$&')}"` : i)).join(',');

const typeOf = (t: string | undefined): SettingType =>
  t === 'integer' || t === 'number' || t === 'resource' ? t : t === 'bool' || t === 'boolean' ? 'bool' : t === 'string_array' || t === 'comma-separated-list' ? 'list' : 'string';

/** Merges descriptions; what comes first wins, except for defaults. */
export function readMeta(texts: string[]): { settings: Map<string, Meta>; categories: Map<string, Meta>; order: string[] } {
  const settings = new Map<string, Meta>();
  const categories = new Map<string, Meta>();
  let order: string[] = [];
  for (const text of texts)
    for (const { category, key, value } of read(text).lines) {
      const dot = key.lastIndexOf('.');
      if (!category) {
        if (key === 'group-order') order = [...new Set([...order, ...splitList(value)])];
        continue;
      }
      if (dot < 0) {
        categories.set(category, { ...categories.get(category), [key]: value });
        continue;
      }
      const id = `${category}.${key.slice(0, dot)}`;
      const meta = settings.get(id) ?? {};
      if (!settings.has(id)) settings.set(id, meta);
      const name = key.slice(dot + 1);
      if (name === 'default' || !(name in meta)) meta[name] = value;
    }
  return { settings, categories, order };
}

/** Compiled resources are named with an extra c, which people should not have to know about. */
const suffixed = (meta: Meta | undefined) => meta?.type === 'resource' && meta['preserve-extension'] !== '1';
const shown = (meta: Meta | undefined, value: string) => (suffixed(meta) ? value.replace(/c$/, '') : value);

function check(s: Setting): string | undefined {
  if (typeof s.value !== 'string' || !s.value) return undefined;
  if (s.type === 'integer' && !/^[-+]?\d+$/.test(s.value)) return 'This has to be a whole number.';
  if (s.type === 'number' && !Number.isFinite(Number(s.value))) return 'This has to be a number.';
  if (s.type === 'bool' && !/^[01]$/.test(s.value)) return `Defold reads "${s.value}" as off. Use 1 for on.`;
  const n = Number(s.value);
  if (s.minimum !== undefined && n < s.minimum) return `The lowest value is ${s.minimum}.`;
  if (s.maximum !== undefined && n > s.maximum) return `The highest value is ${s.maximum}.`;
  return undefined;
}

export function describeSettings(text: string, metas: string[], fetched: Record<string, boolean> = {}): SettingsForm {
  const meta = readMeta(metas);
  const { lines, headers, invalid } = read(text);
  const values = new Map<string, Line[]>();
  for (const l of lines) values.set(`${l.category}.${l.key}`, [...(values.get(`${l.category}.${l.key}`) ?? []), l]);
  const problems = invalid.slice(0, 5).map(n => `Line ${n} cannot be read.`);
  const categories = new Map<string, Setting[]>();
  const add = (category: string, key: string) => {
    const m = meta.settings.get(`${category}.${key}`);
    const set = values.get(`${category}.${key}`);
    if ((m?.hidden === '1' || m?.deprecated === '1') && !set) return;
    const type = m ? typeOf(m.type) : set?.some(l => l.listed) ? 'list' : 'string';
    const setting: Setting = {
      category, key, type, label: m?.label ?? words(key), help: m?.help ?? '', def: shown(m, m?.default ?? ''),
      exts: m?.type === 'resource' && m.filter ? m.filter.split(',').map(f => f.trim()) : [],
      ...(set && { value: type === 'list' ? set.flatMap(l => (l.listed ? [l.value] : splitList(l.value))) : shown(m, set[set.length - 1].value) }),
      ...(m?.options && { options: m.options.split(',').map((o): [string, string] => { const at = o.indexOf(':'); return at < 0 ? [o.trim(), o.trim()] : [o.slice(0, at).trim(), o.slice(at + 1).trim()]; }) }),
      ...(m?.minimum && { minimum: Number(m.minimum) }), ...(m?.maximum && { maximum: Number(m.maximum) }),
      ...(m?.deprecated === '1' && { deprecated: true }), ...(!m && { unknown: true }),
    };
    const problem = check(setting) ?? (type !== 'list' && set && set.length > 1 ? `Set ${set.length} times; the last one counts.` : undefined);
    if (problem) setting.problem = problem;
    categories.set(category, [...(categories.get(category) ?? []), setting]);
  };
  for (const id of new Set([...meta.settings.keys(), ...values.keys()])) add(id.slice(0, id.indexOf('.')), id.slice(id.indexOf('.') + 1));
  for (const h of headers) if (!categories.has(h.name)) categories.set(h.name, []);
  const groups = [...meta.order, 'Other'].map(title => ({ title, categories: [] as SettingsForm['groups'][0]['categories'] }));
  for (const [name, settings] of categories) {
    const c = meta.categories.get(name);
    (groups.find(g => g.title === c?.group) ?? groups[groups.length - 1]).categories.push({ name, title: c?.title ?? words(name), help: c?.help ?? '', settings });
  }
  return { groups: groups.filter(g => g.categories.length), problems, fetched };
}

/** Changes one setting and leaves every other line alone. The default value is stored by leaving the line out; `raw` writes what is given. */
export function setSetting(source: string, category: string, key: string, value: string | string[] | null, metas: string[] | 'raw' = []): string {
  if (/[\r\n]/.test([value ?? ''].flat().join(''))) throw new Error('A setting has to fit on one line');
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const meta = metas === 'raw' ? undefined : readMeta(metas).settings.get(`${category}.${key}`);
  const text = source.replace(/\r\n/g, '\n');
  const { lines, headers } = read(text);
  const rows = text.split('\n');
  const old = lines.filter(l => l.category === category && l.key === key);
  let next: string[] = [];
  if (Array.isArray(value)) {
    const items = value.map(v => v.trim()).filter(Boolean);
    // One line for each element, like Defold does, unless the file has them all in one.
    if (items.length) next = old.length && !old.some(l => l.listed) ? [`${key} = ${joinList(items)}`] : items.map((v, i) => `${key}#${i} = ${v}`);
  } else if (value !== null) {
    const v = value.trim();
    if (metas === 'raw' || v !== shown(meta, meta?.default ?? '')) next = [`${key} = ${v && suffixed(meta) ? v + 'c' : v}`];
  }
  if (!next.length) {
    if (!old.length) return source;
    const gone = new Set(old.map(l => l.at));
    if (!lines.some(l => l.category === category && !gone.has(l.at)))
      for (const h of headers.filter(h => h.name === category)) {
        // The last setting takes its header and the empty lines after it along.
        const end = headers.find(n => n.at > h.at)?.at ?? rows.length;
        const blank = rows.slice(h.at + 1, end).every((r, i) => !r.trim() || gone.has(h.at + 1 + i));
        if (!blank) continue;
        const last = end === rows.length;
        for (let i = h.at; i < end - (last ? 1 : 0); i++) gone.add(i);
        if (last) for (let i = h.at - 1; i >= 0 && !rows[i].trim(); i--) gone.add(i);
      }
    return rows.filter((_, i) => !gone.has(i)).join(eol);
  }
  if (old.length) {
    // Lines that stay the same keep even their spacing.
    const kept = next.map((n, i) => (old[i] && read(`[x]\n${n}`).lines[0].value === old[i].value && rows[old[i].at].split('=')[0].trim() === n.split('=')[0].trim() ? rows[old[i].at] : n));
    const out: string[] = [];
    rows.forEach((r, i) => {
      const n = old.findIndex(l => l.at === i);
      if (n < 0) out.push(r);
      else {
        if (n < kept.length) out.push(kept[n]);
        if (n === old.length - 1) out.push(...kept.slice(old.length));
      }
    });
    return out.join(eol);
  }
  const siblings = lines.filter(l => l.category === category);
  const header = headers.filter(h => h.name === category).pop();
  if (header) rows.splice((siblings.pop()?.at ?? header.at) + 1, 0, ...next);
  else {
    while (rows.length && !rows[rows.length - 1].trim()) rows.pop();
    rows.push(...(rows.length ? [''] : []), `[${category}]`, ...next, '');
  }
  return rows.join(eol);
}

/** One node for each setting, to compare two versions of the file. */
export function settingNodes(form: SettingsForm): SceneNode[] {
  const t: SceneNode['t'] = { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };
  return form.groups.flatMap(g => g.categories).flatMap(c => c.settings).filter(s => s.value !== undefined)
    .map(s => ({ key: `${s.category}.${s.key}`, id: s.key, kind: 'component', type: 'setting', t, sig: JSON.stringify(s.value), children: [] }));
}
