import * as THREE from 'three';
import type { Changed } from '../core/paths';
import type { MaterialPreview } from '../core/material';
import { h } from './dom';
import { parse, str } from '../core/textproto';
import { CUBE_SIDES } from '../core/scene';
import { lightValues, LightSlot, setLights } from '../core/lights';
import { applySampler, canvasOf, Program } from './program';

export type Shape = 'quad' | 'floor' | 'cube' | 'sphere';
export interface MaterialState {
  shape?: Shape;
  back?: string;
  images?: Record<string, string>;
  /** Constants to try out, instead of those in the file. */
  values?: Record<string, number[]>;
  turn?: [number, number];
}
interface Host {
  bytes(path: string): Promise<Uint8Array | null>;
  pick(exts: string[]): Promise<string | null>;
  remember(s: { preview: MaterialState }): void;
}
interface Mesh {
  buffers: Record<string, WebGLBuffer>;
  index: WebGLBuffer;
  count: number;
}
/** Values that scripts usually set to the time. */
const TIMED = /(^|_)time$/i;
/** Textures the engine fills itself. */
const BONES = /pose_matrix|bone/i;

/** The lights of a scene without any, as in Defold's editor. */
const lights = lightValues();
setLights(lights, []);
function lightOf(name: string): number[] | undefined {
  if (/(^|\.)light_info$/.test(name)) return lights.info;
  const m = /lights\[(\d+)\]\.(position|color|direction_range|params)$/.exec(name);
  return m ? lights.slots[Number(m[1])]?.[m[2] as keyof LightSlot] : undefined;
}

/** A shape drawn with the shaders and constants of a `.material`. */
export class MaterialView {
  readonly el: HTMLElement;
  private gl: WebGL2RenderingContext | null;
  private canvas: HTMLCanvasElement;
  private material?: MaterialPreview;
  private program?: Program;
  private source = '';
  private meshes = new Map<Shape, Mesh>();
  private textures = new Map<string, { texture: WebGLTexture; aspect: number }>();
  private time = 0;
  private last = 0;
  private frame = 0;
  private playing = false;
  private problems = h('p', { class: 'problem', role: 'status', hidden: true });
  private notes = h('p', { class: 'hint' });
  private images = h('div', { class: 'preview-bar' });
  private shape = h('select', { 'aria-label': 'Shape', onchange: () => this.keep({ shape: this.shape.value as Shape }) }, ...(['quad', 'floor', 'cube', 'sphere'] as Shape[]).map(s => h('option', { value: s }, s[0].toUpperCase() + s.slice(1))));
  private play = h('button', { hidden: true, title: 'Let the time constants of the shader run', onclick: () => this.toggle() }, 'Play');
  private values = h('div', { class: 'try' });
  readonly trials = h('details', { class: 'trials' }, h('summary', { title: 'Values that scripts set in the game. The material does not change.' }, 'Try other constants'), this.values);
  private box: HTMLElement;

