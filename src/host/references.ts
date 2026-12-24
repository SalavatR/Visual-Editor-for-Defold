import { baseName } from '../core/atlas';
import { brokenNames, oldNames, Problem, renameNames } from '../core/names';
import { Resources, ResourceSource } from '../core/resources';
import { broken, canRefer, Move, Ref, retarget, scan } from '../core/refs';

export interface RefSource extends Pick<ResourceSource, 'readBytes'> {
  /** Files of the project itself, without libraries and builtins. */
  own(): Promise<string[]>;
  list(exts: string[]): Promise<string[]>;
  readText(path: string): Promise<string | undefined>;
}
export interface FileRefs {
  path: string;
  text: string;
  refs: Ref[];
}
export interface FileProblems {
  path: string;
  text: string;
  problems: Problem[];
}
export interface FileEdits {
  path: string;
  text: string;
  edits: { start: number; end: number; text: string }[];
}
export interface Watch {
  cancelled?(): boolean;
  progress?(done: number, all: number): void;
}

/** Reads the project on request; nothing is kept in memory or watched in between. */
async function each<T>(source: RefSource, visit: (path: string, text: string) => T | undefined | Promise<T | undefined>, watch: Watch = {}, wanted: (path: string) => boolean = () => true): Promise<T[]> {
  const files = (await source.own()).filter(p => canRefer(p) && wanted(p));
  const out: (T | undefined)[] = [];
  let next = 0;
  const worker = async () => {
    while (next < files.length && !watch.cancelled?.()) {
      const i = next++;
      const text = await source.readText(files[i]).catch(() => undefined);
      // Editors leave the byte order mark out of their positions.
      if (text !== undefined) out[i] = await visit(files[i], text.replace(/^\uFEFF/, ''));
      if (i % 200 === 0) watch.progress?.(i, files.length);
    }
  };
  await Promise.all(Array.from({ length: 24 }, worker));
  return out.filter(o => o !== undefined);
}

/** A quick test that spares most files the full reading. */
function mentions(paths: string[]): (text: string) => boolean {
  const names = paths.map(p => p.slice(p.lastIndexOf('/') + 1).replace(/\.[^.]*$/, ''));
  // Such names can be written in another way.
  if (names.some(n => /[^\x20-\x7e]/.test(n) || !n)) return () => true;
  return text => names.some(n => text.includes(n));
}

/** Everything that uses a file, or anything inside a folder. */
export function findReferences(source: RefSource, path: string, watch?: Watch): Promise<FileRefs[]> {
  const likely = mentions([path]);
  return each(source, (file, text) => {
    if (!likely(text)) return undefined;
    const refs = scan(file, text).filter(r => r.target === path || r.target.startsWith(path + '/'));
    return refs.length ? { path: file, text, refs } : undefined;
  }, watch);
}

const IMAGE = /\.(png|jpe?g|webp)$/i;
/** The edits that turn one text into the other, line by line where that is possible. */
export function changesOf(from: string, to: string): FileEdits['edits'] {
  const [a, b] = [from.split('\n'), to.split('\n')];
  if (a.length !== b.length) return [{ start: 0, end: from.length, text: to }];
  let at = 0;
  return a.flatMap((old, i) => {
    const start = at;
    at += old.length + 1;
    return old === b[i] ? [] : [{ start, end: start + old.length, text: b[i] }];
  });
}

/** Code and skeletons that still use the former names of images. Paths are those after the move. */
export async function findOldNames(source: RefSource, moves: Move[], watch?: Watch): Promise<FileProblems[]> {
  const names = moves.filter(m => IMAGE.test(m.from) && baseName(m.from) !== baseName(m.to)).map(m => baseName(m.from));
  if (!names.length) return [];
  const res = new Resources(source);

  return each(source, async (path, text) => {
    const problems = await oldNames(res, path, text, names);
    return problems.length ? { path, text, problems } : undefined;
  }, watch);
}

/** The changes that keep all references right when files move. Paths are those before the move. */
export function planMoves(source: RefSource, moves: Move[], watch?: Watch): Promise<FileEdits[]> {
  const likely = mentions(moves.map(m => m.from));
  const travels = (file: string) => moves.some(m => file === m.from || file.startsWith(m.from + '/'));
  // An image gives its name to the animation that shows it.
  const images = moves.filter(m => IMAGE.test(m.from) && baseName(m.from) !== baseName(m.to));
  const res = new Resources(source);
  return each(source, async (file, text) => {
    if (!likely(text) && !travels(file)) return undefined;
    const names = images.length ? await renameNames(res, file, text, images) : text;
    const edits = scan(file, names).flatMap(ref => {
      const to = retarget(file, names, ref, moves);
      return to === undefined ? [] : [{ start: ref.start, end: ref.end, text: to }];
    });
    if (names !== text) return { path: file, text, edits: changesOf(text, edits.reduceRight((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), names)) };
    return edits.length ? { path: file, text, edits } : undefined;
  }, watch);
}

