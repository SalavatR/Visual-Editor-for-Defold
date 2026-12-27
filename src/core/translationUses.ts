// Which texts the code asks for.
import { tokens } from './luaTokens';
import type { Data } from './textData';
import { CONTEXT } from './translations';

export interface Use {
  /** text: known in full. start: only how it begins. unknown: comes from elsewhere. table: a place in a table of texts. */
  kind: 'text' | 'start' | 'unknown' | 'table';
  key: string;
  start: number;
  end: number;
}

/** Functions of gettext, Defold Lang and i18n. */
export const FUNCTIONS = ['_', 'N_', 'gettext', 'ngettext', 'pgettext', 'npgettext', 'lang.txt', 'lang.txp', 'lang.txr', 'i18n', 'i18n.t', 'i18n.translate'];
const RESULT = /^(gettext|ngettext|pgettext|npgettext|t|txt|txp|translate)$/;

/** Reads the calls in Lua code. Names that end with .* are tables, such as l10n.text.* */
export function findUses(text: string, more: string[] = []): Use[] {
  const names = more.map(f => f.trim()).filter(Boolean);
  /** Their names, with the key that they stand for in this file. */
  const tables = new Map(names.filter(f => f.endsWith('.*')).map(f => [f.slice(0, -2), '']));
  const functions = new Set([...FUNCTIONS, ...names.filter(f => !f.endsWith('.*'))]);
  // Most files have none of them. This spares reading them in full.
  const words = [...functions, ...tables.keys()].map(f => f.slice(f.lastIndexOf('.') + 1).replace(/[$]/g, '\\$'));
  if (!new RegExp(`(?<![\\w])(?:${words.join('|')})(?![\\w])|\\.(?:t|txt|translate)\\b`).test(text)) return [];

  const all = tokens(text);
  const op = (i: number, t: string) => all[i]?.kind === 'op' && all[i].text === t;
  /** a.b.c or a:b that starts here. */
  const chain = (i: number) => {
    let name = all[i].text;
    let to = i + 1;
    while ((op(to, '.') || op(to, ':')) && all[to + 1]?.kind === 'name') {
      name += '.' + all[to + 1].text;
      to += 2;
    }
    return { name, to };
  };
  /** The key behind a table of texts, and where it ends. */
  const inTable = (i: number): { key: string; end: number; open: boolean } | undefined => {
    const { name } = chain(i);
    for (const [t, prefix] of tables) {
      if (name !== t && !name.startsWith(t + '.')) continue;
      let end = i + 1 + 2 * (t.split('.').length - 1);
      let key = prefix;
      // Methods of the text, after a colon, are not part of the key.
      for (;;) {
        if (op(end, '.') && all[end + 1]?.kind === 'name') {
          key += (key && '.') + all[end + 1].text;
          end += 2;
        } else if (op(end, '[') && op(end + 2, ']') && /^(string|number)$/.test(all[end + 1].kind)) {
          key += (key && '.') + all[end + 1].text;
          end += 3;
        } else return { key, end, open: op(end, '[') };
      }
    }
    return undefined;
  };
  const starts = (i: number) => all[i].kind === 'name' && !op(i - 1, '.') && !op(i - 1, ':');
  const known = (name: string) => functions.has(name) || [...functions].some(f => (f.includes('.') || /gettext$/.test(f)) && name.endsWith('.' + f));

  // local t = i18n.t, local tr = require("lang.lang").txt
  for (let i = 1; i < all.length - 1; i++) {
    if (!op(i, '=') || all[i - 1].kind !== 'name' || op(i - 2, '.')) continue;
    let at = i + 1;
    let required = false;
    if (all[at].text === 'require') {
      const module = all[op(at + 1, '(') ? at + 2 : at + 1]?.text.replace(/^.*[./]/, '');
      at += op(at + 1, '(') ? 4 : 2;
      if (!op(at, '.') || all[at + 1]?.kind !== 'name') continue;
      at++;
      required = true;
      if (tables.has(`${module}.${all[at].text}`)) {
        tables.set(all[i - 1].text, '');
        continue;
      }
    }
    if (all[at]?.kind !== 'name') continue;
    const { name, to } = chain(at);
    if (op(to, '(') || all[to]?.kind === 'string') continue;
    if (required ? RESULT.test(name) || functions.has(name) : name !== all[i - 1].text && known(name)) functions.add(all[i - 1].text);
  }

  const out: Use[] = [];
  /** The arguments of a call, as ranges of tokens. */
  const args = (i: number): [number, number][] => {
    const list: [number, number][] = [];
    let depth = 0;
    let from = i;
    for (; i < all.length; i++) {
      const t = all[i];
      if (t.kind === 'name' && t.text === 'function') depth++;
      else if (t.kind === 'name' && t.text === 'end') depth--;
      if (t.kind !== 'op') continue;
      if (!depth && (t.text === ')' || t.text === ',')) {
        if (i > from) list.push([from, i]);
        from = i + 1;
        if (t.text === ')') return list;
      } else if (/^[({[]$/.test(t.text)) depth++;
      else if (/^[)}\]]$/.test(t.text)) depth--;
    }
    return list;
  };
  /** "a" or "b" gives both; the part before `and` only decides. */
  const choices = ([from, to]: [number, number]): [number, number][] => {
    const list: [number, number][] = [];
    let depth = 0;
    let at = from;
    for (let i = from; i < to; i++) {
      const t = all[i];
      if (t.kind === 'op') depth += /^[({[]$/.test(t.text) ? 1 : /^[)}\]]$/.test(t.text) ? -1 : 0;
      else if (!depth && t.kind === 'name' && (t.text === 'and' || t.text === 'or')) {
        if (t.text === 'or') list.push([at, i]);
        at = i + 1;
      }
    }
    return [...list, [at, to]];
  };
  const closing = (i: number) => {
    let depth = 0;
    for (; i < all.length; i++) if (op(i, '(')) depth++;
    else if (op(i, ')') && !--depth) return i;
    return -1;
  };
  const read = (range: [number, number], context?: string): Use[] =>
    choices(range).flatMap(([from, to]): Use[] => {
      while (op(from, '(') && closing(from) === to - 1) [from, to] = [from + 1, to - 1];
      if (from >= to || (to - from === 1 && all[from].text === 'nil')) return [];
      const place = { start: all[from].start, end: all[to - 1].end };
      const prefix = context === undefined ? '' : context + CONTEXT;
      let text = '';
      let i = from;
      for (; i < to && all[i].kind === 'string'; i += 2) {
        text += all[i].text;
        if (i + 1 >= to) return [{ kind: 'text', key: prefix + text, ...place }];
        if (!op(i + 1, '..')) break;
      }
      // ("quest_%d"):format(id)
      if (i === from) {
        const inner = op(from, '(') && all[from + 1]?.kind === 'string' && op(from + 2, ')') && op(from + 3, ':') ? all[from + 1] : all[from].text === 'string' && all[from + 2]?.text === 'format' && all[from + 4]?.kind === 'string' ? all[from + 4] : undefined;
        if (inner) text = inner.text.split('%')[0];
      }
      return [text ? { kind: 'start', key: prefix + text, ...place } : { kind: 'unknown', key: '', ...place }];
    });

  /** local text, n = l10n.text.journal, 1: from here on `text` stands for that table, until the name is taken again. */
  const renamed = new Set<number>();
  const declare = (i: number) => {
    const list: string[] = [];
    let at = i + 1;
    for (; all[at]?.kind === 'name'; at += 2) {
      list.push(all[at].text);
      renamed.add(at);
      if (!op(at + 1, ',')) break;
    }
    const values = new Map<string, string>();
    if (op(at + 1, '='))
      for (at += 2; list.length > values.size && all[at]?.kind === 'name'; at++) {
        const part = inTable(at);
        const { to } = chain(at);
        const end = part?.end ?? to;
        const required = all[at].text === 'require' && all[i + 1].text === list[0] && tables.get(list[0]) === '';
        if (required) return;
        const table = part && !part.open && !op(end, ':') && !op(end, '(');
        // Giving a table another name is not a use of all its texts.
        if (table) renamed.add(at);
        values.set(list[values.size], table ? part.key : '\n');
        if (!op(end, ',')) break;
        at = end;
      }
    for (const name of list) {
      const key = values.get(name);
      if (key === undefined || key === '\n') tables.delete(name);
      else tables.set(name, key);
    }
  };

  for (let i = 0; i < all.length; i++) {
    if (tables.size && all[i].kind === 'name' && all[i].text === 'local') declare(i);
    if (!starts(i)) continue;
    const { name, to } = chain(i);
    if (all[i - 1]?.text === 'function') continue;
    if (known(name)) {
      if (all[to]?.kind === 'string') out.push({ kind: 'text', key: all[to].text, start: all[to].start, end: all[to].end });
      else if (op(to, '(')) {
        const list = args(to + 1);
        const contextual = /(^|\.)n?pgettext$/.test(name);
        const context = contextual && list[0] && all[list[0][0]].kind === 'string' ? all[list[0][0]].text : undefined;
        const key = list[contextual ? 1 : 0];
        if (key && contextual && context === undefined) out.push({ kind: 'unknown', key: '', start: all[key[0]].start, end: all[key[1] - 1].end });
        else if (key) out.push(...read(key, context));
      }
      continue;
    }
    const part = inTable(i);
    if (part?.key && !renamed.has(i) && !op(part.end, '=')) out.push({ kind: 'table', key: part.key + (part.open ? '.' : ''), start: all[i].start, end: all[part.end - 1].end });
  }
  return out;
}

