// The guided setup of Defold: Translations: what was found, what is suggested, and what comes of it.
import { lettersIn } from '../core/fontLetters';
import { FunctionGuess, FunctionSearch, isSureFunction, Starter } from '../core/translationSetup';
import { chooseFields, TranslationSettings } from '../core/translationConfig';
import { findUses } from '../core/translationUses';
import { buildTable, Catalog } from '../core/translations';
import { checkTranslations, CODE, DataFile, findData, isSure, lettersOf, pool, readCatalogs, Report, TextSource } from './translations';

export interface FoundFiles {
  /** With {lang} for the language, or a file that holds all of them. */
  pattern: string;
  languages: string[];
  texts: number;
  on: boolean;
}
export interface SetupState {
  draft: TranslationSettings;
  /** The file with the settings is there already. */
  exists: boolean;
  files: FoundFiles[];
  languages: string[];
  source: string;
  /** Uses found without any settings. */
  builtin: number;
  /** Undefined while they are looked for. */
  functions?: FunctionGuess[];
  data?: DataFile[];
  fonts?: { all: string[]; /** How many letters of a language a font lacks. */ lacking: Record<string, Record<string, number>> };
  summary: Record<'texts' | 'missing' | 'absent' | 'unknown' | 'unused' | 'letters', number>;
  busy: boolean;
  /** Settings that are a guess and not looked at yet. */
  suggested: (keyof TranslationSettings)[];
  created?: Starter;
}

const count = (catalogs: Catalog[]) => ({
  languages: [...new Set(catalogs.flatMap(c => c.lang ?? []))].sort(),
  texts: new Set(catalogs.flatMap(c => (c.lang ? c.entries.map(e => e.key) : []))).size,
});

/** One run of the setup. Nothing is written here. */
export class TranslationSetup {
  readonly state: SetupState;
  private auto: FoundFiles[] = [];
  private touched = new Set<keyof TranslationSettings>();
  private scans = 0;
  private checks = 0;
  private closed = false;

  constructor(private source: TextSource, settings: TranslationSettings, exists: boolean, private show: (s: SetupState) => void) {
    this.state = { draft: structuredClone(settings), exists, files: [], languages: [], source: '', builtin: 0, summary: { texts: 0, missing: 0, absent: 0, unknown: 0, unused: 0, letters: 0 }, busy: true, suggested: [] };
  }
  close() {
    this.closed = true;
  }
  private post(more: Partial<SetupState> = {}) {
    Object.assign(this.state, more);
    if (!this.closed) this.show(this.state);
  }
  /** Guesses are for the first time only: what somebody left out later was meant so. */
  private suggest<K extends keyof TranslationSettings>(k: K, value: TranslationSettings[K]) {
    if (this.state.exists || this.touched.has(k) || !Object.keys(value).length) return false;
    if (Object.keys(this.state.draft[k]).length && !this.state.suggested.includes(k)) return false;
    this.state.draft[k] = value;
    if (!this.state.suggested.includes(k)) this.state.suggested.push(k);
    return true;
  }

  /** Reads the project anew. */
  async scan(): Promise<void> {
    const now = ++this.scans;
    const over = () => this.closed || now !== this.scans;
    this.post({ busy: true, functions: undefined, data: undefined, fonts: undefined });
    const { catalogs } = await readCatalogs(this.source, { files: [] });
    if (over()) return;
    this.auto = buildTable(catalogs).groups.map(pattern => ({ pattern, on: false, ...count(catalogs.filter(c => c.group === pattern)) }));
    await this.listFiles();
    const report = await this.check(true);
    if (over() || !report) return;
    if (!report.rows.length) return this.post({ busy: false, functions: [], data: [], fonts: { all: [], lacking: {} } });

    const [functions, fonts] = await Promise.all([this.findFunctions(report), this.findFonts(report)]);
    if (over()) return;
    const sure = functions.list.filter(isSureFunction).map(f => f.name);
    let again = this.suggest('functions', sure);
    if (fonts.suggestion) again = this.suggest('fonts', fonts.suggestion) || again;
    this.post({ functions: functions.list, builtin: functions.builtin, fonts: fonts.found });
    const data = await findData(this.source, report, over);
    if (over()) return;
    let texts: TranslationSettings['texts'] = [];
    for (const d of data) texts = chooseFields(texts, d.path, d.paths.filter(isSure).map(p => p.path));
    again = this.suggest('texts', texts) || again;
    this.post({ data });
    if (again) await this.check();
    else this.post({ busy: false });
  }

