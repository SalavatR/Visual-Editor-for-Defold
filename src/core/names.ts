// The animations that a file plays by name: finds those that do not exist, and renames them with their image.
import { baseName } from './atlas';
import { applyOps, Op, Path } from './edit';
import { Move, moved } from './refs';
import { renamer, Resources } from './resources';
import { extOf, ROOT_TYPES } from './schema';
import { plainNode } from './spineNode';
import { all, get, Message, parse, scalarOf, str } from './textproto';

export interface Problem {
  start: number;
  end: number;
  message: string;
}
/** A field that holds the name of an animation. */
interface Use {
  /** The atlas or Spine scene that has the animation. */
  from: string;
  name: string;
  spine: boolean;
  /** Where it is written: the message, the field, and what the field has before the name. */
  path: Path;
  field: string;
  before: string;
  /** The field of the file around it. */
  outer: { start: number; end: number };
}

const SPINE = /^spine/;
const NAMES = /^(go|collection|gui|particlefx|sprite|spinemodel)$/;
const table = (root: Message, list: string, name: string, path: string) => all(root, list).flatMap((f): [string, string][] => (f.msg ? [[str(f.msg, name), str(f.msg, path)]] : []));

/** The texture that a node inside a template names, when the template brings it along. */
async function templateTexture(res: Resources, root: Message, id: string, texture: string, depth = 0): Promise<string | undefined> {
  const slash = id.indexOf('/');
  const owner = slash > 0 && depth < 10 ? all(root, 'nodes').find(f => str(f.msg, 'id') === id.slice(0, slash)) : undefined;
  const path = str(owner?.msg, 'template');
  if (!path) return undefined;
  const inner = await res.message(path).catch(() => undefined);
  if (!inner) return undefined;
  return new Map(table(inner, 'textures', 'name', 'texture')).get(texture) ?? templateTexture(res, inner, id.slice(slash + 1), texture, depth + 1);
}

async function usesIn(res: Resources, type: string, root: Message, size: number): Promise<Use[]> {
  const out: Use[] = [];
  const component = (of: string, m: Message, path: Path, outer: Use['outer']) => {
    const spine = SPINE.test(of);
    if (!spine && of !== 'sprite') return;
    const from = spine ? str(m, 'spine_scene') : str(all(m, 'textures')[0]?.msg, 'texture') || str(m, 'tile_set');
    const name = str(m, 'default_animation');
    if (from && name) out.push({ from, name, spine, path, field: 'default_animation', before: '', outer });
  };
  const nested = (m: Message, path: Path): [Message, Path] => {
    const data = get(m, 'data');
    return data?.msg ? [data.msg, [...path, 'data', 0]] : [parse(data ? scalarOf(m, data) : ''), [...path, 'data', 0, '@']];
  };
  const object = (m: Message, path: Path, outer?: Use['outer']) =>
    all(m, 'embedded_components').forEach((f, i) => f.msg && component(str(f.msg, 'type'), ...nested(f.msg, [...path, 'embedded_components', i]), outer ?? f));

  if (type === 'go') object(root, []);
  else if (type === 'collection') all(root, 'embedded_instances').forEach((f, i) => f.msg && object(...nested(f.msg, ['embedded_instances', i]), f));
  else if (type === 'sprite' || type === 'spinemodel') component(type, root, [], { start: 0, end: size });
  else if (type === 'particlefx')
    all(root, 'emitters').forEach((f, i) => {
      const [from, name] = [str(f.msg, 'tile_source'), str(f.msg, 'animation')];
      if (from && name) out.push({ from, name, spine: false, path: ['emitters', i], field: 'animation', before: '', outer: f });
    });
  else {
    const textures = new Map(table(root, 'textures', 'name', 'texture'));
    const spines = new Map([...table(root, 'resources', 'name', 'path'), ...table(root, 'spine_scenes', 'name', 'spine_scene')]);
    const nodes = async (owner: Message, path: Path) => {
      for (const [i, f] of all(owner, 'nodes').entries()) {
        const at: Path = [...path, 'nodes', i];
        const texture = str(f.msg, 'texture');
        const slash = texture.indexOf('/');
        const list = texture.slice(0, slash);
        const from = slash > 0 ? textures.get(list) ?? (await templateTexture(res, root, str(f.msg, 'id'), list)) : undefined;
        if (from) out.push({ from, name: texture.slice(slash + 1), spine: false, path: at, field: 'texture', before: list + '/', outer: f });
        const spine = f.msg && plainNode(f.msg);
        const scene = spines.get(str(spine, 'spine_scene'));
        const name = str(spine, 'spine_default_animation');
        if (scene && name) out.push({ from: scene, name, spine: true, path: at, field: 'spine_default_animation', before: '', outer: f });
      }
    };
    await nodes(root, []);
    for (const [i, l] of all(root, 'layouts').entries()) if (l.msg) await nodes(l.msg, ['layouts', i]);
  }
  return out;
}

