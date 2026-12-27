// Finds the places where one project file names another, and rewrites them after a move.
import { ROOT_TYPES } from './schema';

export interface Ref {
  /** Span of the name itself, without quotes. */
  start: number;
  end: number;
  /** The project path it stands for, such as `/main/hero.go`. */
  target: string;
  /**
   * path: as written. compiled: with the `c` that build output has. module: `require`.
   * relative: a shader include next to the file. bare: a path without the first slash.
   */
  kind: 'path' | 'compiled' | 'module' | 'relative' | 'bare';
}
export interface Move {
  from: string;
  to: string;
}

const LUA = new Set(['lua', 'script', 'gui_script', 'render_script', 'editor_script']);
const SHADERS = new Set(['vp', 'fp', 'cp', 'glsl']);
const OTHERS = 'tilegrid tpatlas tpinfo spinemodel spinescene rivemodel rivescene mesh buffer render render_target compute appmanifest texture_profiles display_profiles gamepads label sprite sound camera factory collectionfactory collectionproxy collisionobject model ambient_light directional_light point_light spot_light';
const READ = new Set([...Object.keys(ROOT_TYPES), ...LUA, ...SHADERS, ...OTHERS.split(' ')]);
const ASSETS = 'png jpg jpeg webp ogg wav opus ttf otf fnt glb gltf dae bin json spinejson skel riv animationset skeleton';
const KNOWN = new Set([...READ, ...ASSETS.split(' ')]);

const ext = (path: string) => /\.([^./]*)$/.exec(path)?.[1].toLowerCase() ?? '';
export const isLua = (path: string) => LUA.has(ext(path));
/** Files that can name other files. */
export const canRefer = (path: string) => path === '/game.project' || READ.has(ext(path));

/** Names with other than ASCII letters are stored as the octal codes of their bytes. */
function decode(raw: string): string {
  if (!raw.includes('\\')) return raw;
  const bytes = Buffer.from(raw.replace(/\\+([0-7]{3})/g, (_, o) => `\0${String.fromCharCode(parseInt(o, 8))}`), 'latin1');
  const out: number[] = [];
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== 0) out.push(bytes[i]);
  return Buffer.from(out).toString('utf8');
}

export function join(dir: string, name: string): string {
  const parts: string[] = [];
  for (const p of `${dir}/${name}`.split('/')) p === '..' ? parts.pop() : p && p !== '.' && parts.push(p);
  return '/' + parts.join('/');
}
const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/'));

/** Every place in a file that names another file. `file` is its own path. */
export function scan(file: string, text: string): Ref[] {
  const out: Ref[] = [];
  const lua = isLua(file);
  const add = (start: number, raw: string, compiled: boolean) => {
    const path = decode(raw);
    const e = ext(path);
    const source = compiled && !KNOWN.has(e) && e.endsWith('c') && KNOWN.has(e.slice(0, -1));
    out.push({ start, end: start + raw.length, target: source ? path.slice(0, -1) : path, kind: source ? 'compiled' : 'path' });
  };
  if (file === '/game.project') {
    for (const line of text.matchAll(/^([ \t]*([\w.#-]+)[ \t]*=)(.*)$/gm)) {
      let at = line.index + line[1].length;
      for (const part of line[3].split(',')) {
        const raw = part.trim();
        const start = at + part.indexOf(raw);
        at += part.length + 1;
        if (raw.startsWith('/')) add(start, raw.replace(/(.)\/$/, '$1'), true);
        else if (raw && /^(custom|bundle)_resources/.test(line[2])) out.push({ start, end: start + raw.replace(/\/$/, '').length, target: '/' + raw.replace(/\/$/, ''), kind: 'bare' });
      }
    }
    return out;
  }
  for (const m of text.matchAll(/["'](\/(?:[^"'\\\r\n]|\\+[0-7]{3}){1,400}\.[A-Za-z]\w*)(?=\\*["'])/g)) add(m.index + 1, m[1], lua);
  if (lua)
    for (const m of text.matchAll(/\brequire\b[\s(,]*(["'])([\w./-]+)\1/g)) {
      const start = m.index + m[0].length - 1 - m[2].length;
      out.push({ start, end: start + m[2].length, target: '/' + m[2].replace(/^\//, '').replaceAll('.', '/') + '.lua', kind: 'module' });
    }
  if (SHADERS.has(ext(file)))
    for (const m of text.matchAll(/#include\s+(["<])([^/"<>\r\n][^"<>\r\n]*)[">]/g)) {
      const start = m.index + m[0].length - 1 - m[2].length;
      out.push({ start, end: start + m[2].length, target: join(dirOf(file), m[2]), kind: 'relative' });
    }
  return out.sort((a, b) => a.start - b.start);
}

/** Where a path is after the moves; a moved folder takes everything in it along. */
export function moved(path: string, moves: Move[]): string {
  let best: Move | undefined;
  for (const m of moves) if ((path === m.from || path.startsWith(m.from + '/')) && m.from.length > (best?.from.length ?? -1)) best = m;
  return best ? best.to + path.slice(best.from.length) : path;
}

/** What to write in place of a reference after the moves, or undefined when it stays right. */
export function retarget(file: string, text: string, ref: Ref, moves: Move[]): string | undefined {
  const target = moved(ref.target, moves);
  const old = text.slice(ref.start, ref.end);
  if (ref.kind === 'relative') {
    const home = dirOf(moved(file, moves));
    if (join(home, old) === target) return undefined;
    // Next to the file or below it stays relative.
    return target.startsWith(home + '/') ? target.slice(home.length + 1) : target;
  }
  if (target === ref.target) return undefined;
  if (ref.kind === 'compiled') return target + 'c';
  if (ref.kind === 'bare') return target.slice(1);
  if (ref.kind === 'module') {
    if (!target.endsWith('.lua')) return undefined;
    const name = target.slice(1, -4);
    return old.includes('/') ? (old.startsWith('/') ? '/' : '') + name : name.replaceAll('/', '.');
  }
  return target;
}

/** Modules that come with the engine or with Lua. */
const BUILTIN = /^\/(string|table|math|io|os|debug|coroutine|package|bit|ffi|jit|socket|mime|ltn12|_G)(\/|\.lua$)/;

/** References to files that do not exist. Names that only look like files are left out. */
export function broken(file: string, text: string, exists: (path: string) => boolean): Ref[] {
  const lua = isLua(file);
  const comment = lua ? '--' : SHADERS.has(ext(file)) ? '//' : '#';
  return scan(file, text).filter(r => {
    if (exists(r.target) || r.kind === 'bare') return false;
    if (r.kind === 'module' && BUILTIN.test(r.target)) return false;
    if (/[%*$]/.test(r.target) || !KNOWN.has(ext(r.target))) return false;
    // Code makes up names for resources that it creates itself.
    if (lua && r.kind === 'compiled') return false;
    const line = text.slice(text.lastIndexOf('\n', r.start - 1) + 1, r.start);
    return !line.includes(comment);
  });
}
