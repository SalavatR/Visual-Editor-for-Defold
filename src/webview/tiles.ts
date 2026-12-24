import type { Changed } from '../core/paths';
import { frameAt } from '../core/atlas';
import type { Change } from '../core/compare';
import type { ToHost } from '../core/protocol';
import type { TileAnimation, TileLayer, Tiles, TileSheet } from '../core/tiles';
import { h } from './dom';
import { tileRect } from './quads';

export interface TileState {
  pan?: [number, number];
  zoom?: number;
  layer?: number;
  grid?: boolean;
}
interface Callbacks {
  post(m: ToHost): void;
  bytes(path: string): Promise<Uint8Array | null>;
  remember(s: Record<string, unknown>): void;
  error(text: string): void;
}
/** Tiles side by side, the top row first; no tile where the pattern has a hole. */
interface Pattern {
  w: number;
  h: number;
  tiles: ([number, number] | undefined)[];
}
type Tool = 'brush' | 'eraser' | 'rect' | 'fill';
type Box = { x0: number; y0: number; x1: number; y1: number };

const CHANGE: Record<Change, string> = { added: '#4caf50', removed: '#ef5350', changed: '#ffb300' };
const GROUPS = ['#42a5f5', '#ef5350', '#66bb6a', '#ffa726', '#ab47bc', '#26c6da', '#d4e157', '#ec407a'];
const isTyping = (e: Event) => !!(e.target as HTMLElement).closest('input, textarea, select, .menu');
const keyOf = (x: number, y: number) => `${x},${y}`;
const boxOf = (a: [number, number], b: [number, number]): Box => ({ x0: Math.min(a[0], b[0]), y0: Math.min(a[1], b[1]), x1: Math.max(a[0], b[0]), y1: Math.max(a[1], b[1]) });

/** Picture of all tiles, shared by the views that draw from it. */
class Sheet {
  image?: ImageBitmap;
  constructor(readonly data: TileSheet) {}
  async load(bytes: (path: string) => Promise<Uint8Array | null>) {
    const data = await bytes(this.data.image);
    if (!data) throw new Error(`Image not found: ${this.data.image}`);
    this.image = await createImageBitmap(new Blob([data as BlobPart]));
    return this;
  }
  get count() {
    return this.data.columns * this.data.rows;
  }
  draw(c: CanvasRenderingContext2D, tile: number, flags: number, x: number, y: number, w: number, hgt: number) {
    if (!this.image || tile >= this.count) return;
    const r = tileRect(this.data.info, tile, this.data.size![0]);
    if (!flags) return c.drawImage(this.image, r.x, r.y, r.w, r.h, x, y, w, hgt);
    c.save();
    c.translate(x + w / 2, y + hgt / 2);
    if (flags & 4) c.rotate(Math.PI / 2);
    c.scale(flags & 1 ? -1 : 1, flags & 2 ? -1 : 1);
    const [a, b] = flags & 4 ? [hgt, w] : [w, hgt];
    c.drawImage(this.image, r.x, r.y, r.w, r.h, -a / 2, -b / 2, a, b);
    c.restore();
  }
}

/** A surface with cells that can be moved and zoomed. Draws only when something changes. */
class Board {
  readonly el = h('canvas', { class: 'board', tabIndex: 0 });
  private readonly c = this.el.getContext('2d')!;
  private queued = false;
  zoom = 1;
  /** Where the origin is, in pixels of the page. */
  pan: [number, number] = [0, 0];

  constructor(private paint: (c: CanvasRenderingContext2D, w: number, hgt: number) => void, private moved: () => void) {
    new ResizeObserver(() => this.redraw()).observe(this.el);
    this.el.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoomAt(Math.exp(-e.deltaY / 150), e.offsetX, e.offsetY);
      else this.pan = [this.pan[0] - (e.shiftKey ? e.deltaY : e.deltaX), this.pan[1] - (e.shiftKey ? 0 : e.deltaY)];
      this.changed();
    }, { passive: false });
    this.el.addEventListener('contextmenu', e => e.preventDefault());
  }
  /** Moves the surface along with the pointer until it is let go. */
  drag(e: PointerEvent) {
    const [x, y] = [e.clientX - this.pan[0], e.clientY - this.pan[1]];
    this.el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      this.pan = [m.clientX - x, m.clientY - y];
      this.changed();
    };
    this.el.addEventListener('pointermove', move);
    this.el.addEventListener('pointerup', () => this.el.removeEventListener('pointermove', move), { once: true });
  }
  zoomAt(f: number, x = this.el.clientWidth / 2, y = this.el.clientHeight / 2) {
    const next = Math.max(0.05, Math.min(32, this.zoom * f));
    this.pan = [x - ((x - this.pan[0]) * next) / this.zoom, y - ((y - this.pan[1]) * next) / this.zoom];
    this.zoom = next;
    this.changed();
  }
  /** Shows this area, in units of the surface with y down. */
  fit(x0: number, y0: number, x1: number, y1: number) {
    const [w, hgt] = [this.el.clientWidth, this.el.clientHeight];
    if (!w || !hgt) return;
    this.zoom = Math.max(0.05, Math.min(8, (w - 48) / Math.max(1, x1 - x0), (hgt - 48) / Math.max(1, y1 - y0)));
    this.pan = [w / 2 - ((x0 + x1) / 2) * this.zoom, hgt / 2 - ((y0 + y1) / 2) * this.zoom];
    this.changed();
  }
  private changed() {
    this.moved();
    this.redraw();
  }
  redraw() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      const [w, hgt, d] = [this.el.clientWidth, this.el.clientHeight, devicePixelRatio];
      if (!w || !hgt) return;
      if (this.el.width !== Math.round(w * d) || this.el.height !== Math.round(hgt * d)) Object.assign(this.el, { width: Math.round(w * d), height: Math.round(hgt * d) });
      this.c.setTransform(d, 0, 0, d, 0, 0);
      this.c.clearRect(0, 0, w, hgt);
      this.c.imageSmoothingEnabled = this.zoom * d < 1;
      this.paint(this.c, w, hgt);
    });
  }
}
const lines = (c: CanvasRenderingContext2D, color: string, draw: (line: (x0: number, y0: number, x1: number, y1: number) => void) => void) => {
  c.beginPath();
  draw((x0, y0, x1, y1) => {
    c.moveTo(Math.round(x0) + 0.5, Math.round(y0) + 0.5);
    c.lineTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5);
  });
  c.strokeStyle = color;
  c.lineWidth = 1;
  c.stroke();
};
const frame = (c: CanvasRenderingContext2D, x: number, y: number, w: number, hgt: number, fill = '#4fc3f733') => {
  c.fillStyle = fill;
  c.fillRect(x, y, w, hgt);
  c.strokeStyle = '#4fc3f7';
  c.lineWidth = 2;
  c.strokeRect(x, y, w, hgt);
};

