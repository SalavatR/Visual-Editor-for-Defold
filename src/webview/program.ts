import type { MaterialPreview } from '../core/material';

export interface Uniform {
  /** As in the material, without the name of the block around it. */
  name: string;
  type: number;
  size: number;
  /** With the names and numbers of its blocks. */
  full: string;
  at: WebGLUniformLocation;
}
const short = (name: string) => name.replace(/\[0\]$/, '').replace(/^.*\./, '');

/** The shaders of a material as Defold compiled them, ready to draw. */
export class Program {
  readonly uniforms: Uniform[] = [];
  readonly samplers: Uniform[] = [];
  readonly attributes = new Map<string, { at: number; type: number }>();
  readonly handle: WebGLProgram;

  constructor(private gl: WebGL2RenderingContext, m: MaterialPreview) {
    const p = (this.handle = gl.createProgram()!);
    for (const [kind, stage] of [[gl.VERTEX_SHADER, m.vertex], [gl.FRAGMENT_SHADER, m.fragment]] as const) {
      const s = gl.createShader(kind)!;
      gl.shaderSource(s, stage.code!);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`${stage.path}: ${gl.getShaderInfoLog(s)}`);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) ?? 'The two shaders do not fit together');
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
      const u = gl.getActiveUniform(p, i)!;
      const at = gl.getUniformLocation(p, u.name);
      if (!at) continue;
      const plain = [gl.FLOAT, gl.FLOAT_VEC2, gl.FLOAT_VEC3, gl.FLOAT_VEC4, gl.FLOAT_MAT2, gl.FLOAT_MAT3, gl.FLOAT_MAT4].includes(u.type as never);
      const texture = [gl.SAMPLER_2D, gl.UNSIGNED_INT_SAMPLER_2D, gl.INT_SAMPLER_2D, gl.SAMPLER_CUBE, gl.SAMPLER_3D, gl.SAMPLER_2D_ARRAY, gl.SAMPLER_2D_SHADOW].includes(u.type as never);
      if (plain || texture) (texture ? this.samplers : this.uniforms).push({ name: short(u.name), type: u.type, size: u.size, full: u.name, at });
    }
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i++) {
      const a = gl.getActiveAttrib(p, i)!;
      if (!a.name.startsWith('gl_')) this.attributes.set(short(a.name), { at: gl.getAttribLocation(p, a.name), type: a.type });
    }
  }

  /** Sets a value; numbers that are not given are 0, as in the engine. */
  set(u: Uniform, value: ArrayLike<number>) {
    const { gl } = this;
    const n = { [gl.FLOAT]: 1, [gl.FLOAT_VEC2]: 2, [gl.FLOAT_VEC3]: 3, [gl.FLOAT_VEC4]: 4, [gl.FLOAT_MAT2]: 4, [gl.FLOAT_MAT3]: 9, [gl.FLOAT_MAT4]: 16 }[u.type]!;
    const v = new Float32Array(n * u.size);
    // A 3x3 matrix is the corner of the 4x4 one.
    if (n === 9 && value.length === 16) for (let i = 0; i < 9; i++) v[i] = value[Math.floor(i / 3) * 4 + (i % 3)];
    else for (let i = 0; i < Math.min(v.length, value.length); i++) v[i] = value[i];
    if (n === 1) gl.uniform1fv(u.at, v);
    else if (n === 2) gl.uniform2fv(u.at, v);
    else if (n === 3) gl.uniform3fv(u.at, v);
    else if (u.type === gl.FLOAT_VEC4) gl.uniform4fv(u.at, v);
    else if (n === 4) gl.uniformMatrix2fv(u.at, false, v);
    else if (n === 9) gl.uniformMatrix3fv(u.at, false, v);
    else gl.uniformMatrix4fv(u.at, false, v);
  }
  dispose() {
    this.gl.deleteProgram(this.handle);
  }
}

/** How a texture is read, as the material says. */
export function applySampler(gl: WebGL2RenderingContext, s: MaterialPreview['samplers'][0] | undefined) {
  const wrap: Record<string, number> = { REPEAT: gl.REPEAT, MIRRORED_REPEAT: gl.MIRRORED_REPEAT, CLAMP_TO_EDGE: gl.CLAMP_TO_EDGE };
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap[s?.wrapU ?? ''] ?? gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap[s?.wrapV ?? ''] ?? gl.CLAMP_TO_EDGE);
  // The previews have no smaller versions of a texture.
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, s && /^NEAREST/.test(s.min) ? gl.NEAREST : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, s && /^NEAREST/.test(s.mag) ? gl.NEAREST : gl.LINEAR);
}
export function canvasOf(label: string, lost: () => void) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label);
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true, preserveDrawingBuffer: false });
  canvas.addEventListener('webglcontextlost', e => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', lost);
  return { canvas, gl };
}
