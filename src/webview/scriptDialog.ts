// Draws a dialog of an editor script and tells what happens in it.
import type { DialogEvent } from '../core/protocol';

declare function acquireVsCodeApi(): { postMessage(m: DialogEvent | { ready: true } | { image: string }): void };

type Part = {
  kind: string; text?: string; title?: string; tooltip?: string; issue?: { severity: string; message: string }; color?: string; style?: string; word_wrap?: boolean; enabled?: boolean; icon?: string;
  alignment?: string; text_alignment?: string; grow?: boolean; row_span?: number; column_span?: number; padding?: string | number; spacing?: string | number; orientation?: string;
  width?: number; height?: number; image?: string; default?: boolean; cancel?: boolean; indeterminate?: boolean; value?: string | number | boolean; options?: string[]; selected?: number; other?: string;
  press?: string; change?: string; children?: Part[]; rows?: (Part | false)[][]; constraints?: { columns: boolean[] }; header?: Part; content?: Part; buttons?: Part[];
};

const vscode = acquireVsCodeApi();
const SIZE: Record<string, number> = { none: 0, small: 4, medium: 8, large: 16 };
const px = (v: string | number | undefined, fallback: number) => `${typeof v === 'number' ? v : SIZE[v ?? ''] ?? fallback}px`;
const ICON: Record<string, string> = { 'open-resource': '↗', plus: '+', minus: '−', clear: '×' };
/** The open tab of each list of tabs, by its place. */
const openTabs = new Map<string, number>();
const images = new Map<string, string | null>();
let shown: Part | undefined;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | undefined)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter(c => c !== undefined));
  return e;
}

function draw(p: Part, place: string): HTMLElement {
  const kids = () => (p.children ?? []).map((c, i) => draw(c, `${place}/${i}`));
  const off = p.enabled === false;
  const change = (value: string | number | boolean | null) => p.change && vscode.postMessage({ handler: p.change, value });
  let e: HTMLElement;
  switch (p.kind) {
    case 'vertical':
    case 'horizontal':
      e = el('div', { className: p.kind }, ...kids());
      Object.assign(e.style, { gap: px(p.spacing, SIZE.medium), padding: px(p.padding, 0) });
      break;
    case 'grid': {
      const columns = Math.max(p.constraints?.columns.length ?? 0, ...(p.rows ?? []).map(r => r.length));
      e = el('div', { className: 'grid' });
      Object.assign(e.style, { gap: px(p.spacing, SIZE.medium), padding: px(p.padding, 0), gridTemplateColumns: Array.from({ length: columns }, (_, i) => (p.constraints?.columns[i] ? 'minmax(0, 1fr)' : 'auto')).join(' ') });
      p.rows?.forEach((row, r) => row.forEach((c, i) => {
        if (!c) return;
        const cell = draw(c, `${place}/${r}.${i}`);
        Object.assign(cell.style, { gridRow: `${r + 1} / span ${c.row_span ?? 1}`, gridColumn: `${i + 1} / span ${c.column_span ?? 1}` });
        e.append(cell);
      }));
      break;
    }
    case 'scroll':
      e = el('div', { className: 'scroll' }, ...kids());
      break;
    case 'tabs': {
      const tabs = p.children ?? [];
      const open = Math.min(openTabs.get(place) ?? 0, Math.max(0, tabs.length - 1));
      const bar = el('div', { className: 'tabbar' }, ...tabs.map((t, i) => el('button', { textContent: t.text ?? '', className: i === open ? 'on' : '', disabled: t.enabled === false, onclick: () => (openTabs.set(place, i), render()) })));
      e = el('div', {}, bar, ...(tabs[open]?.children ?? []).map((c, i) => draw(c, `${place}/${open}/${i}`)));
      break;
    }
    case 'label':
    case 'paragraph':
    case 'heading': {
      const level = /^h[1-6]$/.exec(p.style ?? '')?.[0] ?? { dialog: 'h2', form: 'h4' }[p.style ?? ''] ?? 'h3';
      e = document.createElement(p.kind === 'heading' ? level : p.kind === 'paragraph' ? 'p' : 'span');
      e.textContent = p.text ?? '';
      e.className = `${p.kind === 'label' ? 'label nowrap' : p.word_wrap === false ? 'nowrap' : ''} ${p.color ?? ''}`;
      break;
    }
    case 'button':
    case 'dialog_button':
      e = el('button', { textContent: [ICON[p.icon ?? ''], p.text].filter(Boolean).join(' '), disabled: off, className: p.default ? 'default' : '', onclick: () => p.press && vscode.postMessage({ handler: p.press }) });
      break;
    case 'check_box': {
      const box = el('input', { type: 'checkbox', checked: !!p.value, indeterminate: !!p.indeterminate, disabled: off, onchange: () => change(box.checked) });
      e = el('label', { className: 'check' }, box, el('span', { textContent: p.text ?? '' }));
      break;
    }
    case 'select_box': {
      const options = (p.options ?? []).map((o, i) => el('option', { textContent: o, value: String(i + 1), selected: i + 1 === p.selected }));
      if (!p.selected) options.unshift(el('option', { textContent: p.other ?? '', value: '0', selected: true, hidden: true }));
      const select = el('select', { disabled: off, onchange: () => change(Number(select.value)) }, ...options);
      e = select;
      break;
    }
    case 'string_field':
    case 'integer_field':
    case 'number_field': {
      const before = p.value === undefined ? '' : String(p.value);
      const input = el('input', {
        value: before, disabled: off,
        onchange: () => {
          if (p.kind === 'string_field') return change(input.value);
          const n = Number(input.value.replace(',', '.'));
          if (!input.value.trim() || !Number.isFinite(n) || (p.kind === 'integer_field' && !Number.isInteger(n))) input.value = before;
          else change(n);
        },
      });
      e = input;
      break;
    }
    case 'image': {
      const path = p.image ?? '';
      const image = el('img', { src: /^(https:|data:)/.test(path) ? path : images.get(path) ?? '' });
      if (path.startsWith('/') && !images.has(path)) {
        images.set(path, null);
        vscode.postMessage({ image: path });
      }
      Object.assign(image.style, { width: p.width ? `${p.width}px` : '', height: p.height ? `${p.height}px` : '' });
      e = image;
      break;
    }
    case 'separator':
      e = el('hr', { className: p.orientation ?? 'horizontal' });
      break;
    case 'icon':
      e = el('span', { textContent: ICON[p.icon ?? ''] ?? '' });
      break;
    default:
      e = el('div');
  }
  if (p.grow) e.classList.add('grow');
  if (p.issue) e.classList.add(`has-${p.issue.severity}`);
  const hint = p.issue?.message ?? p.tooltip;
  if (hint) e.title = hint;
  if (p.text_alignment) e.style.textAlign = p.text_alignment;
  const [, end] = /(right|center)$/.exec(p.alignment ?? '') ?? [];
  if (end) e.style.justifySelf = e.style.alignSelf = end === 'right' ? 'end' : 'center';
  e.dataset.place = place;
  return e;
}

