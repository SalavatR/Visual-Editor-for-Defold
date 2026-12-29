import type { Issue, Row } from '../core/translations';
import { CONFIG, markId } from '../core/translationConfig';
import type { FromTranslations, ToTranslations } from '../core/protocol';
import type { Place, Report } from '../host/translations';
import type { GuiFonts } from '../host/guiFonts';
import { h } from './dom';
import { drawSetup } from './translationSetup';

type Filter = 'all' | Issue | 'unknown' | 'guiFonts';
interface State {
  filter: Filter;
  language: string;
  group: string;
  search: string;
}
declare function acquireVsCodeApi(): { postMessage(m: FromTranslations): void; getState(): State | undefined; setState(s: State): void };
const api = acquireVsCodeApi();
const send = (m: FromTranslations) => api.postMessage(m);

const NAMES: Record<Filter, [string, string]> = {
  all: ['All', 'Every text'],
  missing: ['Missing', 'Languages without this text'],
  code: ['Used in code, not translated', 'The code asks for a text that no translation file has'],
  letters: ['Not in font', 'Letters that the font of the language does not have'],
  guiFonts: ['GUI without font', 'GUIs that list the font of one language, but not those of all. gui.set_font fails there'],
  otherFont: ['Other font', 'Letters that only a font behind the wanted one has, so they look different'],
  placeholders: ['Placeholders', 'Marks such as %d, {name} or <color> differ from the source'],
  extra: ['Not in source', 'Only translations still have this text'],
  fuzzy: ['Needs review', 'Marked as fuzzy by gettext: the source has changed'],
  same: ['Same as source', 'Can be right, for example for names'],
  long: ['Much longer', 'More than 1.6 times as long as the source'],
  unused: ['Maybe unused', 'No use was found in the code. Texts can also come from variables, data files or a server'],
  unknown: ["Can't check", 'Places where the text comes from a variable'],
};
const ORDER: (Filter | '')[] = ['all', 'missing', 'code', 'letters', 'guiFonts', 'placeholders', 'extra', 'fuzzy', '', 'otherFont', 'same', 'long', 'unused', 'unknown'];
/** Guesses that can be right as they are. */
const GUESS = new Set<Issue>(['letters', 'otherFont', 'placeholders', 'same', 'long', 'unused']);
const HEIGHT = 26;

const state: State = { filter: 'all', language: '', group: '', search: '', ...api.getState() };
let report: Report | undefined;
let fine = new Set<string>();
let shared = false;
let busy = true;
/** What the table lists: texts, uses without a text, or places in the code. */
type Item = { row: Row; index: number } | { absent: Report['absent'][number] } | { place: Place } | { gui: GuiFonts };
let items: Item[] = [];
let selected = -1;

const markOf = (r: Row, lang: string, issue: Issue) => markId({ file: r.group, context: r.context, key: r.key, lang, issue, text: r.cells[lang]?.text });
const has = (r: Row, issue: Issue, lang: string): boolean => {
  if (issue === 'missing') return lang ? r.missing.includes(lang) : r.missing.length > 0;
  if (issue === 'unused') return !!r.unused && !fine.has(markOf(r, '', issue));
  const one = (l: string) => !!r.cells[l]?.issues.includes(issue) && !fine.has(markOf(r, l, issue));
  return lang ? one(lang) : Object.keys(r.cells).some(one);
};
/** Whether a GUI is still to be looked at. When it lacks another font, it is listed again. */
const guiMark = (g: GuiFonts) => markId({ file: g.path, key: g.path, issue: 'guiFonts', text: g.missing.map(f => f.font).sort().join(' ') });
const guis = () => report!.guiFonts.filter(g => (!state.language || g.missing.some(f => f.languages.includes(state.language))));
const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** Two columns that have nothing to do with languages. */
const plain = () => state.filter === 'unknown' || state.filter === 'guiFonts';
const say = (n: number, what: string) => `${n.toLocaleString('en')} ${what}${n === 1 ? '' : 's'}`;

const top = h('div', { class: 'top' });
const table = h('div', { class: 'table', tabIndex: 0, role: 'grid', 'aria-label': 'Texts' });
const details = h('div', { class: 'details', role: 'region', 'aria-label': 'Selected text' });
const wizard = h('div', { class: 'setup', hidden: true });
document.body.append(top, table, details, wizard);

const search = h('input', { type: 'search', placeholder: 'Search keys and texts', 'aria-label': 'Search keys and texts', value: state.search, oninput: () => change({ search: search.value }) });

