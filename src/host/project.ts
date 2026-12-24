import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { ResourceSource } from '../core/resources';
import { Zip } from './zip';
import { layeredDependencies } from '../core/settings';

/** Walks up from a file to the folder with game.project. */
export function findProjectRoot(file: string): string | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'game.project'))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** Project files first, then fetched libraries, then Defold's builtins: the lookup order of the editor. */
export class ProjectSource implements ResourceSource {
  private libraries?: Promise<{ id: string; zip: Zip; prefix: string; dirs: string[] }[]>;
  private builtins?: Promise<Zip | undefined>;
  private listing?: Promise<string[]>;
  private ownFiles?: Promise<string[]>;

  /** Settings files that are built on top of game.project, in this order. They can name other libraries. */
  layers: string[] = [];

  constructor(
    readonly root: string,
    private editorJar?: string,
    /** Lets unsaved editor contents win over the file on disk. */
    private openText?: (file: string) => string | undefined,
  ) {}

  toFile(path: string): string | undefined {
    const file = resolve(this.root, '.' + sep + path.replace(/^\/+/, ''));
    return file.startsWith(this.root + sep) ? file : undefined;
  }
  toResource(file: string): string {
    return '/' + relative(this.root, file).split(sep).join('/');
  }

  /** Takes builtins, descriptions and templates from another Defold. */
  useEditor(jar: string | undefined) {
    this.editorJar = jar;
    this.builtins = undefined;
    this.listing = undefined;
  }
  filesChanged() {
    this.ownFiles = undefined;
    this.listing = undefined;
  }
  librariesChanged() {
    this.libraries = undefined;
    this.listing = undefined;
  }

  /** Gives back the memory of what can be read again, such as the list of the 70,000 files inside Defold. */
  release() {
    this.builtins = this.libraries = this.listing = this.ownFiles = undefined;
  }

