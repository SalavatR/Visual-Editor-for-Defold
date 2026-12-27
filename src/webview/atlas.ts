import type { Changed } from '../core/paths';
import { Atlas, AtlasAnimation, AtlasImage, frameAt } from '../core/atlas';
import type { Change } from '../core/compare';
import type { Op } from '../core/edit';
import type { ToHost } from '../core/protocol';
import type { Section } from '../core/properties';
import { h, MenuItem, showMenu } from './dom';
import type { Inspector } from './inspector';
import { PackedAtlas, readPacked } from '../core/packed';
import { CompressChoice, readCompressed } from '../core/textures';
import { PackedView } from './packed';

export interface AtlasState {
  selection?: string[];
  scroll?: number;
  cell?: number;
  sort?: string;
  packed?: boolean;
}
interface Callbacks {
  post(m: ToHost): void;
  /** For images inside libraries, which have no address of their own. */
  bytes(path: string): Promise<Uint8Array | null>;
  remember(s: AtlasState): void;
  /** The pages as Defold packs them. */
  pack(): Promise<Uint8Array>;
  /** The texture profiles of the project. */
  profiles(): Promise<Uint8Array>;
  /** The pages after a compression. */
  compress(choice: CompressChoice): Promise<Uint8Array>;
}
const CELLS = [64, 104, 168];
/** Largest size in which cut out images are drawn for the list. */
const CUT = 168;
/** What tells images apart on the packed pages. */
const partOf = (i: AtlasImage) => i.sprite?.source ?? i.image;
const isLost = (i: AtlasImage) => /^File not found/.test(i.error ?? '');
const isTyping = (e: Event) => !!(e.target as HTMLElement).closest('input, textarea, select, .menu');

export class AtlasView {
  readonly el = h('div', { class: 'atlas' });
  readonly preview = h('div', { class: 'preview' });
  private atlas: Atlas = { images: [], animations: [], files: 0, pages: 1 };
  private items = new Map<string, AtlasImage | AtlasAnimation>();
  private selection: string[];
  private anchor = '';
  private changes: Record<string, Change> | null = null;
  private reveal?: string[];
  /** Elements stay as long as they show the same, so that images do not flicker. */
  private cells = new Map<string, { look: string; el: HTMLElement }>();
  /** Goes up when files on disk change. */
  /** How often images changed, by path. */
  private versions = new Map<string, number>();
  private blobs = new Map<string, Promise<string>>();
  private cell: number;
  private sort: string;
  private started = false;

  private readonly scroller = h('div', { class: 'atlas-scroll', tabIndex: 0, role: 'listbox', 'aria-label': 'Images and animations', 'aria-multiselectable': 'true' });
  private readonly rows = h('div', { class: 'animations' });
  private readonly grid = h('div', { class: 'images' });
  private readonly summary = h('span', { class: 'summary', role: 'status' });
  private readonly filter = h('input', { type: 'search', placeholder: 'Filter by name or folder', 'aria-label': 'Filter by name or folder' });
  private readonly problems = h('button', { hidden: true, 'aria-pressed': 'false', title: 'Show only what has problems' });
  private readonly changesBox = h('div', { class: 'group changes', hidden: true });
  private readonly animate = h('button', { title: 'New animation from the selected images', onclick: () => this.newAnimation() }, '+ Animation');
  private readonly packed: PackedView;
  private real?: { pages: { w: number; h: number }[] };
  private readonly packedButton = h('button', { title: 'Show the texture as Defold packs it (V)', 'aria-pressed': 'false', onclick: () => this.showPacked(!this.packed.shown) }, 'Packed');
  private readonly lazy: IntersectionObserver;
  private readonly add = h('button', { class: 'primary', title: 'Choose image files of the project', onclick: () => this.cb.post({ type: 'addImages' }) }, '+ Images');
  private readonly hint = h('p', { class: 'problem', hidden: true });
  private pages = new Map<string, Promise<HTMLImageElement>>();
  private cut = new WeakMap<Element, AtlasImage>();