function change(next: Partial<State>) {
  Object.assign(state, next);
  api.setState(state);
  selected = -1;
  table.scrollTop = 0;
  draw();
}

function collect() {
  items = [];
  if (!report) return;
  const q = state.search.trim().toLowerCase();
  const found = (...texts: (string | undefined)[]) => !q || texts.some(t => t?.toLowerCase().includes(q));
  if (state.filter === 'unknown') items = report.unknown.filter(p => found(p.path, p.code)).map(place => ({ place }));
  else if (state.filter === 'guiFonts') {
    // What is fine stays at the end, so that it can be undone.
    const list = guis().filter(g => found(g.path, ...g.missing.map(f => f.font), ...g.users));
    items = [...list.filter(g => !fine.has(guiMark(g))), ...list.filter(g => fine.has(guiMark(g)))].map(gui => ({ gui }));
  }
  else {
    if (state.filter === 'all' || state.filter === 'code') items = report.absent.filter(a => found(a.key, a.context)).map(absent => ({ absent }));
    if (state.filter !== 'code')
      report.rows.forEach((row, index) => {
        if (state.group && row.group !== state.group) return;
        if (state.filter !== 'all' && !has(row, state.filter as Issue, state.language)) return;
        if (found(row.key, row.context, row.source, ...Object.entries(row.cells).map(([l, c]) => (!state.language || l === state.language ? c.text : undefined)))) items.push({ row, index });
      });
  }
}

function drawTop() {
  const r = report;
  if (!r) return top.replaceChildren(h('span', { class: 'hint' }, 'Reading translations…'));
  const rows = state.group ? r.rows.filter(x => x.group === state.group) : r.rows;
  const count = (f: Filter) => (f === 'all' ? rows.length + r.absent.length : f === 'code' ? r.absent.length : f === 'unknown' ? r.unknown.length : f === 'guiFonts' ? guis().filter(g => !fine.has(guiMark(g))).length : rows.filter(x => has(x, f, state.language)).length);
  const languages = r.languages.filter(l => l !== r.source).map(l => {
    const missing = rows.filter(x => x.missing.includes(l)).length;
    return h('button', { 'aria-pressed': state.language === l, title: `Show only ${l}`, onclick: () => change({ language: state.language === l ? '' : l }) }, l, h('span', { class: missing ? 'error' : 'hint' }, missing ? `${missing.toLocaleString('en')} missing` : 'complete'));
  });
  // The parts are made anew; the keyboard stays where it was.
  const at = [...top.querySelectorAll('input, select, button')].indexOf(document.activeElement!);
  top.replaceChildren(
    h('div', { class: 'line' },
      search,
      r.groups.length > 1 && h('select', { 'aria-label': 'Files', onchange: (e: Event) => change({ group: (e.target as HTMLSelectElement).value }) }, h('option', { value: '' }, 'All files'), ...r.groups.map(g => h('option', { value: g, selected: g === state.group }, g.slice(1)))),
      h('button', { onclick: () => send({ type: 'refresh' }) }, 'Refresh'),
      h('button', { title: 'Find the files, functions, data and fonts of this project step by step', onclick: () => send({ type: 'setup', do: { do: 'open' } }) }, 'Set Up…'),
      h('button', { title: 'Choose where data files such as .json hold texts to translate', onclick: () => send({ type: 'data' }) }, 'Data Files…'),
      h('button', { onclick: () => send({ type: 'settings' }) }, 'Settings'),
    ),
    h('div', { class: 'line languages' }, ...languages, h('span', { class: 'hint' }, `${say(rows.length, 'text')} · source: ${r.source || 'the keys'}${shared ? ` · settings: ${CONFIG.slice(1)}` : ''}${busy ? ' · reading…' : ''}`)),
    h('div', { class: 'line' }, ...ORDER.map(f => {
      if (!f) return h('span', { class: 'split' });
      const n = count(f);
      return (n > 0 || (f === 'guiFonts' && r.guiFonts.length > 0) || f === 'all' || f === 'missing' || f === 'code' || f === state.filter) && h('button', { 'aria-pressed': state.filter === f, title: NAMES[f][1], onclick: () => change({ filter: f }) }, `${NAMES[f][0]} ${n.toLocaleString('en')}`);
    })),
    ...letterList(),
    ...(r.empty.length ? [h('div', { class: 'warning' }, `No texts at: ${r.empty.join(', ')}`)] : []),
    ...(r.unreadable.length ? [h('div', { class: 'warning' }, `Could not be read: ${r.unreadable.join(', ')}`)] : []),
  );
  if (at === 0) search.focus();
  else if (at > 0) ([...top.querySelectorAll<HTMLElement>('input, select, button')][at] ?? search).focus();
}

