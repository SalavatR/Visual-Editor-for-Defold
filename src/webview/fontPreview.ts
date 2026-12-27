import type { MaterialPreview, TextLayout, TextRequest } from '../core/material';
import { readText, textAttributes } from '../core/material';
import { h } from './dom';
import { applySampler, canvasOf, Program } from './program';

export interface FontState {
  text?: string;
  zoom?: number;
  back?: string;
  colors?: string[];
  style?: string;
}
interface Host {
  text(r: TextRequest): Promise<Uint8Array>;
  remember(s: { preview: FontState }): void;
}
const SAMPLE = 'The quick brown fox jumps over the lazy dog.\n0123456789 !?&@#%()';
const rgba = (hex: string) => [...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255), 1];

/** Text in the font of a `.font`, laid out by Defold and drawn with the shaders of its material. */
export class FontPreview {
  readonly el: HTMLElement;
  private problems = h('p', { class: 'problem', role: 'status', hidden: true });
  private facts = h('p', { class: 'hint' });
  private box: HTMLElement;
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null;
  private material?: MaterialPreview;
  private program?: Program;
  private layout?: TextLayout;
  private ticket = 0;
  private timer = 0;
  /** Show every character instead of the text. */
  private all = false;
  private characters = '';
  /** The engine of this project follows markup. */
  private rich = true;
  private styles = h('select', { 'aria-label': 'Style' });
  private styleLabel = h('label', { hidden: true, title: 'The style of the font that the text starts with, as labels and GUI texts choose one' }, 'Style', this.styles);
  private wide = 0;

  constructor(private host: Host, private state: FontState) {
    const { canvas, gl } = canvasOf('Text in this font', () => this.link());
    this.canvas = canvas;
    this.gl = gl;
    const colors = (state.colors ??= ['#ffffff', '#000000', '#000000']);
    state.back ??= '#4d5a68';
    const change = (s: Partial<FontState>, again = true) => {
      Object.assign(state, s);
      host.remember({ preview: state });
      this.box.style.background = state.back!;
      if (again) this.later();
    };
    const color = (label: string, value: string, set: (v: string) => void) => h('label', {}, label, h('input', { type: 'color', value, oninput: (e: Event) => set((e.target as HTMLInputElement).value) }));
    const text = h('textarea', { rows: 3, spellcheck: false, 'aria-label': 'Text to show', title: 'Tags such as <color=#ff8800>…</color>, <size=1.5em>, <ul>, <outline color=#000000 size=2> or <gradient top=#ffcc00 bottom=#ff0000> work as in the game', oninput: () => change({ text: text.value }) });
    text.value = state.text ?? SAMPLE;
    this.box = h('div', { class: 'preview-box' }, canvas);
    this.box.style.background = state.back;
    const all = h('button', { 'aria-pressed': 'false', title: 'Show the characters listed in this font', onclick: () => {
      this.all = !this.all;
      all.setAttribute('aria-pressed', String(this.all));
      text.disabled = this.all;
      void this.load();
    } }, 'All characters');
    this.styles.onchange = () => change({ style: this.styles.value });
    this.el = h('div', { class: 'preview' },
      h('div', { class: 'preview-bar' },
        h('label', {}, 'Zoom', h('select', { onchange: (e: Event) => change({ zoom: Number((e.target as HTMLSelectElement).value) }) }, ...[0.5, 1, 2, 4, 8].map(z => h('option', { value: String(z), selected: z === (state.zoom ?? 1) }, `${z * 100}%`)))),
        ...['Face', 'Outline', 'Shadow'].map((l, i) => color(l, colors[i], v => change({ colors: colors.map((c, n) => (n === i ? (colors[i] = v) : c)) }))),
        color('Background', state.back, v => change({ back: v }, false)), this.styleLabel, all),
      text, this.box, this.problems, this.facts);
    new ResizeObserver(() => this.box.clientWidth !== this.wide && ((this.wide = this.box.clientWidth), this.later())).observe(this.box);
  }

