// Fits the shaders of a material, as Defold compiles them, to a scene that keeps vertices in the space of their node.
import type { MaterialPreview } from './material';

export interface ShaderUniform {
  /** Name of the block in the shader. */
  block?: string;
  name: string;
  type: string;
  /** Length of an array. */
  size: number;
  /** The block is a list of this many. */
  blocks?: number;
}
/** The lights of a scene. The engine sets them, not the material. */
export const isLight = (u: { name: string; blocks?: number }) => u.name === 'light_info' || (!!u.blocks && /^(position|color|direction_range|params)$/.test(u.name));
export interface SceneShader {
  vertex: string;
  fragment: string;
  uniforms: ShaderUniform[];
  /** Constants without any effect on the picture. */
  idle: string[];
  samplers: string[];
  /** Those of them that read a cubemap. */
  cubes: string[];
  /** Vertex attributes with their types. */
  attributes: Record<string, string>;
}

const PRECISION = '(?:(?:highp|mediump|lowp)\\s+)?';

/** The names in the blocks of both stages must not meet, because three.js knows only one list. */
function uniformsOf(code: string, prefix: string): { code: string; uniforms: ShaderUniform[] } {
  const structs = new Map([...code.matchAll(/struct\s+(\w+)\s*\{([^}]*)\}\s*;/g)].map(m => [m[1], m[2]]));
  const uniforms: ShaderUniform[] = [];
  const field = (list: string, block?: string, blocks?: string) => {
    for (const m of list.matchAll(new RegExp(`${PRECISION}(\\w+)\\s+(\\w+)(?:\\[(\\d+)\\])?\\s*;`, 'g'))) uniforms.push({ ...(block && { block }), ...(blocks && { blocks: Number(blocks) }), type: m[1], name: m[2], size: Number(m[3] ?? 0) });
  };
  for (const m of [...code.matchAll(new RegExp(`uniform\\s+(${PRECISION}(\\w+)\\s+(\\w+)(?:\\[(\\d+)\\])?\\s*;)`, 'g'))]) {
    const fields = structs.get(m[2]);
    if (fields === undefined) {
      field(m[1]);
      continue;
    }
    code = code.replace(new RegExp(`\\b${m[3]}\\b`, 'g'), prefix + m[3]);
    field(fields, prefix + m[3], m[4]);
  }
  return { code, uniforms };
}

/** Replaces an attribute by a variable that is calculated from it first. */
function derive(code: string, name: string, make: (type: string) => string, extra: string): string {
  const declared = new RegExp(`((?:layout\\([^)]*\\)\\s*)?\\bin\\s+${PRECISION}(\\w+)\\s+${name}\\s*;)`).exec(code);
  if (!declared) return code;
  const at = declared.index + declared[1].length;
  const use = new RegExp(`(?<![.\\w])${name}\\b`, 'g');
  const own = `ds_${name}`;
  const rest = code.slice(at).replace(use, own).replace(/void\s+main\s*\(\s*(?:void)?\s*\)\s*\{/, m => `${m}\n    ${own} = ${make(declared[2])};`);
  return `${code.slice(0, declared.index).replace(use, own)}${declared[1]}\n${extra}\n${declared[2]} ${own};${rest}`;
}

export function sceneShader(m: MaterialPreview): SceneShader {
  const strip = (code: string) => code.replace(/^\s*#version[^\n]*\n/, '');
  // Instanced models get their place as attributes, here there is one of each.
  const instance = (code: string) => code.replace(new RegExp(`(?:layout\\([^)]*\\)\\s*)?\\bin\\s+${PRECISION}mat4\\s+(mtx_world|mtx_normal)\\s*;`, 'g'), (_, name: string) => {
    const own = name === 'mtx_world' ? 'ds_world' : 'ds_normal';
    return `uniform highp mat4 ${own};\n#define ${name} ${own}`;
  });
  const v = uniformsOf(instance(strip(m.vertex.code ?? '')), 'v');
  const f = uniformsOf(strip(m.fragment.code ?? ''), 'f');
  const attributes = Object.fromEntries([...v.code.matchAll(new RegExp(`\\bin\\s+${PRECISION}(\\w+)\\s+(\\w+)\\s*;`, 'g'))].map(a => [a[2], a[1]]));
  let vertex = v.code;
  if (m.world) vertex = derive(vertex, 'position', t => (t === 'vec4' ? 'ds_world * vec4(position.xyz, 1.0)' : t === 'vec3' ? '(ds_world * vec4(position, 1.0)).xyz' : '(ds_world * vec4(position, 0.0, 1.0)).xy'), 'uniform highp mat4 ds_world;');
  // The width of the soft edge of a glyph depends on its size on the screen.
  vertex = derive(vertex, 'sdf_params', () => 'vec4(sdf_params.xy, sdf_params.z / ds_scale, sdf_params.w)', 'uniform highp float ds_scale;');
  // The scene fills its own.
  const all = [...v.uniforms, ...f.uniforms].filter(u => !/^ds_(world|normal)$/.test(u.name));
  // What the fragment shader does not read does not count, such as the `light` of `model.vp`.
  const unread = [...v.code.matchAll(new RegExp(`\\bout\\s+${PRECISION}\\w+\\s+(\\w+)\\s*;`, 'g'))].map(o => o[1]).filter(o => !new RegExp(`\\bin\\s+${PRECISION}\\w+\\s+${o}\\s*;`).test(f.code));
  const matters = v.code.replace(/^\s*(\w+) = [^;]*;$/gm, (line, name: string) => (unread.includes(name) ? '' : line)) + f.code;
  const idle = all.filter(u => u.block && !u.blocks && !new RegExp(`\\b${u.block}\\.${u.name}\\b`).test(matters)).map(u => u.name).filter(name => !all.some(u => u.name === name && (!u.block || new RegExp(`\\b${u.block}\\.${name}\\b`).test(matters))));
  const sampler = (u: ShaderUniform) => /sampler/.test(u.type);
  return { vertex, fragment: f.code, uniforms: all.filter(u => !sampler(u)), idle, samplers: all.filter(sampler).map(u => u.name), cubes: all.filter(u => u.type === 'samplerCube').map(u => u.name), attributes };
}
