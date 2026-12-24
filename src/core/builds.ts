// game.builds: named sets of settings files, for builds of the same game for several stores or platforms.
//
//   [web]
//   use = game.project.web
//
//   [web debug]
//   use = web, game.project.web.debug
//   project.revision = ${REVISION:-dev}
//
// `use` names files and other sets, applied from left to right on top of game.project; later ones win.
// Any key with a dot is a setting of the set itself, applied after what it uses.

export const BUILDS = '/game.builds';

export interface BuildSet {
  name: string;
  line: number;
  use: { text: string; line: number; start: number }[];
  values: { category: string; key: string; value: string; line: number }[];
}
export interface Problem {
  line: number;
  message: string;
  /** Columns of the word that is wrong; the whole line without them. */
  start?: number;
  end?: number;
}
/** A settings file, or settings written in the set itself. */
export type Layer = { path: string } | { set: string; text: string };

export function parseBuilds(text: string): { sets: BuildSet[]; problems: Problem[] } {
  const sets: BuildSet[] = [];
  const problems: Problem[] = [];
  text.split(/\r?\n/).forEach((l, line) => {
    const t = l.trim();
    if (!t || t.startsWith('#') || t.startsWith(';')) return;
    const head = /^\[(.*)\]$/.exec(t);
    if (head) {
      const name = head[1].trim();
      if (!name || name.includes(',')) problems.push({ line, message: 'A set needs a name without commas' });
      else if (sets.some(s => s.name === name)) problems.push({ line, message: `There are two sets named ${name}` });
      return void sets.push({ name, line, use: [], values: [] });
    }
    const [, key, value] = /^([^=]+?)\s*=\s*(.*)$/.exec(t) ?? [];
    const set = sets[sets.length - 1];
    if (!key) problems.push({ line, message: 'Expected [name], use = …, or a setting such as project.title = …' });
    else if (!set) problems.push({ line, message: 'This belongs to no set. Start one with [name]' });
    else if (key === 'use') {
      let at = l.indexOf('=') + 1;
      for (const part of l.slice(at).split(',')) {
        if (part.trim()) set.use.push({ text: part.trim(), line, start: at + part.search(/\S/) });
        at += part.length + 1;
      }
    } else if (!/^[^.\s]+\.\S+$/.test(key)) problems.push({ line, message: `Unknown key ${key}. Settings are written with their category, such as project.title` });
    else set.values.push({ category: key.slice(0, key.indexOf('.')), key: key.slice(key.indexOf('.') + 1), value, line });
  });
  return { sets, problems };
}

export const filePath = (text: string) => '/' + text.replace(/^\/+/, '');

/** `${NAME}` and `${NAME:-otherwise}`. */
function fill(value: string, env: Record<string, string | undefined>, absent: (name: string) => void): string {
  return value.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name: string, other?: string) => {
    const v = env[name] || other;
    if (v === undefined) absent(name);
    // A line break would start another setting.
    return (v ?? '').replace(/[\r\n]+/g, ' ');
  });
}

/** What a set applies on top of game.project, in order. */
export function resolveSet(text: string, name: string, exists: (path: string) => boolean, env: Record<string, string | undefined> = {}): { layers: Layer[]; problems: Problem[] } {
  const { sets } = parseBuilds(text);
  const layers: Layer[] = [];
  const problems: Problem[] = [];
  const add = (key: string, layer: Layer) => {
    // Applied twice is the same as applied last.
    const at = layers.findIndex(l => ('path' in l ? l.path : `[${l.set}]`) === key);
    if (at >= 0) layers.splice(at, 1);
    layers.push(layer);
  };
  const visit = (set: BuildSet, inside: string[]) => {
    for (const { text: item, line, start } of set.use) {
      const place = { line, start, end: start + item.length };
      const other = sets.find(s => s.name === item);
      if (other && [...inside, set.name].includes(item)) problems.push({ ...place, message: `${item} uses itself${item === set.name ? '' : ` through ${set.name}`}` });
      else if (other) visit(other, [...inside, set.name]);
      else if (filePath(item) === '/game.project') continue; // It is always the first.
      else if (item.split('/').includes('..')) problems.push({ ...place, message: `${item} is outside of the project` });
      else if (!exists(filePath(item))) problems.push({ ...place, message: `There is no set and no file named ${item}` });
      else add(filePath(item), { path: filePath(item) });
    }
    if (!set.values.length) return;
    const byCategory = new Map<string, string[]>();
    for (const v of set.values) {
      const value = fill(v.value, env, n => problems.push({ line: v.line, message: `The environment variable ${n} is not set. \${${n}:-value} gives one for that case` }));
      byCategory.set(v.category, [...(byCategory.get(v.category) ?? []), `${v.key} = ${value}`]);
    }
    add(`[${set.name}]`, { set: set.name, text: [...byCategory].map(([c, lines]) => `[${c}]\n${lines.join('\n')}\n`).join('') });
  };
  const set = sets.find(s => s.name === name);
  if (set) visit(set, []);
  else problems.push({ line: 0, message: `There is no set named ${name} in game.builds` });
  return { layers, problems };
}