/** The tiles of a sheet, to choose from. */
class Palette {
  readonly board: Board;
  private sheet?: Sheet;
  box?: Box;
  private from?: [number, number];
  private range = false;
  marks?: (tile: number) => { color: string; strong?: boolean } | undefined;
  /** Collision outline of a tile: x, y of each point from its bottom left. */
  outline?: (tile: number) => { points: number[]; color: string } | undefined;

  constructor(private chosen: (final: boolean) => void, private remember: (b: Board) => void = () => {}) {
    this.board = new Board((c, w, hgt) => this.paint(c, w, hgt), () => this.remember(this.board));
    const { el } = this.board;
    el.addEventListener('pointerdown', e => {
      if (e.button === 1 || e.button === 2 || e.altKey) return this.board.drag(e);
      const at = this.at(e, true);
      if (!at || !this.sheet) return;
      el.setPointerCapture(e.pointerId);
      // With Shift, all tiles in reading order from the last one: what an animation needs.
      this.range = e.shiftKey && !!this.from;
      if (!this.range) this.from = at;
      this.take(at, false);
      const move = (m: PointerEvent) => this.take(this.at(m, true)!, false);
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', () => {
        el.removeEventListener('pointermove', move);
        this.chosen(true);
      }, { once: true });
    });
  }
  private to?: [number, number];
  private take(to: [number, number], final: boolean) {
    this.to = to;
    this.box = boxOf(this.from!, to);
    this.board.redraw();
    this.chosen(final);
  }
  show(sheet: Sheet, fit: boolean) {
    this.sheet = sheet;
    if (fit) this.fit();
    this.board.redraw();
  }
  fit() {
    const s = this.sheet?.data.size;
    if (s) this.board.fit(0, 0, s[0], s[1]);
  }
  /** Tile under the pointer; `clamp` finds the nearest one. */
  private at(e: PointerEvent | MouseEvent, clamp = false): [number, number] | undefined {
    if (!this.sheet) return undefined;
    const { columns, rows, info } = this.sheet.data;
    const { zoom, pan } = this.board;
    const step = (v: number, size: number) => Math.floor(v / zoom / (size + info.margin * 2 + info.spacing));
    const [x, y] = [step(e.offsetX - pan[0], info.w), step(e.offsetY - pan[1], info.h)];
    if (!clamp && (x < 0 || y < 0 || x >= columns || y >= rows)) return undefined;
    return [Math.max(0, Math.min(columns - 1, x)), Math.max(0, Math.min(rows - 1, y))];
  }
  tileAt(e: MouseEvent): number | undefined {
    const at = this.at(e);
    return at && at[1] * this.sheet!.data.columns + at[0];
  }
  get tiles(): number[] {
    if (!this.box || !this.sheet || !this.from || !this.to) return [];
    const { columns } = this.sheet.data;
    if (this.range) {
      const [a, b] = [this.from, this.to].map(p => p[1] * columns + p[0]).sort((p, q) => p - q);
      return Array.from({ length: b - a + 1 }, (_, i) => a + i);
    }
    const { x0, y0, x1, y1 } = this.box;
    return Array.from({ length: (y1 - y0 + 1) * (x1 - x0 + 1) }, (_, i) => (y0 + Math.floor(i / (x1 - x0 + 1))) * columns + x0 + (i % (x1 - x0 + 1)));
  }
  select(from: number, to: number) {
    const columns = this.sheet?.data.columns ?? 1;
    const at = (t: number): [number, number] => [t % columns, Math.floor(t / columns)];
    [this.from, this.to, this.range] = [at(from), at(to), true];
    this.box = boxOf(this.from, this.to);
    this.board.redraw();
  }
  clear() {
    this.box = undefined;
    this.board.redraw();
  }
  private paint(c: CanvasRenderingContext2D, _w: number, _h: number) {
    if (!this.sheet?.image) return;
    const { zoom, pan } = this.board;
    const { data, image } = this.sheet;
    const [w, hgt] = data.size!;
    c.fillStyle = '#5c5c5c';
    c.fillRect(pan[0], pan[1], w * zoom, hgt * zoom);
    c.drawImage(image, pan[0], pan[1], w * zoom, hgt * zoom);
    const place = (tile: number) => {
      const r = tileRect(data.info, tile, w);
      return [pan[0] + r.x * zoom, pan[1] + r.y * zoom, r.w * zoom, r.h * zoom] as const;
    };
    if (data.info.w * zoom > 7) {
      c.strokeStyle = '#ffffff30';
      c.lineWidth = 1;
      for (let i = 0; i < this.sheet.count; i++) c.strokeRect(...place(i));
    }
    if (this.marks) for (let i = 0; i < this.sheet.count; i++) {
      const m = this.marks(i);
      if (!m) continue;
      const [x, y, pw, ph] = place(i);
      c.fillStyle = m.color + '66';
      c.fillRect(x, y, pw, ph);
      if (m.strong) {
        c.strokeStyle = m.color;
        c.lineWidth = 3;
        c.strokeRect(x + 1.5, y + 1.5, pw - 3, ph - 3);
      }
    }
    if (this.outline && data.info.w * zoom > 7) for (let i = 0; i < this.sheet.count; i++) {
      const o = this.outline(i);
      if (!o || !o.points.length) continue;
      const [x, y, , ph] = place(i);
      c.beginPath();
      for (let n = 0; n < o.points.length; n += 2) c.lineTo(x + (o.points[n] + 0.5) * zoom, y + ph - (o.points[n + 1] + 0.5) * zoom);
      c.closePath();
      // Dark below light, to be seen on any picture.
      for (const [color, width] of [['#000000a0', 3], [o.color, 1.5]] as const) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke();
      }
    }
    if (this.box) for (const t of this.range ? this.tiles : []) frame(c, ...place(t));
    if (this.box && !this.range) {
      const [x, y] = place(this.box.y0 * data.columns + this.box.x0);
      const [x1, y1, pw, ph] = place(this.box.y1 * data.columns + this.box.x1);
      frame(c, x, y, x1 + pw - x, y1 + ph - y);
    }
  }
}

