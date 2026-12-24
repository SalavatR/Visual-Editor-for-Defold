import type { Change } from '../core/compare';
import type { ToHost } from '../core/protocol';
import type { Setting, SettingsForm } from '../core/settings';
import { h } from './dom';

export interface SettingsState {
  category?: string;
  scroll?: number;
}
interface Host {
  post(m: ToHost): void;
  pick(exts: string[]): Promise<string | null>;
  remember(s: SettingsState): void;
}

/** The form for game.project. */
export class SettingsView {
  readonly el: HTMLElement;
  private form?: SettingsForm;
  private changes: Record<string, Change> | null = null;
  private category: string;
  private nav = h('nav', { class: 'settings-nav', 'aria-label': 'Categories' });
  private wanted?: string;
  private page = h('div', { class: 'settings-page' });
  private search = h('input', { type: 'search', placeholder: 'Search settings', 'aria-label': 'Search settings', oninput: () => this.render() });
  private only = h('input', { type: 'checkbox', onchange: () => this.render() });

  constructor(private host: Host, private readonly: boolean, private state: SettingsState) {
    this.category = state.category ?? 'project';
    this.el = h('div', { class: 'settings' }, h('div', { class: 'settings-side' }, this.search, h('label', { class: 'settings-only' }, this.only, 'Only what this file sets'), this.nav), this.page);
    this.page.addEventListener('scroll', () => host.remember({ scroll: this.page.scrollTop }));
  }

  update(form: SettingsForm) {
    const first = !this.form;
    this.form = form;
    this.render();
    if (first && this.state.scroll) this.page.scrollTop = this.state.scroll;
  }
  setChanges(changes: Record<string, Change> | null) {
    const first = changes && !this.changes && Object.keys(changes)[0];
    this.changes = changes;
    // Start where there is something to see.
    if (first) this.category = first.slice(0, first.indexOf('.'));
    this.render();
  }
  follow(category: string) {
    this.category = category;
    this.render();
  }

  /** Shows one setting, by `category.key`. */
  reveal(setting: string) {
    this.search.value = '';
    this.wanted = setting;
    this.follow(setting.slice(0, setting.indexOf('.')));
  }

  private render() {
    const { form } = this;
    if (!form) return;
    const query = this.search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (s: Setting) => {
      if (this.only.checked && s.value === undefined && !this.changes?.[id(s)]) return false;
      const text = `${s.category} ${s.key} ${s.label} ${s.help} ${[s.value ?? ''].flat().join(' ')}`.toLowerCase();
      return query.every(q => text.includes(q));
    };
    const all = form.groups.flatMap(g => g.categories);
    if (!all.some(c => c.name === this.category)) this.category = all[0]?.name ?? '';
    this.nav.replaceChildren(...form.groups.flatMap(g => {
      const list = g.categories.map(c => ({ c, found: c.settings.filter(matches) })).filter(x => x.found.length);
      return list.length ? [h('h3', {}, g.title), ...list.map(({ c, found }) => {
        const marks = this.changes ? c.settings.filter(s => this.changes![id(s)]).length : 0;
        const bad = c.settings.filter(s => s.problem).length;
        return h('button', { class: marks ? 'changed' : '', 'aria-current': c.name === this.category && !query.length ? 'true' : undefined, onclick: () => this.choose(c.name) },
          h('span', { class: 'name' }, c.title), bad ? h('span', { class: 'bad', title: `${bad} ${bad === 1 ? 'problem' : 'problems'}` }, '!') : null, query.length ? h('span', { class: 'kind' }, String(found.length)) : null);
      })] : [];
    }));

    const active = document.activeElement as HTMLInputElement | null;
    const focus = active && this.page.contains(active) ? { k: active.dataset.k, value: active.value, dirty: active.value !== active.dataset.v } : undefined;
    const scroll = this.page.scrollTop;
    // A search looks everywhere.
    const pages = (query.length ? all : all.filter(c => c.name === this.category)).map(c => ({ c, found: c.settings.filter(matches) })).filter(x => x.found.length);
    this.page.replaceChildren(
      ...form.problems.map(p => h('p', { class: 'problem' }, p)),
      ...pages.map(({ c, found }) => h('section', {}, h('h2', {}, c.title), c.help ? h('p', { class: 'help' }, sentence(c.help)) : null, ...found.map(s => this.field(s)))),
      ...(pages.length ? [] : [h('p', { class: 'hint' }, 'No settings found.')]));
    if (this.readonly) for (const i of this.page.querySelectorAll<HTMLInputElement>('input, select, button:not([data-open])')) i.disabled = true;
    this.page.scrollTop = scroll;
    // The settings may come after the wish to see one.
    const wanted = this.wanted && [...this.page.querySelectorAll<HTMLElement>('[data-setting]')].find(e => e.dataset.setting === this.wanted);
    if (wanted) {
      this.wanted = undefined;
      wanted.scrollIntoView({ block: 'center' });
    }
    if (!focus?.k) return;
    const again = [...this.page.querySelectorAll<HTMLInputElement>('[data-k]')].find(i => i.dataset.k === focus.k);
    if (focus.dirty && again && again.type !== 'checkbox') again.value = focus.value;
    if (document.hasFocus()) again?.focus({ preventScroll: true });
  }
  private choose(name: string) {
    this.search.value = '';
    this.category = name;
    this.host.remember({ category: name });
    this.render();
    this.page.scrollTop = 0;
    if (this.changes) this.host.post({ type: 'peer', selection: [name] });
  }

