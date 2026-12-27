// Translations of any format as one table: which texts there are, in which languages, and what is wrong with them.
import { lettersIn } from './fontLetters';
import { Data, leaves, parseCsv } from './textData';

export interface Entry {
  key: string;
  text: string;
  /** Offset in the file. */
  start: number;
  /** Marked by gettext as in need of a look. */
  fuzzy?: boolean;
  /** What the code asks for, where the key alone does not say it. */
  plural?: string;
}
/** The texts of one language in one file. */
export interface Catalog {
  path: string;
  /** Files with the same pattern hold the same texts. */
  group: string;
  /** Undefined for a template that only lists what has to be translated. */
  lang?: string;
  /** The key is the text in the source language. */
  gettext?: boolean;
  entries: Entry[];
}

export type Issue = 'missing' | 'letters' | 'otherFont' | 'unused' | 'extra' | 'fuzzy' | 'placeholders' | 'same' | 'long' | 'code';
export interface Cell {
  text: string;
  file: number;
  start: number;
  issues: Issue[];
  /** Letters that its font lacks: none has them, or only a font behind it. */
  letters?: string;
  otherFont?: string;
}
export interface Row {
  group: string;
  key: string;
  context?: string;
  source: string;
  cells: Record<string, Cell>;
  /** Languages that lack this text. */
  missing: string[];
  /** Languages that have it although the source does not. */
  extra: string[];
  /** Nothing in the code was found that uses it. */
  unused?: boolean;
}
export interface Table {
  languages: string[];
  source: string;
  files: string[];
  groups: string[];
  rows: Row[];
  /** Files made from other ones, left out. */
  derived: string[];
}

/** Separates the context from the text, as in .mo files. */
export const CONTEXT = '\u0004';

const CODES = new Set(
  ('aa ab af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu fil').split(' '),
);
export function isLanguage(s: string): boolean {
  const m = /^([a-z]{2,3})(?:[-_](?:[A-Z][a-z]{3}|[a-z]{4}))?(?:[-_](?:[A-Za-z]{2}|\d{3}))?$/.exec(s);
  return !!m && CODES.has(m[1]);
}
/** Column titles are also written in capitals. */
const column = (s: string) => (isLanguage(s.trim()) ? s.trim() : isLanguage(s.trim().toLowerCase()) ? s.trim().toLowerCase() : undefined);

/** Folders and files that by their name hold translations. */
export const HINT = /(^|[/._-])(locales?|lang|langs|languages?|i18n|l10n|translations?|locali[sz]ations?|strings|texts?)(?=[/._-])/i;

/** Splits a path into the language and the rest, with {lang} in its place. */
export function languageOf(path: string): { lang: string; group: string } | undefined {
  const parts = path.split('/');
  const name = parts[parts.length - 1];
  const dot = name.lastIndexOf('.');
  const [base, ext] = dot < 0 ? [name, ''] : [name.slice(0, dot), name.slice(dot)];
  const inFile = (lang: string, before: string, after: string) => ({ lang, group: [...parts.slice(0, -1), before + '{lang}' + after + ext].join('/') });
  if (isLanguage(base)) return inFile(base, '', '');
  for (let i = parts.length - 2; i > 0; i--) if (isLanguage(parts[i])) return { lang: parts[i], group: [...parts.slice(0, i), '{lang}', ...parts.slice(i + 1)].join('/') };
  const last = /^(.+[._-])([a-z]{2,3}(?:[-_][A-Z][A-Za-z]{1,3})?)$/.exec(base);
  if (last && isLanguage(last[2])) return inFile(last[2], last[1], '');
  const first = /^([a-z]{2,3}(?:[-_][A-Z][A-Za-z]{1,3})?)([._-].+)$/.exec(base);
  if (first && isLanguage(first[1])) return inFile(first[1], '', first[2]);
  return undefined;
}

/** A pattern from the settings: {lang}, * for a part of a name and ** for any folders. */
export function matchPattern(pattern: string, path: string): { lang?: string; group: string } | undefined {
  let named = false;
  const re = pattern.replace(/^\/*/, '/').replace(/\*\*\/|\*\*|\*|\{lang\}|[.+?^${}()|[\]\\]/g, t => {
    if (t === '**/') return '(?:.*/)?';
    if (t === '**') return '.*';
    if (t === '*') return '[^/]*';
    if (t !== '{lang}') return '\\' + t;
    const again = named;
    named = true;
    return again ? '\\k<lang>' : '(?<lang>[A-Za-z]{2,}(?:[-_][A-Za-z0-9]+)*)';
  });
  const m = new RegExp(`^${re}$`, 'd').exec(path) as (RegExpExecArray & { indices: { groups?: Record<string, [number, number]> } }) | null;
  const at = m?.indices.groups?.lang;
  if (!m) return undefined;
  return at ? { lang: m.groups!.lang, group: path.slice(0, at[0]) + '{lang}' + path.slice(at[1]).split(m.groups!.lang + '/').join('{lang}/') } : { group: path };
}