export class TileView {
  readonly el = h('div', { class: 'tiles' });
  readonly side = h('div', { class: 'tile-side' });
  private readonly hint = h('p', { class: 'problem', hidden: true });
  private readonly status = h('span', { class: 'summary', role: 'status' });
  private readonly changesBox = h('div', { class: 'group changes', hidden: true });
  private readonly bar = h('div', { class: 'atlas-bar', role: 'toolbar', 'aria-label': 'Tile tools' });
  private data: Tiles = {};
  private sheet?: Sheet;
  private sheetKey = '';
  private changes: Record<string, Change> | null = null;
  private started = false;
  private readonly main: Board;
  private readonly palette: Palette;

  constructor(private cb: Callbacks, private isMap: boolean, private readonly: boolean, private saved: TileState) {
    let timer = 0;
    const moved = (b: Board) => {
      clearTimeout(timer);
      timer = window.setTimeout(() => cb.remember({ tiles: { ...this.saved, pan: b.pan, zoom: b.zoom } }), 200);
      Object.assign(this.saved, { pan: b.pan, zoom: b.zoom });
    };
    this.palette = isMap ? new Palette(final => final && this.fromPalette()) : new Palette(() => this.drawSelection(), moved);
    this.main = isMap ? new Board((c, w, hgt) => this.paintMap(c, w, hgt), () => moved(this.main)) : this.palette.board;
    this.main.el.setAttribute('aria-label', isMap ? 'Tile map' : 'Tiles');
    this.grid = saved.grid ?? true;
    this.layer = saved.layer ?? 0;
    this.el.append(this.bar, this.hint, this.main.el);
    if (isMap) {
      this.side.append(this.layers, ...(readonly ? [] : [h('div', { class: 'tile-palette' }, this.palette.board.el), h('p', { class: 'dim tile-help' }, 'Drag to choose tiles. Alt+drag moves, Cmd or Ctrl+wheel zooms.')]));
      this.drawing();
    } else {
      this.side.append(this.selection, this.animations);
      this.palette.marks = t => this.mark(t);
      this.palette.outline = t => {
        const points = this.hulls[t];
        const group = this.data.tileGroups?.[t];
        return points && { points, color: group ? this.color(group) : '#ffffffb0' };
      };
      this.main.el.addEventListener('pointermove', e => {
        const t = this.palette.tileAt(e);
        this.describe(t === undefined ? '' : `Tile ${t + 1}${this.data.tileGroups?.[t] ? `, ${this.data.tileGroups[t]}` : ''}`);
      });
    }
    this.toolbar();
    addEventListener('keydown', e => this.key(e));
  }

