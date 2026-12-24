import { Euler, MathUtils, Quaternion } from 'three';
import type { Op, Value } from '../core/edit';
import type { FieldView, Section } from '../core/properties';
import { curveAt, CurvePoint } from '../core/particles';
import type { Change } from '../core/compare';
import { changesUnder } from '../core/forms';
import { curveEditor, CurveState } from './curve';
import { h } from './dom';

interface Callbacks {
  edit(ops: Op[]): void;
  rename(path: Op['path'], id: string): void;
  curve(path: Op['path'], list: string, key: string, points: CurvePoint[], spread?: number): void;
  script(section: Section, prop: { id: string; type: string }, value: string | null): void;
  pick(exts: string[]): Promise<string | null>;
  open(resource: string): void;
}
const show = (n: number) => String(Number(n.toFixed(4)));

export class Inspector {
  readonly el = h('div', { class: 'inspector' });
  private open = new Map<string, boolean>();
  private lists = 0;
  /** Curves that are unfolded, by name: they stay so when another emitter is selected. */
  private curves = new Map<string, CurveState>();

  private changes: Record<string, Change> | null = null;
  private last?: [Section[], Node?];

  constructor(private cb: Callbacks, private isScene: boolean, private readonly = false) {}

  /** Marks what differs from the other version of the file. */
  setChanges(changes: Record<string, Change> | null) {
    if (JSON.stringify(changes) === JSON.stringify(this.changes)) return;
    this.changes = changes;
    if (this.last) this.render(...this.last);
  }
  /** Brings a field into view, and the lists around it. */
  reveal(mark: string) {
    for (const d of this.el.querySelectorAll<HTMLElement>('.section')) if (mark.startsWith(d.dataset.mark + '/') || mark === d.dataset.mark) (d as HTMLDetailsElement).open = true;
    // Sections fill in when they have opened.
    setTimeout(() => {
      const found = [...this.el.querySelectorAll<HTMLElement>('[data-mark]')].filter(e => mark === e.dataset.mark || mark.startsWith(e.dataset.mark + '/')).pop();
      found?.scrollIntoView({ block: 'nearest' });
      found?.animate([{ backgroundColor: '#ffb30055' }, { backgroundColor: 'transparent' }], 900);
    }, 30);
  }
  private marked(el: HTMLElement, mark: string | undefined): HTMLElement {
    if (mark === undefined) return el;
    el.dataset.mark = mark;
    const change = this.changes?.[mark] ?? (mark && changesUnder(this.changes, mark) ? 'changed' : undefined);
    if (change) el.classList.add(change);
    return el;
  }

  render(sections: Section[], note?: Node) {
    this.last = [sections, note];
    this.el.classList.toggle('locked', this.readonly);
    // Editing one field re-renders the panel while the user is already typing in the next one.
    const active = document.activeElement as HTMLInputElement | null;
    const focus = active && this.el.contains(active) ? { k: active.dataset.k, value: active.value, dirty: active.value !== active.dataset.v } : undefined;
    const scroll = this.el.scrollTop;
    this.el.replaceChildren(...(note ? [note] : []), ...sections.map(s => this.section(s, true)));
    this.el.scrollTop = scroll;
    if (!focus?.k) return;
    const again = [...this.el.querySelectorAll<HTMLInputElement>('[data-k]')].find(i => i.dataset.k === focus.k);
    if (focus.dirty && again && again.type !== 'checkbox') again.value = focus.value;
    // The field stays the active one of this page when another editor has the focus, which must not be taken away.
    if (!document.hasFocus()) return;
    again?.focus({ preventScroll: true });
    if (again?.type === 'text' && !focus.dirty) again.select();
  }

  private section(s: Section, top: boolean): HTMLElement {
    const key = JSON.stringify(s.path) + s.title;
    const body = h('div', { class: 'fields' });
    const fill = () => body.replaceChildren(...(s.script ? s.script.props.map(p => this.scriptField(s, p)) : s.fields.map(f => (f.kind === 'messages' ? this.field(s, f) : this.marked(this.field(s, f), f.mark)))));
    const d = h('details', { class: top ? 'section' : 'section nested', open: this.open.get(key) ?? (top || changesUnder(this.changes, s.mark)) }, h('summary', {}, s.title), body);
    // Long lists would be slow to build up front, so closed sections stay empty.
    const lock = () => {
      if (this.readonly) for (const i of body.querySelectorAll<HTMLInputElement>('input, select, textarea, .reset button, .add, .item > button, .curve-row .to-curve, .resource button:not([title="Open"])')) i.disabled = true;
    };
    if (!top) this.marked(d, s.mark);
    if (d.open) fill();
    lock();
    d.addEventListener('toggle', () => {
      this.open.set(key, d.open);
      if (d.open && !body.childElementCount) {
        fill();
        lock();
      }
    });
    return d;
  }