function render() {
  if (!shown) return;
  // Typing goes on in the same field after the dialog was drawn again.
  const active = document.activeElement as HTMLElement | null;
  const focus = (active?.dataset.place !== undefined ? active : active?.closest<HTMLElement>('[data-place]'))?.dataset.place;
  const scrolls = [...document.querySelectorAll<HTMLElement>('.scroll')].map(s => [s.dataset.place, s.scrollTop] as const);
  const top = document.documentElement.scrollTop;
  const root = el('div', { className: 'dialog' }, shown.header && draw(shown.header, 'h'), el('div', { className: 'content' }, shown.content && draw(shown.content, 'c')), el('div', { className: 'buttons' }, ...(shown.buttons ?? []).map((b, i) => draw(b, `b/${i}`))));
  document.body.replaceChildren(root);
  document.documentElement.scrollTop = top;
  for (const [place, y] of scrolls) document.querySelector(`.scroll[data-place="${place}"]`)?.scrollTo(0, y);
  if (focus) {
    const again = document.querySelector<HTMLElement>(`[data-place="${focus}"]`);
    const field = again?.querySelector<HTMLElement>('input') ?? again;
    field?.focus();
    if (field instanceof HTMLInputElement && field.type !== 'checkbox') field.select();
  }
}

// A field tells its value when a button is pressed down. Drawn again right then, the button would never get its click.
let down = false;
let late = false;
window.addEventListener('pointerdown', () => (down = true), true);
window.addEventListener('pointerup', () => setTimeout(() => {
  down = false;
  if (late) render();
  late = false;
}), true);
window.addEventListener('message', (e: MessageEvent<{ tree?: Part; image?: string; data?: string }>) => {
  if (e.data.tree) shown = e.data.tree;
  if (e.data.image) images.set(e.data.image, e.data.data ?? null);
  if (down) late = true;
  else render();
});
window.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== 'Escape') return;
  const at = document.activeElement;
  if (e.key === 'Enter' && (at instanceof HTMLButtonElement || at instanceof HTMLSelectElement)) return;
  e.preventDefault();
  // A field tells its new value first.
  if (at instanceof HTMLInputElement) at.blur();
  const wanted = shown?.buttons?.findIndex(b => (e.key === 'Enter' ? b.default : b.cancel) && b.enabled !== false) ?? -1;
  setTimeout(() => {
    if (wanted >= 0) document.querySelector<HTMLButtonElement>(`[data-place="b/${wanted}"]`)?.click();
    else if (e.key === 'Escape') vscode.postMessage({ closed: true });
  }, 60);
});
vscode.postMessage({ ready: true });