  update(data: Tiles) {
    this.data = data;
    this.hint.hidden = !data.problem;
    this.hint.textContent = data.problem ?? '';
    this.pending = this.pending.filter(p => p.id > (data.painted ?? 0));
    this.layer = Math.max(0, Math.min(this.layer, (data.layers?.length ?? 1) - 1));
    this.index();
    const key = JSON.stringify(data.sheet ?? null);
    if (key !== this.sheetKey) {
      this.sheetKey = key;
      void this.loadSheet();
    }
    if (this.isMap) this.drawLayers();
    else {
      this.drawSelection();
      this.drawAnimations();
    }
    if (!this.started && data.sheet) requestAnimationFrame(() => this.start());
    this.redraw();
    this.describe();
  }
  private hulls: number[][] = [];
  setHulls(hulls: number[][], problem?: string) {
    this.hulls = hulls;
    if (!this.data.problem) {
      this.hint.hidden = !problem;
      this.hint.textContent = problem ?? '';
    }
    this.redraw();
  }
  private start() {
    if (this.started || !this.main.el.clientWidth) return;
    this.started = true;
    if (this.saved.pan && this.saved.zoom) {
      [this.main.pan, this.main.zoom] = [this.saved.pan, this.saved.zoom];
      this.redraw();
    } else this.fit();
  }
  private async loadSheet() {
    if (!this.data.sheet) return void ((this.sheet = undefined), this.redraw());
    const sheet = new Sheet(this.data.sheet);
    try {
      await sheet.load(this.cb.bytes);
    } catch (e) {
      return this.cb.error((e as Error).message);
    }
    this.sheet = sheet;
    this.palette.show(sheet, this.isMap);
    if (this.isMap && !this.pattern && !this.readonly) {
      this.palette.select(0, 0);
      this.fromPalette();
    }
    if (!this.isMap) this.drawAnimations();
    this.redraw();
  }
  forget(changed: Changed) {
    if (!this.data.sheet || changed.has(this.data.sheet.image)) void this.loadSheet();
  }
  setChanges(changes: Record<string, Change> | null) {
    this.changes = changes;
    this.changesBox.hidden = !changes;
    const own = Object.entries(changes ?? {}).filter(([k]) => /^[cg]:/.test(k));
    this.changed = own.map(([k]) => k);
    const count = (how: Change) => own.filter(e => e[1] === how).length;
    const text = (['changed', 'added', 'removed'] as const).filter(count).map(how => `${count(how)} ${how}`).join(', ');
    this.changesBox.replaceChildren(h('button', { title: 'Next changed tile', 'aria-label': 'Next changed tile', disabled: !own.length, onclick: () => this.nextChange() }, '↓'), h('span', { role: 'status' }, `${this.readonly ? 'Older version' : 'This version'}: ${text ? `tiles ${text}` : 'no tiles differ'}`));
    this.redraw();
  }
  private changed: string[] = [];
  private changeAt = -1;
  private nextChange() {
    const key = this.changed[(this.changeAt = (this.changeAt + 1) % this.changed.length)];
    if (key) this.reveal(key);
    if (key) this.cb.post({ type: 'peer', selection: [key] });
  }
  /** Brings a cell or tile to the middle. */
  reveal(key: string) {
    const { info } = this.data.sheet ?? {};
    if (!info) return;
    const { el, zoom } = this.main;
    const cell = /(-?\d+),(-?\d+)$/.exec(key);
    const r = cell ? undefined : tileRect(info, Number(key.slice(2)), this.data.sheet!.size![0]);
    const [x, y] = cell ? [(Number(cell[1]) + 0.5) * info.w, -(Number(cell[2]) + 0.5) * info.h] : [r!.x + r!.w / 2, r!.y + r!.h / 2];
    this.main.pan = [el.clientWidth / 2 - x * zoom, el.clientHeight / 2 - y * zoom];
    this.redraw();
  }

  private redraw() {
    this.main.redraw();
    this.palette.board.redraw();
  }
  private describe(what = '') {
    const layers = this.data.layers;
    const cells = layers?.reduce((n, l) => n + l.cells.length / 4, 0) ?? 0;
    const { sheet } = this.data;
    this.status.textContent = what || (layers ? `${cells} tile${cells === 1 ? '' : 's'}` : sheet ? `${sheet.columns} × ${sheet.rows} tiles` : '');
  }

  // ---- toolbar