  constructor(private host: Host, private state: MaterialState) {
    const { canvas, gl } = canvasOf('Preview of the material', () => {
      this.meshes.clear();
      this.textures.clear();
      this.source = '';
      this.link();
    });
    this.canvas = canvas;
    this.gl = gl;
    state.back ??= '#4d5a68';
    state.turn ??= [0.6, 0.4];
    this.box = h('div', { class: 'preview-box material' }, canvas);
    this.box.style.background = state.back;
    const back = h('input', { type: 'color', value: state.back, oninput: () => {
      this.box.style.background = back.value;
      this.keep({ back: back.value });
    } });
    this.el = h('div', { class: 'preview' }, h('div', { class: 'preview-bar' }, h('label', {}, 'Shape', this.shape), h('label', {}, 'Background', back), this.play), this.images, this.box, this.problems, this.notes, this.trials);
    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => {
        const [a, b] = state.turn!;
        state.turn = [a + m.movementX * 0.01, Math.max(-1.5, Math.min(1.5, b + m.movementY * 0.01))];
        this.ask();
      };
      canvas.addEventListener('pointermove', move);
      canvas.addEventListener('lostpointercapture', () => {
        canvas.removeEventListener('pointermove', move);
        this.keep({});
      }, { once: true });
    });
    new ResizeObserver(() => this.ask()).observe(this.box);
  }

  update(material: MaterialPreview) {
    this.material = material;
    this.link();
  }
  /** Images on disk changed. */
  forget(changed: Changed) {
    for (const path of this.textures.keys()) if (changed.has(path)) this.textures.delete(path);
    this.ask();
  }
  private keep(s: MaterialState) {
    Object.assign(this.state, s);
    this.host.remember({ preview: this.state });
    this.ask();
  }
  private link() {
    const { gl, material: m } = this;
    if (!m) return;
    const errors = [m.vertex, m.fragment].filter(s => s.error).map(s => s.error!);
    if (!gl) errors.push('This preview needs WebGL 2.');
    const source = `${m.vertex.code}\0${m.fragment.code}`;
    if (gl && !errors.length && source !== this.source) {
      this.program?.dispose();
      this.program = undefined;
      try {
        this.program = new Program(gl, m);
        this.source = source;
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    this.problems.textContent = errors.length ? errors.join('\n') + (this.program ? '\nThe picture shows the last version that worked.' : '') : '';
    this.problems.hidden = !errors.length;
    const p = this.program;
    this.shape.value = this.state.shape ?? (p?.attributes.has('normal') ? 'sphere' : 'quad');
    this.play.hidden = !p?.uniforms.some(u => this.isTime(u.name));
    if (this.play.hidden && this.playing) this.toggle();
    if (p) {
      const known = new Set(m.constants.map(c => c.name));
      const lost = p.uniforms.filter(u => !known.has(u.name) && !lightOf(u.full)).map(u => u.name);
      const unsupported = gl ? p.samplers.filter(s => s.type !== gl.SAMPLER_2D && s.type !== gl.SAMPLER_CUBE).map(s => s.name) : [];
      this.notes.textContent = [
        lost.length && `The shaders use ${lost.join(', ')}, which this material does not set, so it is 0.`,
        unsupported.length && `Left empty here, because it is neither an image nor a cubemap: ${unsupported.join(', ')}.`,
      ].filter(Boolean).join('\n');
      this.showValues();
      this.images.replaceChildren(...this.names().map(name => {
        const path = this.state.images?.[name];
        const cube = p.samplers.some(s => s.name === name && s.type === gl!.SAMPLER_CUBE);
        return h('div', { class: 'sampler' }, h('span', {}, name),
          h('button', { title: 'Choose an image for the preview. The material does not change.', onclick: async () => {
            const image = await this.host.pick(cube ? ['cubemap'] : ['png', 'jpg', 'jpeg']);
            if (image) this.keep({ images: { ...this.state.images, [name]: image } }), this.link();
          } }, path?.replace(/^.*\//, '') ?? (cube ? 'Test sky' : 'Test image')),
          path ? h('button', { title: 'Back to the test image', 'aria-label': `Test picture for ${name}`, onclick: () => {
            const images = { ...this.state.images };
            delete images[name];
            this.keep({ images });
            this.link();
          } }, '×') : null);
      }));
    }
    this.ask();
  }
  private showValues() {
    const { gl, program: p, material: m } = this;
    const list = p!.uniforms.filter(u => u.size === 1 && !lightOf(u.full) && [gl!.FLOAT, gl!.FLOAT_VEC2, gl!.FLOAT_VEC3, gl!.FLOAT_VEC4].includes(u.type as never) && /^USER/.test(m!.constants.find(c => c.name === u.name)?.type ?? 'USER'));
    this.trials.hidden = !list.length;
    // Typing here must not be interrupted by an update of the file.
    if (this.values.contains(document.activeElement)) return;
    this.values.replaceChildren(...list.flatMap(u => {
      const count = { [gl!.FLOAT]: 1, [gl!.FLOAT_VEC2]: 2, [gl!.FLOAT_VEC3]: 3 }[u.type] ?? 4;
      const own = m!.constants.find(c => c.name === u.name)?.value ?? [];
      const tried = this.state.values?.[u.name];
      const set = (v?: number[]) => {
        const values = { ...this.state.values };
        delete values[u.name];
        this.keep({ values: v ? { ...values, [u.name]: v } : values });
      };
      const inputs = Array.from({ length: count }, (_, i) => h('input', { type: 'number', step: 'any', value: String((tried ?? own)[i] ?? 0), 'aria-label': `${u.name} ${'xyzw'[i]}`, oninput: () => {
        set(inputs.map(x => Number(x.value) || 0));
        back.hidden = false;
      } }));
      const back = h('button', { title: 'Back to the value in the file', 'aria-label': `Reset ${u.name}`, hidden: !tried, onclick: () => {
        set();
        this.showValues();
      } }, '↺');
      return [h('span', { title: u.name }, u.name), h('div', { class: 'numbers' }, ...inputs), h('span', {}, back)];
    }));
  }
  private isTime(name: string) {
    const c = this.material!.constants.find(c => c.name === name);
    return c ? c.type === 'TIME' || (/^USER/.test(c.type) && TIMED.test(name)) : TIMED.test(name);
  }
  /** Samplers to choose an image for; the pages of an atlas share one. */
  private names() {
    const gl = this.gl!;
    const pages = this.material!.pages > 0;
    return [...new Set(this.program!.samplers.filter(s => (s.type === gl.SAMPLER_2D || s.type === gl.SAMPLER_CUBE) && !BONES.test(s.name)).map(s => (pages ? s.name.replace(/_\d+$/, '') : s.name)))];
  }
  private toggle() {
    this.playing = !this.playing;
    this.play.textContent = this.playing ? 'Pause' : 'Play';
    this.last = 0;
    this.ask();
  }
  private ask() {
    this.frame ||= requestAnimationFrame(now => {
      this.frame = 0;
      if (this.playing) {
        this.time += this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
        this.last = now;
      }
      this.draw();
      if (this.playing) this.ask();
    });
  }

  private mesh(shape: Shape): Mesh {
    let m = this.meshes.get(shape);
    if (m) return m;
    const gl = this.gl!;
    const g = shape === 'quad' ? new THREE.PlaneGeometry(1, 1) : shape === 'floor' ? new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2) : shape === 'cube' ? new THREE.BoxGeometry(1, 1, 1) : new THREE.SphereGeometry(0.65, 48, 32);
    const buffer = (target: number, data: BufferSource) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return b;
    };
    const normals = g.getAttribute('normal').array as Float32Array<ArrayBuffer>;
    const tangents = new Float32Array((normals.length / 3) * 4);
    for (let i = 0; i < normals.length / 3; i++) {
      // To the right as seen from outside.
      const [x, z] = [normals[i * 3], normals[i * 3 + 2]];
      const n = Math.hypot(x, z) || 1;
      tangents.set([z / n || (x ? 0 : 1), 0, -x / n, 1], i * 4);
    }
    const index = new Uint16Array(g.index!.array);
    m = {
      buffers: { position: buffer(gl.ARRAY_BUFFER, g.getAttribute('position').array as Float32Array<ArrayBuffer>), normal: buffer(gl.ARRAY_BUFFER, normals), tangent: buffer(gl.ARRAY_BUFFER, tangents), texcoord: buffer(gl.ARRAY_BUFFER, g.getAttribute('uv').array as Float32Array<ArrayBuffer>) },
      index: buffer(gl.ELEMENT_ARRAY_BUFFER, index), count: index.length,
    };
    g.dispose();
    this.meshes.set(shape, m);
    return m;
  }

  private texture(name: string): { texture: WebGLTexture; aspect: number } {
    const path = BONES.test(name) ? '#bones' : this.state.images?.[this.material!.pages > 0 ? name.replace(/_\d+$/, '') : name] ?? '';
    let t = this.textures.get(path);
    if (t) return t;
    const gl = this.gl!;
    t = { texture: gl.createTexture()!, aspect: 1 };
    this.textures.set(path, t);
    gl.bindTexture(gl.TEXTURE_2D, t.texture);
    const upload = (image: TexImageSource) => {
      gl.bindTexture(gl.TEXTURE_2D, t!.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    };
    if (path === '#bones') {
      // Bones at rest: identity matrices, one row in each pixel.
      const rows = new Float32Array(64 * 4 * 4);
      for (let i = 0; i < 256; i++) rows[i * 4 + (i % 4)] = 1;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 64, 4, 0, gl.RGBA, gl.FLOAT, rows);
    } else {
      upload(testImage());
      if (path)
        void this.host.bytes(path).then(async data => {
          if (!data) throw new Error(`File not found: ${path}`);
          const image = await createImageBitmap(new Blob([data as BlobPart]), { imageOrientation: 'flipY', premultiplyAlpha: 'premultiply' });
          t!.aspect = image.width / image.height;
          gl.bindTexture(gl.TEXTURE_2D, t!.texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
          this.ask();
        }).catch(e => {
          this.problems.textContent = (e as Error).message;
          this.problems.hidden = false;
        });
    }
    return t;
  }

  private cube(name: string): WebGLTexture {
    const path = this.state.images?.[name] ?? '';
    const key = path || '#sky';
    const known = this.textures.get(key);
    if (known) return known.texture;
    const gl = this.gl!;
    const texture = gl.createTexture()!;
    this.textures.set(key, { texture, aspect: 0 });
    const upload = (images: TexImageSource[]) => {
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, texture);
      images.forEach((image, i) => gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image));
      for (const [what, how] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_CUBE_MAP, what, how);
    };
    upload(testSky());
    if (path) void (async () => {
      const file = await this.host.bytes(path);
      if (!file) throw new Error(`File not found: ${path}`);
      const root = parse(new TextDecoder().decode(file));
      upload(await Promise.all(CUBE_SIDES.map(async side => {
        const image = str(root, side);
        const data = image && (await this.host.bytes(image));
        if (!data) throw new Error(`${path}: no image for "${side}"`);
        return createImageBitmap(new Blob([data as BlobPart]), { premultiplyAlpha: 'premultiply' });
      })));
      this.ask();
    })().catch(e => {
      this.problems.textContent = (e as Error).message;
      this.problems.hidden = false;
    });
    return texture;
  }

  private draw() {
    const { gl, program: p, canvas, material: m } = this;
    if (!gl || !m) return;
    const [w, hh] = [this.box.clientWidth, this.box.clientHeight];
    canvas.width = Math.max(1, Math.round(w * devicePixelRatio));
    canvas.height = Math.max(1, Math.round(hh * devicePixelRatio));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!p) return;
    const shape = this.shape.value as Shape;
    const mesh = this.mesh(shape);
    gl.useProgram(p.handle);
    let aspect = 0;
    p.samplers.forEach((s, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.uniform1i(s.at, unit);
      if (s.type === gl.SAMPLER_CUBE) return void gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.cube(s.name));
      if (s.type !== gl.SAMPLER_2D) return void gl.bindTexture(gl.TEXTURE_2D, null);
      const t = this.texture(s.name);
      aspect ||= t.aspect;
      gl.bindTexture(gl.TEXTURE_2D, t.texture);
      applySampler(gl, BONES.test(s.name) ? { name: '', wrapU: '', wrapV: '', min: 'NEAREST', mag: 'NEAREST' } : m.samplers.find(o => o.name === s.name || (m.pages > 0 && o.name === s.name.replace(/_\d+$/, ''))));
    });

    const view = new THREE.Matrix4();
    const projection = new THREE.Matrix4();
    const world = new THREE.Matrix4();
    const ratio = w / Math.max(1, hh);
    if (shape === 'quad') {
      aspect ||= 1;
      world.makeScale(Math.min(1, aspect), Math.min(1, 1 / aspect), 1);
      const [x, y] = ratio > 1 ? [0.56 * ratio, 0.56] : [0.56, 0.56 / ratio];
      projection.makeOrthographic(-x, x, y, -y, -10, 10);
    } else {
      const [a, b] = this.state.turn!;
      const eye = new THREE.Vector3(Math.sin(-a) * Math.cos(b), Math.sin(b), Math.cos(a) * Math.cos(b)).multiplyScalar(ratio > 1 ? 3 : 3 / ratio);
      view.lookAt(eye, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)).setPosition(eye).invert();
      projection.makePerspective(-0.03 * ratio, 0.03 * ratio, 0.03, -0.03, 0.1, 100);
    }
    const worldView = view.clone().multiply(world);
    const viewProjection = projection.clone().multiply(view);
    const all = viewProjection.clone().multiply(world);
    const inverse = (x: THREE.Matrix4) => x.clone().invert();
    const matrices: Record<string, THREE.Matrix4> = {
      VIEWPROJ: viewProjection, WORLD: world, VIEW: view, PROJECTION: projection, NORMAL: inverse(worldView).transpose(), WORLDVIEW: worldView, WORLDVIEWPROJ: all, WORLD_INVERSE: inverse(world), VIEW_INVERSE: inverse(view),
      PROJECTION_INVERSE: inverse(projection), VIEWPROJ_INVERSE: inverse(viewProjection), WORLDVIEW_INVERSE: inverse(worldView), WORLDVIEWPROJ_INVERSE: inverse(all), TEXTURE: new THREE.Matrix4(),
    };
    for (const u of p.uniforms) {
      const light = lightOf(u.full);
      if (light) {
        p.set(u, light);
        continue;
      }
      const file = m.constants.find(c => c.name === u.name);
      const tried = this.state.values?.[u.name];
      const c = tried && (!file || /^USER/.test(file.type)) ? { name: u.name, type: 'USER', value: tried } : file;
      if (this.isTime(u.name)) p.set(u, [(c?.type === 'TIME' ? 0 : c?.value[0] ?? 0) + this.time, ...(c?.value.slice(1) ?? [])]);
      else p.set(u, c && !/^USER/.test(c.type) ? matrices[c.type]?.elements ?? [] : c?.value ?? []);
    }

    // World space vertices are moved by the engine before they reach the shader.
    const enabled: number[] = [];
    for (const [name, a] of p.attributes) {
      const buffer = mesh.buffers[name.replace(/^texcoord\d$/, 'texcoord')];
      if (buffer) {
        gl.enableVertexAttribArray(a.at);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.vertexAttribPointer(a.at, name === 'tangent' ? 4 : /^texcoord/.test(name) ? 2 : 3, gl.FLOAT, false, 0, 0);
        enabled.push(a.at);
      } else if (a.type === gl.FLOAT_MAT4 || a.type === gl.FLOAT_MAT3) {
        const e = /normal/.test(name) ? matrices.NORMAL.elements : world.elements;
        for (let i = 0; i < (a.type === gl.FLOAT_MAT4 ? 4 : 3); i++) gl.vertexAttrib4f(a.at + i, e[i * 4], e[i * 4 + 1], e[i * 4 + 2], e[i * 4 + 3]);
      } else {
        const own = m.attributes.find(o => o.name === name)?.value ?? [];
        const v = own.length ? [...own, 0, 0, 0, 0] : /color/.test(name) ? [1, 1, 1, 1] : /weight/.test(name) ? [1, 0, 0, 0] : [0, 0, 0, 0];
        if (a.type === gl.INT || (a.type >= gl.INT_VEC2 && a.type <= gl.INT_VEC4)) gl.vertexAttribI4i(a.at, v[0], v[1], v[2], v[3]);
        else gl.vertexAttrib4f(a.at, v[0], v[1], v[2], v[3]);
      }
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (shape === 'quad') gl.disable(gl.DEPTH_TEST);
    else gl.enable(gl.DEPTH_TEST);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.index);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    enabled.forEach(a => gl.disableVertexAttribArray(a));
  }
}