/** Which letters are lacking, by language. A click finds their texts. */
function letterList(): HTMLElement[] {
  const issue = state.filter;
  if (!report || (issue !== 'letters' && issue !== 'otherFont')) return [];
  const by = new Map<string, Map<string, number>>();
  for (const r of report.rows) {
    if (state.group && r.group !== state.group) continue;
    for (const l of state.language ? [state.language] : Object.keys(r.cells)) {
      if (!r.cells[l]?.[issue] || fine.has(markOf(r, l, issue))) continue;
      const count = by.get(l) ?? new Map<string, number>();
      by.set(l, count);
      for (const c of r.cells[l][issue]!) count.set(c, (count.get(c) ?? 0) + 1);
    }
  }
  // Languages that lack the same letters share a line.
  const lines = new Map<string, { languages: string[]; count: [string, number][] }>();
  for (const [l, count] of [...by].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const id = JSON.stringify(sorted);
    const line = lines.get(id);
    if (line) line.languages.push(l);
    else lines.set(id, { languages: [l], count: sorted });
  }
  const code = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
  return [
    ...[...lines.values()].map(({ languages, count }) => h('div', { class: 'line' }, h('strong', {}, languages.join(', ')),
      ...count.slice(0, 40).map(([c, n]) => h('button', { 'aria-pressed': state.search === c, title: `${code(c)}, in ${say(n, 'text')}`, onclick: () => change({ search: (search.value = state.search === c ? '' : c) }) }, `${/\s/.test(c) ? code(c) : c} ${n}`)),
      count.length > 40 && h('span', { class: 'hint' }, `and ${count.length - 40} more`))),
    ...(report.fontsChosen ? [] : [h('div', { class: 'hint' }, 'These letters are in no font of the project. Name the font of each language in the setting Translations: Fonts to check them one by one.')]),
  ];
}

const shown = () => (report ? (state.language ? [state.language] : report.languages.filter(l => l !== report!.source)) : []);
const columns = () => (plain() ? 'minmax(260px, 1fr) minmax(300px, 2fr)' : `minmax(260px, 1.5fr) repeat(${Math.max(1, shown().length)}, minmax(150px, 1fr))`);
const head = h('div', { class: 'row head', role: 'row' });
const body = h('div', { class: 'body', role: 'rowgroup' });

function cells(item: Item): HTMLElement[] {
  const cell = (text: string, cls = '', title = text) => h('span', { role: 'gridcell', class: cls, title, dir: 'auto' }, text);
  if ('place' in item) return [cell(`${item.place.path.slice(1)}:${item.place.line + 1}`), cell(item.place.code)];
  if ('gui' in item) return [cell(item.gui.path.slice(1)), cell(`lacks ${item.gui.missing.map(f => `${name(f.font)} (${f.languages.join(', ')})`).join(', ')}`, fine.has(guiMark(item.gui)) ? 'hint' : 'error')];
  if ('absent' in item) return [cell(item.absent.key + (item.absent.start ? '…' : ''), 'error'), ...shown().map(() => cell('not translated', 'error'))];
  const { row } = item;
  return [
    cell(row.source && row.source !== row.key ? `${row.source}  (${row.key})` : row.key, has(row, 'letters', report!.source) ? 'error' : ''),
    ...shown().map(l => {
      const c = row.cells[l];
      if (row.missing.includes(l)) return cell('missing', 'error');
      if (!c) return cell('–', 'hint');
      const open = c.issues.filter(i => !fine.has(markOf(row, l, i)));
      return cell(c.text || '–', open.includes('placeholders') || open.includes('letters') ? 'error' : open.length ? 'warning' : '', open.length ? `${open.map(i => NAMES[i][0]).join(', ')}\n${c.text}` : c.text);
    }),
  ];
}