const PO_ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r' };
/** The entries of a .po or .pot file, and the language it names itself. */
export function parsePo(text: string): { entries: Entry[]; lang?: string } {
  const entries: Entry[] = [];
  let header = '';
  let now: Record<string, string> = {};
  let field = '';
  let start = 0;
  let fuzzy = false;
  const flush = () => {
    if (now.msgid) {
      const forms = Object.entries(now).filter(([k]) => k.startsWith('msgstr')).map(([, v]) => v);
      const key = now.msgctxt === undefined ? now.msgid : now.msgctxt + CONTEXT + now.msgid;
      entries.push({ key, text: forms.every(f => f) ? forms.join(' | ') : '', start, ...(fuzzy && { fuzzy }), ...(now.msgid_plural !== undefined && { plural: now.msgid_plural }) });
    } else if (now.msgid === '') header = now.msgstr ?? '';
    now = {};
    field = '';
    fuzzy = false;
  };
  let at = 0;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^\uFEFF/, '').trim();
    const m = /^(msgctxt|msgid_plural|msgid|msgstr(?:\[\d+\])?)?\s*"(.*)"$/.exec(line);
    if (line.startsWith('#')) {
      // Comments stand before the entry they belong to.
      if (now.msgid !== undefined) flush();
      if (line.startsWith('#,') && /\bfuzzy\b/.test(line)) fuzzy = true;
    } else if (m) {
      if ((m[1] === 'msgctxt' || m[1] === 'msgid') && now.msgid !== undefined) flush();
      if (m[1]) {
        field = m[1];
        now[field] = '';
        if (field === 'msgid' || field === 'msgstr' || field === 'msgstr[0]') start = at + raw.indexOf('msg');
      }
      if (field) now[field] += m[2].replace(/\\(.)/g, (_, c: string) => PO_ESCAPES[c] ?? c);
    }
    at += raw.length + 1;
  }
  flush();
  const lang = /^Language:[ \t]*(\S+)/m.exec(header)?.[1];
  return { entries, ...(lang && { lang }) };
}

const share = (d: Data) => {
  let [texts, all] = [0, 0];
  const visit = (x: Data) => {
    if (x.kind === 'table') for (const [, v] of x.items) visit(v);
    else {
      all++;
      if (x.kind !== 'other') texts++;
    }
  };
  visit(d);
  return all ? texts / all : 0;
};

/** Tables of other Lua files that belong into this one, with the key they stand at. */
export function requires(d: Data, prefix = ''): { key: string; module: string }[] {
  if (d.kind === 'require') return [{ key: prefix, module: d.module }];
  return d.kind === 'table' ? d.items.flatMap(([k, v]) => requires(v, prefix ? `${prefix}.${k}` : k)) : [];
}

export const entriesOf = (d: Data, prefix = ''): Entry[] => leaves(d, prefix);

/** Reads JSON or Lua. One file can also hold all languages, outside or inside of the keys. */
export function catalogsOf(path: string, data: Data | undefined, where: { lang?: string; group: string } | undefined, sure: boolean): Catalog[] {
  if (data?.kind !== 'table' || !data.items.length) return [];
  if (where?.lang) return sure || share(data) >= 0.6 ? [{ path, group: where.group, lang: where.lang, entries: entriesOf(data) }] : [];
  const { items } = data;
  const by = new Map<string, Entry[]>();
  const add = (lang: string, list: Entry[]) => by.set(lang, [...(by.get(lang) ?? []), ...list]);
  if (items.every(([k, v]) => isLanguage(k) && v.kind === 'table') && (items.length > 1 || sure)) for (const [k, v] of items) add(k, entriesOf(v));
  else {
    // key = { en = …, ru = … }, at any depth.
    const found: Record<string, Entry[]> = {};
    let others = 0;
    const visit = (d: Data, prefix: string) => {
      if (d.kind !== 'table') return void others++;
      if (d.items.length && d.items.every(([k, v]) => isLanguage(k) && v.kind === 'text')) {
        for (const [k, v] of d.items) (found[k] ??= []).push(...entriesOf(v, prefix));
        return;
      }
      for (const [k, v] of d.items) visit(v, prefix ? `${prefix}.${k}` : k);
    };
    visit(data, '');
    const count = Object.values(found).reduce((n, l) => n + l.length, 0);
    if (Object.keys(found).length > 1 && (sure || others < count / 4)) for (const [k, l] of Object.entries(found)) add(k, l);
  }
  return [...by].map(([lang, entries]) => ({ path, group: path, lang, entries }));
}

