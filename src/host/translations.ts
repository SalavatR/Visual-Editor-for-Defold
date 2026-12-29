import { Data, parseJson, parseLua } from '../core/textData';
import { lettersOfFnt, lettersOfTtf, readFontFile } from '../core/fontLetters';
import { buildTable, Catalog, catalogsOf, checkLetters, CONTEXT, csvCatalogs, entriesOf, HINT, languageOf, matchPattern, parsePo, requires, Table } from '../core/translations';
import { CONFIG, fieldsOf, TranslationSettings } from '../core/translationConfig';
import { DataPath, dataPaths, dataUses, findUses, Keys, Use } from '../core/translationUses';
import { checkGuiFonts, GuiFonts } from './guiFonts';
import { lineIndex } from './references';

export interface TextSource {
  own(): Promise<string[]>;
  readText(path: string): Promise<string | undefined>;
  readBytes(path: string): Promise<Uint8Array | undefined>;
}
export interface Place {
  path: string;
  /** From zero. */
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  code: string;
}
export interface Report extends Table {
  /** Asked for, but in no translation file. By text. */
  absent: { key: string; context?: string; start: boolean; places: Place[] }[];
  /** Where the text comes from a variable. */
  unknown: Place[];
  /** Number of places in the code that use a translation. */
  uses: number;
  /** Where a row is used: its number, then places. */
  used: Record<number, Place[]>;
  /** Files of the settings that could not be read. */
  unreadable: string[];
  /** Paths of the settings that lead to no text, after the name of their file. */
  empty: string[];
  /** Whether the settings say which language has which font. Otherwise a letter counts when any font has it. */
  fontsChosen: boolean;
  /** GUIs that lack the font of a language. */
  guiFonts: GuiFonts[];
}

const FORMATS = /\.(po|pot|json|lua|csv|tsv)$/i;
export const CODE = /\.(lua|script|gui_script|render_script|editor_script)$/;

export async function pool<T, R>(list: T[], work: (item: T) => Promise<R | undefined>): Promise<R[]> {
  const out: (R | undefined)[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 24 }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await work(list[i]);
    }
  }));
  return out.filter(o => o !== undefined);
}

/** Finds and reads the translation files. Nothing is kept in between. */
export async function readCatalogs(source: TextSource, settings: Pick<TranslationSettings, 'files'>): Promise<{ catalogs: Catalog[]; unreadable: string[] }> {
  const own = (await source.own()).filter(p => FORMATS.test(p) && p !== CONFIG).sort();
  const sure = settings.files.length > 0;
  const unreadable: string[] = [];
  const read = async (p: string) => (await source.readText(p).catch(() => undefined))?.replace(/^\uFEFF/, '');
  const wanted: { path: string; where?: { lang?: string; group: string } }[] = [];
  for (const path of own) {
    if (sure) {
      const where = settings.files.map(f => matchPattern(f, path)).find(m => m);
      if (where) wanted.push({ path, where: where.lang ? where : undefined });
      else if (path.endsWith('.pot')) wanted.push({ path });
    } else if (/\.pot?$/i.test(path)) wanted.push({ path, where: languageOf(path) });
    else if (/\.[ct]sv$/i.test(path) || HINT.test(path)) wanted.push({ path, where: languageOf(path) });
  }

  const modules = new Set<string>();
  const inside = new Set(own);
  const found = await pool(wanted, async ({ path, where }): Promise<Catalog[] | undefined> => {
    const text = await read(path);
    if (text === undefined) return undefined;
    if (/\.pot$/i.test(path)) return [{ path, group: path, gettext: true, entries: parsePo(text).entries }];
    if (/\.po$/i.test(path)) {
      const { entries, lang } = parsePo(text);
      const at = where ?? (lang ? { lang, group: path.slice(0, path.lastIndexOf('/') + 1) + '{lang}.po' } : undefined);
      return at?.lang ? [{ path, group: at.group, lang: at.lang, gettext: true, entries }] : undefined;
    }
    if (/\.[ct]sv$/i.test(path)) return csvCatalogs(path, text, HINT.test(path) || sure ? where : undefined);
    const lua = /\.lua$/i.test(path);
    const data = lua ? parseLua(text) : parseJson(text);
    const list = catalogsOf(path, data, where, sure);
    if (sure && !list.length) unreadable.push(path);
    if (!lua || !data || !where?.lang || !list.length) return list;
    // Parts of the table can stand in files of their own.
    const add = async (d: Data, prefix: string, depth: number): Promise<void> => {
      for (const { key, module } of requires(d, prefix)) {
        const other = `/${module.replace(/\./g, '/')}.lua`;
        const part = inside.has(other) && depth < 5 ? parseLua((await read(other)) ?? '') : undefined;
        if (!part) continue;
        modules.add(other);
        list.push({ path: other, group: where.group, lang: where.lang, entries: entriesOf(part, key) });
        await add(part, key, depth + 1);
      }
    };
    await add(data, '', 0);
    return list;
  });
  let catalogs = found.flat().filter(c => c.entries.length);
  // A file read as a part of another one is not a table of its own.
  catalogs = catalogs.filter(c => !modules.has(c.path) || c.group !== languageOf(c.path)?.group);
  // One JSON or Lua file named like a language can be anything, unless its folder says otherwise.
  if (!sure) {
    const languages = new Map<string, Set<string>>();
    for (const c of catalogs) if (c.lang) languages.set(c.group, (languages.get(c.group) ?? new Set()).add(c.lang));
    const folder = (p: string) => HINT.test(p.slice(0, p.lastIndexOf('/') + 1));
    catalogs = catalogs.filter(c => c.gettext || !c.lang || languages.get(c.group)!.size > 1 || folder(c.path));
  }
  return { catalogs, unreadable };
}

