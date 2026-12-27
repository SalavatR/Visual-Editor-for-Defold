import type { PackedAtlas, PackedImage } from '../core/packed';
import { CompressChoice, CompressedPage, formatsFor, TextureProfiles } from '../core/textures';
import { h } from './dom';

const SVG = 'http://www.w3.org/2000/svg';
const OS: Record<string, string> = { GENERIC: 'Other platforms', OSX: 'macOS', IOS: 'iOS', WINDOWS: 'Windows', LINUX: 'Linux', ANDROID: 'Android', WEB: 'Web', SWITCH: 'Switch', XBOX: 'Xbox' };
const megabytes = (bytes: number) => `${bytes < 10 * 2 ** 20 ? (bytes / 2 ** 20).toFixed(bytes < 2 ** 20 / 10 ? 2 : 1) : Math.round(bytes / 2 ** 20)} MB`;
const percent = (n: number) => `${Math.round(n * 100)}%`;

interface Callbacks {
  pack(): Promise<PackedAtlas>;
  profiles(): Promise<TextureProfiles[]>;
  compress(choice: CompressChoice): Promise<CompressedPage[]>;
  pick(image: string, additive: boolean): void;
  open(image: string): void;
  /** The result, or undefined when there is none. */
  packed(p: PackedAtlas | undefined): void;
}

/** The pages of an atlas as Defold packs them. Works only while it is on screen. */
export class PackedView {
  readonly el = h('div', { class: 'packed', hidden: true });
  private readonly note = h('span', { class: 'dim', role: 'status' });
  private readonly scroller = h('div', { class: 'packed-scroll', tabIndex: 0 });
  private readonly problem = h('p', { class: 'problem', hidden: true });
  private data?: PackedAtlas;
  private urls: string[] = [];
  private outlines: { image: string; el: SVGPolygonElement }[] = [];
  private zoom = 0;
  private busy = false;
  private again = false;
  private timer = 0;
  private selected = new Set<string>();
  private images: HTMLImageElement[] = [];
  /** Compressing takes a while, so it is only done on request. */
  private readonly compression = new Compression(this.el, {
    pages: () => this.data,
    profiles: () => this.cb.profiles(),
    compress: choice => this.cb.compress(choice),
    show: urls => this.images.forEach((img, i) => (img.src = urls?.[i] ?? this.urls[i])),
  });

