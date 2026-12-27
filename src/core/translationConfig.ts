// translations.config.json: settings and marks of Defold: Translations that a team shares through Git.

/** A file may have several entries, and an entry more properties: a build script of the project can use them. */
export interface TextsOfFile {
  file: string;
  fields: string[];
  [more: string]: unknown;
}

export interface TranslationSettings {
  /** Patterns such as /locale/{lang}/*.po. Empty: files are found by themselves. */
  files: string[];
  sourceLanguage: string;
  functions: string[];
  /** Data files that hold texts, and the paths they are at. */
  texts: TextsOfFile[];
  /** Fonts of a language, or of all others under *: the wanted one, then those that stand in for it. */
  fonts: Record<string, string[]>;
}

/** Next to game.project. */
export const CONFIG = '/translations.config.json';

/** A finding that is fine as it is. The text is part of it: when it changes, it is looked at anew. */
export interface Mark {
  file: string;
  context?: string;
  key: string;
  lang?: string;
  issue: string;
  text?: string;
}
export const markId = (m: Mark) => JSON.stringify([m.file, m.context ?? '', m.key, m.lang ?? '', m.issue, m.text ?? '']);
export function markOfId(id: string): Mark | undefined {
  try {
    const [file, context, key, lang, issue, text] = JSON.parse(id) as string[];
    return { file, ...(context && { context }), key, ...(lang && { lang }), issue, ...(text && { text }) };
  } catch {
    return undefined;
  }
}

type Raw = Record<string, unknown>;
const object = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.filter(x => typeof x === 'string') : []);

/** Takes what is usable from settings written by hand; what is not there stays out. */
export function readSettings(raw: Raw): Partial<TranslationSettings> {
  return {
    ...(raw.files !== undefined && { files: strings(raw.files) }),
    ...(typeof raw.sourceLanguage === 'string' && { sourceLanguage: raw.sourceLanguage }),
    ...(raw.functions !== undefined && { functions: strings(raw.functions) }),
    ...(Array.isArray(raw.texts) && { texts: raw.texts.filter(object).filter(t => typeof t.file === 'string').map(t => ({ ...t, file: t.file as string, fields: strings(t.fields) })) }),
    ...(object(raw.fonts) && { fonts: Object.fromEntries(Object.entries(raw.fonts).map(([l, list]) => [l, strings(list)])) }),
  };
}

const absolute = (p: string) => '/' + p.replace(/^\/+/, '');
export const fieldsOf = (texts: TextsOfFile[], file: string) => texts.filter(t => absolute(t.file) === absolute(file)).flatMap(t => t.fields);
/** Sets the paths of a file. What was there stays in its entry, what is new goes to the first. */
export function chooseFields(texts: TextsOfFile[], file: string, fields: string[]): TextsOfFile[] {
  const before = fieldsOf(texts, file);
  let added = fields.filter(f => !before.includes(f));
  const out = texts.flatMap(t => {
    if (absolute(t.file) !== absolute(file)) return [t];
    const next = [...t.fields.filter(f => fields.includes(f)), ...added];
    added = [];
    return next.length ? [{ ...t, fields: next }] : [];
  });
  return added.length ? [...out, { file, fields: added }] : out;
}

export interface Config {
  settings: Partial<TranslationSettings>;
  /** Ids of the marks. */
  fine: string[];
  raw: Raw;
}
/** Undefined when the file is broken, for example by a merge conflict. */
export function parseConfig(text: string): Config | undefined {
  try {
    const raw: unknown = JSON.parse(text.replace(/^\uFEFF/, '') || '{}');
    if (!object(raw)) return undefined;
    const marks = (Array.isArray(raw.fine) ? raw.fine : []).filter(object).filter(m => ['file', 'key', 'issue'].every(k => typeof m[k] === 'string'));
    return { settings: readSettings(raw), fine: marks.map(m => markId(m as unknown as Mark)), raw };
  } catch {
    return undefined;
  }
}

/** The text of the file. Every mark has its own line, in a fixed order, so that Git merges those of several people. */
export function writeConfig(raw: Raw, settings: Partial<TranslationSettings>, fine: string[]): string {
  const rest: Raw = { ...raw, ...settings };
  delete rest.fine;
  for (const k of Object.keys(rest)) if (rest[k] === undefined) delete rest[k];
  const marks = [...new Set(fine)].sort().map(markOfId).filter(m => m !== undefined);
  const head = JSON.stringify(rest, undefined, 2).slice(0, -1).trimEnd();
  return `${head}${Object.keys(rest).length ? ',' : ''}\n  "fine": [${marks.map(m => `\n    ${JSON.stringify(m)}`).join(',')}${marks.length ? '\n  ' : ''}]\n}\n`;
}