/** A path such as quests.*.title: * is any one name or number, ** any number of them. A name alone is found everywhere, .name only at the top. */
function pathTest(path: string): (at: string[]) => boolean {
  const parts = path.trim().split('.');
  const want = parts.length === 1 && parts[0] !== '*' ? ['**', ...parts] : parts[0] === '' ? parts.slice(1) : parts;
  const match = (at: string[], i: number, j: number): boolean => {
    if (j === want.length) return i === at.length;
    if (want[j] === '**') return match(at, i, j + 1) || (i < at.length && match(at, i + 1, j));
    return i < at.length && (want[j] === '*' || want[j] === at[i]) && match(at, i + 1, j + 1);
  };
  return at => match(at, 0, 0);
}

/** Texts that the project keeps in its data, by their paths. A path to a list of texts means all of them. */
export function dataUses(d: Data, fields: string[], found?: Set<string>): Use[] {
  const tests = fields.filter(f => f.trim()).map(f => ({ f, test: pathTest(f) }));
  const fits = (path: string[]) => tests.filter(t => t.test(path)).map(t => found?.add(t.f)).length > 0;
  const out: Use[] = [];
  const at: string[] = [];
  const visit = (x: Data) => {
    if (x.kind === 'text') {
      if (x.text.trim() && (fits(at) || (/^\d+$/.test(at[at.length - 1]) && fits(at.slice(0, -1))))) out.push({ kind: 'text', key: x.text, start: x.start, end: x.end });
    } else if (x.kind === 'table')
      for (const [k, v] of x.items) {
        at.push(k);
        visit(v);
        at.pop();
      }
  };
  visit(d);
  return out;
}

