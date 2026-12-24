import type { SceneNode } from '../core/scene';
import type { Change } from '../core/compare';
import { h } from './dom';

interface Callbacks {
  expanded(state: [string, boolean][]): void;
  select(key: string, additive: boolean): void;
  open(resource: string): void;
  menu(e: MouseEvent, node: SceneNode): void;
  rename(node: SceneNode, id: string): void;
  reparent(node: SceneNode, parent: SceneNode | null): void;
}
const isObject = (n: SceneNode) => n.kind !== 'component' && !n.inherited;
const isParent = (n: SceneNode) => !!n.path && (n.kind === 'go' || (n.kind === 'node' && !n.inherited && n.type !== 'template' && n.type !== 'modifier'));

export class Outline {
  private nodes: SceneNode[] = [];
  private selection = new Set<string>();
  private expanded = new Map<string, boolean>();
  private filter = '';
  private dragged?: SceneNode;
  private list = h('div', { class: 'tree', role: 'tree', tabIndex: 0 });
  readonly el: HTMLElement;

  constructor(private cb: Callbacks) {
    const search = h('input', { type: 'search', placeholder: 'Filter', 'aria-label': 'Filter outline', oninput: () => ((this.filter = search.value.toLowerCase()), this.render()) });
    this.el = h('div', { class: 'outline' }, search, this.list);
    this.list.addEventListener('dragover', e => this.dragged && e.preventDefault());
    this.list.addEventListener('drop', e => {
      if (e.target === this.list && this.dragged) this.cb.reparent(this.dragged, null);
    });
    this.list.addEventListener('keydown', e => this.key(e));
  }

  update(nodes: SceneNode[], selection: string[], reveal = false) {
    let same = nodes === this.nodes;
    const before = this.selection;
    this.nodes = nodes;
    this.selection = new Set(selection);
    if (reveal && selection.length) {
      const open = (list: SceneNode[]): boolean =>
        list.some(n => {
          const inside = open(n.children);
          if (inside) {
            same &&= this.isOpen(n);
            this.expanded.set(n.key, true);
          }
          return inside || this.selection.has(n.key);
        });
      open(nodes);
    }
    // A click in a list of thousands only touches the rows it is about.
    if (same) for (const key of new Set([...before, ...selection])) {
      const row = this.rows.get(key);
      row?.classList.toggle('selected', this.selection.has(key));
      row?.setAttribute('aria-selected', String(this.selection.has(key)));
    }
    else this.render();
    if (reveal) this.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  }

  restore(expanded: [string, boolean][]) {
    this.expanded = new Map(expanded);
  }
  private toggle(key: string, open: boolean) {
    this.expanded.set(key, open);
    this.cb.expanded([...this.expanded]);
    this.render();
  }
  private hidden = new Set<string>();
  setHidden(keys: Set<string>) {
    this.hidden = keys;
    this.render();
  }
  private changes: Record<string, Change> = {};
  setChanges(changes: Record<string, Change> | null) {
    this.changes = changes ?? {};
    this.render();
  }

  private isOpen(n: SceneNode) {
    // Contents of referenced files start folded: they are not editable here.
    return this.filter ? true : this.expanded.get(n.key) ?? (!!n.path && !n.resource);
  }
  private matches(n: SceneNode): boolean {
    return !this.filter || `${n.id} ${n.type} ${n.resource ?? ''}`.toLowerCase().includes(this.filter) || n.children.some(c => this.matches(c));
  }

  private rows = new Map<string, HTMLElement>();
  private render() {
    const rows: HTMLElement[] = [];
    this.rows.clear();
    const add = (n: SceneNode, depth: number) => {
      if (!this.matches(n)) return;
      const row = this.row(n, depth);
      rows.push(row);
      this.rows.set(n.key, row);
      if (n.children.length && this.isOpen(n)) for (const c of n.children) add(c, depth + 1);
    };
    for (const n of this.nodes) add(n, 0);
    this.list.replaceChildren(...rows);
    if (!rows.length) this.list.append(h('p', { class: 'hint' }, this.filter ? 'Nothing matches' : 'Empty. Use “Add” to create the first object.'));
  }