/** Only the rows in view exist: a game can have many thousands of texts. */
function drawRows() {
  const from = Math.max(0, Math.floor(table.scrollTop / HEIGHT) - 10);
  const to = Math.min(items.length, from + Math.ceil(table.clientHeight / HEIGHT) + 20);
  body.replaceChildren(...items.slice(from, to).map((item, k) => {
    const i = from + k;
    const row = h('div', { class: 'row', role: 'row', id: `row-${i}`, 'aria-selected': i === selected, 'aria-rowindex': i + 2, onclick: () => select(i) }, ...cells(item));
    row.style.gridTemplateColumns = columns();
    row.style.top = `${i * HEIGHT}px`;
    return row;
  }));
}

function drawTable() {
  if (!report) return table.replaceChildren();
  if (!report.rows.length) {
    table.replaceChildren(h('div', { class: 'empty' },
      h('p', {}, 'No translation files were found.'),
      h('p', { class: 'hint' }, 'Files are found by the language in their name or folder, such as locale/en/messages.po, lang/en.json or i18n/en.lua, or by the titles of a CSV table. The setup helps with others, and creates the first ones.'),
      h('button', { class: 'primary', onclick: () => send({ type: 'setup', do: { do: 'open' } }) }, 'Set Up…')));
    return;
  }
  const titles = state.filter === 'unknown' ? ['Place', 'Code'] : state.filter === 'guiFonts' ? ['GUI', 'Fonts'] : [report.source ? `Source (${report.source})` : 'Source', ...shown()];
  head.replaceChildren(...titles.map(t => h('span', { role: 'columnheader' }, t)));
  head.style.gridTemplateColumns = columns();
  // Wide enough for all languages, so that the columns of the head and the rows agree.
  const width = plain() ? 560 : 260 + 150 * Math.max(1, shown().length);
  head.style.minWidth = body.style.minWidth = `${width}px`;
  body.style.height = `${items.length * HEIGHT}px`;
  table.setAttribute('aria-rowcount', String(items.length + 1));
  if (body.parentNode !== table) table.replaceChildren(head, body);
  if (items.length) drawRows();
  else body.replaceChildren(h('div', { class: 'empty hint' }, 'Nothing here.'));
}

function placeList(places: Place[]) {
  return h('div', { class: 'places' }, ...places.flatMap(p => [h('button', { class: 'link', onclick: () => send({ type: 'open', path: p.path, line: p.line, column: p.column }) }, `${p.path.slice(1)}:${p.line + 1}`), h('code', { title: p.code }, p.code)]));
}

function drawDetails() {
  const item = items[selected];
  details.hidden = !report?.rows.length;
  if (!item) return details.replaceChildren(h('span', { class: 'hint' }, 'Select a text to see all its translations and where it is used.'));
  if ('place' in item) return details.replaceChildren(h('h2', {}, 'The text comes from a variable'), h('p', { class: 'hint' }, 'If it comes from a data file, choose that file and where its texts are with Data Files…. Then those texts are checked.'), placeList([item.place]));
  if ('gui' in item) {
    const { gui } = item;
    const id = guiMark(gui);
    const ok = fine.has(id);
    const file = (path: string) => h('button', { class: 'link', onclick: () => send({ type: 'openFile', path }) }, path.slice(1));
    return details.replaceChildren(
      h('h2', {}, name(gui.path)),
      h('div', { class: ok ? 'hint' : 'error' }, `These fonts are not in the GUI: ${gui.missing.map(f => `${f.font.slice(1)} (${f.languages.join(', ')})`).join(', ')}`),
      h('p', { class: 'hint' }, 'It has the font of another language. When a script changes to one of these with gui.set_font, it stops with "Font is not specified in scene". Add them to the fonts of the GUI.'),
      h('div', { class: 'marks' }, file(gui.path), h('button', { class: 'link', onclick: () => send({ type: 'open', path: gui.path, offset: gui.offset }) }, 'Open as text'), h('button', { class: 'link', onclick: () => send({ type: 'fine', id, on: !ok }) }, ok ? 'Undo' : 'Mark as fine')),
      h('h3', {}, 'Used in'), h('div', { class: 'places' }, ...gui.users.flatMap(u => [file(u), h('span', {}, '')])),
    );
  }
  if ('absent' in item) {
    const { absent } = item;
    return details.replaceChildren(h('h2', { dir: 'auto' }, absent.key + (absent.start ? '…' : '')), h('div', { class: 'error' }, absent.start ? 'No text in the translation files begins like this.' : 'This text is in no translation file.'), h('h3', {}, 'Used in'), placeList(absent.places));
  }
  const { row, index } = item;
  const mark = (lang: string, issue: Issue) => {
    const id = markOf(row, lang, issue);
    const ok = fine.has(id);
    return h('span', { class: 'marks' },
      h('span', { class: ok ? 'hint' : issue === 'placeholders' || issue === 'letters' ? 'error' : 'warning', title: NAMES[issue][1] }, NAMES[issue][0] + (issue === 'letters' || issue === 'otherFont' ? `: ${[...(row.cells[lang]?.[issue] ?? '')].join(' ')}` : '')),
      GUESS.has(issue) && h('button', { class: 'link', onclick: () => send({ type: 'fine', id, on: !ok }) }, ok ? 'Undo' : 'Mark as fine'));
  };
  const places = report!.used[index] ?? [];
  details.replaceChildren(
    h('h2', { dir: 'auto' }, row.source || row.key),
    h('div', { class: 'hint' }, [row.source && row.source !== row.key && row.key, row.context && `context: ${row.context}`, row.group.slice(1)].filter(Boolean).join(' · ')),
    row.unused ? mark('', 'unused') : '',
    h('div', { class: 'texts' }, ...report!.languages.filter(l => row.cells[l] || row.missing.includes(l)).flatMap(l => {
      const c = row.cells[l];
      return [
        h('strong', {}, l),
        c ? h('button', { class: 'link', dir: 'auto', title: `Open ${report!.files[c.file].slice(1)}`, onclick: () => send({ type: 'open', path: report!.files[c.file], offset: c.start }) }, c.text || '(empty)') : h('span', {}, ''),
        h('span', { class: 'marks' }, row.missing.includes(l) && h('span', { class: 'error' }, 'Missing'), ...(c?.issues ?? []).map(i => mark(l, i))),
      ];
    })),
    ...(places.length ? [h('h3', {}, 'Used in'), placeList(places)] : []),
  );
}