/** A table with a column per language. The column before the first language names the texts. */
export function csvCatalogs(path: string, text: string, where?: { lang?: string; group: string }): Catalog[] {
  const [head, ...rows] = parseCsv(text);
  if (!head) return [];
  const langs = head.map(c => column(c.text));
  // "id" is also the code of Indonesian, but as the first title it names the keys.
  const named = head.findIndex(c => /^(key|keys|id|ids|string_?id|name|code)$/i.test(c.text.trim()));
  if (named >= 0) langs[named] = undefined;
  const key = named >= 0 ? named : Math.max(0, langs.findIndex(l => l) - 1);
  langs[key] = undefined;
  if (where?.lang) return [{ path, group: where.group, lang: where.lang, entries: (named >= 0 ? rows : [head, ...rows]).filter(r => r[key]?.text && r.length > 1).map(r => ({ key: r[key].text, text: r[key + 1]?.text ?? '', start: r[key].start })) }];
  if (langs.filter(l => l).length < (named >= 0 ? 1 : 2)) return [];
  return langs.flatMap((lang, i) => (lang ? [{ path, group: path, lang, entries: rows.filter(r => r[key]?.text.trim()).map(r => ({ key: r[key].text, text: r[i]?.text ?? '', start: (r[i] ?? r[key]).start })) }] : []));
}

/** What a translation has to keep: %d, {name}, <color=…>. In "50%discount" the sign means percent. */
export function placeholders(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/%%|(?<!\d)%(?:\d+\$)?[-+0#]*\d*(?:\.\d+)?[cdeEfgGiouqsxX]|%?\{\{?[\w.]+\}?\}|<\/?[a-zA-Z][^<>]*>/g)) if (m[0] !== '%%') out.push(m[0].replace(/^%\d+\$/, '%').replace(/\s*\/>$/, '/>'));
  return out.sort();
}

const letters = (s: string) => /\p{L}{2,}/u.test(s.replace(/%[a-z]|\{[^}]*\}|<[^>]*>/g, ''));

