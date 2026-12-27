// What Defold: Translations can find out by itself for a new project, and the files of one that starts from nothing.
import { tokens } from './luaTokens';
import { isLanguage, languageOf } from './translations';

export interface FunctionGuess {
  /** A function such as loc.get, or a table of texts such as l10n.text.* */
  name: string;
  /** Places in the code, and how many of them name a text of the translations. */
  calls: number;
  known: number;
  /** Different texts among them. */
  texts: number;
  example: string;
}
interface Tally {
  calls: number;
  known: number;
  texts: Set<string>;
}

/** Of Lua and Defold: they take texts for other reasons. */
const OTHER = /^(require|hash|print|pprint|type|error|assert|tostring|tonumber|pairs|ipairs|select|unpack|pcall|next|(msg|gui|go|sys|string|table|math|io|os|debug|log|logger|json|html5|http|sound|sprite|label|vmath|window|resource|physics|particlefx|render|factory|collectionfactory|collectionproxy|tilemap|model|buffer|image|profiler|crash|font|timer|socket|coroutine)\..*)$/;

/** Looks which calls and tables in the code go with known texts. `add` takes one file after the other. */
export class FunctionSearch {
  private functions = new Map<string, Tally>();
  private tables = new Map<string, Tally>();
  /** journal of journal.title: a table that code can take a text from. */
  private parts = new Set<string>();

  constructor(private keys: Set<string>) {
    for (const k of keys) for (let i = k.indexOf('.'); i > 0; i = k.indexOf('.', i + 1)) this.parts.add(k.slice(0, i));
  }

  /** `seen` are the places that are found without any settings. */
  add(text: string, seen: Set<number>) {
    const all = tokens(text);
    const op = (i: number, t: string) => all[i]?.kind === 'op' && all[i].text === t;
    /** local text = l10n.text: what a name stands for in this file. */
    const alias = new Map<string, string>();
    const count = (by: Map<string, Tally>, name: string, key: string, known: boolean) => {
      let t = by.get(name);
      if (!t) by.set(name, (t = { calls: 0, known: 0, texts: new Set() }));
      t.calls++;
      if (!known) return;
      t.known++;
      t.texts.add(key);
    };
    for (let i = 0; i < all.length; i++) {
      if (all[i].kind !== 'name' || op(i - 1, '.') || op(i - 1, ':') || all[i - 1]?.text === 'function') continue;
      let names = [all[i].text];
      let to = i + 1;
      let method = false;
      // require("view.l10n").text is the text of l10n.
      if (names[0] === 'require' && op(i + 1, '(') && all[i + 2]?.kind === 'string' && op(i + 3, ')') && op(i + 4, '.')) {
        names = [all[i + 2].text.replace(/^.*[./]/, '')];
        to = i + 4;
      }
      while (!method && (op(to, '.') || op(to, ':')) && all[to + 1]?.kind === 'name') {
        method = op(to, ':');
        names.push(all[to + 1].text);
        to += 2;
      }
      const first = alias.get(names[0]);
      const written = names.join('.');
      if (first !== undefined) names = [...first.split('.'), ...names.slice(1)];
      if (all[i - 1]?.text === '=' && all[i - 2]?.kind === 'name' && all[i - 3]?.text === 'local') {
        const name = all[i - 2].text;
        if (!op(to, '(') && all[to]?.kind !== 'string' && names.length > 1 && !method) alias.set(name, names.join('.'));
        else alias.delete(name);
      }
      const arg = op(to, '(') && all[to + 1]?.kind === 'string' && (op(to + 2, ')') || op(to + 2, ',')) ? all[to + 1] : all[to]?.kind === 'string' ? all[to] : undefined;
      if (arg) {
        // A function is known by the name that stands in the code.
        if (!seen.has(arg.start) && !OTHER.test(written)) count(this.functions, written, arg.text, this.keys.has(arg.text));
        continue;
      }
      if (op(to, '(') && !method) continue;
      const path = method ? names.slice(0, -1) : names;
      if (op(to, '=')) continue;
      for (let n = 1; n < path.length; n++) {
        const key = path.slice(n).join('.');
        count(this.tables, path.slice(0, n).join('.'), key, this.keys.has(key) || this.parts.has(key));
      }
    }
  }