  update(material: MaterialPreview, characters: string, rich: boolean) {
    this.rich = rich;
    this.material = material;
    this.characters = characters;
    this.link();
    void this.load();
  }
  private later() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.load(), 60);
  }
  private link() {
    this.program?.dispose();
    this.program = undefined;
    const { gl, material: m } = this;
    if (!gl || !m) return;
    const errors = [m.vertex, m.fragment].filter(s => s.error).map(s => s.error!);
    try {
      if (!errors.length) this.program = new Program(gl, m);
    } catch (e) {
      errors.push((e as Error).message);
    }
    this.report(gl ? errors.join('\n') : 'This preview needs WebGL 2.');
    this.draw();
  }
  private report(text: string) {
    this.problems.textContent = text;
    this.problems.hidden = !text;
  }

  private async load() {
    const ticket = ++this.ticket;
    const zoom = this.state.zoom ?? 1;
    let text = this.state.text ?? SAMPLE;
    if (this.all) {
      // Characters have no spaces to break lines at: put a rough number of them on each line.
      const size = this.layout?.size || 32;
      const count = Math.max(4, Math.floor((this.box.clientWidth - 30) / (size * 0.75 * zoom)));
      const list = [...this.characters].filter(c => c.trim());
      const lines: string[] = [];
      for (let i = 0; i < Math.min(list.length, 4000); i += count) lines.push(list.slice(i, i + count).join(' '));
      text = lines.join('\n');
    }
    try {
      const layout = readText(await this.host.text({ text, width: this.all ? 0 : Math.max(20, (this.box.clientWidth - 30) / zoom), scale: zoom * devicePixelRatio, colors: this.state.colors!.map(rgba),
        style: this.rich ? (this.state.style ?? 'default') : 'default', markup: this.rich && !this.all, effects: !!this.program?.samplers.some(s => s.name === 'font_effects') }));
      if (ticket !== this.ticket) return;
      this.layout = layout;
      if (this.program) this.report(layout.problem);
      const { styles } = layout;
      const style = this.state.style ?? 'default';
      if (style !== 'default' && this.rich && styles.length && !styles.includes(style)) {
        // It was renamed or removed.
        this.state.style = undefined;
        return void this.load();
      }
      this.styles.replaceChildren(...styles.map(value => h('option', { value }, value)));
      this.styles.value = style;
      this.styleLabel.hidden = !this.rich || styles.length < 2;
      this.facts.textContent = [
        !this.rich && !this.all && /<\/?[a-z]+/.test(text) && 'Rich text is turned off in the app manifest of this project, so tags are shown as text.',
        layout.missing && `Not in this font: ${layout.missing}`,
        `Line height ${round(layout.ascent + layout.descent)}, ${round(layout.ascent)} above the baseline. ${layout.glyphs.toLocaleString('en')} glyphs, texture ${layout.cacheWidth} × ${layout.cacheHeight}.`,
      ].filter(Boolean).join('\n');
      this.draw();
    } catch (e) {
      if (ticket === this.ticket) this.report((e as Error).message);
    }
  }

  private draw() {
    const { gl, program, layout: t, canvas } = this;
    if (!gl || !t) return;
    const zoom = this.state.zoom ?? 1;
    const v = new DataView(t.vertices.buffer, t.vertices.byteOffset, t.vertices.byteLength);
    let [x0, y0, x1, y1] = [0, 0, t.width, 0];
    for (let i = 0; i < t.count; i++) {
      const [x, y] = [v.getFloat32(i * t.stride, true), v.getFloat32(i * t.stride + 4, true)];
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
    const pad = 6;
    const max = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    const size = [x1 - x0 + pad * 2, y1 - y0 + pad * 2].map(n => Math.min(max, Math.max(1, Math.ceil(n * zoom * devicePixelRatio))));
    [canvas.width, canvas.height] = size;
    canvas.style.width = `${size[0] / devicePixelRatio}px`;
    canvas.style.height = `${size[1] / devicePixelRatio}px`;
    gl.viewport(0, 0, size[0], size[1]);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!program || !t.count) return;
    gl.useProgram(program.handle);
    // Whole pixels, with the first line at the top.
    const [w, hh] = size.map(n => n / (zoom * devicePixelRatio));
    const [left, top] = [x0 - pad, y1 + pad];
    const m = [2 / w, 0, 0, 0, 0, 2 / hh, 0, 0, 0, 0, 1, 0, -1 - (left * 2) / w, 1 - (top * 2) / hh, 0, 1];
    for (const u of program.uniforms) {
      const c = this.material!.constants.find(c => c.name === u.name);
      program.set(u, c && /^USER/.test(c.type) ? c.value : u.type === gl.FLOAT_MAT4 ? (/^(VIEWPROJ|WORLDVIEWPROJ|PROJECTION)$/.test(c?.type ?? 'VIEWPROJ') ? m : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) : c?.value ?? []);
    }
    const textures: WebGLTexture[] = [];
    program.samplers.forEach((s, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      const texture = gl.createTexture()!;
      textures.push(texture);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      applySampler(gl, this.material!.samplers.find(o => o.name === s.name));
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      const index = s.name === 'curve_texture' ? 1 : s.name === 'band_texture' ? 2 : s.name === 'font_effects' ? 3 : 0;
      const image = index === 3 ? t.effects : t.textures[index];
      const aligned = image && image.pixels.slice().buffer;
      if (index === 0 && image) {
        const [inside, format] = { 1: [gl.R8, gl.RED], 3: [gl.RGB8, gl.RGB] }[image.channels] ?? [gl.RGBA8, gl.RGBA];
        gl.texImage2D(gl.TEXTURE_2D, 0, inside, Math.max(1, t.cacheWidth), Math.max(1, t.cacheHeight), 0, format, gl.UNSIGNED_BYTE, null);
        if (image.pixels.length) gl.texSubImage2D(gl.TEXTURE_2D, 0, image.x, image.y, image.w, image.h, format, gl.UNSIGNED_BYTE, image.pixels);
      } else if (index === 1 && image?.pixels.length) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, image.w, image.h, 0, gl.RGBA, gl.HALF_FLOAT, new Uint16Array(aligned));
      else if (index === 2 && image?.pixels.length) gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, image.w, image.h, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, new Uint32Array(aligned));
      else if (index === 3 && image?.pixels.length) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, image.w, image.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, image.pixels);
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
      if (index) for (const f of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, f, gl.NEAREST);
      gl.uniform1i(s.at, unit);
    });
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, t.vertices, gl.STREAM_DRAW);
    const parts = textAttributes(t.vector);
    const used: number[] = [];
    let offset = 0;
    for (const [name, n, kind, bytes] of parts) {
      const type = { float: gl.FLOAT, byte: gl.UNSIGNED_BYTE, short: gl.UNSIGNED_SHORT }[kind];
      const a = program.attributes.get(name) ?? (name === 'texcoord' ? program.attributes.get('texcoord0') : undefined);
      if (a && offset + bytes <= t.stride) {
        gl.enableVertexAttribArray(a.at);
        gl.vertexAttribPointer(a.at, n, type, type !== gl.FLOAT, t.stride, offset);
        used.push(a.at);
      }
      offset += bytes;
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, t.count);
    used.forEach(a => gl.disableVertexAttribArray(a));
    gl.deleteBuffer(buffer);
    textures.forEach(x => gl.deleteTexture(x));
  }
}
const round = (n: number) => Math.round(n * 10) / 10;
