import type { PackedAtlas, PackedImage } from '../core/packed';
import { h } from './dom';

const SVG = 'http://www.w3.org/2000/svg';
const percent = (n: number) => `${Math.round(n * 100)}%`;

interface Callbacks {
  pack(): Promise<PackedAtlas>;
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

  constructor(private cb: Callbacks) {
    const by = (f: number) => () => this.setZoom(this.zoom * f);
    this.el.append(
      h('div', { class: 'packed-bar' }, h('button', { title: 'Show whole pages', onclick: () => this.fit() }, 'Fit'), h('button', { title: 'Smaller (Cmd or Ctrl + wheel)', 'aria-label': 'Smaller', onclick: by(1 / 1.5) }, '−'),
        h('button', { title: 'Larger (Cmd or Ctrl + wheel)', 'aria-label': 'Larger', onclick: by(1.5) }, '+'), h('button', { title: 'One pixel of the texture is one pixel here', onclick: () => this.setZoom(1 / devicePixelRatio) }, '1:1'), this.note),
      this.problem, this.scroller);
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
      this.clear();
    }
  }
  /** The atlas or its images changed. */
  refresh(delay = 400) {
    if (!this.shown) return;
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
      return h('div', { class: 'page', 'data-page': n },
        h('div', { class: 'dim' }, `${data.pages.length > 1 ? `Page ${n + 1} · ` : ''}${p.w} × ${p.h} · ${percent(p.used)} used`),
        h('div', { class: 'page-image' }, h('img', { src: url, alt: `Page ${n + 1} of the packed texture`, draggable: false }), svg));
    });
    // Without compression every pixel takes four bytes.
    const size = data.pages.reduce((n, p) => n + p.w * p.h * 4, 0) / 2 ** 20;
    this.note.textContent = `${data.pages.length === 1 ? 'One page' : `${data.pages.length} pages`}, ${size < 10 ? size.toFixed(1) : Math.round(size)} MB uncompressed`;
    this.scroller.replaceChildren(...pages);
    if (this.zoom) this.setZoom(this.zoom);
    else this.fit();
    this.scroller.scrollTo(scrollLeft, scrollTop);
    this.select(this.selected, false);
    this.cb.packed(data);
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