export async function brokenNames(res: Resources, file: string, text: string): Promise<Problem[]> {
  const type = extOf(file);
  if (!NAMES.test(type)) return [];
  let uses: Use[];
  try {
    uses = await usesIn(res, type, parse(text), text.length);
  } catch (e) {
    return [{ start: 0, end: 1, message: `This file cannot be read: ${(e as Error).message}` }];
  }
  const out: Problem[] = [];
  for (const u of uses) {
    try {
      if (u.spine ? (await res.spine(u.from)).animations.includes(u.name) : (await res.frames(u.from)).has(u.name)) continue;
    } catch {
      // Files that cannot be read are the business of the path check.
      continue;
    }
    // Narrows a position in nested data to the name inside the field of the file.
    const { start, end } = u.outer;
    const name = (u.before + u.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const at = new RegExp(`\\b${u.field}(?:"\\s*type:\\s*\\w+\\s*string)?:\\s*\\\\*"${name}\\\\*"`).exec(text.slice(start, end));
    out.push({ ...(at ? { start: start + at.index, end: start + at.index + at[0].length } : { start, end: start + 1 }), message: `No animation "${u.name}" in ${u.from}` });
  }
  return out;
}

/** The new name of an animation that comes from an image, or undefined when it stays the same. */
async function renamed(res: Resources, from: string, name: string, moves: Move[]): Promise<string | undefined> {
  if (/^(png|jpe?g|webp)$/.test(extOf(from))) {
    const now = baseName(moved(from, moves));
    return baseName(from) === name && now !== name ? now : undefined;
  }
  if (extOf(from) !== 'atlas') return undefined;
  const atlas = await res.message(from);
  // An animation with that name wins over the image, and does not change.
  if (all(atlas, 'animations').some(a => str(a.msg, 'id') === name)) return undefined;
  const rename = renamer(str(atlas, 'rename_patterns'));
  const images = all(atlas, 'images').map(f => str(f.msg, 'image')).filter(i => rename(baseName(i)) === name);
  const now = new Set(images.map(i => rename(baseName(moved(i, moves)))));
  // Another image can still have the old name.
  return !now.size || now.has(name) ? undefined : [...now][0];
}

/** Changes the names of images that move to another file name. `res` has the project as it was before. */
export async function renameNames(res: Resources, file: string, text: string, moves: Move[]): Promise<string> {
  const type = extOf(file);
  if (!NAMES.test(type)) return text;
  const ops: Op[] = [];
  try {
    for (const u of await usesIn(res, type, parse(text), text.length)) {
      const now = u.spine ? undefined : await renamed(res, u.from, u.name, moves).catch(() => undefined);
      if (now !== undefined) ops.push({ op: 'set', path: u.path, names: [u.field], value: u.before + now });
    }
  } catch {
    return text; // The check for broken references reports it.
  }
  return ops.length ? applyOps(text, ROOT_TYPES[type], ops) : text;
}

/** Places that still use the old name of an image: strings in code, and attachments of skeletons. `res` has the project as it is now. */
export async function oldNames(res: Resources, file: string, text: string, names: string[]): Promise<Problem[]> {
  const type = extOf(file);
  const out: Problem[] = [];
  if (/^(lua|script|gui_script|render_script|editor_script)$/.test(type)) {
    for (const m of text.matchAll(/(["'])([^"'\\\r\n]+)\1/g)) if (names.includes(m[2])) out.push({ start: m.index + 1, end: m.index + 1 + m[2].length, message: `The image "${m[2]}" has another name now` });
  } else if (type === 'spinescene') {
    const missing = (await res.spine(file).catch(() => undefined))?.missing ?? [];
    const at = /\batlas:\s*"[^"]*"/.exec(text);
    for (const n of names) if (at && missing.includes(n)) out.push({ start: at.index, end: at.index + at[0].length, message: `The skeleton needs the image "${n}", which has another name now` });
  }
  return out;
}