  /** Those that likely take texts, the surest first. */
  result(): FunctionGuess[] {
    const list = (by: Map<string, Tally>, end: string) => [...by].filter(([, t]) => t.known && t.known >= t.calls * 0.3).map(([name, t]): FunctionGuess => {
      const texts = [...t.texts];
      return { name: name + end, calls: t.calls, known: t.known, texts: texts.length, example: texts.find(x => /\S\s+\S/.test(x)) ?? texts.find(x => this.keys.has(x)) ?? texts[0] };
    });
    return [...list(this.functions, ''), ...list(this.tables, '.*').filter(t => t.texts > 1)]
      .sort((a, b) => Number(isSureFunction(b)) - Number(isSureFunction(a)) || b.known - a.known || a.name.localeCompare(b.name)).slice(0, 12);
  }
}
/** A name can meet a word of the translations by chance, but not many of them. */
export const isSureFunction = (f: FunctionGuess) => f.known >= f.calls * (/^[^.]+\.\*$/.test(f.name) ? 0.95 : 0.8) && (f.texts > 2 || /\S\s+\S/.test(f.example));

/** Patterns that a translation file can stand for: the language found in its path, or else each part that could name it. */
export function patternsOf(path: string): { pattern: string; lang: string; sure: boolean }[] {
  const at = languageOf(path);
  if (at) return [{ pattern: at.group, lang: at.lang, sure: true }];
  const parts = path.split('/').slice(1);
  return parts.flatMap((part, i) => {
    const last = i === parts.length - 1;
    const base = last ? part.replace(/\.[^.]*$/, '') : part;
    const words = [...base.matchAll(/[A-Za-z]{2,}/g)];
    return words.map(w => {
      const next = [...parts];
      next[i] = part.slice(0, w.index) + '{lang}' + part.slice(w.index + w[0].length);
      return { pattern: '/' + next.join('/'), lang: w[0], sure: false };
    });
  }).reverse();
}

export type Format = 'json' | 'lua' | 'csv' | 'po';
export interface Start {
  format: Format;
  folder: string;
  source: string;
  languages: string[];
}
export interface Starter {
  files: Record<string, string>;
  pattern: string;
  /** How the game takes a text, to copy. */
  code: string;
  /** What else has to be done by hand. */
  notes: string[];
}

export const LANG_LIBRARY = 'https://github.com/Insality/defold-lang';

/** The first files of a project without translations, with one text as an example. Throws when the answers cannot be used. */
export function starter({ format, folder, source, languages }: Start): Starter {
  const base = '/' + folder.trim().split(/[\\/]+/).filter(p => p && p !== '.').join('/');
  if (base === '/' || /(^|\/)\.|[^\w\-./ ]/.test(base)) throw new Error('Name a folder of the project, such as /resources/lang.');
  const all = [...new Set([source, ...languages].map(l => l.trim()).filter(Boolean))];
  const wrong = all.filter(l => !isLanguage(l));
  if (!source.trim() || wrong.length) throw new Error(wrong.length ? `Not a language code: ${wrong.join(', ')}. Use codes such as en, de or pt-BR.` : 'Name the language you write the texts in.');
  const text = (l: string) => (l === source.trim() ? 'Hello!' : '');
  const files: Record<string, string> = {};
  if (format === 'po') {
    const po = (l: string) => `msgid ""\nmsgstr ""\n${l && `"Language: ${l}\\n"\n`}"MIME-Version: 1.0\\n"\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Content-Transfer-Encoding: 8bit\\n"\n\nmsgid "Hello!"\nmsgstr ""\n`;
    files[`${base}/messages.pot`] = po('');
    for (const l of all) files[`${base}/${l}/messages.po`] = po(l);
    return { files, pattern: `${base}/{lang}/messages.po`, code: 'print(_("Hello!"))', notes: ['The game needs a gettext library for Lua, which gives the function _.'] };
  }
  const init = (path: (l: string) => string) => `local lang = require("lang.lang")\n\nlang.init({\n${all.map(l => `\t{ id = "${l}", path = ${path(l)} },\n`).join('')}})\n\nprint(lang.txt("hello"))`;
  const library = `Add the library Defold Lang to the dependencies in game.project: ${LANG_LIBRARY}`;
  const resources = `Add ${base} to Custom Resources in game.project, so that the files come into the game.`;
  if (format === 'csv') {
    files[`${base}/translations.csv`] = `key,${all.join(',')}\nhello,${all.map(text).join(',')}\n`;
    return { files, pattern: `${base}/translations.csv`, code: init(() => `"${base}/translations.csv"`), notes: [library, resources] };
  }
  for (const l of all) files[`${base}/${l}.${format}`] = format === 'json' ? `{\n  "hello": ${JSON.stringify(text(l))}\n}\n` : `return {\n\thello = ${JSON.stringify(text(l))},\n}\n`;
  return format === 'json'
    ? { files, pattern: `${base}/{lang}.json`, code: init(l => `"${base}/${l}.json"`), notes: [library, resources] }
    : { files, pattern: `${base}/{lang}.lua`, code: init(l => `require("${base.slice(1).replace(/\//g, '.')}.${l}")`), notes: [library] };
}