  /** Takes a change from the page. */
  async set(change: Partial<TranslationSettings>): Promise<void> {
    const { state } = this;
    const files = change.files?.filter(f => f.trim());
    const next = { ...change };
    if (files) {
      // As found is the same as no setting, and stays right when files are added.
      const found = this.auto.map(a => a.pattern);
      if (!files.length) return this.post();
      next.files = files.length === found.length && found.every(f => files.includes(f)) ? [] : files;
    }
    Object.assign(state.draft, next);
    for (const k of Object.keys(next) as (keyof TranslationSettings)[]) {
      this.touched.add(k);
      state.suggested = state.suggested.filter(s => s !== k);
    }
    this.post({ busy: true });
    if (files || change.sourceLanguage !== undefined) await this.scan();
    else await this.check();
  }
  setData(file: string, fields: string[]) {
    return this.set({ texts: chooseFields(this.state.draft.texts, file, fields) });
  }
  /** Adds files that were not found. False when they hold no texts. */
  async addFiles(pattern: string): Promise<boolean> {
    const { catalogs } = await readCatalogs(this.source, { files: [pattern] });
    if (!catalogs.some(c => c.lang)) return false;
    const on = this.state.files.filter(f => f.on).map(f => f.pattern);
    await this.set({ files: [...new Set([...on, pattern])] });
    return true;
  }

  private async listFiles() {
    const { files } = this.state.draft;
    const own = files.filter(f => !this.auto.some(a => a.pattern === f));
    const more = await Promise.all(own.map(async pattern => ({ pattern, on: true, ...count((await readCatalogs(this.source, { files: [pattern] })).catalogs) })));
    this.state.files = [...this.auto.map(a => ({ ...a, on: !files.length || files.includes(a.pattern) })), ...more];
  }

  /** What the page of the translations would show with these settings. */
  private async check(more = false): Promise<Report | undefined> {
    const now = ++this.checks;
    const r = await checkTranslations(this.source, structuredClone(this.state.draft));
    if (this.closed || now !== this.checks) return undefined;
    const letters = r.rows.filter(x => Object.values(x.cells).some(c => c.letters)).length;
    this.post({
      languages: r.languages, source: r.source, ...(!more && { busy: this.state.data === undefined }),
      summary: { texts: r.rows.length, missing: r.rows.filter(x => x.missing.length).length, absent: r.absent.length, unknown: r.unknown.length, unused: r.rows.filter(x => x.unused).length, letters },
    });
    return r;
  }

  private async findFunctions(report: Report) {
    const search = new FunctionSearch(new Set(report.rows.filter(r => !r.extra.length).map(r => r.key)));
    const own = new Set(report.files);
    let builtin = 0;
    await pool((await this.source.own()).filter(p => CODE.test(p) && !own.has(p)), async path => {
      const text = await this.source.readText(path).catch(() => undefined);
      if (!text) return undefined;
      const uses = findUses(text);
      builtin += uses.length;
      search.add(text, new Set(uses.map(u => u.start)));
      return undefined;
    });
    return { list: search.result(), builtin };
  }

  private async findFonts(report: Report) {
    const own = await this.source.own();
    const { draft } = this.state;
    const files = [...new Set([...own.filter(p => /\.(font|ttf|otf)$/i.test(p)).sort(), ...Object.values(draft.fonts).flat().map(p => '/' + p.replace(/^\/+/, ''))])];
    const wanted = new Map<string, Set<number>>();
    for (const l of report.languages) {
      const texts = new Set<number>();
      for (const r of report.rows) for (const c of lettersIn(r.cells[l]?.text || (l === report.source ? r.source : ''))) texts.add(c.codePointAt(0)!);
      wanted.set(l, texts);
    }
    const lacking: Record<string, Record<string, number>> = {};
    const all = await pool(files, async path => {
      const has = await lettersOf(this.source, path).catch(() => undefined);
      if (!has) return undefined;
      lacking[path] = Object.fromEntries([...wanted].map(([l, texts]) => [l, [...texts].filter(c => !has.has(c)).length]));
      return path;
    });
    const uses = new Map<string, number>();
    await pool(own.filter(p => /\.gui$/i.test(p)), async path => {
      for (const m of ((await this.source.readText(path).catch(() => '')) ?? '').matchAll(/^\s*font: "([^"]+)"/gm)) uses.set(m[1], (uses.get(m[1]) ?? 0) + 1);
      return undefined;
    });
    // The font that most texts have, and for a language it does not know the one that lacks the least.
    const fonts = all.filter(f => /\.font$/i.test(f)).sort((a, b) => (uses.get(b) ?? 0) - (uses.get(a) ?? 0));
    const main = fonts[0];
    const best = new Map(main ? report.languages.map(l => {
      const least = [...fonts].sort((a, b) => lacking[a][l] - lacking[b][l])[0];
      return [l, lacking[least][l] < lacking[main][l] / 2 ? least : main] as const;
    }) : []);
    const often = (f: string) => [...best.values()].filter(b => b === f).length;
    const usual = [...best.values()].sort((a, b) => often(b) - often(a))[0];
    const suggestion: Record<string, string[]> | undefined = usual ? { '*': [usual], ...Object.fromEntries([...best].filter(([, f]) => f !== usual).map(([l, f]) => [l, [f]])) } : undefined;
    return { found: { all, lacking }, suggestion };
  }
}
