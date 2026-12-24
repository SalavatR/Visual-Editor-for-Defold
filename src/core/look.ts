// How the material of a sprite or a GUI node changes the picture, as far as the scene has to know.
import { projectValue, Resources } from './resources';
import { all, num, rawOf, str, sub } from './textproto';
import type { Message } from './textproto';

export interface Look {
  /** Path of the material. */
  material: string;
  /** Has shaders of its own. */
  custom?: boolean;
  /** Has shaders of its own, but they show nothing until a script sets their constants. */
  waits?: boolean;
  /** Pixels stay sharp when they are enlarged. */
  nearest?: boolean;
  tint?: number[];
  /** Vertex attributes that the component sets. */
  values?: Record<string, number[]>;
  /** Has a constant for the time. */
  moves?: boolean;
}

/** They do what the scene does anyway. */
const STANDARD = /^\/builtins\/materials\/(sprite|gui|tile_map|particlefx)\.(vp|fp)$|^\/defold-spine\/assets\/spine\.(vp|fp)$/;
const CONSTANTS = ['vertex_constants', 'fragment_constants'];

/** Undefined when there is nothing special about the material. */
export function lookOf(res: Resources, path: string): Promise<Look | undefined> {
  return res.derived('look:' + path, async () => {
    const m = await res.message(path);
    const look: Look = { material: path };
    const constants = CONSTANTS.flatMap(f => all(m, f)).flatMap(({ msg }) => {
      const type = str(msg, 'type', 'CONSTANT_TYPE_USER');
      return /USER/.test(type) ? [{ name: str(msg, 'name'), value: ['x', 'y', 'z', 'w'].map(k => num(all(msg, 'value')[0]?.msg, k)) }] : [];
    });
    const own = ['vertex_program', 'fragment_program'].some(f => !STANDARD.test(str(m, f)));
    // Values that are all zero wait for a script. Without them the shader shows black, or nothing.
    if (own) {
      if (constants.every(c => isTime(c.name) || c.value.slice(0, 3).some(v => v))) look.custom = true;
      else look.waits = true;
      if (constants.some(c => isTime(c.name))) look.moves = true;
    }
    const tint = constants.find(c => c.name === 'tint')?.value;
    if (tint && tint.some(v => v !== 1)) look.tint = tint;
    const filter = str(all(m, 'samplers')[0]?.msg, 'filter_mag', 'FILTER_MODE_MAG_DEFAULT');
    if (/NEAREST/.test(filter) || (/DEFAULT/.test(filter) && (await projectValue(res, 'graphics', 'default_texture_mag_filter')) === 'nearest')) look.nearest = true;
    return look.custom || look.waits || look.tint || look.nearest ? look : undefined;
  });
}
export const isTime = (name: string) => /(^|_)time$/i.test(name);

/** Values for vertex attributes, as sprites have them. */
export function attributeValues(m: Message): Record<string, number[]> | undefined {
  const list = all(m, 'attributes').map(({ msg: a }) => [str(a, 'name'), ['double_values', 'long_values'].flatMap(k => { const v = sub(a, k); return all(v, 'v').map(f => Number(rawOf(v!, f))); })] as const);
  return list.length ? Object.fromEntries(list) : undefined;
}
