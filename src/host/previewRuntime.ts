import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { FontJob, SceneText, ShaderJob, TextJob } from '../core/material';
import type { HullJob } from '../core/tiles';
import type { DefoldInstall } from './defold';
import { JavaHelper, Launch } from './javaHelper';

/** Goes up when the answers of the helper change. */
const VERSION = 2;
const DAY = 864e5;

/** Answers kept on disk, so that a scene seen before needs no Java. */
class Store {
  private tidied = false;
  constructor(private dir: string, private salt: string) {}

  async get(parts: (string | Uint8Array)[], make: () => Promise<Uint8Array>): Promise<Uint8Array> {
    const hash = createHash('sha256').update(this.salt);
    for (const p of parts) hash.update(`${p.length}:`).update(p);
    const file = join(this.dir, hash.digest('hex'));
    try {
      const data = gunzipSync(await readFile(file));
      const now = new Date();
      utimes(file, now, now).catch(() => {});
      return data;
    } catch {
      // Not there yet, or damaged.
    }
    const data = await make();
    await mkdir(this.dir, { recursive: true }).then(() => writeFile(file, gzipSync(data, { level: 1 }))).catch(() => {});
    if (!this.tidied) void this.tidy();
    return data;
  }
  /** Drops what was not used for a month, and the oldest when there is much. */
  private async tidy() {
    this.tidied = true;
    const files = await Promise.all((await readdir(this.dir).catch(() => [])).map(async name => {
      const s = await stat(join(this.dir, name)).catch(() => undefined);
      return { name, size: s?.size ?? 0, at: s?.mtimeMs ?? 0 };
    }));
    let total = 0;
    for (const f of files.sort((a, b) => b.at - a.at)) if ((total += f.size) > 64e6 || Date.now() - f.at > 30 * DAY) await rm(join(this.dir, f.name), { force: true });
  }
}
const ALIGN = (pivot: string) => [/W$/.test(pivot) ? 0 : /E$/.test(pivot) ? 2 : 1, /_N/.test(pivot) ? 0 : /_S/.test(pivot) ? 2 : 1];

/** Compiles shaders for WebGL and lays out text, with the classes of the installed Defold. */
export class PreviewRuntime extends JavaHelper {
  private shaders = new Map<string, Promise<string>>();
  private store: Store;

  constructor(defold: DefoldInstall | undefined, storage: string, classes: string) {
    super(defold, storage, classes, 'The preview helper');
    this.store = this.results(defold);
  }
  /** What every Defold calculated is kept apart. */
  private results = (defold: DefoldInstall | undefined) => new Store(join(this.storage, 'previews'), `${VERSION} ${defold?.jar}`);
  use(defold: DefoldInstall | undefined) {
    this.store = this.results(defold);
    this.shaders.clear();
    super.use(defold);
  }
  protected async prepare(): Promise<Launch> {
    return { main: 'PreviewBridge', args: [], options: ['-Dfile.encoding=UTF-8'], classPath: [] };
  }

  /** The source as WebGL 2 takes it. Fails with what the compiler says. */
  shader(job: ShaderJob): Promise<string> {
    const key = JSON.stringify([job.path, job.pages, job.text]);
    let p = this.shaders.get(key);
    if (!p) {
      p = this.store.get(['shader', job.path, job.text, String(job.pages)], () => this.lines(this.request(['shader', job.path, job.text, job.path.endsWith('.vp') ? 'vp' : 'fp', { int: job.pages }]))).then(d => Buffer.from(d).toString('utf8'));
      this.shaders.set(key, p);
      if (this.shaders.size > 100) this.shaders.delete(this.shaders.keys().next().value!);
      // The program may just have been stopped: ask again next time.
      p.catch(e => /stopped/.test((e as Error).message) && this.shaders.delete(key));
    }
    return p;
  }
  text(job: TextJob): Promise<Uint8Array> {
    const { path, description, font, image, imagePath, text, width, scale, colors, style, markup, effects } = job;
    return this.lines(this.request(['text', path, description, font, imagePath, image ?? new Uint8Array(), text, { float: width }, { float: scale }, ...colors.flat().map(float => ({ float })), style, { int: markup ? 1 : 0 }, { int: effects ? 1 : 0 }]));
  }
  /** All texts of a scene in one font. */
  texts(job: FontJob, items: SceneText[]): Promise<Uint8Array> {
    const { path, description, font, image = new Uint8Array(), imagePath } = job;
    return this.store.get(['texts', path, description, font, imagePath, image, JSON.stringify(items)], () => this.lines(this.request(['texts', path, description, font, imagePath, image, { int: items.length }, ...items.flatMap(t => {
      const [align, vertical] = ALIGN(t.pivot);
      return [t.text, ...[...t.size, t.leading, t.tracking, t.fontSize, ...(t.arc ?? [0, 0])].map(float => ({ float })), { int: t.lineBreak ? 1 : 0 }, { int: align }, { int: vertical }, ...t.colors.flat().map(float => ({ float }))];
    })])));
  }
  /** The collision outlines of the tiles in an image. */
  hulls({ path, image, info }: HullJob): Promise<Uint8Array> {
    const { w, h, margin, spacing } = info;
    return this.store.get(['hulls', path, image, [w, h, margin, spacing].join()], () => this.lines(this.request(['hulls', path, '', image, ...[w, h, margin, spacing].map(int => ({ int }))])));
  }
  /** Messages with several lines arrive in one. */
  private async lines<T>(answer: Promise<T>): Promise<T> {
    return answer.catch(e => {
      throw new Error((e as Error).message.replaceAll('\x1e', '\n'));
    });
  }
}
