// A script gives a text the font of the language with gui.set_font. That fails when the GUI does not list the font.
import { scan } from '../core/refs';
import { all, parse, str } from '../core/textproto';
import { pool, TextSource } from './translations';

export interface GuiFonts {
  path: string;
  /** Fonts of the languages that it does not list, and who needs them. */
  missing: { font: string; languages: string[] }[];
  /** Collections and game objects that it is in. */
  users: string[];
  /** Where its fonts are listed. */
  offset: number;
}

const absolute = (p: string) => '/' + p.replace(/^\/+/, '');

/** GUIs with the font of one language, but not with those of all others. */
export async function checkGuiFonts(source: TextSource, fonts: Record<string, string[]>): Promise<{ found: GuiFonts[]; unreadable: string[] }> {
  // The first font of a language is the wanted one. Others stand in for it without being listed.
  const wanted = new Map<string, string[]>();
  for (const [lang, [first]] of Object.entries(fonts)) if (first && /\.font$/i.test(first)) wanted.set(absolute(first), [...(wanted.get(absolute(first)) ?? []), lang]);
  if (wanted.size < 2) return { found: [], unreadable: [] };

  const read = (path: string) => source.readText(path).catch(() => undefined);
  const users = new Map<string, Set<string>>();
  await pool((await source.own()).filter(p => /\.(collection|go)$/i.test(p)), async path => {
    for (const { target } of scan(path, (await read(path)) ?? '')) if (/\.gui$/i.test(target)) users.set(target, (users.get(target) ?? new Set()).add(path));
    return undefined;
  });

  const unreadable = new Set<string>();
  const known = new Map<string, Promise<{ fonts: string[]; templates: string[]; offset: number } | undefined>>();
  const gui = (path: string) => {
    let g = known.get(path);
    if (!g) known.set(path, (g = read(path).then(text => {
      if (text === undefined) throw new Error('Not found');
      const m = parse(text);
      const lists = all(m, 'fonts');
      const templates = all(m, 'nodes').filter(n => str(n.msg, 'type') === 'TYPE_TEMPLATE').map(n => str(n.msg, 'template')).filter(t => t);
      return { fonts: lists.map(f => str(f.msg, 'font')), templates, offset: lists[0]?.start ?? 0 };
    }).catch(() => void unreadable.add(path))));
    return g;
  };
  const found = await pool([...users.keys()].sort(), async (path): Promise<GuiFonts | undefined> => {
    // The build merges the fonts of templates into the GUI that uses them, so only the whole counts.
    const has = new Set<string>();
    const seen = new Set([path]);
    for (const p of seen) {
      const g = await gui(p);
      // What an unread file lists is not known.
      if (!g) return undefined;
      for (const f of g.fonts) has.add(f);
      for (const t of g.templates) seen.add(t);
    }
    const missing = [...wanted].filter(([f]) => !has.has(f)).map(([font, languages]) => ({ font, languages }));
    // One with none of these fonts, such as a debug page, is not translated.
    if (!missing.length || missing.length === wanted.size) return undefined;
    return { path, missing, users: [...users.get(path)!].sort(), offset: (await gui(path))!.offset };
  });
  return { found, unreadable: [...unreadable].sort() };
}