  constructor(private cb: Callbacks) {
    const by = (f: number) => () => this.setZoom(this.zoom * f);
    this.el.append(
      h('div', { class: 'packed-bar' }, h('button', { title: 'Show whole pages', onclick: () => this.fit() }, 'Fit'), h('button', { title: 'Smaller (Cmd or Ctrl + wheel)', 'aria-label': 'Smaller', onclick: by(1 / 1.5) }, '−'),
        h('button', { title: 'Larger (Cmd or Ctrl + wheel)', 'aria-label': 'Larger', onclick: by(1.5) }, '+'), h('button', { title: 'One pixel of the texture is one pixel here', onclick: () => this.setZoom(1 / devicePixelRatio) }, '1:1'), this.compression.button, this.note),
      this.compression.bar, this.problem, this.scroller);
    this.scroller.addEventListener('wheel', e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      this.setZoom(this.zoom * Math.exp(-e.deltaY / 150), e);
    }, { passive: false });
    this.scroller.addEventListener('click', e => {
      const image = (e.target as Element).getAttribute('data-image');
      if (image) this.cb.pick(image, e.shiftKey || e.metaKey || e.ctrlKey);
    });
    this.scroller.addEventListener('dblclick', e => {
      const image = (e.target as Element).getAttribute('data-image');
      if (image) this.cb.open(image);
    });
  }

  get shown() {
    return !this.el.hidden;
  }
  show(on: boolean) {
    this.el.hidden = !on;
    if (on) this.refresh(0);
    else {
      clearTimeout(this.timer);
      this.compression.show(false);
      this.clear();
    }
  }
  /** The atlas or its images changed. */
  refresh(delay = 400) {
    if (!this.shown) return;
    this.compression.outdated();
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.pack(), delay);
  }
  private async pack() {
    if (this.busy) return void (this.again = true);
    this.busy = true;
    this.note.textContent = 'Packing…';
    try {
      const data = await this.cb.pack();
      if (this.shown) this.draw(data);
    } catch (e) {
      if (this.shown) {
        this.compression.show(false);
        this.clear();
        this.problem.hidden = false;
        this.problem.textContent = `Defold cannot pack this atlas. ${(e as Error).message}`;
      }
    }
    this.busy = false;
    if (!this.again) return;
    this.again = false;
    this.refresh(0);
  }
  private clear() {
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = [];
    this.outlines = [];
    this.images = [];
    this.data = undefined;
    this.note.textContent = '';
    this.problem.hidden = true;
    this.scroller.replaceChildren();
    this.cb.packed(undefined);
  }

  private draw(data: PackedAtlas) {
    const { scrollLeft, scrollTop } = this.scroller;
    this.clear();
    this.data = data;
    const pages = data.pages.map((p, n) => {
      const url = URL.createObjectURL(new Blob([p.png as BlobPart], { type: 'image/png' }));
      this.urls.push(url);
      const svg = document.createElementNS(SVG, 'svg');
      svg.setAttribute('viewBox', `0 0 ${p.w} ${p.h}`);
      for (const i of data.images) if (i.page === n) svg.append(this.outline(i));
      const img = h('img', { src: url, alt: `Page ${n + 1} of the packed texture`, draggable: false });
      this.images.push(img);
      return h('div', { class: 'page', 'data-page': n },
        h('div', { class: 'dim' }, `${data.pages.length > 1 ? `Page ${n + 1} · ` : ''}${p.w} × ${p.h} · ${percent(p.used)} used`),
        h('div', { class: 'page-image' }, img, svg));
    });
    // Without compression every pixel takes four bytes.
    const size = data.pages.reduce((n, p) => n + p.w * p.h * 4, 0);
    this.note.textContent = `${data.pages.length === 1 ? 'One page' : `${data.pages.length} pages`}, ${megabytes(size)} uncompressed`;
    this.scroller.replaceChildren(...pages);
    if (this.zoom) this.setZoom(this.zoom);
    else this.fit();
    this.scroller.scrollTo(scrollLeft, scrollTop);
    this.select(this.selected, false);
    this.cb.packed(data);
    this.compression.packed();
  }
  private outline(i: PackedImage) {
    const el = document.createElementNS(SVG, 'polygon');
    el.setAttribute('points', i.points.join(' '));
    el.setAttribute('data-image', i.image);
    const title = document.createElementNS(SVG, 'title');
    title.textContent = `${i.image}${i.rotated ? '\nTurned by 90° on the page' : ''}`;
    el.append(title);
    this.outlines.push({ image: i.image, el });
    return el;
  }
  select(images: Set<string>, scroll: boolean) {
    this.selected = images;
    let first: Element | undefined;
    for (const o of this.outlines) {
      const on = images.has(o.image);
      o.el.classList.toggle('on', on);
      if (on) first ??= o.el;
    }
    if (scroll) first?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private fit() {
    const w = Math.max(1, ...(this.data?.pages ?? []).map(p => p.w));
    const hgt = Math.max(1, ...(this.data?.pages ?? []).map(p => p.h));
    this.setZoom(Math.min((this.scroller.clientWidth - 24) / w, (this.scroller.clientHeight - 44) / hgt, 4));
  }
  /** Keeps what is under the pointer where it is. */
  private setZoom(zoom: number, at?: { clientX: number; clientY: number }) {
    const box = this.scroller.getBoundingClientRect();
    const [x, y] = at ? [at.clientX - box.left, at.clientY - box.top] : [box.width / 2, box.height / 2];
    const old = this.zoom || 1;
    this.zoom = Math.max(0.02, Math.min(16, zoom));
    this.scroller.style.setProperty('--pixels', this.zoom * devicePixelRatio > 2 ? 'pixelated' : 'auto');
    this.scroller.querySelectorAll<HTMLElement>('.page').forEach((el, i) => {
      const p = this.data!.pages[i];
      const image = el.querySelector<HTMLElement>('.page-image')!;
      Object.assign(image.style, { width: `${p.w * this.zoom}px`, height: `${p.h * this.zoom}px` });
    });
    const f = this.zoom / old;
    this.scroller.scrollLeft = (this.scroller.scrollLeft + x) * f - x;
    this.scroller.scrollTop = (this.scroller.scrollTop + y) * f - y;
  }
}

interface Source {
  pages(): PackedAtlas | undefined;
  profiles(): Promise<TextureProfiles[]>;
  compress(choice: CompressChoice): Promise<CompressedPage[]>;
  /** Pictures to show in place of the pages, or undefined for the pages themselves. */
  show(urls: string[] | undefined): void;
}

/** Shows the pages as they look after the compression of a texture profile. */
class Compression {
  readonly button = h('button', { title: 'Show what the compression of a texture profile does to the texture', 'aria-pressed': 'false', onclick: () => this.show(!this.on) }, 'Compression');
  private readonly note = h('span', { class: 'dim', role: 'status' });
  private readonly file = this.select('File with texture profiles', () => this.pickFile());
  private readonly profile = this.select('Texture profile', () => this.pickProfile());
  private readonly os = this.select('Platform', () => this.pickPlatform());
  private readonly format = this.select('Format. A build has all of them, and the game takes the first that the device supports', () => void this.run());
  private readonly compare = h('button', { title: 'Show the texture before the compression', 'aria-pressed': 'false', onclick: () => this.original(this.compare.getAttribute('aria-pressed') !== 'true') }, 'Original');
  private readonly again = h('button', { class: 'primary', hidden: true, onclick: () => void this.run() }, 'Compress Again');
  readonly bar = h('div', { class: 'packed-bar compression', role: 'group', 'aria-label': 'Compression', hidden: true }, this.file, this.profile, this.os, this.format, this.compare, this.again, this.note);
  private files: TextureProfiles[] = [];
  private urls?: string[];
  private on = false;
  private ticket = 0;
  private working = false;
  private wanted = false;

