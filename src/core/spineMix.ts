// Skeletons as the preview needs them: read from text or a binary file, with skins put together
// and with bones that leave a mark. The Spine plugin and our own calculation get the same.
import { skeletonOf, Skeleton } from './spine';
import { isSkel, readSkel } from './spineSkel';

type Json = Record<string, any>;

export const skeletonJson = (path: string, data: Uint8Array): Json => (isSkel(path) ? readSkel(data) : (JSON.parse(new TextDecoder().decode(data)) as Json));
export const loadSkeleton = (path: string, data: Uint8Array): Skeleton => skeletonOf(skeletonJson(path, data));

/** Separates the names of skins that are worn together. */
const PLUS = '\n';
/** The name of a combination; of one skin its own. */
export const mixName = (skins: string[]) => skins.join(PLUS);
export const mixOf = (name: string) => name.split(PLUS);

/** Adds a skin that has everything of several others. Where they have the same thing, the later one wins. */
export function addMix(j: Json, name: string) {
  const parts = mixOf(name);
  if (parts.length < 2) return;
  const skins: Json[] = Array.isArray(j.skins) ? j.skins : (j.skins = Object.entries(j.skins ?? {}).map(([n, attachments]) => ({ name: n, attachments })));
  const mix: Json = { name, attachments: {} };
  for (const s of parts.map(p => skins.find(o => o.name === p)).filter(s => s !== undefined)) {
    for (const [slot, list] of Object.entries((s.attachments ?? {}) as Json)) mix.attachments[slot] = { ...mix.attachments[slot], ...list };
    for (const k of ['bones', 'ik', 'transform', 'path', 'physics']) if (s[k]) mix[k] = [...new Set([...(mix[k] ?? []), ...s[k]])];
  }
  skins.push(mix);
  // Timelines belong to the attachments of one skin, and the mix has attachments of its own.
  for (const a of Object.values((j.animations ?? {}) as Json)) {
    const lines: Json = {};
    for (const p of parts)
      for (const [slot, list] of Object.entries((a.attachments?.[p] ?? {}) as Json))
        for (const [key, line] of Object.entries(list as Json))
          if (lastWith(skins, parts, slot, key) === p) (lines[slot] ??= {})[key] = line;
    if (Object.keys(lines).length) a.attachments[name] = lines;
  }
}
const lastWith = (skins: Json[], parts: string[], slot: string, key: string) => parts.filter(p => skins.find(s => s.name === p)?.attachments?.[slot]?.[key]).at(-1);

const MARK = '\u0001bone ';
export const markName = (index: number) => MARK + index;
/** The bone whose mark an image is. */
export const markedBone = (region: string) => (region.startsWith(MARK) ? Number(region.slice(MARK.length)) : undefined);

/** Gives every bone a square of 1 by 1 at its origin, which shows where the bone is and how it is turned and stretched. */
export function addMarks(j: Json) {
  const skins: Json[] = Array.isArray(j.skins) ? j.skins : (j.skins = Object.entries(j.skins ?? {}).map(([n, attachments]) => ({ name: n, attachments })));
  let def = skins.find(s => s.name === 'default');
  if (!def) skins.unshift((def = { name: 'default', attachments: {} }));
  def.attachments ??= {};
  const marks = ((j.bones ?? []) as Json[]).map((b, i) => {
    def!.attachments[markName(i)] = { [markName(i)]: { width: 1, height: 1 } };
    return { name: markName(i), bone: b.name, attachment: markName(i) };
  });
  // First, so that nothing clips them.
  j.slots = [...marks, ...(j.slots ?? [])];
}

export interface Variant {
  skin: string;
  marks?: boolean;
}
/** The skeleton for one request: a new object each time. */
export function variant(path: string, data: Uint8Array, v: Variant): Json {
  const j = skeletonJson(path, data);
  addMix(j, v.skin);
  if (v.marks) addMarks(j);
  return j;
}