  private row(f: { label: string; title?: string; help?: string; overridden?: boolean }, control: Node, reset?: () => void) {
    return h('div', { class: f.overridden ? 'field overridden' : 'field' }, h('span', { class: 'label', title: (f.help ?? f.title ?? f.label) + (f.overridden ? ' (changed here)' : '') }, f.label), h('div', { class: 'control' }, control),
      h('span', { class: 'reset' }, reset && h('button', { title: 'Reset to default', 'aria-label': `Reset ${f.label}`, onclick: reset }, '↺')));
  }
  private input(k: string, label: string, value: string, commit: (v: string) => void, props: Record<string, unknown> = {}) {
    const i = h('input', { type: 'text', value, 'data-k': k, 'data-v': value, 'aria-label': label, spellcheck: false, ...props });
    i.addEventListener('change', () => commit(i.value));
    i.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        i.value = value;
        i.blur();
      }
    });
    return i;
  }
  private number(k: string, label: string, value: number, commit: (v: number) => void) {
    const i = this.input(k, label, show(value), v => {
      const n = Number(v.replace(',', '.'));
      if (v.trim() && Number.isFinite(n)) commit(n);
      else i.value = show(value);
    }, { inputMode: 'decimal', class: 'number' });
    i.addEventListener('keydown', e => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const n = (Number(i.value) || 0) + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);
      commit(Number(n.toFixed(4)));
    });
    return i;
  }
  private select(k: string, label: string, value: string, options: [string, string][], commit: (v: string) => void) {
    const known = options.some(o => o[0] === value) ? options : [[value, value] as [string, string], ...options];
    return h('select', { 'data-k': k, 'aria-label': label, onchange: (e: Event) => commit((e.target as HTMLSelectElement).value) }, ...known.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
  }
  private resource(k: string, label: string, value: string, exts: string[], commit: (v: string) => void) {
    return h('div', { class: 'resource' }, this.input(k, label, value, commit, { placeholder: 'None', title: value }),
      h('button', { title: 'Choose a file', 'aria-label': `Choose ${label}`, onclick: async () => { const v = await this.cb.pick(exts); if (v) commit(v); } }, '…'),
      value ? h('button', { title: 'Open', 'aria-label': `Open ${label}`, onclick: () => this.cb.open(value) }, '↗') : null);
  }

  private field(s: Section, f: FieldView): HTMLElement {
    const { path } = s;
    const k = JSON.stringify([path, f.name]);
    const set = (value: Value, names = [f.name]) => this.cb.edit([{ op: 'set', path, names, value }]);
    const changed = f.overridden || 'def' in f && f.set && JSON.stringify(f.value) !== JSON.stringify(f.def);
    const reset = changed && !(f.name === 'id' && this.isScene) ? () => set(null) : undefined;
    switch (f.kind) {
      case 'number':
      case 'int':
        return this.row(f, this.number(k, f.label, f.value, set), reset);
      case 'bool':
        return this.row(f, h('input', { type: 'checkbox', checked: f.value, 'data-k': k, 'aria-label': f.label, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }), reset);
      case 'enum':
        return this.row(f, this.select(k, f.label, f.value, f.options, set), reset);
      case 'resource':
        return this.row(f, this.resource(k, f.label, f.value, f.exts, set), reset);
      case 'text':
        return this.row(f, h('textarea', { value: f.value, rows: Math.min(6, f.value.split('\n').length + 1), 'data-k': k, 'data-v': f.value, 'aria-label': f.label, onchange: (e: Event) => set((e.target as HTMLTextAreaElement).value) }), reset);
      case 'string': {
        if (f.name === 'id' && this.isScene && path.length) return this.row(f, this.input(k, f.label, f.value, v => this.cb.rename(path, v.trim())));
        if (!f.suggestions) return this.row(f, this.input(k, f.label, f.value, set), reset);
        const id = `list-${this.lists++}`;
        return this.row(f, h('div', {}, this.input(k, f.label, f.value, set, { list: id }), h('datalist', { id }, ...f.suggestions.map(v => h('option', { value: v })))), reset);
      }
      case 'vector': {
        const items: Node[] = f.components.map((c, i) => h('label', { class: 'axis axis-' + c }, h('span', {}, f.axes ? f.axes[i] : f.color ? 'rgba'[i].toUpperCase() : c.toUpperCase()), this.number(`${k}.${c}`, `${f.label} ${c}`, f.value[i], v => set(v, [f.name, c]))));
        if (f.color) {
          const hex = '#' + f.value.slice(0, 3).map(v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
          items.push(h('input', { type: 'color', value: hex, 'aria-label': `${f.label} color`, onchange: (e: Event) => {
            const v = (e.target as HTMLInputElement).value;
            this.cb.edit([1, 3, 5].map((at, i) => ({ op: 'set', path, names: [f.name, f.components[i]], value: Number((parseInt(v.slice(at, at + 2), 16) / 255).toFixed(4)) })));
          } }));
        }
        return this.row(f, h('div', { class: 'vector' }, ...items), reset);
      }
      case 'rotation': {
        const e = new Euler().setFromQuaternion(new Quaternion(...(f.value as [number, number, number, number])).normalize(), 'YZX');
        const deg = [e.x, e.y, e.z].map(v => Number(MathUtils.radToDeg(v).toFixed(3)) + 0);
        const commit = (i: number, v: number) => {
          const d = [...deg];
          d[i] = v;
          const q = new Quaternion().setFromEuler(new Euler(...(d.map(MathUtils.degToRad) as [number, number, number]), 'YZX'));
          this.cb.edit(q.toArray().map((value, n) => ({ op: 'set', path, names: [f.name, 'xyzw'[n]], value: Math.abs(value) < 1e-8 ? 0 : value })));
        };
        return this.row({ label: f.label, title: `${f.label}, degrees` }, h('div', { class: 'vector' }, ...deg.map((v, i) => h('label', { class: 'axis axis-' + 'xyz'[i] }, h('span', {}, 'XYZ'[i]), this.number(`${k}.${i}`, `${f.label} ${'xyz'[i]}`, v, n => commit(i, n))))));
      }
      case 'curve':
        return this.curve(s, f, k);
      case 'unknown':
        return this.row(f, h('span', { class: 'unknown', title: f.help }, f.value), () => this.cb.edit([{ op: 'set', path: s.path, names: [f.name], value: null }]));
      case 'message':
        return this.nested(s, f);
      case 'list': {
        const edit = (index: number, value: Value) => this.cb.edit([{ op: 'replace', path, name: f.name, index, value }]);
        const rows = f.items.map((v, i) => {
          const ik = `${k}[${i}]`;
          const label = `${f.label} ${i + 1}`;
          const c = f.item === 'resource' ? this.resource(ik, label, String(v), f.exts ?? [], n => edit(i, n))
            : f.item === 'enum' ? this.select(ik, label, String(v), f.options ?? [], n => edit(i, n))
            : f.item === 'string' ? this.input(ik, label, String(v), n => edit(i, n))
            : this.number(ik, label, Number(v), n => edit(i, n));
          return h('div', { class: 'item' }, c, h('button', { title: 'Remove', 'aria-label': `Remove ${label}`, onclick: () => this.cb.edit([{ op: 'remove', path: [...path, f.name, i] }]) }, '×'));
        });
        const first: Value = f.item === 'enum' ? f.options?.[0]?.[0] ?? '' : f.item === 'number' || f.item === 'int' ? 0 : '';
        const add = async () => {
          const value = f.item === 'resource' ? await this.cb.pick(f.exts ?? []) : first;
          if (value !== null) this.cb.edit([{ op: 'add', path, name: f.name, value }]);
        };
        return this.row(f, h('div', { class: 'list' }, ...rows, h('button', { class: 'add', onclick: add }, '+ Add')));
      }
      case 'messages':
        return h('div', { class: 'messages' },
          h('div', { class: 'messages-head' }, h('span', {}, `${f.label} (${f.items.length})`), h('button', { class: 'add', onclick: () => this.cb.edit([{ op: 'add', path, name: f.name, body: '' }]) }, '+ Add')),
          ...f.items.map(item => {
            const el = this.section(item, false);
            el.querySelector('summary')!.append(h('button', { title: 'Remove', 'aria-label': `Remove ${item.title}`, onclick: (e: Event) => (e.preventDefault(), this.cb.edit([{ op: 'remove', path: item.path }])) }, '×'));
            return el;
          }));
    }
  }

  /** A single number, or a curve that unfolds below the row. */
  private curve(s: Section, f: Extract<FieldView, { kind: 'curve' }>, k: string): HTMLElement {
    const points: CurvePoint[] = f.points.length ? f.points : [[0, 0, 1, 0]];
    const commit = (next: CurvePoint[], spread = f.spread) => this.cb.curve(s.path, f.list, f.key, next, spread);
    const curved = points.length > 1;
    const open = this.curves.get(f.key);
    let main: HTMLElement;
    if (curved) {
      const ys = Array.from({ length: 41 }, (_, i) => curveAt(points, i / 40));
      const [low, high] = [Math.min(...ys), Math.max(...ys)];
      const flat = high - low < 1e-9;
      main = h('button', { class: 'shape', title: open ? 'Close the curve' : 'Edit the curve', 'aria-expanded': String(!!open), 'aria-label': `${f.label} curve`, 'data-k': k, onclick: () => {
        if (open) this.curves.delete(f.key);
        else this.curves.set(f.key, { selected: 0 });
        box.replaceWith(this.curve(s, f, k));
      } });
      main.innerHTML = `<svg viewBox="0 0 100 22" preserveAspectRatio="none"><polyline points="${ys.map((y, i) => `${i * 2.5},${(flat ? 11 : 19 - ((y - low) / (high - low)) * 16).toFixed(1)}`).join(' ')}"/></svg>`;
    } else main = this.number(k, f.label, points[0][1], v => commit([[points[0][0], v, points[0][2], points[0][3]]]));
    const toggle = h('button', {
      class: 'to-curve', title: curved ? 'Use one value (the first point)' : 'Change over time', 'aria-label': `${f.label}: ${curved ? 'use one value' : 'change over time'}`,
      onclick: () => {
        if (curved) this.curves.delete(f.key);
        else this.curves.set(f.key, { selected: 1 });
        commit(curved ? [[0, points[0][1], 1, 0]] : [[0, points[0][1], 1, 0], [1, points[0][1], 1, 0]]);
      },
    }, curved ? '―' : '∿');
    const spread = f.spread === undefined ? null : h('label', { class: 'spread', title: 'Spread: random difference, up or down' }, '±', this.number(`${k}.spread`, `${f.label} spread`, f.spread, v => commit(f.points.length ? points : [[0, 0, 1, 0]], v)));
    const row = this.row(f, h('div', { class: 'curve-row' }, main, toggle, spread));
    const box = h('div', {}, row, curved && open && curveEditor(f.label, points, open, this.readonly, next => commit(next), (name, value, set) => h('label', {}, name, this.number(`${k}.${name}`, `${f.label} ${name.toLowerCase()}`, value, set))));
    return box;
  }

  private nested(owner: Section, f: Extract<FieldView, { kind: 'message' }>): HTMLElement {
    if (f.set) return this.section(f.section, false);
    return h('div', { class: 'messages-head' }, h('span', {}, f.label), h('button', { class: 'add', onclick: () => this.cb.edit([{ op: 'add', path: owner.path, name: f.name, body: '' }]) }, '+ Add'));
  }

  private scriptField(s: Section, p: NonNullable<Section['script']>['props'][number]): HTMLElement {
    const value = p.override ?? p.value;
    const k = JSON.stringify([s.path, s.script?.instance, s.title, p.id]);
    const commit = (v: string) => this.cb.script(s, p, v);
    const num = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));
    let control: Node;
    if (p.type === 'PROPERTY_TYPE_BOOLEAN') control = h('input', { type: 'checkbox', checked: value === 'true', 'data-k': k, 'aria-label': p.id, onchange: (e: Event) => commit(String((e.target as HTMLInputElement).checked)) });
    else if (p.type === 'PROPERTY_TYPE_NUMBER') control = this.number(k, p.id, parseFloat(value) || 0, n => commit(num(n)));
    else if (/VECTOR|QUAT/.test(p.type)) {
      const parts = value.split(',').map(v => parseFloat(v) || 0);
      control = h('div', { class: 'vector' }, ...parts.map((v, i) => h('label', { class: 'axis axis-' + 'xyzw'[i] }, h('span', {}, 'XYZW'[i]), this.number(`${k}.${i}`, `${p.id} ${'xyzw'[i]}`, v, n => commit(parts.map((o, at) => num(at === i ? n : o)).join(', '))))));
    } else if (p.exts) control = this.resource(k, p.id, value, p.exts, commit);
    else control = this.input(k, p.id, value, commit);
    return this.row({ label: p.id }, control, p.override !== undefined ? () => this.cb.script(s, p, null) : undefined);
  }
}