  private tool: Tool = 'brush';
  private grid: boolean;
  private readonly tools = new Map<Tool, HTMLButtonElement>();
  private toolbar() {
    const tool = (t: Tool, label: string, title: string) => {
      const b = h('button', { title, 'aria-pressed': String(this.tool === t), onclick: () => this.use(t) }, label);
      this.tools.set(t, b);
      return b;
    };
    const grid = h('button', { title: 'Show the grid (G)', 'aria-pressed': String(this.grid), onclick: () => this.toggleGrid() }, 'Grid');
    this.gridButton = grid;
    this.bar.append(
      ...(this.isMap && !this.readonly ? [
        h('div', { class: 'group', role: 'group', 'aria-label': 'Tool' }, tool('brush', 'Brush', 'Paint with the chosen tiles (B)'), tool('eraser', 'Eraser', 'Clear cells (E)'), tool('rect', 'Rectangle', 'Fill a rectangle with the chosen tiles (R)'), tool('fill', 'Fill', 'Fill all connected cells that look the same (F)')),
        h('div', { class: 'group', role: 'group', 'aria-label': 'Turn the brush' }, h('button', { title: 'Mirror left and right (X)', onclick: () => this.turn('x') }, 'Flip X'), h('button', { title: 'Mirror up and down (Y)', onclick: () => this.turn('y') }, 'Flip Y'), h('button', { title: 'Turn by 90° (Z)', onclick: () => this.turn('z') }, 'Rotate')),
      ] : []),
      h('button', { title: 'Show everything (Home)', onclick: () => this.fit() }, 'Frame'), ...(this.isMap ? [grid] : []), this.changesBox, this.status);
  }
  private gridButton?: HTMLButtonElement;
  private toggleGrid() {
    this.grid = this.saved.grid = !this.grid;
    this.gridButton!.setAttribute('aria-pressed', String(this.grid));
    this.cb.remember({ tiles: this.saved });
    this.redraw();
  }
  private use(t: Tool) {
    this.tool = t;
    for (const [k, b] of this.tools) b.setAttribute('aria-pressed', String(k === t));
    this.redraw();
  }
  private fit() {
    if (!this.isMap) return this.palette.fit();
    const info = this.data.sheet?.info;
    if (!info) return;
    const b = this.bounds();
    this.main.fit((b?.x0 ?? 0) * info.w, -((b?.y1 ?? 7) + 1) * info.h, ((b?.x1 ?? 11) + 1) * info.w, -(b?.y0 ?? 0) * info.h);
  }
  private key(e: KeyboardEvent) {
    if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const tools: Record<string, Tool> = { b: 'brush', e: 'eraser', r: 'rect', f: 'fill' };
    const k = e.key.toLowerCase();
    if (k === 'home') this.fit();
    else if (k === '+' || k === '=') this.main.zoomAt(1.25);
    else if (k === '-') this.main.zoomAt(0.8);
    else if (!this.isMap) {
      if (k !== 'escape') return;
      this.palette.clear();
      this.drawSelection();
    } else if (k === 'g') this.toggleGrid();
    else if (this.readonly) return;
    else if (tools[k]) this.use(tools[k]);
    else if (k === 'x' || k === 'y' || k === 'z') this.turn(k);
    else if (k === 'escape') this.cancel();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // ---- tile map: what is painted

  private layer: number;
  private readonly layers = h('div', { class: 'tile-layers', role: 'listbox', 'aria-label': 'Layers' });
  /** Cells of every layer by place, with strokes that are not in the file yet. */
  private cells: Map<string, number[]>[] = [];
  private pending: { id: number; layer: number; cells: number[] }[] = [];
  private strokes = Math.floor(Math.random() * 1e6) * 1000;
  private pattern?: Pattern;

  private index() {
    this.cells = (this.data.layers ?? []).map(l => {
      const map = new Map<string, number[]>();
      for (let i = 0; i < l.cells.length; i += 4) map.set(keyOf(l.cells[i], l.cells[i + 1]), l.cells.slice(i, i + 4));
      return map;
    });
    for (const p of this.pending) this.put(p.layer, p.cells);
  }
  private put(layer: number, cells: number[]) {
    const map = this.cells[layer];
    if (!map) return;
    for (let i = 0; i < cells.length; i += 4) {
      const c = cells.slice(i, i + 4);
      if (c[2] < 0) map.delete(keyOf(c[0], c[1]));
      else map.set(keyOf(c[0], c[1]), c);
    }
  }
  private bounds(): Box | undefined {
    let b: Box | undefined;
    for (const map of this.cells) for (const [x, y] of map.values()) b = b ? { x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x), y1: Math.max(b.y1, y) } : { x0: x, y0: y, x1: x, y1: y };
    return b;
  }
  private drawLayers() {
    this.layers.replaceChildren(h('strong', {}, 'Layers'), ...(this.data.layers ?? []).map((l: TileLayer, i) =>
      h('div', { class: 'tile-layer', role: 'option', 'aria-selected': String(i === this.layer), onclick: () => this.choose(i) },
        h('button', { title: l.visible ? 'Hide this layer, also in the game' : 'Show this layer', 'aria-label': `Show ${l.id}`, 'aria-pressed': String(l.visible), disabled: this.readonly, onclick: (e: Event) => (e.stopPropagation(), this.cb.post({ type: 'showLayer', layer: i, visible: !l.visible })) }, l.visible ? '●' : '○'),
        h('span', { class: 'name' }, l.id || '(no name)'), h('span', { class: 'dim' }, `${l.cells.length / 4} · z ${Number(l.z.toFixed(4))}`))),
    ...(this.data.layers?.length ? [] : [h('p', { class: 'hint' }, 'There is no layer to paint on. Add one below.')]));
  }
  private choose(layer: number) {
    this.layer = this.saved.layer = layer;
    this.cb.remember({ tiles: this.saved });
    this.drawLayers();
    this.redraw();
  }