/** Puts files of all languages together and finds what is wrong. */
export function buildTable(catalogs: Catalog[], wantedSource?: string): Table {
  const groups = new Map<string, Catalog[]>();
  for (const c of catalogs) if (c.lang) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  const templates = new Map<string, Catalog>();
  const free = catalogs.filter(c => !c.lang);
  for (const group of groups.keys()) {
    // locale/messages.pot belongs to locale/{lang}/messages.po, a lone locale/game.pot to locale/{lang}.po.
    const near = (t: Catalog) => group.startsWith(t.path.slice(0, t.path.lastIndexOf('/') + 1).replace(/[^/]+\/$/, d => (isLanguage(d.slice(0, -1)) ? '' : d)));
    const base = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '');
    const own = free.filter(t => near(t)).sort((a, b) => b.path.length - a.path.length);
    const match = own.find(t => base(t.path) === base(group)) ?? (base(group) === '{lang}' && own.length === 1 ? own[0] : undefined);
    if (match) templates.set(group, match);
  }

  // A file that only repeats others, such as one merged for the game, would show every text twice.
  const derived: string[] = [];
  const keysOf = (list: Catalog[]) => new Set(list.flatMap(c => c.entries.map(e => e.key)));
  if (templates.size)
    for (const [group, list] of [...groups]) {
      if (templates.has(group)) continue;
      const folder = group.slice(0, group.lastIndexOf('/') + 1);
      const others = keysOf([...groups].filter(([g]) => g !== group && templates.has(g) && g.startsWith(folder)).flatMap(([, l]) => l));
      const own = [...keysOf(list)];
      if (own.length && own.filter(k => others.has(k)).length >= own.length * 0.9) {
        groups.delete(group);
        derived.push(group);
      }
    }

  const counts = new Map<string, number>();
  for (const c of [...groups.values()].flat()) counts.set(c.lang!, (counts.get(c.lang!) ?? 0) + c.entries.filter(e => e.text).length);
  const languages = [...counts.keys()].sort();
  const all = [...groups.values()].flat();
  // Keys of gettext are texts. When they are not in Latin letters, English is a translation like the others.
  const ids = all.filter(c => c.gettext).flatMap(c => c.entries.slice(0, 200).map(e => e.key));
  const latin = ids.filter(k => !/[^\u0000-\u024f\u2000-\u2bff\ufe0f\u{1f000}-\u{1ffff}]/u.test(k)).length >= ids.length / 2;
  const english = latin ? (languages.includes('en') ? 'en' : languages.find(l => /^en[-_]/.test(l))) : undefined;
  const source = wantedSource && (languages.includes(wantedSource) || ids.length) ? wantedSource : english ?? (ids.length ? '' : ([...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''));

  const files: string[] = [];
  const fileIndex = new Map<string, number>();
  const file = (p: string) => {
    let i = fileIndex.get(p);
    if (i === undefined) fileIndex.set(p, (i = files.push(p) - 1));
    return i;
  };
  const rows: Row[] = [];
  for (const [group, list] of groups) {
    const template = templates.get(group);
    const main = list.filter(c => c.lang === source);
    // Without a source language in this group any text that one language has is expected in the others.
    const expected = template ? keysOf([template]) : main.length ? keysOf(main) : keysOf(list);
    const byKey = new Map<string, Row>();
    const plurals = new Map<string, string>();
    const row = (e: Entry, gettext?: boolean) => {
      let r = byKey.get(e.key);
      if (!r) {
        const cut = e.key.indexOf(CONTEXT);
        const id = e.key.slice(cut + 1);
        byKey.set(e.key, (r = { group, key: id, ...(cut >= 0 && { context: e.key.slice(0, cut) }), source: gettext ? id : '', cells: {}, missing: [], extra: [] }));
      }
      if (e.plural) plurals.set(e.key, e.plural);
      return r;
    };
    for (const e of template?.entries ?? []) row(e, true);
    for (const c of [...main, ...list.filter(c => c.lang !== source)])
      for (const e of c.entries) {
        const r = row(e, c.gettext);
        if (c.lang === source && e.text) r.source = e.text;
        r.cells[c.lang!] = { text: e.text, file: file(c.path), start: e.start, issues: e.fuzzy ? ['fuzzy'] : [] };
      }
    const present = [...new Set(list.map(c => c.lang!))];
    const gettext = list.some(c => c.gettext);
    for (const [key, r] of byKey) {
      // Languages without any file of this group are missing as a whole; one of many files can be meant for some languages only.
      for (const lang of present) {
        const cell = r.cells[lang];
        if (!expected.has(key)) {
          if (cell) {
            r.extra.push(lang);
            cell.issues.push('extra');
          }
          continue;
        }
        if (!cell?.text) {
          // The source language of gettext shows the key itself.
          if (!(gettext && lang === source) && (cell === undefined || r.source !== '')) r.missing.push(lang);
          continue;
        }
        if (lang === source || !r.source) continue;
        const plural = plurals.has(key);
        const wants = placeholders(r.source).join();
        // One form can say "one" in words, so it is enough when some form keeps them.
        if (plural ? !cell.text.split(' | ').some(f => placeholders(f).join() === wants) && placeholders(plurals.get(key)!).join() !== placeholders(cell.text.split(' | ').pop()!).join() : placeholders(cell.text).join() !== wants) cell.issues.push('placeholders');
        if (!plural && cell.text === r.source && letters(r.source)) cell.issues.push('same');
        else if (!plural && r.source.length >= 16 && cell.text.length > r.source.length * 1.6) cell.issues.push('long');
      }
      rows.push(r);
    }
  }
  return { languages, source, files, groups: [...groups.keys()], rows, derived };
}

/** Marks texts with letters that the fonts of their language lack. The first font is the wanted one, the others stand in for it. */
export function checkLetters(table: Table, fontsOf: (lang: string) => Set<number>[] | undefined) {
  for (const lang of table.languages) {
    const fonts = fontsOf(lang);
    if (!fonts?.length) continue;
    for (const r of table.rows) {
      const cell = r.cells[lang];
      if (!cell) continue;
      // Where the source language of gettext is empty, the game shows the key.
      const text = cell.text || (lang === table.source ? r.source : '');
      let whole = true;
      for (const c of text) if (!fonts[0].has(c.codePointAt(0)!)) {
        whole = false;
        break;
      }
      if (whole) continue;
      const lacking = lettersIn(text).filter(c => !fonts[0].has(c.codePointAt(0)!));
      const nowhere = lacking.filter(c => !fonts.some(f => f.has(c.codePointAt(0)!)));
      const elsewhere = lacking.filter(c => !nowhere.includes(c));
      if (nowhere.length) {
        cell.issues.push('letters');
        cell.letters = nowhere.join('');
      }
      if (elsewhere.length) {
        cell.issues.push('otherFont');
        cell.otherFont = elsewhere.join('');
      }
    }
  }
}
