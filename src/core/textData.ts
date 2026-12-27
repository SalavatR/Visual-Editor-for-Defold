// Data written as JSON or as a Lua table, with the place of every text. Lua is only read, never run.
import { Token, tokens } from './luaTokens';

export type Data =
  | { kind: 'text'; text: string; start: number; end: number }
  | { kind: 'table'; items: [string, Data][] }
  /** Another Lua file whose table stands here. */
  | { kind: 'require'; module: string }
  | { kind: 'other' };

const OTHER: Data = { kind: 'other' };

/** Reads JSON, also with comments and trailing commas. Undefined when it is broken. */
export function parseJson(text: string): Data | undefined {
  let i = 0;
  const space = () => {
    for (;;) {
      while (i < text.length && (text[i] <= ' ' || text[i] === '\uFEFF')) i++;
      if (text.startsWith('//', i)) i = (text.indexOf('\n', i) + 1 || text.length + 1) - 1;
      else if (text.startsWith('/*', i)) i = (text.indexOf('*/', i) + 1 || text.length) + 1;
      else return;
    }
  };
  const string = () => {
    const start = i;
    for (i++; text[i] !== '"'; i++) {
      if (i >= text.length) throw new Error('open string');
      if (text[i] === '\\') i++;
    }
    i++;
    return { text: JSON.parse(text.slice(start, i).replace(/[\t\n\r]/g, c => (c === '\t' ? '\\t' : c === '\n' ? '\\n' : '\\r'))) as string, start, end: i };
  };
  const value = (): Data => {
    space();
    const c = text[i];
    if (c === '"') return { kind: 'text', ...string() };
    if (c === '{' || c === '[') {
      const items: [string, Data][] = [];
      const close = c === '{' ? '}' : ']';
      i++;
      for (space(); text[i] !== close; space()) {
        let key = String(items.length + 1);
        if (c === '{') {
          if (text[i] !== '"') throw new Error('key');
          key = string().text;
          space();
          if (text[i++] !== ':') throw new Error('colon');
        }
        items.push([key, value()]);
        space();
        if (text[i] === ',') i++;
        else if (text[i] !== close) throw new Error('comma');
      }
      i++;
      return { kind: 'table', items };
    }
    const word = /[\w.+-]+/y;
    word.lastIndex = i;
    const m = word.exec(text);
    if (!m) throw new Error('value');
    i += m[0].length;
    return OTHER;
  };
  try {
    const out = value();
    space();
    return i >= text.length ? out : undefined;
  } catch {
    return undefined;
  }
}

