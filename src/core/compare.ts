import type { SceneNode } from './scene';
import { Message, rawOf } from './textproto';

export type Change = 'added' | 'removed' | 'changed';

/** Fingerprint of a message that ignores formatting. `skip` lists fields that are compared elsewhere. */
export function signature(m: Message, skip: string[], extra = ''): string {
  const text = (msg: Message): string => msg.fields.map(f => (f.msg ? `${f.name}{${text(f.msg)}}` : `${f.name}:${rawOf(msg, f)}`)).join();
  const s = extra + '|' + m.fields.filter(f => !skip.includes(f.name)).map(f => (f.msg ? `${f.name}{${text(f.msg)}}` : `${f.name}:${rawOf(m, f)}`)).sort().join();
  // Two 32 bit FNV-1a hashes: short enough to travel with every node.
  let [a, b] = [0x811c9dc5, 0x1000193];
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ s.charCodeAt(i), 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** What differs between two versions of a file, by node key, as seen from each side. */
export function compare(before: SceneNode[], after: SceneNode[]): { before: Record<string, Change>; after: Record<string, Change> } {
  const index = (list: SceneNode[], parent = '', out = new Map<string, string>()) => {
    for (const n of list) {
      if (n.sig !== undefined) out.set(n.key, `${n.sig} ${n.kind === 'go' || n.kind === 'collection' || n.kind === 'node' ? parent : ''}`);
      index(n.children, n.key, out);
    }
    return out;
  };
  const [a, b] = [index(before), index(after)];
  const out = { before: {} as Record<string, Change>, after: {} as Record<string, Change> };
  for (const [k, sig] of a) {
    if (!b.has(k)) out.before[k] = 'removed';
    else if (b.get(k) !== sig) out.before[k] = out.after[k] = 'changed';
  }
  for (const k of b.keys()) if (!a.has(k)) out.after[k] = 'added';
  return out;
}