  private cellAt(e: { offsetX: number; offsetY: number }): [number, number] {
    const { info } = this.data.sheet!;
    const { pan, zoom } = this.main;
    return [Math.floor((e.offsetX - pan[0]) / zoom / info.w), -Math.floor((e.offsetY - pan[1]) / zoom / info.h) - 1];
  }
  private hover?: [number, number];
  private area?: Box;
  private stroke?: Map<string, number[]>;
  private cancel() {
    this.stroke = this.area = undefined;
    this.index();
    this.redraw();
  }
  private drawing() {
    const { el } = this.main;
    el.addEventListener('pointermove', e => {
      if (!this.data.sheet) return;
      const at = this.cellAt(e);
      if (this.hover && at.join() === this.hover.join()) return;
      this.hover = at;
      const c = this.cells[this.layer]?.get(keyOf(...at));
      this.describe(`${at[0]}, ${at[1]}${c ? ` · tile ${c[2] + 1}` : ''}`);
      this.main.redraw();
    });
    el.addEventListener('pointerleave', () => {
      this.hover = undefined;
      this.describe();
      this.main.redraw();
    });
    el.addEventListener('pointerdown', e => {
      if (e.button || e.altKey || this.readonly) return this.main.drag(e);
      if (!this.data.sheet) return;
      if (!this.cells[this.layer]) return this.cb.error('Add a layer first');
      const start = this.cellAt(e);
      const pick = e.shiftKey;
      if (!pick && !this.data.layers![this.layer].visible) return this.cb.error('This layer is hidden. Show it to paint on it.');
      if (!pick && this.tool === 'fill') return this.flood(start);
      el.setPointerCapture(e.pointerId);
      const boxed = pick || this.tool === 'rect';
      let last = start;
      this.stroke = new Map();
      if (boxed) this.area = boxOf(start, start);
      else this.dab(start, start);
      const move = (m: PointerEvent) => {
        if (!this.stroke) return;
        // Fast movements skip cells: go through all of them.
        for (const p of m.getCoalescedEvents?.().length ? m.getCoalescedEvents() : [m]) {
          const to = this.cellAt(p);
          const steps = Math.max(Math.abs(to[0] - last[0]), Math.abs(to[1] - last[1]));
          for (let i = 1; !boxed && i <= steps; i++) this.dab([Math.round(last[0] + ((to[0] - last[0]) * i) / steps), Math.round(last[1] + ((to[1] - last[1]) * i) / steps)], start);
          last = to;
        }
        if (boxed) this.area = boxOf(start, last);
        this.main.redraw();
      };
      const end = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', end);
        el.removeEventListener('pointercancel', end);
        const [stroke, area] = [this.stroke, this.area];
        this.stroke = this.area = undefined;
        if (!stroke) return;
        if (pick) return this.pickUp(area!);
        if (area) this.fillBox(area);
        else this.commit([...stroke.values()].flat());
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
      this.main.redraw();
    });
  }
  /** Lower left cell of the brush when the pointer is at `at`. */
  private corner(at: [number, number]): [number, number] {
    const p = this.pattern!;
    return [at[0] - Math.floor((p.w - 1) / 2), at[1] - Math.floor((p.h - 1) / 2)];
  }
  /** Tile of the pattern for a cell, when the pattern repeats from `origin`. */
  private repeated(x: number, y: number, origin: [number, number]) {
    const p = this.pattern!;
    const wrap = (n: number, size: number) => ((n % size) + size) % size;
    return p.tiles[(p.h - 1 - wrap(y - origin[1], p.h)) * p.w + wrap(x - origin[0], p.w)];
  }
  private dab(at: [number, number], start: [number, number]) {
    if (!this.pattern && this.tool !== 'eraser') return;
    const p = this.tool === 'eraser' ? { w: 1, h: 1 } : this.pattern!;
    const [x0, y0] = this.tool === 'eraser' ? at : this.corner(at);
    const origin = this.tool === 'eraser' ? at : this.corner(start);
    const cells: number[] = [];
    for (let y = y0; y < y0 + p.h; y++) for (let x = x0; x < x0 + p.w; x++) {
      const tile = this.tool === 'eraser' ? ([-1, 0] as const) : this.repeated(x, y, origin);
      if (tile) cells.push(x, y, ...tile);
    }
    for (let i = 0; i < cells.length; i += 4) this.stroke!.set(keyOf(cells[i], cells[i + 1]), cells.slice(i, i + 4));
    this.put(this.layer, cells);
  }
  private fillBox(b: Box) {
    if ((b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) > 65536) return this.cb.error('This rectangle is too large');
    const cells: number[] = [];
    for (let y = b.y0; y <= b.y1; y++) for (let x = b.x0; x <= b.x1; x++) {
      const tile = this.pattern && this.repeated(x, y, [b.x0, b.y1 - this.pattern.h + 1]);
      if (tile) cells.push(x, y, ...tile);
    }
    this.commit(cells);
  }
  private flood(at: [number, number]) {
    const map = this.cells[this.layer];
    const look = (x: number, y: number) => map.get(keyOf(x, y))?.slice(2).join() ?? '';
    const what = look(...at);
    // Empty space has no end: stay within what is painted.
    const b = this.bounds();
    const inside = (x: number, y: number) => !!b && x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
    if (!what && !inside(...at)) return this.cb.error('Empty cells can be filled only between painted ones. Use the rectangle here.');
    const seen = new Set([keyOf(...at)]);
    const list = [at];
    for (let i = 0; i < list.length; i++) {
      const [x, y] = list[i];
      for (const [a, c] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as [number, number][])
        if (!seen.has(keyOf(a, c)) && look(a, c) === what && (what || inside(a, c))) {
          seen.add(keyOf(a, c));
          list.push([a, c]);
        }
    }
    this.commit(list.flatMap(([x, y]) => {
      const tile = this.pattern && this.repeated(x, y, at);
      return tile ? [x, y, ...tile] : [];
    }));
  }
  private commit(cells: number[]) {
    // Only what differs from the file.
    const now = new Map<string, string>();
    const file = this.data.layers![this.layer].cells;
    for (let i = 0; i < file.length; i += 4) now.set(keyOf(file[i], file[i + 1]), `${file[i + 2]},${file[i + 3]}`);
    for (const p of this.pending) if (p.layer === this.layer) for (let i = 0; i < p.cells.length; i += 4) p.cells[i + 2] < 0 ? now.delete(keyOf(p.cells[i], p.cells[i + 1])) : now.set(keyOf(p.cells[i], p.cells[i + 1]), `${p.cells[i + 2]},${p.cells[i + 3]}`);
    const list: number[] = [];
    for (let i = 0; i < cells.length; i += 4) {
      const old = now.get(keyOf(cells[i], cells[i + 1]));
      if (cells[i + 2] < 0 ? old !== undefined : old !== `${cells[i + 2]},${cells[i + 3]}`) list.push(...cells.slice(i, i + 4));
    }
    if (list.length) {
      const stroke = { id: ++this.strokes, layer: this.layer, cells: list };
      this.pending.push(stroke);
      this.cb.post({ type: 'paint', ...stroke });
    }
    this.index();
    this.main.redraw();
  }
  private pickUp(b: Box) {
    const w = b.x1 - b.x0 + 1;
    const tiles: Pattern['tiles'] = [];
    for (let y = b.y1; y >= b.y0; y--) for (let x = b.x0; x <= b.x1; x++) {
      const c = this.cells[this.layer].get(keyOf(x, y));
      tiles.push(c && [c[2], c[3]]);
    }
    if (!tiles.some(Boolean)) return void this.main.redraw();
    this.pattern = { w, h: tiles.length / w, tiles };
    this.palette.clear();
    if (this.tool === 'eraser') this.use('brush');
    this.main.redraw();
  }
  private fromPalette() {
    const { box, tiles } = this.palette;
    if (!box) return;
    const w = box.x1 - box.x0 + 1;
    this.pattern = { w, h: tiles.length / w, tiles: tiles.map(t => [t, 0]) };
    if (this.tool === 'eraser') this.use('brush');
  }
  private turn(how: 'x' | 'y' | 'z') {
    const p = this.pattern;
    if (!p) return;
    const [w, hgt] = how === 'z' ? [p.h, p.w] : [p.w, p.h];
    const tiles: Pattern['tiles'] = Array.from({ length: w * hgt }, (_, i) => {
      const [x, y] = [i % w, Math.floor(i / w)];
      const from = how === 'x' ? p.tiles[y * w + (w - 1 - x)] : how === 'y' ? p.tiles[(hgt - 1 - y) * w + x] : p.tiles[(p.h - 1 - x) * p.w + y];
      if (!from) return undefined;
      const [tile, flags] = from;
      // A mirrored tile is mirrored before it is turned: on a turned one, left and right are up and down.
      const turned = !!(flags & 4);
      if (how !== 'z') return [tile, flags ^ ((how === 'x') !== turned ? 1 : 2)];
      return [tile, turned ? (flags ^ 3) & 3 : flags | 4];
    });
    this.pattern = { w, h: hgt, tiles };
    this.main.redraw();
  }

