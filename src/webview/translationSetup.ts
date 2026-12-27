// The page of the guided setup. The extension keeps the state; every change goes there and comes back.
import type { SetupAction } from '../core/protocol';
import type { Format } from '../core/translationSetup';
import type { SetupState } from '../host/translationSetup';
import type { TranslationSettings } from '../core/translationConfig';
import { h } from './dom';

const n = (x: number, one: string, many = one + 's') => `${x.toLocaleString('en')} ${x === 1 ? one : many}`;
const quote = (t: string) => `"${t.replace(/\s+/g, ' ').slice(0, 70)}"`;
const FORMATS: Record<Format, string> = {
  json: 'JSON, a file for each language (recommended)',
  csv: 'CSV, one table for all languages',
  lua: 'Lua, a file for each language',
  po: 'gettext (.po), for translation services',
};
const FOLDER = '/resources/lang';
/** What is typed for a new project, kept while the page is drawn anew. */
const form = { format: 'json' as Format, source: 'en', languages: '', folder: FOLDER };
/** Lists that were opened or closed by hand. */
const opened = new Map<string, boolean>();

export function drawSetup(root: HTMLElement, s: SetupState, act: (a: SetupAction) => void, first: boolean) {
  const old = root.querySelector('.steps');
  const scroll = first ? 0 : old?.scrollTop ?? 0;
  const focus = first ? undefined : (document.activeElement as HTMLElement | null)?.dataset?.id;
  const { draft } = s;
  const set = (settings: Partial<TranslationSettings>) => act({ do: 'set', settings });
  const id = (el: HTMLElement, name: string) => {
    el.dataset.id = name;
    return el;
  };
  const choice = (name: string, on: boolean, change: (on: boolean) => void, title: string, about: string, example = '', disabled = false) =>
    h('label', { class: 'choice' }, id(h('input', { type: 'checkbox', checked: on, disabled, onchange: (e: Event) => change((e.target as HTMLInputElement).checked) }), name),
      h('span', {}, h('code', {}, title), h('span', { class: 'hint' }, `  ${about}`)), example && h('span', { class: 'hint', title: example, dir: 'auto' }, example));
  const toggle = (list: string[], x: string, on: boolean) => (on ? [...list, x] : list.filter(y => y !== x));
  let step = 0;
  const section = (title: string, about: string, key: keyof TranslationSettings | '', ...body: (Node | false | undefined)[]) =>
    h('section', {}, h('h2', {}, s.files.length ? `${++step}. ${title}` : title, key && s.suggested.includes(key) && h('span', { class: 'tag' }, 'suggested, please check')), h('p', { class: 'hint' }, about), ...body);
  const looking = (what: string) => h('p', { class: 'hint' }, `Looking for ${what}…`);
  const add = id(h('button', { onclick: () => act({ do: 'addFiles' }) }, 'Choose a File…'), 'add');

  const parts: (Node | false | undefined)[] = [];
  const empty = !s.files.length;
  if (s.created) {
    const { created } = s;
    parts.push(h('div', { class: 'notice' },
      h('h2', {}, `${n(Object.keys(created.files).length, 'file')} created`),
      h('p', { class: 'hint' }, Object.keys(created.files).map(f => f.slice(1)).join(', ')),
      h('p', {}, 'They hold one text as an example. This is how the game shows it:'),
      h('pre', {}, created.code),
      ...created.notes.map(t => h('p', {}, t))));
  }
  if (empty && s.busy) parts.push(looking('translation files'));
  else if (empty) {
    const input = (key: 'source' | 'languages' | 'folder', label: string, placeholder = '') => [
      h('label', { htmlFor: `new-${key}` }, label),
      id(h('input', { id: `new-${key}`, value: form[key], placeholder, oninput: (e: Event) => (form[key] = (e.target as HTMLInputElement).value) }), `new-${key}`),
    ];
    parts.push(
      section('I have translations', 'Choose the file of one language, and those of the others are found by its path.', '', add),
      section('I start from nothing', 'Creates the first files with one text as an example. Files that are there stay as they are.', '',
        h('div', { class: 'form' },
          h('label', { htmlFor: 'new-format' }, 'Format'),
          id(h('select', {
            id: 'new-format', onchange: (e: Event) => {
              form.format = (e.target as HTMLSelectElement).value as Format;
              if (form.folder === FOLDER || form.folder === '/locale') form.folder = form.format === 'po' ? '/locale' : FOLDER;
              drawSetup(root, s, act, false);
            },
          }, ...(Object.keys(FORMATS) as Format[]).map(f => h('option', { value: f, selected: f === form.format }, FORMATS[f]))), 'new-format'),
          ...input('source', 'You write texts in', 'en'),
          ...input('languages', 'Translate into', 'de, fr, pt-BR'),
          ...input('folder', 'Folder')),
        id(h('button', { class: 'primary', onclick: () => act({ do: 'create', format: form.format, folder: form.folder, source: form.source, languages: form.languages.split(/[\s,;]+/).filter(Boolean) }) }, 'Create Files'), 'create')));
  } else {
    const on = s.files.filter(f => f.on);
    parts.push(section('Translation files', '{lang} stands for the language.', '',
      ...s.files.map(f => choice(`file ${f.pattern}`, f.on, x => set({ files: toggle(on.map(o => o.pattern), f.pattern, x) }), f.pattern.replace(/^\//, ''), `${n(f.texts, 'text')} · ${f.languages.join(', ') || 'no language found'}`, '', f.on && on.length === 1)), add));
    const auto = !draft.sourceLanguage;
    parts.push(section('Source language', 'The others are compared with it.', '',
      id(h('select', { 'aria-label': 'Source language', onchange: (e: Event) => set({ sourceLanguage: (e.target as HTMLSelectElement).value }) },
        h('option', { value: '', selected: auto }, auto ? `Found by itself: ${s.source || 'the keys are the texts'}` : 'Find by itself'),
        ...[...new Set([...s.languages, ...(auto ? [] : [draft.sourceLanguage])])].map(l => h('option', { value: l, selected: l === draft.sourceLanguage }, l))), 'source')));

    const known = s.functions ?? [];
    const listed = [...draft.functions.filter(f => !known.some(k => k.name === f)).map(name => ({ name, about: 'from the settings', example: '' })),
      ...known.map(f => ({ name: f.name, about: `${n(f.known, 'known text')} in ${n(f.calls, 'place')}`, example: `such as ${quote(f.example)}` }))];
    parts.push(section('Functions in the code', 'How the code takes its texts, so that texts without a translation are found.', 'functions',
      !s.functions ? looking('functions') : h('p', {}, s.builtin ? `${n(s.builtin, 'place')} with functions of gettext, Defold Lang or i18n found. They are known.` : listed.length ? 'No functions of gettext, Defold Lang or i18n are used. These take known texts:' : 'Nothing in the code takes a text of the translations yet.'),
      ...(s.functions ? listed : []).map(f => choice(`function ${f.name}`, draft.functions.includes(f.name), x => set({ functions: toggle(draft.functions, f.name, x) }), f.name, f.about, f.example))));

    const chosen = (file: string) => draft.texts.filter(t => '/' + t.file.replace(/^\/+/, '') === file).flatMap(t => t.fields);
    const data = [...(s.data ?? []), ...[...new Set(draft.texts.map(t => '/' + t.file.replace(/^\/+/, '')))].filter(p => !s.data?.some(d => d.path === p)).map(path => ({ path, paths: [], texts: 0 }))];
    parts.push(section('Texts in data files', 'Files such as .json where the game keeps texts to translate. In a path, * is any one name or number.', 'texts',
      !s.data ? looking('texts in data files') : !data.length && h('p', {}, 'None were found.'),
      ...(s.data ? data : []).map((d, i) => {
        const fields = chosen(d.path);
        const rows = [...fields.filter(f => !d.paths.some(p => p.path === f)).map(f => ({ path: f, about: 'from the settings', example: '' })),
          ...d.paths.map(p => ({ path: p.path, about: `${p.known} of ${p.texts} translated`, example: quote(p.example) + (p.others.length ? ` · not translated: ${p.others.map(quote).join(', ')}` : '') }))];
        return h('details', { open: opened.get(d.path) ?? i === 0, ontoggle: (e: Event) => opened.set(d.path, (e.target as HTMLDetailsElement).open) },
          id(h('summary', {}, h('code', {}, d.path.slice(1)), h('span', { class: 'hint' }, `  ${fields.length} of ${n(rows.length, 'place')} chosen`)), `data ${d.path}`),
          ...rows.map(p => choice(`data ${d.path} ${p.path}`, fields.includes(p.path), x => act({ do: 'data', file: d.path, fields: toggle(fields, p.path, x) }), p.path, p.about, p.example)));
      })));

    const fonts = s.fonts;
    const row = (lang: string) => {
      const list = draft.fonts[lang] ?? [];
      const lacks = (f: string) => {
        const rest = s.languages.filter(l => l !== '*' && !draft.fonts[l]?.length);
        const count = lang === '*' ? Math.max(0, ...rest.map(l => fonts!.lacking[f]?.[l] ?? 0)) : fonts!.lacking[f]?.[lang] ?? 0;
        return fonts!.lacking[f] ? (count ? ` (lacks ${n(count, 'letter')})` : ' (has all letters)') : ' (could not be read)';
      };
      const change = (next: string[]) => {
        const all = { ...draft.fonts };
        if (next.length) all[lang] = next;
        else delete all[lang];
        set({ fonts: all });
      };
      const pick = (at: number, none: string, files: string[]) => id(h('select', {
        'aria-label': `${at ? 'Stand-in font' : 'Font'} of ${lang === '*' ? 'all other languages' : lang}`, disabled: at > 0 && !list.length,
        onchange: (e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          change(at ? [list[0], ...(v ? [v] : []), ...list.slice(2)] : v ? [v, ...list.slice(1)] : []);
        },
      }, h('option', { value: '' }, none), ...[...new Set([...(list[at] ? [list[at]] : []), ...files])].map(f => h('option', { value: f, selected: f === list[at] }, f.replace(/^\//, '') + (at ? '' : lacks(f))))), `font ${lang} ${at}`);
      return [h('strong', {}, lang === '*' ? 'All others' : lang), pick(0, lang === '*' ? 'Not set' : 'As all others', fonts!.all.filter(f => f.endsWith('.font'))), pick(1, 'None', fonts!.all)];
    };
    parts.push(section('Fonts', 'The font that most texts of a language have. The stand-in is one that a script adds with font.add_font for letters the first one lacks.', 'fonts',
      !fonts ? looking('fonts') : !fonts.all.some(f => f.endsWith('.font')) && !Object.keys(draft.fonts).length ? h('p', {}, 'The project has no .font file.')
        : h('div', { class: 'fontRows' }, h('span', { class: 'hint' }, 'Language'), h('span', { class: 'hint' }, 'Font'), h('span', { class: 'hint' }, 'Stand-in'), ...['*', ...s.languages].flatMap(row))));
  }

  const r = s.summary;
  const numbers = [n(r.texts, 'text'), `${r.missing.toLocaleString('en')} with a missing translation`, r.absent && `${n(r.absent, 'text')} only in code or data`, r.unknown && `${n(r.unknown, 'place')} that can't be checked`, r.unused && `${r.unused.toLocaleString('en')} maybe unused`, r.letters && `${r.letters.toLocaleString('en')} with letters no font has`].filter(Boolean).join(' · ');
  const steps = h('div', { class: 'steps' }, h('h1', {}, 'Set Up Translations'), h('p', { class: 'hint' }, empty ? 'No translations were found in this project.' : 'Nothing is saved until you click Save. Your code and translations stay as they are.'), ...parts.map(p => p || null));
  root.replaceChildren(steps, h('div', { class: 'result' },
    h('div', { class: 'numbers', role: 'status' }, empty ? '' : numbers, s.busy && !empty ? h('span', { class: 'hint' }, ' · checking…') : ''),
    id(h('button', { onclick: () => act({ do: 'close' }) }, s.created ? 'Close' : 'Cancel'), 'close'),
    !empty && id(h('button', { class: 'primary', title: 'Writes translations.config.json next to game.project', onclick: () => act({ do: 'save' }) }, 'Save'), 'save')));
  steps.scrollTop = scroll;
  if (focus) [...root.querySelectorAll<HTMLElement>('[data-id]')].find(e => e.dataset.id === focus)?.focus({ preventScroll: true });
}
