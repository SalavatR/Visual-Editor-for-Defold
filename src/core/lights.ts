// Light components, and what the shaders of Defold read of them.
import { all, num, str, sub } from './textproto';
import type { Message } from './textproto';

export type LightType = 'ambient' | 'directional' | 'point' | 'spot';
export interface Light {
  type: LightType;
  color: [number, number, number];
  intensity: number;
  range: number;
  /** Whole angles of the cone, in degrees. */
  inner: number;
  outer: number;
}
export const LIGHT_EXT = /^(ambient|directional|point|spot)_light$/;
/** As many as the shaders of Defold have room for. */
export const MAX_LIGHTS = 8;

export function readLight(ext: string, m: Message): Light {
  const fields = new Map(all(sub(sub(m, 'data'), 'struct'), 'fields').map(f => [str(f.msg, 'key'), sub(f.msg, 'value')]));
  const number = (name: string, d: number) => {
    const v = fields.get(name);
    return v ? num(v, 'number') : d;
  };
  const list = all(sub(fields.get('color'), 'list'), 'values').map(v => num(v.msg, 'number'));
  return {
    type: ext.replace('_light', '') as LightType,
    color: [0, 1, 2].map(i => list[i] ?? 1) as Light['color'],
    intensity: number('intensity', 1), range: number('range', 10), inner: number('inner_cone_angle', 0), outer: number('outer_cone_angle', 45),
  };
}

export interface LightSlot {
  position: number[];
  color: number[];
  direction_range: number[];
  params: number[];
}
/** The values of the shaders. The arrays stay the same, their numbers change. */
export interface LightValues {
  /** The sum of the ambient light, and how many others there are. */
  info: number[];
  slots: LightSlot[];
}
export const lightValues = (): LightValues => ({
  info: [0, 0, 0, 0],
  slots: Array.from({ length: MAX_LIGHTS }, () => ({ position: [0, 0, 0, 1], color: [0, 0, 0, 0], direction_range: [0, 0, 0, 0], params: [0, 0, 0, 0] })),
});

const TYPES: Partial<Record<LightType, number>> = { directional: 0, point: 1, spot: 2 };
const put = (to: number[], ...from: number[]) => from.forEach((v, i) => (to[i] = v));

/** `matrix`: of the object with the light, column by column. Without any light it looks as in Defold's editor. */
export function setLights(to: LightValues, lights: { light: Light; matrix: ArrayLike<number> }[]) {
  const ambient = [0, 0, 0];
  let n = 0;
  if (!lights.length) {
    ambient.fill(0.2);
    const [s] = to.slots;
    put(s.position, 0, 0, 0, 1);
    put(s.color, 1, 1, 1, 1);
    put(s.direction_range, 0, -1, 0, 0);
    put(s.params, 0, 1, 0, 0);
    n = 1;
  }
  for (const { light: l, matrix: m } of lights) {
    if (l.type === 'ambient') {
      l.color.forEach((c, i) => (ambient[i] += c * l.intensity));
      continue;
    }
    if (n === MAX_LIGHTS) continue;
    const s = to.slots[n++];
    const length = Math.hypot(m[8], m[9], m[10]) || 1;
    put(s.position, m[12], m[13], m[14], 1);
    put(s.color, ...l.color, 1);
    // Lights shine along the negative Z axis of their object.
    put(s.direction_range, -m[8] / length, -m[9] / length, -m[10] / length, l.range);
    put(s.params, TYPES[l.type]!, l.intensity, (Math.min(180, l.inner) * Math.PI) / 180, (Math.min(180, l.outer) * Math.PI) / 180);
  }
  put(to.info, ...ambient, n);
}