/** A .font, or a font file that a script adds to one while the game runs. */
export async function lettersOf(source: TextSource, path: string): Promise<Set<number> | undefined> {
  let file = path;
  let only: Set<number> | undefined;
  if (/\.font$/i.test(path)) {
    const text = await source.readText(path);
    if (text === undefined) return undefined;
    ({ file, only } = readFontFile(text));
  }
  if (/\.fnt$/i.test(file)) {
    const text = await source.readText(file);
    return text === undefined ? undefined : lettersOfFnt(text);
  }
  const data = await source.readBytes(file);
  const all = data && lettersOfTtf(data);
  return all && only ? new Set([...only].filter(c => all.has(c))) : all;
}

async function letters(source: TextSource, settings: TranslationSettings, table: Table, unreadable: string[]) {
  const chosen = Object.entries(settings.fonts).filter(([, list]) => list.length);
  const absolute = (p: string) => '/' + p.replace(/^\/+/, '');
  const own = chosen.length ? [] : (await source.own()).filter(p => /\.font$/i.test(p)).sort();
  const paths = [...new Set([...own, ...chosen.flatMap(([, list]) => list.map(absolute))])];
  const read = new Map(await Promise.all(paths.map(async p => [p, await lettersOf(source, p).catch(() => undefined)] as const)));
  if (!chosen.length) {
    const known = [...read.values()].filter(s => s !== undefined);
    // Without a word on which font is whose, only a letter that no font has is surely wrong. An unread font could have it.
    if (known.length && known.length === read.size) {
      const any = new Set<number>();
      for (const s of known) for (const c of s) any.add(c);
      checkLetters(table, () => [any]);
    }
    return;
  }
  for (const [p, s] of read) if (!s) unreadable.push(p);
  const fonts = new Map(chosen);
  checkLetters(table, lang => {
    const list = fonts.get(lang) ?? fonts.get('*');
    // With the wanted font unread nothing can be said.
    return list && read.get(absolute(list[0])) ? list.map(p => read.get(absolute(p))).filter(s => s !== undefined) : undefined;
  });
}

export interface DataFile {
  path: string;
  paths: DataPath[];
  /** How many texts stand at paths where all are translated. */
  texts: number;
}
/** Whether a path surely holds texts to translate. A single word can be the same by chance. */
export const isSure = (p: DataPath) => p.known === p.texts && (p.texts > 2 || /\S\s+\S/.test(p.example));

/** Data files that hold texts of the translations, those with the most first. */
export async function findData(source: TextSource, report: Report, cancelled: () => boolean = () => false): Promise<DataFile[]> {
  const keys = new Set(report.rows.filter(r => !r.extra.length).map(r => r.key));
  const catalogs = new Set(report.files);
  const files = (await source.own()).filter(p => /\.(json|lua)$/i.test(p) && !catalogs.has(p) && p !== CONFIG);
  const found = await pool(files, async (path): Promise<DataFile | undefined> => {
    const text = cancelled() ? undefined : await source.readText(path).catch(() => undefined);
    // Code is no data, and there is much of it.
    const data = text && !(/\.lua$/i.test(path) && /\bfunction\b/.test(text)) && (/\.lua$/i.test(path) ? parseLua(text) : parseJson(text));
    const paths = data ? dataPaths(data, t => keys.has(t)) : [];
    const texts = paths.filter(isSure).reduce((n, p) => n + p.texts, 0);
    return texts ? { path, paths, texts } : undefined;
  });
  return found.sort((a, b) => b.texts - a.texts);
}