  private paintMap(c: CanvasRenderingContext2D, w: number, hgt: number) {
    const info = this.data.sheet?.info;
    if (!info) return;
    const { pan, zoom } = this.main;
    const [tw, th] = [info.w * zoom, info.h * zoom];
    const seen: Box = { x0: Math.floor(-pan[0] / tw), x1: Math.floor((w - pan[0]) / tw), y0: -Math.floor((hgt - pan[1]) / th) - 1, y1: -Math.floor(-pan[1] / th) - 1 };
    // Whole pixels, or thin lines show between tiles.
    const d = devicePixelRatio;
    const X = (x: number) => Math.round((pan[0] + x * tw) * d) / d;
    const Y = (y: number) => Math.round((pan[1] - y * th) * d) / d;
    const tile = (x: number, y: number, t: number, flags: number) => this.sheet?.draw(c, t, flags, X(x), Y(y + 1), X(x + 1) - X(x), Y(y) - Y(y + 1));
    const order = (this.data.layers ?? []).map((l, i) => ({ l, i })).sort((a, b) => a.l.z - b.l.z);
    for (const { l, i } of order) {
      if (!l.visible) continue;
      const map = this.cells[i];
      const few = (seen.x1 - seen.x0 + 1) * (seen.y1 - seen.y0 + 1) < map.size;
      if (few) for (let y = seen.y0; y <= seen.y1; y++) for (let x = seen.x0; x <= seen.x1; x++) {
        const cell = map.get(keyOf(x, y));
        if (cell) tile(x, y, cell[2], cell[3]);
      } else for (const cell of map.values()) if (cell[0] >= seen.x0 && cell[0] <= seen.x1 && cell[1] >= seen.y0 && cell[1] <= seen.y1) tile(cell[0], cell[1], cell[2], cell[3]);
    }
    if (this.grid && tw > 6 && th > 6) lines(c, '#ffffff22', line => {
      for (let x = seen.x0; x <= seen.x1 + 1; x++) line(X(x), 0, X(x), hgt);
      for (let y = seen.y0; y <= seen.y1 + 1; y++) line(0, Y(y), w, Y(y));
    });
    lines(c, '#ef535099', line => line(0, Y(0), w, Y(0)));
    lines(c, '#66bb6a99', line => line(X(0), 0, X(0), hgt));
    for (const [key, how] of Object.entries(this.changes ?? {})) {
      const at = /^c:.*\/(-?\d+),(-?\d+)$/.exec(key);
      if (!at) continue;
      const [x, y] = [Number(at[1]), Number(at[2])];
      if (x < seen.x0 || x > seen.x1 || y < seen.y0 || y > seen.y1) continue;
      c.fillStyle = CHANGE[how] + '55';
      c.fillRect(X(x), Y(y + 1), X(x + 1) - X(x), Y(y) - Y(y + 1));
    }
    if (this.area) return frame(c, X(this.area.x0), Y(this.area.y1 + 1), X(this.area.x1 + 1) - X(this.area.x0), Y(this.area.y0) - Y(this.area.y1 + 1));
    if (!this.hover || this.readonly || this.stroke) return;
    const [x0, y0] = this.tool === 'eraser' || this.tool === 'fill' || !this.pattern ? this.hover : this.tool === 'rect' ? [this.hover[0], this.hover[1] - this.pattern.h + 1] : this.corner(this.hover);
    const p = this.tool === 'eraser' || this.tool === 'fill' || !this.pattern ? undefined : this.pattern;
    if (p) {
      c.globalAlpha = 0.65;
      p.tiles.forEach((t, i) => t && tile(x0 + (i % p.w), y0 + p.h - 1 - Math.floor(i / p.w), t[0], t[1]));
      c.globalAlpha = 1;
    }
    const [pw, ph] = p ? [p.w, p.h] : [1, 1];
    frame(c, X(x0), Y(y0 + ph), X(x0 + pw) - X(x0), Y(y0) - Y(y0 + ph), 'transparent');
  }