  private field(s: Setting): HTMLElement {
    const set = (value: string | string[] | null) => this.host.post({ type: 'setting', category: s.category, key: s.key, value });
    const isSet = s.value !== undefined;
    const change = this.changes?.[id(s)];
    return h('div', { class: ['setting', isSet ? 'set' : '', change ?? ''].join(' ').trim(), 'data-setting': id(s) },
      h('div', { class: 'setting-head' }, h('span', { class: 'label', title: id(s) }, s.label), h('code', {}, id(s)), s.deprecated ? h('span', { class: 'bad' }, 'Deprecated') : null,
        isSet ? h('button', { class: 'back', title: 'Remove from the file, so that the default applies', 'aria-label': `Reset ${s.label}`, onclick: () => set(null) }, '↺') : null),
      s.type === 'list' ? this.list(s, set) : this.control(s, set),
      s.problem ? h('p', { class: 'problem' }, s.problem) : null,
      s.help ? h('p', { class: 'help' }, sentence(s.help)) : s.unknown ? h('p', { class: 'help' }, 'Read by scripts or an extension that does not describe it.') : null);
  }
  private input(s: Setting, k: string, value: string, commit: (v: string) => void, more: Record<string, unknown> = {}) {
    const i = h('input', { type: 'text', spellcheck: false, value, 'data-k': k, 'data-v': value, 'aria-label': s.label, placeholder: s.def, ...more });
    i.addEventListener('change', () => i.value !== value && commit(i.value));
    i.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      i.value = value;
      i.blur();
    });
    return i;
  }
  private control(s: Setting, set: (v: string | null) => void): HTMLElement {
    const value = (s.value as string | undefined) ?? '';
    const k = id(s);
    if (s.type === 'bool') return h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-k': k, checked: (s.value ?? s.def) === '1', onchange: (e: Event) => set((e.target as HTMLInputElement).checked ? '1' : '0') }), s.value === undefined ? 'Default' : '');
    if (s.options) {
      const now = s.value === undefined ? s.def : value;
      const options = s.options.some(o => o[0] === now) ? s.options : [[now, now || 'None'] as [string, string], ...s.options];
      return h('select', { 'data-k': k, 'aria-label': s.label, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) }, ...options.map(([v, t]) => h('option', { value: v, selected: v === now }, v === s.def ? `${t} (default)` : t)));
    }
    if (s.type === 'integer' || s.type === 'number') return this.input(s, k, value, v => set(v.trim() ? v.trim().replace(',', '.') : null), { class: 'number', inputMode: 'decimal' });
    // An empty text is a value of its own only where the default is not empty.
    const text = this.input(s, k, value, v => set(v || s.def ? v : null), { title: value });
    if (s.type !== 'resource') return text;
    const file = value || s.def;
    return h('div', { class: 'resource' }, text,
      h('button', { title: 'Choose a file', 'aria-label': `Choose ${s.label}`, onclick: async () => { const v = await this.host.pick(s.exts); if (v) set(v); } }, '…'),
      file ? h('button', { title: 'Open', 'aria-label': `Open ${s.label}`, 'data-open': '1', onclick: () => this.host.post({ type: 'open', resource: file }) }, '↗') : null);
  }
  private list(s: Setting, set: (v: string[]) => void): HTMLElement {
    const items = (s.value as string[] | undefined) ?? [];
    const libraries = id(s) === 'project.dependencies';
    const fetched = this.form!.fetched;
    const { versions = {}, checking } = this.form!;
    const checked = libraries ? items.filter(i => versions[i]) : [];
    const newer = checked.filter(i => versions[i].next || versions[i].newer).length;
    const safe = checked.filter(i => versions[i].next && !versions[i].major);
    const missing = libraries && items.some(i => fetched[i] === false);
    const rows = items.map((v, i) => h('div', { class: 'item' },
      this.input(s, `${id(s)}#${i}`, v, n => set(n.trim() ? items.map((o, at) => (at === i ? n : o)) : items.filter((_, at) => at !== i)), { title: v, 'aria-label': `${s.label} ${i + 1}` }),
      libraries && fetched[v] === false ? h('span', { class: 'bad' }, 'Not fetched') : null,
      ...(libraries ? this.version(v, next => set(items.map((o, at) => (at === i ? next : o)))) : []),
      h('button', { title: 'Remove', 'aria-label': `Remove ${s.label} ${i + 1}`, onclick: () => set(items.filter((_, at) => at !== i)) }, '×')));
    const add = this.input(s, `${id(s)}#new`, '', n => n.trim() && set([...items, n]), { placeholder: libraries ? 'Add a library: https://…/archive/refs/tags/1.0.zip' : 'Add', 'aria-label': `Add to ${s.label}` });
    return h('div', { class: 'list-setting' }, ...rows, h('div', { class: 'item' }, add),
      libraries && items.length ? h('div', { class: 'libraries' }, h('button', { class: missing ? 'primary' : '', onclick: () => this.host.post({ type: 'fetchLibraries' }) }, missing ? 'Fetch Libraries' : 'Fetch Libraries Again'),
        this.readonly ? null : h('button', { disabled: !!checking, title: 'Asks the servers of these libraries which versions they have', onclick: () => this.host.post({ type: 'checkLibraries' }) }, checking ? 'Checking…' : 'Check for Updates'),
        safe.length > 1 ? h('button', { title: 'New major versions are left out: they may need changes in your project', onclick: () => set(items.map(i => (safe.includes(i) ? versions[i].next! : i))) }, `Update ${safe.length} Libraries`) : null,
        checked.length && !checking ? h('span', { role: 'status', class: 'kind' }, newer ? `${newer} newer ${newer === 1 ? 'version' : 'versions'}` : checked.some(i => versions[i].error) ? 'Nothing newer found' : 'Everything is up to date') : null) : null);
  }
  /** What is known about newer versions of a library. */
  private version(address: string, update: (next: string) => void): (Node | null)[] {
    const v = this.form!.versions?.[address];
    if (!v) return [];
    const page = v.page ? h('button', { title: `Open ${v.page}`, 'aria-label': 'What is new', 'data-open': '1', onclick: () => this.host.post({ type: 'libraryPage', url: address }) }, '↗') : null;
    if (v.error) return [h('span', { class: 'kind', title: v.error }, v.error), page];
    if (v.fixed) return [h('span', { class: 'kind' }, `Fixed to a ${v.fixed}${v.latest ? `, latest version is ${v.latest}` : ''}`), page];
    if (v.next) return [v.major ? h('span', { class: 'bad', title: 'The first number went up: your project may need changes' }, 'Major') : null, h('button', { title: `${v.current} → ${v.latest}`, onclick: () => update(v.next!) }, `Update to ${v.latest}`), page];
    return v.newer ? [h('span', { class: 'bad' }, `${v.latest} is out`), page] : [h('span', { class: 'kind' }, '✓ Latest')];
  }
}
const id = (s: Setting) => `${s.category}.${s.key}`;
const sentence = (text: string) => text[0].toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.');