/** Everything the page shows: the texts, and what the code asks for. */
export async function checkTranslations(source: TextSource, settings: TranslationSettings): Promise<Report> {
  const { catalogs, unreadable } = await readCatalogs(source, settings);
  const table = buildTable(catalogs, settings.sourceLanguage.trim() || undefined);
  const report: Report = { ...table, absent: [], unknown: [], uses: 0, used: {}, unreadable, empty: [], fontsChosen: Object.values(settings.fonts).some(f => f.length), guiFonts: [] };
  if (!table.rows.length) return report;
  const [guis] = await Promise.all([checkGuiFonts(source, settings.fonts), letters(source, settings, table, unreadable)]);
  report.guiFonts = guis.found;
  unreadable.push(...guis.unreadable);

  const idOf = (r: { key: string; context?: string }) => (r.context === undefined ? r.key : r.context + CONTEXT + r.key);
  const byKey = new Map<string, number[]>();
  // What only some translations still have is not expected any more, so the code cannot count on it.
  table.rows.forEach((r, i) => {
    if (r.extra.length) return;
    const id = idOf(r);
    byKey.set(id, [...(byKey.get(id) ?? []), i]);
  });
  const keys = new Keys(byKey.keys());
  const texts = new Map(settings.texts.map(t => ['/' + t.file.replace(/^\/+/, ''), fieldsOf(settings.texts, t.file)]));
  const own = new Set(catalogs.map(c => c.path));
  const files = (await source.own()).filter(p => (CODE.test(p) && !own.has(p)) || texts.has(p)).sort();
  const scanned = await pool(files, async path => {
    const text = (await source.readText(path).catch(() => undefined))?.replace(/^\uFEFF/, '');
    if (text === undefined) return undefined;
    const fields = texts.get(path);
    const data = fields && (path.endsWith('.lua') ? parseLua(text) : parseJson(text));
    if (fields && !data) unreadable.push(path);
    const hit = new Set<string>();
    const uses = fields ? (data ? dataUses(data, fields, hit) : []) : findUses(text, settings.functions);
    if (data) report.empty.push(...fields.filter(f => !hit.has(f)).map(f => `${path}: ${f}`));
    return uses.length ? { path, text, uses } : undefined;
  });
  for (const path of texts.keys()) if (!files.includes(path)) unreadable.push(path);

  const absent = new Map<string, Report['absent'][number]>();
  const used = new Set<number>();
  for (const { path, text, uses } of scanned) {
    const at = lineIndex(text);
    const place = (u: Use): Place => {
      const [line, column] = at(u.start);
      const [endLine, endColumn] = at(u.end);
      const from = u.start - column;
      const end = text.indexOf('\n', u.start);
      return { path, line, column, endLine, endColumn, code: text.slice(Math.max(from, u.start - 80), Math.min(end < 0 ? text.length : end, u.start + 160)).trim() };
    };
    report.uses += uses.length;
    for (const u of uses) {
      if (u.kind === 'unknown') report.unknown.push(place(u));
      else if (keys.has(u)) {
        for (const k of keys.of(u))
          for (const i of byKey.get(k)!) {
            used.add(i);
            const places = (report.used[i] ??= []);
            if (places.length < 20) places.push(place(u));
          }
      } else {
        const id = `${u.kind}\n${u.key}`;
        const cut = u.key.indexOf(CONTEXT);
        let a = absent.get(id);
        if (!a) absent.set(id, (a = { key: u.key.slice(cut + 1), ...(cut >= 0 && { context: u.key.slice(0, cut) }), start: u.kind === 'start' || u.key.endsWith('.'), places: [] }));
        a.places.push(place(u));
      }
    }
  }
  report.absent = [...absent.values()];
  if (report.uses) table.rows.forEach((r, i) => !r.extra.length && !used.has(i) && (r.unused = true));
  return report;
}