  constructor(private cb: Callbacks, private inspector: Inspector, private readonly: boolean, private saved: AtlasState) {
    this.selection = saved.selection ?? [];
    this.cell = CELLS.includes(saved.cell ?? 0) ? saved.cell! : CELLS[1];
    this.sort = saved.sort ?? 'file';
    const sort = h('select', { 'aria-label': 'Order of images', title: 'Order in which images are shown. The file is not changed', onchange: () => { this.sort = sort.value; cb.remember({ sort: this.sort }); this.render(); } },
      ...[['file', 'Order in file'], ['name', 'By name'], ['size', 'Largest first']].map(([value, text]) => h('option', { value, selected: value === this.sort }, text)));
    const size = h('button', { title: 'Size of the thumbnails', onclick: () => { this.cell = CELLS[(CELLS.indexOf(this.cell) + 1) % CELLS.length]; cb.remember({ cell: this.cell }); this.resize(); } }, 'Size');
    this.problems.onclick = () => {
      this.problems.setAttribute('aria-pressed', String(this.problems.getAttribute('aria-pressed') !== 'true'));
      this.render();
    };
    this.filter.addEventListener('input', () => this.render());
    this.el.append(
      h('div', { class: 'atlas-bar', role: 'toolbar', 'aria-label': 'Atlas tools' },
        !readonly && this.add,
        !readonly && this.animate, this.filter, sort, size, this.packedButton, this.problems, this.changesBox, this.summary),
      this.hint, this.scroller);
    this.scroller.append(this.rows, this.grid);
    this.packed = new PackedView({
      pack: async () => (this.atlas.packed ? this.packedPages() : readPacked(await cb.pack())),
      profiles: async () => JSON.parse(new TextDecoder().decode(await cb.profiles())),
      compress: async choice => readCompressed(await cb.compress(choice)),
      open: resource => cb.post({ type: 'open', resource: this.atlas.packed?.[0].image ?? resource }),
      pick: (image, additive) => {
        const key = [...this.items].find(([, i]) => 'image' in i && partOf(i) === image)?.[0];
        if (!key) return;
        this.select(!additive ? [key] : this.selection.includes(key) ? this.selection.filter(k => k !== key) : [...this.selection, key]);
      },
      packed: p => {
        this.real = p;
        this.describe();
      },
    });
    this.el.append(this.packed.el);
    this.resize();

    this.lazy = new IntersectionObserver(entries => {
      for (const e of entries) {
        const sprite = this.cut.get(e.target);
        if (sprite) {
          // Many images of a large page: only those on screen take memory.
          if (e.isIntersecting) void this.draw(e.target as HTMLCanvasElement, sprite, Math.min(1, CUT / Math.max(...sprite.size!)));
          else (e.target as HTMLCanvasElement).width = 0;
          continue;
        }
        if (!e.isIntersecting) continue;
        this.lazy.unobserve(e.target);
        const img = e.target as HTMLImageElement;
        void this.blob(img.dataset.path!).then(src => (img.src = src));
      }
    }, { root: this.scroller, rootMargin: '300px' });
    let timer = 0;
    this.scroller.addEventListener('scroll', () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => cb.remember({ scroll: this.scroller.scrollTop }), 150);
    });
    this.scroller.addEventListener('click', e => this.click(e));
    this.scroller.addEventListener('dblclick', e => {
      const item = this.at(e);
      if (item && 'image' in item && item.image) cb.post({ type: 'open', resource: item.image });
    });
    this.scroller.addEventListener('contextmenu', e => {
      e.preventDefault();
      const item = this.at(e);
      if (item && !this.selection.includes(item.key)) this.select([item.key]);
      const menu = this.menu();
      if (menu.length) showMenu(e.clientX, e.clientY, menu);
    });
    if (!readonly) this.dragging();
    addEventListener('keydown', e => this.key(e));
  }

  // ---- content

  update(atlas: Atlas) {
    const old = this.items;
    const before = this.atlas;
    this.atlas = atlas;
    this.add.hidden = !!atlas.packed;
    this.hint.hidden = !atlas.problem;
    this.hint.textContent = atlas.problem ?? '';
    this.packedButton.title = atlas.packed ? 'Show the pages that TexturePacker made (V)' : 'Show the texture as Defold packs it (V)';
    this.items = new Map([...atlas.images, ...atlas.animations, ...atlas.animations.flatMap(a => a.frames)].map(i => [i.key, i]));
    if (this.reveal) this.selection = this.reveal;
    else if (before.images.length === atlas.images.length && before.animations.length === atlas.animations.length) {
      // A new name or file changes the key: the place in the file tells what it was.
      const places = new Map([...this.items].map(([key, i]) => [i.path.join(), key]));
      this.selection = this.selection.map(k => (this.items.has(k) ? k : places.get(old.get(k)?.path.join() ?? '') ?? k));
    }
    this.selection = this.selection.filter(k => this.items.has(k));
    this.render();
    this.sync(!!this.reveal);
    this.reveal = undefined;
    this.packed.refresh();
    if (!this.started) {
      this.started = true;
      if (this.saved.packed) this.showPacked(true);
      this.scroller.scrollTop = this.saved.scroll ?? 0;
    }
  }
  /** Select these once the next version of the atlas arrives. */
  revealNext(keys: string[]) {
    this.reveal = keys;
  }
  private showPacked(on: boolean) {
    this.packedButton.setAttribute('aria-pressed', String(on));
    this.scroller.hidden = on;
    this.packed.show(on);
    this.markPacked(on);
    this.cb.remember({ packed: on });
  }
  private markPacked(scroll: boolean) {
    if (!this.packed.shown) return;
    this.packed.select(new Set(this.selection.flatMap(k => {
      const item = this.items.get(k);
      return !item ? [] : 'image' in item ? [partOf(item)] : item.frames.map(partOf);
    })), scroll);
  }
  forget(changed: Changed) {
    const stale = new Set([...[...this.items.values()].flatMap(i => ('image' in i ? [i] : i.frames)).map(i => i.image), ...this.blobs.keys(), ...this.pages.keys()].filter(p => changed.has(p)));
    if (!stale.size) return;
    this.packed.refresh();
    for (const path of stale) {
      this.versions.set(path, (this.versions.get(path) ?? 0) + 1);
      this.blobs.delete(path);
      this.pages.delete(path);
    }
    this.render();
    this.showPreview();
  }
  setChanges(changes: Record<string, Change> | null) {
    this.changes = changes;
    this.render();
    this.changesBox.hidden = !changes;
    if (!changes) return;
    const count = (c: Change) => Object.values(changes).filter(v => v === c).length;
    const text = (['changed', 'added', 'removed'] as const).filter(count).map(c => `${count(c)} ${c}`).join(', ') || 'No differences here';
    const step = (by: number) => {
      const keys = this.shown().filter(k => changes[k]);
      const at = keys.indexOf(this.selection[0]);
      if (keys.length) this.select([keys[at < 0 ? (by > 0 ? 0 : keys.length - 1) : (at + by + keys.length) % keys.length]], true);
    };
    this.changesBox.replaceChildren(
      h('button', { title: 'Previous change', 'aria-label': 'Previous change', onclick: () => step(-1) }, '↑'), h('button', { title: 'Next change', 'aria-label': 'Next change', onclick: () => step(1) }, '↓'),
      h('span', { role: 'status' }, `${this.readonly ? 'Older version' : 'This version'}: ${text}`));
  }
  /** The other side of a comparison selected something. */
  follow(selection: string[]) {
    this.selection = selection.filter(k => this.items.has(k));
    this.sync(true);
  }

  private render() {
    const words = this.filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const { images, animations } = this.atlas;
    const broken = [...images, ...animations].filter(i => i.error).length;
    this.problems.hidden = !broken;
    this.problems.textContent = `${broken} problem${broken === 1 ? '' : 's'}`;
    if (!broken) this.problems.setAttribute('aria-pressed', 'false');
    const onlyBroken = this.problems.getAttribute('aria-pressed') === 'true';
    const fits = (i: { error?: string }, text: string) => (!onlyBroken || i.error) && words.every(w => text.toLowerCase().includes(w));
    const list = images.filter(i => fits(i, `${i.name} ${partOf(i)}`));
    if (this.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    if (this.sort === 'size') list.sort((a, b) => (b.size ? b.size[0] * b.size[1] : 0) - (a.size ? a.size[0] * a.size[1] : 0));

    const cells = new Map<string, { look: string; el: HTMLElement }>();
    const keep = (key: string, look: unknown, make: () => HTMLElement) => {
      const text = JSON.stringify([look, this.changes?.[key]]);
      const known = this.cells.get(key);
      const cell = known?.look === text ? known : { look: text, el: make() };
      cells.set(key, cell);
      return cell.el;
    };
    const mark = (key: string, base: string, error?: string) => [base, error && 'broken', this.changes?.[key]].filter(Boolean).join(' ');
    const picture = (i: AtlasImage, base: string, text: (Node | null)[]) =>
      keep(i.key, [i.name, i.image, i.uri, this.versions.get(i.image), i.size, i.error, i.sprite, base], () =>
        h('div', { class: mark(i.key, base, i.error), 'data-key': i.key, role: 'option', draggable: !this.readonly, title: [i.error, partOf(i), i.size && `${i.size[0]} × ${i.size[1]}`].filter(Boolean).join('\n') },
          h('div', { class: 'thumb' }, i.image && !isLost(i) ? this.img(i, true) : h('span', { class: 'lost' }, '?')), ...text));

    this.grid.replaceChildren(...list.map(i => picture(i, 'cell', [h('div', { class: 'name' }, i.name), h('div', { class: 'dim' }, i.size ? `${i.size[0]} × ${i.size[1]}` : '\u00a0')])));
    this.rows.replaceChildren(...animations.filter(a => fits(a, `${a.id} ${a.frames.map(partOf).join(' ')}`)).map(a => {
      const frames = a.frames.map(f => picture(f, 'frame', []));
      const row = keep(a.key, [a.id, a.playback, a.fps, a.error, a.frames.length], () =>
        h('div', { class: mark(a.key, 'animation', a.error), 'data-key': a.key, role: 'option', title: a.error },
          h('div', { class: 'animation-head' }, h('span', { class: 'name' }, a.id || '(no name)'), h('span', { class: 'dim' }, `${a.frames.length} frame${a.frames.length === 1 ? '' : 's'}, ${a.fps} fps, ${a.playback.replace('PLAYBACK_', '').toLowerCase().replace(/_/g, ' ')}`)),
          h('div', { class: 'strip' })));
      row.querySelector('.strip')!.replaceChildren(...frames);
      return row;
    }));
    this.cells = cells;
    if (!images.length && !animations.length) this.grid.replaceChildren(h('p', { class: 'hint' }, this.readonly || this.atlas.packed ? 'The atlas is empty.' : 'The atlas is empty. Add images to it with “+ Images”.'));
    else if (!this.grid.childElementCount && !this.rows.childElementCount) this.grid.replaceChildren(h('p', { class: 'hint' }, 'Nothing matches the filter.'));

    this.count = list.length;
    this.describe();
    this.mark();
  }
  private count = 0;
  private describe() {
    const { page, pages, files, images, animations } = this.atlas;
    const shown = this.count < images.length ? `${this.count} of ${images.length}` : String(images.length);
    const count = [images.length || !animations.length ? `${shown} image${images.length === 1 ? '' : 's'}` : '', animations.length ? `${animations.length} animation${animations.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
    this.summary.textContent = `${count}${this.real?.pages.length ? ` · texture ${this.real.pages[0].w} × ${this.real.pages[0].h}${this.real.pages.length > 1 ? `, ${this.real.pages.length} pages` : ''}` : page ? ` · texture ${this.atlas.packed ? '' : 'at least '}${page[0]} × ${page[1]}${pages > 1 ? `, ${pages} pages` : ''}` : ''}`;
    this.summary.title = this.atlas.packed ? 'Packed by TexturePacker.' : `${files} different files. ${this.real ? 'Packed by Defold, as in a build.' : 'Estimated from the sizes of the images. “Packed” shows the real texture.'}`;
  }

  private resize() {
    this.grid.style.setProperty('--cell', `${this.cell}px`);
  }
  private blob(path: string): Promise<string> {
    let url = this.blobs.get(path);
    if (!url) this.blobs.set(path, (url = this.cb.bytes(path).then(d => (d ? URL.createObjectURL(new Blob([d as BlobPart])) : ''))));
    return url;
  }
  /** The browser would go on with an older picture of the same address. */
  private current(path: string, uri: string): string {
    const version = this.versions.get(path);
    return version ? `${uri}${uri.includes('?') ? '&' : '?'}v=${version}` : uri;
  }
  private page(i: { image: string; uri?: string }): Promise<HTMLImageElement> {
    let page = this.pages.get(i.image);
    if (!page) {
      const load = async () => {
        const img = new Image();
        img.src = i.uri ? this.current(i.image, i.uri) : await this.blob(i.image);
        await img.decode();
        return img;
      };
      this.pages.set(i.image, (page = load()));
    }
    return page;
  }
  /** Cuts an image out of its page and turns it back. */
  private async draw(to: HTMLCanvasElement, i: AtlasImage, scale: number) {
    const page = await this.page(i).catch(() => undefined);
    if (!page) return;
    const { rect: [x, y, w, hgt], trim, rotated, shape } = i.sprite!;
    const s = scale * devicePixelRatio;
    to.width = Math.max(1, Math.round(i.size![0] * s));
    to.height = Math.max(1, Math.round(i.size![1] * s));
    const c = to.getContext('2d')!;
    c.scale(s, s);
    c.imageSmoothingQuality = 'high';
    if (shape) {
      c.beginPath();
      for (let k = 0; k < shape.length; k += 6) {
        c.moveTo(shape[k], shape[k + 1]);
        c.lineTo(shape[k + 2], shape[k + 3]);
        c.lineTo(shape[k + 4], shape[k + 5]);
        c.closePath();
      }
      c.clip();
    }
    c.translate(...trim);
    if (rotated) {
      c.translate(0, w);
      c.rotate(-Math.PI / 2);
    }
    c.drawImage(page, x, y, w, hgt, 0, 0, w, hgt);
  }
  /** What the packer would answer, from what TexturePacker wrote. */
  private async packedPages(): Promise<PackedAtlas> {
    const list = this.atlas.packed!;
    const data = await Promise.all(list.map(p => this.cb.bytes(p.image)));
    const pages = list.map((p, n) => ({ w: p.w, h: p.h, png: data[n] ?? new Uint8Array(), used: 0 }));
    if (!pages.length || data.some(d => !d)) throw new Error(this.atlas.problem ?? 'The page cannot be read');
    const images = this.atlas.images.map(i => {
      const { source, page, rect: [x, y, w, hgt], rotated } = i.sprite!;
      pages[page].used += (w * hgt) / (pages[page].w * pages[page].h);
      return { image: source, page, rotated, points: [x, y, x + w, y, x + w, y + hgt, x, y + hgt] };
    });
    // Tightly packed images reach into each other's rectangles.
    for (const p of pages) p.used = Math.min(1, p.used);
    return { pages, images };
  }
  private img(i: AtlasImage, lazy: boolean, scale = 1): HTMLElement {
    if (i.sprite) {
      const el = h('canvas', { width: 0, 'aria-hidden': 'true' });
      el.style.aspectRatio = i.size!.join(' / ');
      if (lazy) {
        el.style.width = `min(100%, ${i.size![0]}px)`;
        this.cut.set(el, i);
        this.lazy.observe(el);
      } else void this.draw(el, i, scale);
      return el;
    }
    const img = h('img', { alt: '', draggable: false, decoding: 'async' });
    if (i.uri) {
      if (lazy) img.loading = 'lazy';
      img.src = this.current(i.image, i.uri);
    } else if (lazy) {
      img.dataset.path = i.image;
      this.lazy.observe(img);
    } else void this.blob(i.image).then(src => (img.src = src));
    return img;
  }

  // ---- selection

  private at(e: Event) {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-key]');
    return el ? this.items.get(el.dataset.key!) : undefined;
  }
  /** Keys in the order they are on screen. */
  private shown(): string[] {
    return [...this.scroller.querySelectorAll<HTMLElement>('[data-key]')].map(e => e.dataset.key!);
  }
  private group(key: string): string[] {
    const own = (k: string) => this.items.get(k)!.path.slice(0, -1).join();
    return this.shown().filter(k => own(k) === own(key));
  }
  private click(e: MouseEvent) {
    const item = this.at(e);
    if (!item) return this.select([]);
    const { key } = item;
    if (e.shiftKey && this.items.has(this.anchor)) {
      const list = this.group(key);
      const [a, b] = [list.indexOf(this.anchor), list.indexOf(key)];
      if (a >= 0) return this.select(list.slice(Math.min(a, b), Math.max(a, b) + 1), false, false);
    }
    if (e.metaKey || e.ctrlKey) this.select(this.selection.includes(key) ? this.selection.filter(k => k !== key) : [...this.selection, key]);
    else this.select([key]);
    this.anchor = key;
  }
  private select(keys: string[], scroll = false, anchor = true) {
    this.selection = keys;
    if (anchor) this.anchor = keys[0] ?? '';
    this.sync(scroll);
    if (this.changes) this.cb.post({ type: 'peer', selection: keys });
  }
  private paths = (keys = this.selection) => keys.map(k => this.items.get(k)!.path);

  private sync(scroll: boolean) {
    this.cb.remember({ selection: this.selection });
    this.cb.post({ type: 'select', paths: this.paths() });
    this.mark();
    this.markPacked(scroll);
    if (scroll && this.selection[0]) this.cells.get(this.selection[0])?.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.showPreview();
  }
  private mark() {
    const on = new Set(this.selection);
    for (const [key, c] of this.cells) c.el.setAttribute('aria-selected', String(on.has(key)));
    this.animate.disabled = this.selection.some(k => k.startsWith('a:') && !k.includes('/'));
  }
  private selectedAnimation(): AtlasAnimation | undefined {
    const item = this.items.get(this.selection[0]);
    if (!item) return undefined;
    return 'frames' in item ? item : item.path.length === 4 ? this.atlas.animations.find(a => a.path[1] === item.path[1]) : undefined;
  }

  properties(sections: Section[]) {
    const mixed = this.selection.length > 1 && !sections.length;
    const one = this.selection.length === 1 ? this.items.get(this.selection[0]) : undefined;
    const errors = one?.error;
    const s = one && 'image' in one ? one.sprite : undefined;
    if (s && !errors) return this.inspector.render(sections, h('p', { class: 'hint' }, `${s.source}: ${s.rect[2]} × ${s.rect[3]} at ${s.rect[0]}, ${s.rect[1]}${this.atlas.pages > 1 ? ` of page ${s.page + 1}` : ''}${s.rotated ? ', turned' : ''}. It is changed in TexturePacker.`));
    this.inspector.render(sections, mixed ? h('p', { class: 'hint' }, `${this.selection.length} items selected.`) : errors ? h('p', { class: 'problem' }, errors) : undefined);
  }

  // ---- commands

  private newAnimation() {
    if (!this.animate.disabled) this.cb.post({ type: 'addAnimation', from: this.paths() });
  }
  private remove() {
    if (!this.selection.length || this.readonly || (this.atlas.packed && this.selection.some(k => k.startsWith('i:')))) return;
    this.cb.post({ type: 'remove', paths: this.paths() });
    // Frames are known by number: without this the next ones would end up selected.
    this.select([]);
  }
  private shift(by: -1 | 1) {
    const a = this.selectedAnimation();
    const indices = this.paths().filter(p => p.length === 4).map(p => Number(p[3]));
    if (!a || !indices.length || indices.length !== this.selection.length) return;
    const at = by < 0 ? Math.min(...indices) - 1 : Math.max(...indices) + 2;
    if (at >= 0 && at <= a.frames.length) this.cb.post({ type: 'moveFrames', path: a.path, indices, at });
  }
  private menu(): MenuItem[] {
    const item = this.items.get(this.selection[0]);
    if (!item) return this.readonly ? [] : [{ label: 'Add Images…', run: () => this.cb.post({ type: 'addImages' }) }];
    const out: MenuItem[] = [];
    if ('image' in item && item.image && this.selection.length === 1) out.push({ label: item.sprite ? 'Open Page' : 'Open Image', run: () => this.cb.post({ type: 'open', resource: item.image }) });
    if (this.readonly) return out;
    const animation = this.selectedAnimation();
    if (animation && this.selection.length === 1 && !this.atlas.packed) out.push({ label: 'Add Frames…', run: () => this.cb.post({ type: 'addFrames', path: animation.path }) });
    if (!this.animate.disabled) out.push({ label: 'New Animation from Selection', run: () => this.newAnimation() });
    // Far from the animations, dragging is a long way.
    if (this.selection.every(k => 'image' in this.items.get(k)!)) for (const a of this.atlas.animations.slice(0, 12)) out.push({ label: `Add to “${a.id}”`, run: () => this.cb.post({ type: 'addFrames', path: a.path, from: this.paths() }) });
    if (item.path.length === 4) out.push({ label: 'Move Left (Alt+←)', run: () => this.shift(-1) }, { label: 'Move Right (Alt+→)', run: () => this.shift(1) });
    if (this.atlas.packed && item.path[0] === 'sprites') return out;
    return [...out, { label: '', separator: true }, { label: 'Remove from Atlas', run: () => this.remove() }];
  }

  private key(e: KeyboardEvent) {
    if (isTyping(e)) {
      if (e.key === 'Escape' && e.target === this.filter) {
        this.filter.value = '';
        this.render();
        this.scroller.focus();
      }
      return;
    }
    const mod = e.metaKey || e.ctrlKey;
    const arrow = e.key.startsWith('Arrow');
    if (e.altKey && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !this.readonly) this.shift(e.key === 'ArrowLeft' ? -1 : 1);
    else if (mod && e.key.toLowerCase() === 'a') {
      const list = this.selection.length ? this.group(this.selection[0]) : [...this.grid.querySelectorAll<HTMLElement>('[data-key]')].map(c => c.dataset.key!);
      this.select(list);
    } else if (mod && e.key.toLowerCase() === 'f') this.filter.focus();
    else if (mod || e.altKey) return;
    else if (e.key === 'Delete' || e.key === 'Backspace') this.remove();
    else if (e.key === 'Escape') this.select([]);
    else if (e.key.toLowerCase() === 'p') this.toggle?.();
    else if (e.key.toLowerCase() === 'v') this.showPacked(!this.packed.shown);
    else if (arrow && !(e.target as HTMLElement).closest('.side')) this.step(e.key, e.shiftKey);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  private step(key: string, extend: boolean) {
    const last = this.selection[this.selection.length - 1];
    if (!last || !this.cells.has(last)) {
      const [first] = this.shown();
      if (first) this.select([first], true);
      return;
    }
    const list = this.group(last);
    const at = list.indexOf(last);
    let next = at + (key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0);
    if (next === at) {
      // The nearest one in the line above or below.
      const box = (k: string) => this.cells.get(k)!.el.getBoundingClientRect();
      const from = box(last);
      const down = key === 'ArrowDown';
      const all = this.shown().filter(k => {
        const b = box(k);
        return !(this.items.get(k)! as AtlasAnimation).frames && (down ? b.top >= from.bottom - 1 : b.bottom <= from.top + 1);
      });
      const far = (k: string) => Math.abs(box(k).top - from.top) * 1000 + Math.abs(box(k).left - from.left);
      const best = all.sort((a, b) => far(a) - far(b))[0];
      if (best) this.select(extend ? [...this.selection.filter(k => k !== best), best] : [best]);
      if (best) this.cells.get(best)!.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    next = Math.max(0, Math.min(list.length - 1, next));
    this.select(extend ? [...this.selection.filter(k => k !== list[next]), list[next]] : [list[next]]);
    this.cells.get(list[next])!.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ---- drag and drop: into an animation, or to another place in it

  private dragging() {
    let dragged = false;
    let mark: HTMLElement | undefined;
    const clear = () => (mark?.classList.remove('drop-before', 'drop-after', 'drop'), (mark = undefined));
    /** Animation under the pointer, and the number of the frame to drop in front of. */
    const target = (e: DragEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.animation');
      const animation = row && (this.items.get(row.dataset.key!) as AtlasAnimation | undefined);
      if (!animation) return undefined;
      const frame = (e.target as HTMLElement).closest<HTMLElement>('.frame');
      if (!frame) return { animation, at: animation.frames.length, el: row, side: 'drop' };
      const box = frame.getBoundingClientRect();
      const after = e.clientX > box.left + box.width / 2;
      return { animation, at: Number(this.items.get(frame.dataset.key!)!.path[3]) + (after ? 1 : 0), el: frame, side: after ? 'drop-after' : 'drop-before' };
    };
    this.scroller.addEventListener('dragstart', e => {
      const item = this.at(e);
      if (!item || 'frames' in item) return e.preventDefault();
      if (!this.selection.includes(item.key)) this.select([item.key]);
      dragged = this.selection.every(k => 'image' in this.items.get(k)!);
      if (!dragged) return e.preventDefault();
      e.dataTransfer!.setData('text/plain', this.selection.map(k => (this.items.get(k) as AtlasImage).image).join('\n'));
      e.dataTransfer!.effectAllowed = 'copyMove';
    });
    this.scroller.addEventListener('dragover', e => {
      clear();
      const to = dragged && target(e);
      if (!to) return;
      e.preventDefault();
      mark = to.el;
      mark.classList.add(to.side);
    });
    this.scroller.addEventListener('dragleave', clear);
    this.scroller.addEventListener('dragend', () => (clear(), (dragged = false)));
    this.scroller.addEventListener('drop', e => {
      const to = dragged && target(e);
      clear();
      dragged = false;
      if (!to) return;
      e.preventDefault();
      const paths = this.paths();
      const { path } = to.animation;
      if (paths.every(p => p.length === 4 && p[1] === path[1])) this.cb.post({ type: 'moveFrames', path, indices: paths.map(p => Number(p[3])), at: to.at });
      else this.cb.post({ type: 'addFrames', path, from: paths, at: to.at });
    });
  }

  // ---- preview of what is selected

  private toggle?: () => void;
  private stop?: () => void;
  private shownPreview = '';

  private showPreview() {
    const item = this.items.get(this.selection[0]);
    const animation = this.selectedAnimation();
    const single = this.selection.length === 1 && item && 'image' in item ? item : undefined;
    const look = JSON.stringify([item, animation, this.selection.length, [...this.versions]]);
    if (look === this.shownPreview) return;
    this.shownPreview = look;
    this.stop?.();
    this.stop = this.toggle = undefined;
    const frames = (animation ? animation.frames : item && 'image' in item ? [item] : []).filter(f => f.size && !isLost(f));
    this.preview.hidden = !frames.length;
    if (!frames.length) return void this.preview.replaceChildren();

    // All frames share one place for their pivots, as in the game.
    const reach = (f: (i: AtlasImage) => number) => Math.max(1, ...frames.map(f));
    const [left, right] = [reach(i => i.pivot[0] * i.size![0]), reach(i => (1 - i.pivot[0]) * i.size![0])];
    const [above, below] = [reach(i => i.pivot[1] * i.size![1]), reach(i => (1 - i.pivot[1]) * i.size![1])];
    // In half a window the panel is low, and the properties need room as well.
    const HEIGHT = matchMedia('(max-width: 720px)').matches ? 74 : 200;
    const width = Math.max(120, (this.preview.parentElement?.clientWidth ?? 330) - 16);
    const scale = Math.min(width / (left + right), HEIGHT / (above + below), 4);
    const box = h('div', { class: 'preview-box' });
    box.style.width = `${(left + right) * scale}px`;
    box.style.height = `${(above + below) * scale}px`;
    const flip = animation?.flip ?? [false, false];
    if (flip[0] || flip[1]) box.style.transform = `scale(${flip[0] ? -1 : 1}, ${flip[1] ? -1 : 1})`;
    const images = frames.map(f => {
      const img = this.img(f, false, scale);
      const [w, hgt] = f.size!;
      Object.assign(img.style, { width: `${w * scale}px`, height: `${hgt * scale}px`, left: `${(left - f.pivot[0] * w) * scale}px`, top: `${(above - f.pivot[1] * hgt) * scale}px` });
      box.append(img);
      return img;
    });
    const show = (n: number) => images.forEach((img, i) => (img.style.visibility = i === n ? 'visible' : 'hidden'));
    const still = Math.max(0, single ? frames.indexOf(single) : 0);
    show(still);

    if (single?.size) {
      const [w, hgt] = single.size;
      const dot = h('div', { class: 'pivot', title: `Pivot ${single.pivot.map(p => Number(p.toFixed(3))).join(', ')}${this.readonly || single.sprite ? '' : '. Drag to move, hold Shift to snap'}` });
      const place = (x: number, y: number) => Object.assign(dot.style, { left: `${(left + (x - single.pivot[0]) * w) * scale}px`, top: `${(above + (y - single.pivot[1]) * hgt) * scale}px` });
      place(...single.pivot);
      box.append(dot);
      if (!this.readonly && !single.sprite) dot.addEventListener('pointerdown', e => this.dragPivot(e, dot, box, single, scale, flip, place));
    }
    const info = h('span', { class: 'dim' });
    const describe = (n: number) => (info.textContent = animation ? `Frame ${n + 1} of ${frames.length}` : `${frames[0].size!.join(' × ')}`);
    describe(still);
    const foot = h('div', { class: 'preview-foot' }, info);
    if (animation && frames.length > 1 && animation.fps > 0) {
      let timer = 0;
      const button = h('button', { title: 'Play the animation (P)', 'aria-pressed': 'false', onclick: () => this.toggle!() }, 'Play');
      const halt = () => {
        cancelAnimationFrame(timer);
        timer = 0;
        button.textContent = 'Play';
        button.setAttribute('aria-pressed', 'false');
        box.classList.remove('playing');
        show(still);
        describe(still);
      };
      this.stop = halt;
      this.toggle = () => {
        if (timer) return halt();
        button.textContent = 'Stop';
        box.classList.add('playing');
        button.setAttribute('aria-pressed', 'true');
        const start = performance.now();
        let last = -1;
        const tick = (now: number) => {
          const n = frameAt(animation.playback, frames.length, Math.max(0, Math.floor(((now - start) / 1000) * animation.fps)));
          if (n === undefined) return halt();
          if (n !== last) {
            show(n);
            describe((last = n));
          }
          timer = requestAnimationFrame(tick);
        };
        timer = requestAnimationFrame(tick);
      };
      foot.prepend(button);
    }
    this.preview.replaceChildren(h('div', { class: 'preview-stage' }, box), foot);
  }

  private dragPivot(e: PointerEvent, dot: HTMLElement, box: HTMLElement, item: AtlasImage, scale: number, flip: [boolean, boolean], place: (x: number, y: number) => void) {
    e.preventDefault();
    dot.setPointerCapture(e.pointerId);
    const [w, hgt] = item.size!;
    let to = item.pivot;
    const move = (m: PointerEvent) => {
      let x = item.pivot[0] + ((m.clientX - e.clientX) * (flip[0] ? -1 : 1)) / scale / w;
      let y = item.pivot[1] + ((m.clientY - e.clientY) * (flip[1] ? -1 : 1)) / scale / hgt;
      // Whole pixels, or halves of the image with Shift.
      [x, y] = m.shiftKey ? [Math.round(x * 2) / 2, Math.round(y * 2) / 2] : [Math.round(x * w) / w, Math.round(y * hgt) / hgt];
      to = [Number(x.toFixed(4)), Number(y.toFixed(4))];
      place(...to);
    };
    const end = () => {
      dot.removeEventListener('pointermove', move);
      const ops: Op[] = (['pivot_x', 'pivot_y'] as const).flatMap((name, i) => (to[i] === item.pivot[i] ? [] : [{ op: 'set' as const, path: item.path, names: [name], value: to[i] }]));
      if (ops.length) this.cb.post({ type: 'edit', ops });
    };
    dot.addEventListener('pointermove', move);
    dot.addEventListener('pointerup', end, { once: true });
  }
}