/** The table that a Lua file returns. Undefined when it returns something else. */
export function parseLua(text: string): Data | undefined {
  const all = tokens(text);
  let i = 0;
  const is = (t: string, at = i) => all[at]?.kind === 'op' && all[at].text === t;
  /** Past an expression that is not plain data. */
  const skip = () => {
    for (let depth = 0; i < all.length; i++) {
      const { kind, text: t } = all[i];
      if (kind === 'name' && t === 'function') depth++;
      else if (kind === 'name' && t === 'end') depth--;
      // Every other block of a function body has an `end`, too.
      else if (kind === 'name' && depth > 0 && (t === 'if' || t === 'do')) depth++;
      else if (kind !== 'op') continue;
      else if (!depth && /^[,;})\]]$/.test(t)) return;
      else if (/^[{([]$/.test(t)) depth++;
      else if (/^[})\]]$/.test(t)) depth--;
    }
  };
  const ends = () => i >= all.length || is(',') || is(';') || is('}');
  const value = (): Data => {
    const first = all[i];
    let out: Data = OTHER;
    if (is('{')) out = table();
    else if (first?.kind === 'string') {
      let joined = '';
      let last: Token = first;
      for (;;) {
        last = all[i++];
        joined += last.text;
        if (is('..') && all[i + 1]?.kind === 'string') i++;
        else break;
      }
      out = { kind: 'text', text: joined, start: first.start, end: last.end };
    } else if (first?.text === 'require') {
      const name = all[is('(', i + 1) ? i + 2 : i + 1];
      if (name?.kind === 'string') {
        i += is('(', i + 1) ? 4 : 2;
        out = { kind: 'require', module: name.text };
      }
    }
    if (ends() || (out !== OTHER && all[i].kind === 'name')) return out;
    skip();
    return OTHER;
  };
  const table = (): Data => {
    const items: [string, Data][] = [];
    let next = 1;
    for (i++; i < all.length && !is('}'); ) {
      let key: string | undefined;
      if (all[i].kind === 'name' && is('=', i + 1)) {
        key = all[i].text;
        i += 2;
      } else if (is('[') && is(']', i + 2) && is('=', i + 3)) {
        key = all[i + 1].text;
        i += 4;
      }
      const before = i;
      const v = value();
      items.push([key ?? String(next++), v]);
      if (is(',') || is(';')) i++;
      else if (!is('}') && i === before) i++;
    }
    i++;
    return { kind: 'table', items };
  };

  // The last one outside of all functions.
  let at = -1;
  for (let k = 0, depth = 0; k < all.length; k++) {
    if (all[k].kind !== 'name') continue;
    if (/^(function|do|if|repeat)$/.test(all[k].text)) depth++;
    else if (/^(end|until)$/.test(all[k].text)) depth--;
    else if (all[k].text === 'return' && !depth) at = k;
  }
  if (at < 0) return undefined;
  if (is('{', at + 1)) {
    i = at + 1;
    return table();
  }
  // local M = { … } M.en = { … } return M
  const name = all[at + 1];
  if (name?.kind !== 'name' || at + 2 < all.length) return undefined;
  const root: Data = { kind: 'table', items: [] };
  let found = false;
  let depth = 0;
  for (i = 0; i < at; ) {
    const t = all[i];
    if (t.kind === 'name' && /^(function|do|if|repeat)$/.test(t.text)) depth++;
    else if (t.kind === 'name' && /^(end|until)$/.test(t.text)) depth--;
    if (depth || t.kind !== 'name' || t.text !== name.text || is('.', i - 1)) {
      i++;
      continue;
    }
    const path: string[] = [];
    i++;
    for (;;) {
      if (is('.') && all[i + 1]?.kind === 'name') {
        path.push(all[i + 1].text);
        i += 2;
      } else if (is('[') && is(']', i + 2) && all[i + 1].kind !== 'name') {
        path.push(all[i + 1].text);
        i += 3;
      } else break;
    }
    if (!is('=')) continue;
    i++;
    const from = i;
    if (!is('{') && all[i]?.kind !== 'string') continue;
    const v = is('{') ? table() : ({ kind: 'text', text: all[i].text, start: all[i].start, end: all[i++].end } as Data);
    if (i === from) i++;
    found = true;
    if (!path.length) {
      if (v.kind === 'table') root.items.push(...v.items);
      continue;
    }
    let into = root.items;
    for (const p of path.slice(0, -1)) {
      let next = into.find(([k, d]) => k === p && d.kind === 'table')?.[1];
      if (!next) into.push([p, (next = { kind: 'table', items: [] })]);
      into = (next as { items: [string, Data][] }).items;
    }
    into.push([path[path.length - 1], v]);
  }
  return found ? root : undefined;
}

export interface Leaf {
  key: string;
  text: string;
  start: number;
}
/** All texts of a table; the names on the way are joined with dots. */
export function leaves(d: Data, prefix = '', out: Leaf[] = []): Leaf[] {
  if (d.kind === 'text') out.push({ key: prefix, text: d.text, start: d.start });
  else if (d.kind === 'table') for (const [k, v] of d.items) leaves(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

/** Cells of a CSV or TSV file with their places. */
export function parseCsv(text: string): { text: string; start: number }[][] {
  const from = text.startsWith('\uFEFF') ? 1 : 0;
  const head = /^[^\r\n]*/.exec(text.slice(from))![0].replace(/"[^"]*"/g, '');
  const by = [',', ';', '\t'].map(c => [head.split(c).length, c] as const).sort((a, b) => b[0] - a[0])[0][1];
  const rows: { text: string; start: number }[][] = [];
  let row: { text: string; start: number }[] = [];
  for (let i = from; i < text.length; ) {
    const start = i;
    let cell = '';
    if (text[i] === '"') {
      for (i++; i < text.length; i++) {
        if (text[i] !== '"') cell += text[i];
        else if (text[i + 1] === '"') cell += text[i++];
        else break;
      }
      i++;
    }
    const rest = i;
    while (i < text.length && text[i] !== by && text[i] !== '\n') i++;
    cell += text.slice(rest, i).replace(/\r$/, '');
    row.push({ text: cell, start });
    if (text[i] === by && i + 1 < text.length) {
      i++;
      continue;
    }
    if (text[i] === by) row.push({ text: '', start: i });
    i++;
    rows.push(row);
    row = [];
  }
  if (row.length) rows.push(row);
  return rows.filter(r => r.some(c => c.text));
}