/** Light above, dark below. */
const testSky = () => CUBE_SIDES.map(side => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const x = c.getContext('2d')!;
  const fill = x.createLinearGradient(0, 0, 0, 64);
  const colors = side === 'top' ? ['#5aa9e6', '#5aa9e6'] : side === 'bottom' ? ['#3b5746', '#3b5746'] : ['#5aa9e6', '#f7e8b5', '#7c8f6a', '#3b5746'];
  colors.forEach((color, i) => fill.addColorStop(colors.length === 4 ? [0, 0.49, 0.51, 1][i] : i, color));
  x.fillStyle = fill;
  x.fillRect(0, 0, 64, 64);
  return c;
});
let drawn: HTMLCanvasElement | undefined;
/** Has colors, soft edges and a clear top, so that most effects show. */
function testImage(): HTMLCanvasElement {
  if (drawn) return drawn;
  const c = (drawn = document.createElement('canvas'));
  c.width = c.height = 256;
  const x = c.getContext('2d')!;
  x.beginPath();
  x.roundRect(10, 10, 236, 236, 40);
  x.clip();
  const sky = x.createLinearGradient(0, 0, 0, 256);
  sky.addColorStop(0, '#5aa9e6');
  sky.addColorStop(1, '#f7e8b5');
  x.fillStyle = sky;
  x.fillRect(0, 0, 256, 256);
  x.fillStyle = '#ffd23f';
  x.beginPath();
  x.arc(185, 75, 30, 0, 7);
  x.fill();
  for (const [color, points] of [['#3b8756', [0, 200, 90, 95, 200, 256, 0, 256]], ['#7cb95f', [60, 256, 180, 140, 256, 215, 256, 256]]] as const) {
    x.fillStyle = color;
    x.beginPath();
    for (let i = 0; i < points.length; i += 2) x.lineTo(points[i], points[i + 1]);
    x.fill();
  }
  return c;
}