  private row(n: SceneNode, depth: number): HTMLElement {
    const open = this.isOpen(n);
    const twisty = h('span', { class: 'twisty' }, n.children.length ? (open ? '▾' : '▸') : '');
    twisty.addEventListener('click', e => {
      e.stopPropagation();
      this.toggle(n.key, !open);
    });
    const row = h(
      'div',
      {
        class: `row ${n.kind}${this.selection.has(n.key) ? ' selected' : ''}${n.path && !n.inherited ? '' : ' readonly'}${n.overridden ? ' overridden' : ''}${this.hidden.has(n.key) ? ' hidden' : ''}${this.changes[n.key] ? ' ' + this.changes[n.key] : ''}${n.error ? ' error' : ''}`,
        role: 'treeitem', 'aria-selected': String(this.selection.has(n.key)), 'aria-level': depth + 1,
        title: n.error ?? n.resource ?? n.type, draggable: !!n.path && isObject(n), 'data-key': n.key,
        onclick: (e: MouseEvent) => (this.list.focus({ preventScroll: true }), this.cb.select(n.key, e.metaKey || e.ctrlKey || e.shiftKey)),
        ondblclick: () => n.resource && this.cb.open(n.resource),
        oncontextmenu: (e: MouseEvent) => (e.preventDefault(), this.cb.menu(e, n)),
      },
      twisty,
      h('span', { class: `badge ${n.kind === 'component' || n.kind === 'node' ? 'type-' + n.type : n.kind}` }),
      h('span', { class: 'name' }, n.id || '(no id)'),
      h('span', { class: 'kind' }, n.resource && n.kind !== 'component' ? n.resource.replace(/^.*\//, '') : n.kind === 'component' || n.kind === 'node' ? n.type : ''),
    );
    row.style.paddingLeft = `${depth * 14 + 4}px`;
    row.addEventListener('dragstart', e => {
      this.dragged = n;
      e.dataTransfer!.effectAllowed = 'move';
      e.dataTransfer!.setData('text/plain', n.id);
    });
    row.addEventListener('dragend', () => (this.dragged = undefined));
    row.addEventListener('dragover', e => {
      if (!this.dragged || this.dragged === n || !isParent(n)) return;
      e.preventDefault();
      row.classList.add('drop');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drop'));
    row.addEventListener('drop', e => {
      e.stopPropagation();
      row.classList.remove('drop');
      if (this.dragged && this.dragged !== n && isParent(n)) this.cb.reparent(this.dragged, n);
    });
    return row;
  }

  startRename(n: SceneNode) {
    const row = [...this.list.querySelectorAll<HTMLElement>('.row')].find(r => r.dataset.key === n.key);
    const name = row?.querySelector('.name');
    if (!row || !name) return;
    row.draggable = false;
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const id = input.value.trim();
      this.render();
      this.list.focus();
      if (save && id !== n.id) this.cb.rename(n, id);
    };
    const input = h('input', {
      value: n.id, 'aria-label': 'Id', onblur: () => finish(true), onclick: (e: Event) => e.stopPropagation(), ondblclick: (e: Event) => e.stopPropagation(),
      onkeydown: (e: KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      },
    });
    name.replaceWith(input);
    input.select();
  }

  private key(e: KeyboardEvent) {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const rows = [...this.list.querySelectorAll<HTMLElement>('.row')];
    const at = rows.findIndex(r => r.classList.contains('selected'));
    const key = rows[at]?.dataset.key;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) {
        this.cb.select(next.dataset.key!, false);
        this.list.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
      }
    } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && key) {
      this.toggle(key, e.key === 'ArrowRight');
    } else return;
    e.preventDefault();
  }
}