export interface DataPath {
  path: string;
  /** Different texts at this path, and how many of them are translated. */
  texts: number;
  known: number;
  /** One that is translated, and some that are not. */
  example: string;
  others: string[];
}
/** The paths of a data file that hold translated texts. Lists, and tables with many entries of one kind, become *. */
export function dataPaths(d: Data, known: (text: string) => boolean): DataPath[] {
  const by = new Map<string, Set<string>>();
  const alike = (items: [string, Data][]) => {
    if (items.length < 2) return false;
    const count = new Map<string, number>();
    for (const [, v] of items) {
      if (v.kind !== 'table') return false;
      // That lists have a first and a second entry in common says nothing.
      for (const [k] of v.items) if (!/^\d+$/.test(k)) count.set(k, (count.get(k) ?? 0) + 1);
    }
    return Math.max(0, ...count.values()) >= items.length * 0.8;
  };
  // All tables at one path are looked at together, so that one with a single entry is written like the others.
  const visit = (level: Data[], path: string[]) => {
    const texts = level.flatMap(x => (x.kind === 'text' && x.text.trim() ? [x.text] : []));
    if (texts.length) by.set((path.length === 1 && path[0] !== '*' ? '.' : '') + path.join('.'), new Set(texts));
    const lists: Data[] = [];
    const items: [string, Data][] = [];
    for (const x of level) if (x.kind === 'table') {
      if (x.items.every(([k]) => /^\d+$/.test(k))) for (const [, v] of x.items) lists.push(v);
      else items.push(...x.items);
    }
    const many = new Set(items.map(([k]) => k)).size > 4 && items.every(([, v]) => v.kind === 'text' && known(v.text));
    if (many || alike(items)) lists.push(...items.splice(0).map(([, v]) => v));
    if (lists.length) visit(lists, [...path, '*']);
    const next = new Map<string, Data[]>();
    for (const [k, v] of items) next.set(k, [...(next.get(k) ?? []), v]);
    for (const [k, list] of next) visit(list, [...path, k]);
  };
  visit([d], []);
  return [...by].flatMap(([path, texts]) => {
    const [yes, no] = [[...texts].filter(known), [...texts].filter(t => !known(t))];
    return yes.length ? [{ path, texts: texts.size, known: yes.length, example: yes[0], others: no.slice(0, 3) }] : [];
  }).sort((a, b) => b.known / b.texts - a.known / a.texts || b.known - a.known);
}

/** Answers whether a text is there, for all kinds of use. */
export class Keys {
  private all: Set<string>;
  private sorted?: string[];
  constructor(keys: Iterable<string>) {
    this.all = new Set(keys);
  }
  has(u: Use): boolean {
    if (u.kind === 'unknown') return true;
    if (u.kind === 'text') return this.all.has(u.key);
    if (u.kind === 'table' && this.all.has(u.key)) return true;
    const start = u.kind === 'table' && !u.key.endsWith('.') ? u.key + '.' : u.key;
    return this.starting(start).next().done === false;
  }
  /** The keys that a use can mean. */
  *of(u: Use): Generator<string> {
    if (this.all.has(u.key)) yield u.key;
    if (u.kind === 'start') yield* this.starting(u.key);
    if (u.kind === 'table') yield* this.starting(u.key.endsWith('.') ? u.key : u.key + '.');
  }
  private *starting(s: string): Generator<string> {
    const list = (this.sorted ??= [...this.all].sort());
    let [lo, hi] = [0, list.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid] < s) lo = mid + 1;
      else hi = mid;
    }
    for (; lo < list.length && list[lo].startsWith(s); lo++) yield list[lo];
  }
}
