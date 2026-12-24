// Merges game.project setting by setting.
import { parseLibrary } from './libraries';
import type { Conflict, MergeResult, Side } from './merge';
import { readSettings, setSetting } from './settings';

type Value = string | string[] | undefined;
const same = (a: Value, b: Value) => JSON.stringify(a) === JSON.stringify(b);

/** A library is the same one whatever its version. */
function libraryOf(address: string): string {
  const plain = address.replace(/[?#].*$/, '');
  const ref = parseLibrary(address)?.ref;
  return ref ? plain.split(ref).join('*').split(encodeURIComponent(ref)).join('*') : plain;
}
/** What people may see of an address: no token. */
function versionOf(address: string | undefined): string | undefined {
  if (address === undefined) return undefined;
  return parseLibrary(address)?.ref ?? address.replace(/[?#].*$/, '').replace(/\/\/[^/@]*@/, '//');
}

export function mergeSettings(base: string, ours: string, theirs: string, choices: Record<string, Side> = {}): MergeResult {
  const [b, o, t] = [base, ours, theirs].map(readSettings);
  const conflicts: Conflict[] = [];
  const decide = (chain: Conflict['chain'], title: string, detail: Conflict['details'][0]): Side => {
    const id = JSON.stringify(chain);
    conflicts.push({ id, chain, title, details: [detail] });
    return choices[id] ?? 'ours';
  };

  /** Each side adds and removes elements on its own; only the same library in two versions needs a decision. */
  const lists = (id: string, vb: string[], vo: string[], vt: string[]): string[] => {
    const libraries = id === 'project.dependencies';
    const keyed = (list: string[]) => {
      const names = list.map(v => (libraries ? libraryOf(v) : v));
      return new Map(list.map((v, i) => [names.indexOf(names[i]) !== names.lastIndexOf(names[i]) ? v : names[i], v]));
    };
    const [kb, ko, kt] = [vb, vo, vt].map(keyed);
    const pick = (k: string): string | undefined => {
      const [x, y, z] = [kb.get(k), ko.get(k), kt.get(k)];
      if (y === z || z === x) return y;
      if (y === x) return z;
      const side = decide([['settings', id], ['library', k]], k.replace(/\/-\/archive\/.*$|\/archive\/.*$|\/releases\/.*$|\/get\/.*$/, '').replace(/^https?:\/\/(?:[^/@]*@)?/, ''), { label: 'version', base: versionOf(x), ours: versionOf(y), theirs: versionOf(z) });
      return side === 'ours' ? y : z;
    };
    return [...ko.keys(), ...[...kt.keys()].filter(k => !ko.has(k))].map(pick).filter(v => v !== undefined);
  };

  const changes: [string, Value][] = [];
  for (const id of new Set([...o.keys(), ...t.keys()])) {
    const [vb, vo, vt] = [b.get(id), o.get(id), t.get(id)];
    if (same(vo, vt) || same(vt, vb)) continue;
    if (same(vo, vb)) changes.push([id, vt]);
    else if ([vb, vo, vt].every(v => v === undefined || Array.isArray(v))) changes.push([id, lists(id, (vb ?? []) as string[], (vo ?? []) as string[], (vt ?? []) as string[])]);
    else {
      const show = (v: Value) => (Array.isArray(v) ? v.join(', ') : v);
      if (decide([['settings', id]], id.replace(/^([^.]*)\./, '$1 / '), { label: '', base: show(vb), ours: show(vo), theirs: show(vt) }) === 'theirs') changes.push([id, vt]);
    }
  }
  let text = ours;
  for (const [id, value] of changes) {
    if (same(value, o.get(id))) continue;
    const at = id.indexOf('.');
    text = setSetting(text, id.slice(0, at), id.slice(at + 1), value ?? null, 'raw');
  }
  return { text, conflicts, problems: [] };
}

export function sameSettings(a: string, b: string): boolean {
  const [x, y] = [a, b].map(readSettings);
  return x.size === y.size && [...x].every(([k, v]) => same(v, y.get(k)));
}