  // ---- tile source: groups and animations

  private readonly selection = h('div', { class: 'tile-selection' });
  private readonly animations = h('div', { class: 'tile-animations' });
  private color(group: string) {
    return GROUPS[Math.max(0, this.data.groups?.indexOf(group) ?? 0) % GROUPS.length];
  }
  private mark(tile: number) {
    const how = this.changes?.[`g:${tile}`];
    if (how) return { color: CHANGE[how], strong: true };
    const group = this.data.tileGroups?.[tile];
    return group ? { color: this.color(group) } : undefined;
  }
  private drawSelection() {
    if (this.isMap) return;
    const tiles = this.palette.tiles;
    const groups = this.data.groups ?? [];
    const set = (group: string) => this.cb.post({ type: 'tileGroup', tiles: this.palette.tiles, group });
    const row = tiles.length > 0 && tiles.every((t, i) => t === tiles[0] + i);
    const now = new Set(tiles.map(t => this.data.tileGroups?.[t] ?? ''));
    this.selection.replaceChildren(
      h('strong', {}, !tiles.length ? 'No tiles selected' : tiles.length === 1 ? `Tile ${tiles[0] + 1}` : row ? `Tiles ${tiles[0] + 1}–${tiles[tiles.length - 1] + 1}` : `${tiles.length} tiles`),
      ...(this.readonly ? [] : !tiles.length ? [h('p', { class: 'hint' }, 'Drag over tiles to select them, or hold Shift for all tiles in between.')] : [
        h('button', { disabled: !row, title: row ? 'Plays the selected tiles one after another' : 'An animation needs tiles that follow each other: hold Shift to select them', onclick: () => this.cb.post({ type: 'tileAnimation', from: tiles[0], to: tiles[tiles.length - 1] }) }, 'New Animation'),
        h('div', { class: 'tile-groups', role: 'group', 'aria-label': 'Collision group' }, h('span', { class: 'dim' }, 'Collision group'),
          ...['', ...groups].map(g => h('button', { 'aria-pressed': String(now.size === 1 && now.has(g)), onclick: () => set(g) }, g ? h('i', { style: `background:${this.color(g)}` }) : null, g || 'None'))),
        ...(groups.length ? [] : [h('p', { class: 'hint' }, 'Add collision groups below to give them to tiles.')]),
      ]));
  }
  private stop?: () => void;
  private playing = '';
  private drawAnimations() {
    this.stop?.();
    const list = this.data.animations ?? [];
    this.animations.replaceChildren(...(list.length ? [h('strong', {}, 'Animations')] : []), ...list.map(a => {
      const info = this.data.sheet?.info;
      const canvas = h('canvas', { width: 48 * devicePixelRatio, height: 48 * devicePixelRatio });
      const still = () => this.drawFrame(canvas, a, 0);
      still();
      const button = h('button', { 'aria-pressed': 'false', onclick: (e: Event) => (e.stopPropagation(), this.playing === a.id ? this.stop?.() : this.play(a, canvas, button, still)) }, 'Play');
      return h('div', { class: 'tile-animation', onclick: () => {
        this.palette.select(a.from, Math.max(a.from, a.to));
        this.drawSelection();
      } }, info ? canvas : null, h('div', {}, h('div', { class: 'name' }, a.id), h('div', { class: 'dim' }, `${a.from + 1}–${a.to + 1}, ${a.fps} fps`)), a.to > a.from && button);
    }));
  }
  private drawFrame(canvas: HTMLCanvasElement, a: TileAnimation, step: number) {
    const n = frameAt(a.playback, Math.max(1, a.to - a.from + 1), step);
    if (n === undefined || !this.sheet) return n !== undefined;
    const { w, h: hgt } = this.sheet.data.info;
    const c = canvas.getContext('2d')!;
    const s = canvas.width / Math.max(w, hgt);
    c.clearRect(0, 0, canvas.width, canvas.height);
    c.imageSmoothingEnabled = s < 1;
    this.sheet.draw(c, a.from + n, (a.flip[0] ? 1 : 0) | (a.flip[1] ? 2 : 0), (canvas.width - w * s) / 2, (canvas.height - hgt * s) / 2, w * s, hgt * s);
    return true;
  }
  private play(a: TileAnimation, canvas: HTMLCanvasElement, button: HTMLElement, still: () => void) {
    this.stop?.();
    this.playing = a.id;
    button.textContent = 'Stop';
    const start = performance.now();
    let last = -1;
    let timer = 0;
    this.stop = () => {
      cancelAnimationFrame(timer);
      this.playing = '';
      this.stop = undefined;
      button.textContent = 'Play';
      still();
    };
    const tick = (now: number) => {
      const step = Math.max(0, Math.floor(((now - start) / 1000) * a.fps));
      if (step !== last && !this.drawFrame(canvas, a, (last = step))) return this.stop?.();
      timer = requestAnimationFrame(tick);
    };
    timer = requestAnimationFrame(tick);
  }
}