/** Files that are named but missing, and animations that are not in their atlas or skeleton. */
export async function findBroken(source: RefSource, watch?: Watch): Promise<FileProblems[]> {
  const known = new Set(await source.list([]));
  // Its own cache, so that the atlases and skeletons of the project do not stay in memory.
  const res = new Resources(source);
  return each(source, async (path, text) => {
    const missing = broken(path, text, p => known.has(p)).map(r => ({ start: r.start, end: r.end, message: `File not found: ${r.target}` }));
    const problems = [...missing, ...(await brokenNames(res, path, text))].sort((a, b) => a.start - b.start);
    return problems.length ? { path, text, problems } : undefined;
  }, watch);
}

/** Turns offsets into lines and columns, counting line ends the way VS Code does. */
export function lineIndex(text: string): (offset: number) => [number, number] {
  const starts = [0];
  for (const m of text.matchAll(/\r\n|\r|\n/g)) starts.push(m.index + m[0].length);
  return offset => {
    let a = 0;
    let b = starts.length - 1;
    while (a < b) {
      const mid = (a + b + 1) >> 1;
      if (starts[mid] <= offset) a = mid;
      else b = mid - 1;
    }
    return [a, offset - starts[a]];
  };
}

/** Remembers what every file names, for many searches in a row. Someone has to tell which files change. */
export class References {
  private targets = new Map<string, string[]>();
  /** Every name once, as a copy: a piece of a text would keep the whole text in memory. */
  private names = new Map<string, string>();
  private own(name: string): string {
    let copy = this.names.get(name);
    if (copy === undefined) this.names.set((copy = Buffer.from(name, 'utf16le').toString('utf16le')), copy);
    return copy;
  }
  /** What changed while files were being read. */
  private meanwhile: string[] = [];
  private reading: Promise<unknown> = Promise.resolve();
  constructor(private source: RefSource) {}

  /** A file, or a folder with everything in it, is to be read again. */
  drop(path: string) {
    this.meanwhile.push(path);
    for (const file of this.targets.keys()) if (isIn(file, path)) this.targets.delete(file);
  }
  /** The files that name this one, or anything in this folder. */
  users(path: string): Promise<string[]> {
    const next = this.reading.then(() => this.find(path));
    this.reading = next.catch(() => {});
    return next;
  }
  private async find(path: string): Promise<string[]> {
    this.meanwhile = [];
    const now = new Map(this.targets);
    await each(this.source, (file, text) => {
      const names = [...new Set(scan(file, text).map(r => this.own(r.target)))];
      now.set(file, names);
      if (!this.meanwhile.some(p => isIn(file, p))) this.targets.set(file, names);
      return undefined;
    }, {}, file => !now.has(file));
    const out: string[] = [];
    for (const file of await this.source.own()) if (now.get(file)?.some(t => t === path || t.startsWith(path + '/'))) out.push(file);
    return out;
  }
}
/** Upper and lower case are the same file on most systems. */
const isIn = (file: string, path: string) => {
  const [f, p] = [file.toLowerCase(), path.toLowerCase()];
  return f === p || f.startsWith(p + '/');
};

/** Types whose content goes into the files of the same type that use them. */
const MERGED = /\.(collection|gui)$/;
/** Types that Bob builds on their own. */
const BUILT = /\.(collection|gui|go|script|gui_script|render_script|lua|atlas|tilesource|tileset|tilemap|tilegrid|tpatlas|material|compute|font|particlefx|input_binding|render|render_target|spinescene|spinemodel|rivescene|rivemodel|model|mesh|buffer|label|sprite|sound|camera|factory|collectionfactory|collectionproxy|collisionobject|ogg|wav|opus)$/;
const PACKED = /\.(atlas|tilesource|tpatlas|font)$/;

/** The files to build again after others have changed, such as the atlas of an image. */
export async function affected(source: RefSource, changed: string[], references = new References(source)): Promise<string[]> {
  const out = new Set<string>();
  const seen = new Set(changed);
  const queue = [...changed];
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    if (BUILT.test(path)) out.add(path);
    if (BUILT.test(path) && !MERGED.test(path)) continue;
    const users = (await references.users(path)).filter(p => !MERGED.test(path) || p.endsWith(path.slice(path.lastIndexOf('.'))));
    // An image that is used without an atlas is a texture of its own.
    if (/\.(png|jpe?g|webp)$/i.test(path) && users.some(u => !PACKED.test(u))) out.add(path);
    for (const u of users) if (!seen.has(u) && u !== '/game.project') seen.add(u), queue.push(u);
  }
  return [...out].sort();
}