function select(i: number) {
  selected = Math.max(0, Math.min(items.length - 1, i));
  const y = selected * HEIGHT;
  if (y < table.scrollTop) table.scrollTop = y;
  else if (y + 2 * HEIGHT > table.scrollTop + table.clientHeight) table.scrollTop = y + 2 * HEIGHT - table.clientHeight;
  drawRows();
  table.setAttribute('aria-activedescendant', `row-${selected}`);
  details.scrollTop = 0;
  drawDetails();
}
function draw() {
  collect();
  drawTop();
  drawTable();
  drawDetails();
}

table.addEventListener('scroll', () => items.length && drawRows());
addEventListener('resize', () => items.length && drawRows());
table.addEventListener('keydown', e => {
  const page = Math.max(1, Math.floor(table.clientHeight / HEIGHT) - 2);
  const to = { ArrowDown: selected + 1, ArrowUp: selected - 1, PageDown: selected + page, PageUp: selected - page, Home: 0, End: items.length - 1 }[e.key];
  if (to === undefined || !items.length || e.target !== table) return;
  e.preventDefault();
  select(to);
});
addEventListener('message', (e: MessageEvent<ToTranslations>) => {
  const m = e.data;
  if (m.type === 'setup') {
    const was = wizard.hidden;
    wizard.hidden = !m.state;
    top.hidden = table.hidden = !!m.state;
    if (m.state) {
      details.hidden = true;
      drawSetup(wizard, m.state, action => send({ type: 'setup', do: action }), was);
    } else draw();
    return;
  }
  if (m.type === 'busy') busy = true;
  else if (m.type === 'fine') [fine, shared] = [new Set(m.ids), m.shared];
  else {
    // The same text stays selected when the files are read again.
    const old = items[selected];
    const same = (i: Item) => old && ('row' in old ? 'row' in i && i.row.key === old.row.key && i.row.context === old.row.context && i.row.group === old.row.group : 'gui' in old ? 'gui' in i && i.gui.path === old.gui.path : 'absent' in old && 'absent' in i && i.absent.key === old.absent.key);
    report = m.report;
    busy = false;
    if (state.language && !report.languages.includes(state.language)) state.language = '';
    if (state.group && !report.groups.includes(state.group)) state.group = '';
    collect();
    selected = items.findIndex(same);
  }
  if (!wizard.hidden) return;
  const keep = items[selected];
  draw();
  if (m.type === 'fine' && keep) {
    // What is fine leaves a filtered list, so the next one takes its place.
    selected = Math.min(selected, items.length - 1);
    drawTable();
    drawDetails();
  }
});
draw();
send({ type: 'ready' });