  private openLibraries() {
    return (this.libraries ??= (async () => {
      const dir = join(this.root, '.internal', 'lib');
      const archives = (await readdir(dir).catch(() => [])).filter(n => n.endsWith('.zip'));
      const dated = await Promise.all(archives.map(async n => ({ n, time: (await stat(join(dir, n)).catch(() => undefined))?.mtimeMs ?? 0 })));
      const fetched = dated.sort((a, b) => b.time - a.time).map(d => d.n);
      // The names start with a hash of the URL in game.project. Archives of former versions stay in the folder.
      const urls = await this.dependencies();
      const wanted = urls.map(u => fetched.find(n => n.startsWith(createHash('sha1').update(u).digest('hex'))));
      this.unfetched = wanted.includes(undefined);
      // While something is not fetched yet, a former version is better than nothing.
      const names = [...new Set([...wanted.filter(n => n !== undefined), ...(wanted.includes(undefined) ? fetched : [])])];
      const libs = await Promise.all(
        names.map(async n => {
          try {
            const zip = await Zip.open(join(dir, n));
            const project = [...zip.entries.keys()].filter(k => /(^|\/)game\.project$/.test(k)).sort((a, b) => a.length - b.length)[0];
            if (!project) return undefined;
            const text = Buffer.from((await zip.read(project))!).toString('utf8');
            const section = /^\[library\]([^[]*)/m.exec(text)?.[1] ?? '';
            const dirs = [...section.matchAll(/^include_dirs(?:#\d+)?\s*=\s*(.*)$/gm)].flatMap(m => m[1].split(',')).map(s => s.trim().replace(/^\/|\/$/g, '')).filter(Boolean);
            return { id: createHash('sha1').update(n).digest('hex').slice(0, 16), zip, prefix: project.slice(0, -'game.project'.length), dirs };
          } catch {
            return undefined;
          }
        }),
      );
      return libs.filter(l => l !== undefined);
    })());
  }

  /** Addresses of the libraries that a build uses. */
  async dependencies(): Promise<string[]> {
    return layeredDependencies(await Promise.all(['/game.project', ...this.layers].map(async p => Buffer.from((await this.readOwn(p)) ?? '').toString('utf8'))));
  }
  private unfetched = false;
  /** Whether game.project names a library that is not there yet. */
  async needsLibraries(): Promise<boolean> {
    await this.openLibraries();
    return this.unfetched;
  }

  /** Which of the libraries in game.project are there, by URL. */
  async fetched(urls: string[]): Promise<Record<string, boolean>> {
    const names = await readdir(join(this.root, '.internal', 'lib')).catch(() => []);
    return Object.fromEntries(urls.map(u => [u, names.some(n => n.endsWith('.zip') && n.startsWith(createHash('sha1').update(u).digest('hex')))]));
  }
  /** Descriptions of the settings in game.project: from Defold, the project, and its extensions. */
  async settingsMeta(): Promise<string[]> {
    const own = (await this.list(['properties'])).filter(p => p.endsWith('/ext.properties') || p === '/game.properties');
    const defold = (await this.fromEditor(/^com\/dynamo\/bob\/meta\.properties$/)).map(([, d]) => Buffer.from(d).toString('utf8'));
    return [...defold, ...(await Promise.all(own.map(p => this.readText(p)))).filter(t => t !== undefined)];
  }
  /** Files inside the Defold editor. */
  async fromEditor(names: RegExp): Promise<[string, Uint8Array][]> {
    const zip = await this.openBuiltins();
    const out: [string, Uint8Array][] = [];
    for (const n of zip?.entries.keys() ?? []) {
      const data = names.test(n) ? await zip!.read(n) : undefined;
      if (data) out.push([n, data]);
    }
    return out;
  }

  private openBuiltins() {
    return (this.builtins ??= this.editorJar ? Zip.open(this.editorJar).catch(() => undefined) : Promise.resolve(undefined));
  }

  /** A file of the project itself. */
  protected async readOwn(path: string): Promise<Uint8Array | undefined> {
    const file = this.toFile(path);
    return file ? readFile(file).catch(() => undefined) : undefined;
  }
  /** Where a file can be read without asking for its content. */
  onDisk(path: string): string | undefined {
    return this.toFile(path);
  }

  async readBytes(path: string): Promise<Uint8Array | undefined> {
    if (!path || !this.toFile(path)) return undefined;
    const own = await this.readOwn(path);
    if (own) return own;
    const name = path.replace(/^\/+/, '');
    if (name.startsWith('builtins/')) return (await this.openBuiltins())?.read(name);
    for (const lib of await this.openLibraries()) if (lib.dirs.some(d => name.startsWith(d + '/'))) {
      const data = await lib.zip.read(lib.prefix + name);
      if (data) return data;
    }
    return undefined;
  }

  async readHead(path: string, length: number): Promise<Uint8Array | undefined> {
    const file = this.toFile(path);
    const handle = file && path ? await open(file, 'r').catch(() => undefined) : undefined;
    if (!handle) return this.readBytes(path);
    try {
      const data = Buffer.alloc(length);
      return data.subarray(0, (await handle.read(data, 0, length, 0)).bytesRead);
    } catch {
      // For example a folder.
      return undefined;
    } finally {
      await handle.close();
    }
  }

  /** Names the library archive that a file comes from; undefined for files of the project itself. */
  async origin(path: string): Promise<string | undefined> {
    const name = path.replace(/^\/+/, '');
    return (await this.openLibraries()).find(lib => lib.zip.entries.has(lib.prefix + name))?.id;
  }

  async readText(path: string): Promise<string | undefined> {
    const file = this.toFile(path);
    const open = file && this.openText?.(file);
    if (open !== undefined) return open;
    const bytes = await this.readBytes(path);
    return bytes && Buffer.from(bytes).toString('utf8');
  }

  /** The files of the project itself, without those that Defold is told to ignore. */
  own(): Promise<string[]> {
    return (this.ownFiles ??= (async () => {
      const out: string[] = [];
      const ignored = new Set((await readFile(join(this.root, '.defignore'), 'utf8').catch(() => '')).split(/\r?\n/).map(l => l.trim().replace(/\/$/, '')).filter(l => l.startsWith('/')));
      const walk = async (dir: string, prefix: string): Promise<void> => {
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        await Promise.all(
          entries.map(async e => {
            // Hidden folders and build output never hold project resources.
            if (e.name.startsWith('.') || e.name === 'node_modules' || (prefix === '/' && e.name === 'build') || ignored.has(prefix + e.name)) return;
            if (e.isDirectory()) await walk(join(dir, e.name), `${prefix}${e.name}/`);
            else out.push(prefix + e.name);
          }),
        );
      };
      await walk(this.root, '/');
      return out;
    })());
  }

  /** All resource paths with one of the given extensions; an empty list means any. */
  async list(exts: string[]): Promise<string[]> {
    this.listing ??= (async () => {
      const out = [...(await this.own())];
      for (const lib of await this.openLibraries())
        for (const k of lib.zip.entries.keys()) {
          const name = k.startsWith(lib.prefix) ? k.slice(lib.prefix.length) : '';
          if (name && !name.endsWith('/') && lib.dirs.some(d => name.startsWith(d + '/'))) out.push('/' + name);
        }
      for (const k of (await this.openBuiltins())?.entries.keys() ?? []) if (k.startsWith('builtins/') && !k.endsWith('/')) out.push('/' + k);
      return [...new Set(out)].sort();
    })();
    const all = await this.listing;
    return exts.length ? all.filter(p => exts.some(e => p.toLowerCase().endsWith('.' + e))) : all;
  }
}