/** Everything wrong in the file. Variables may be known only to a build server, so they are no mistake here. */
export function checkBuilds(text: string, exists: (path: string) => boolean): Problem[] {
  const { sets, problems } = parseBuilds(text);
  const env = new Proxy({}, { get: () => 'x' });
  const all = [...problems, ...sets.flatMap(s => resolveSet(text, s.name, exists, env).problems)];
  return all.filter((p, i) => all.findIndex(o => o.line === p.line && o.start === p.start) === i).sort((a, b) => a.line - b.line);
}

export const setText = (name: string, files: string[]) => `[${name}]\nuse = ${files.map(f => f.replace(/^\/+/, '')).join(', ')}\n`;

/** Adds a set at the end. */
export function addSet(text: string, name: string, files: string[]): string {
  if (!name.trim() || /[[\],\r\n]/.test(name)) throw new Error('A set needs a name without commas and brackets');
  if (parseBuilds(text).sets.some(s => s.name === name.trim())) throw new Error(`There is already a set named ${name.trim()}`);
  return `${text.trimEnd()}${text.trim() ? '\n\n' : ''}${setText(name.trim(), files)}`;
}

/** Sets from the calls of Bob in a Makefile: one for every different list of `--settings`, named like its target. */
export function setsFromMakefile(make: string, exists: (path: string) => boolean): { text: string; count: number; absent: string[] } {
  const found = new Map<string, { names: string[]; files: string[] }>();
  const absent = new Set<string>();
  let target = '';
  for (const l of make.replace(/\\\r?\n/g, ' ').split(/\r?\n/)) {
    const head = /^([\w.\-/]+)\s*:(?!=)/.exec(l);
    if (head) target = head[1];
    if (!target || /^\s*#/.test(l)) continue;
    // Several programs on one line are separate builds.
    for (const call of l.split(/&&|\|\||;/)) {
      const all = [...call.matchAll(/--settings[\s=]+["']?([^\s"']+)/g)].map(m => filePath(m[1].replace(/^\.\//, '')));
      if (!all.length || all.some(f => /[$%]/.test(f))) continue;
      const files = all.filter(f => f !== '/game.project' && (exists(f) || (absent.add(f.slice(1)), false)));
      if (!files.length) continue;
      const set = found.get(files.join()) ?? { names: [], files };
      if (!set.names.includes(target)) set.names.push(target);
      found.set(files.join(), set);
    }
  }
  const used = new Set<string>();
  const text = [...found.values()].map(({ names, files }) => {
    let name = names.find(n => !used.has(n)) ?? names[0];
    for (let i = 2; used.has(name); i++) name = `${names[0]} ${i}`;
    used.add(name);
    const also = names.slice(1).filter(n => n !== name);
    return (also.length ? `# Also: ${also.join(', ')}\n` : '') + setText(name, files);
  }).join('\n');
  const note = absent.size ? `# Left out, because they are not in the project: ${[...absent].join(', ')}.\n# If a script writes them for a build, a set can have such settings itself, as in\n#   project.revision = \${REVISION:-dev}\n\n` : '';
  return { text: text && note + text, count: found.size, absent: [...absent] };
}