  constructor(private root: HTMLElement, private source: Source) {}

  private select(label: string, onchange: () => void) {
    return h('select', { 'aria-label': label, title: label, onchange });
  }
  private fill(select: HTMLSelectElement, options: [value: string, text: string][], value?: string) {
    const old = select.value;
    select.replaceChildren(...options.map(([value, text]) => h('option', { value }, text)));
    select.value = value ?? (options.some(o => o[0] === old) ? old : (options[0]?.[0] ?? ''));
    // A choice of one is none.
    select.hidden = options.length < 2;
  }

  show(on: boolean) {
    if (this.on === on) return;
    this.on = on;
    this.button.setAttribute('aria-pressed', String(on));
    this.bar.hidden = !on;
    this.drop();
    if (on) void this.start();
  }
  private async start() {
    const ticket = this.ticket;
    this.say('Reading the texture profiles…');
    try {
      const files = await this.source.profiles();
      if (ticket !== this.ticket) return;
      this.files = files;
    } catch (e) {
      if (ticket === this.ticket) this.say((e as Error).message);
      return;
    }
    this.fill(this.file, this.files.map((f, i) => [f.file, `${f.file}${i ? '' : ' (project)'}`]));
    this.pickFile();
  }
  private get current() {
    const file = this.files.find(f => f.file === this.file.value);
    return { file, profile: file?.profiles.find(p => p.name === this.profile.value) };
  }
  private pickFile() {
    const { file } = this.current;
    this.fill(this.profile, (file?.profiles ?? []).map(p => [p.name, p.name === file!.match ? `${p.name} (this atlas)` : p.name]), file?.match);
    this.profile.hidden = !file?.profiles.length;
    this.pickProfile();
  }
  private pickProfile() {
    const all = [...new Set(this.current.profile?.formats.map(f => f.os) ?? [])];
    const own = all.filter(o => o !== 'GENERIC');
    this.fill(this.os, [...own, ...(all.length > own.length ? ['GENERIC'] : [])].map(o => [o, OS[o] ?? o]));
    this.pickPlatform();
  }
  private pickPlatform() {
    const { profile } = this.current;
    this.fill(this.format, (profile ? formatsFor(profile, this.os.value) : []).map(f => [`${f.platform},${f.format}`, f.label]));
    void this.run();
  }

  /** Back to the pages themselves. What is still being worked on comes too late. */
  private drop() {
    this.ticket++;
    this.again.hidden = true;
    this.compare.hidden = true;
    this.original(false);
    this.root.removeAttribute('aria-busy');
    if (!this.urls) return;
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = undefined;
    this.source.show(undefined);
  }
  private original(on: boolean) {
    this.compare.setAttribute('aria-pressed', String(on));
    if (this.urls) this.source.show(on ? undefined : this.urls);
  }
  private say(text: string) {
    this.note.textContent = text;
  }
  /** The atlas changes: compressing it after every step would be too much. */
  outdated() {
    if (!this.on) return;
    const had = this.urls || this.working;
    this.drop();
    if (!had) return;
    this.again.hidden = false;
    this.say('The atlas has changed');
  }
  /** The pages are there. */
  packed() {
    if (this.on && this.wanted) void this.run();
  }

  private async run() {
    this.drop();
    const { file, profile } = this.current;
    if (!file || !profile || !this.format.value) return this.say(file?.problem ?? (profile ? 'This profile has no formats' : 'This file has no profiles'));
    // Fast clicks through the profiles only count for the last one.
    if (this.working || !this.source.pages()) {
      this.wanted = true;
      return this.say('Compressing…');
    }
    this.wanted = false;
    this.working = true;
    const ticket = this.ticket;
    const [platform, format] = this.format.value.split(',').map(Number);
    const { label } = profile.formats.find(f => f.platform === platform && f.format === format)!;
    this.say(`Compressing as ${label}…`);
    this.root.setAttribute('aria-busy', 'true');
    try {
      const pages = await this.source.compress({ file: file.file, profile: profile.name, platform, format });
      if (ticket === this.ticket) this.draw(pages, label);
    } catch (e) {
      if (ticket === this.ticket) this.say(`Cannot be shown. ${(e as Error).message}`);
    }
    if (ticket === this.ticket) this.root.removeAttribute('aria-busy');
    this.working = false;
    if (this.on && this.wanted) void this.run();
  }
  private draw(pages: CompressedPage[], label: string) {
    this.urls = pages.map(p => URL.createObjectURL(new Blob([p.png as BlobPart], { type: 'image/png' })));
    this.source.show(this.urls);
    this.compare.hidden = false;
    const was = this.source.pages()?.pages ?? [];
    const before = was.reduce((n, p) => n + p.w * p.h * 4, 0);
    const size = pages.reduce((n, p) => n + p.size, 0);
    const other = pages.find((p, i) => was[i] && (p.w !== was[i].w || p.h !== was[i].h));
    this.say(`${label} · ${megabytes(size)}${before ? `, ${size < before / 100 ? 'under 1%' : percent(size / before)} of uncompressed` : ''}${other ? ` · resized to ${other.w} × ${other.h}` : ''}`);
  }
}
