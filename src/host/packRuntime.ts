import { createHash } from 'node:crypto';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PackJob } from '../core/packed';
import type { CompressJob } from '../core/textures';
import type { DefoldInstall } from './defold';
import { JavaHelper, Launch } from './javaHelper';
import type { ProjectSource } from './project';

/** Packs atlases with the packer of the installed Defold, and compresses their pages with its compressors. */
export class PackRuntime extends JavaHelper {
  /** The last result: an atlas that is shown again has often not changed. */
  private last?: { key: string; data: Promise<Uint8Array> };
  // Pages of 4096 pixels take a lot of memory, so the program does not stay for long.
  protected idle = 4000;

  constructor(private source: ProjectSource, defold: DefoldInstall | undefined, storage: string, classes: string) {
    super(defold, storage, classes, 'The atlas packer');
  }
  protected async prepare(): Promise<Launch> {
    return { main: 'AtlasBridge', args: [], options: ['-Xmx2g'], classPath: [] };
  }

  compress({ text, profile, platform, format, pages }: CompressJob): Promise<Uint8Array> {
    return this.request(['compress', text, profile, { int: platform }, { int: format }, { int: pages.length }, ...pages]);
  }

  async pack({ text, images }: PackJob, source = this.source): Promise<Uint8Array> {
    const own = join(this.storage, `pack-${process.pid}-${Math.random().toString(36).slice(2)}`);
    try {
      const files: { path: string; file: string; look: string }[] = [];
      const missing: string[] = [];
      const rest = [...images];
      await Promise.all(Array.from({ length: 24 }, async () => {
        for (let path = rest.pop(); path !== undefined; path = rest.pop()) {
          const file = source.onDisk(path);
          const s = file ? await stat(file).catch(() => undefined) : undefined;
          if (file && s?.isFile()) files.push({ path, file, look: `${s.mtimeMs} ${s.size}` });
          else {
            // Images inside libraries have no file of their own.
            const data = await source.readBytes(path).catch(() => undefined);
            if (!data) {
              missing.push(path);
              continue;
            }
            await mkdir(own, { recursive: true });
            const copy = join(own, String(files.length + rest.length * 1e4));
            files.push({ path, file: copy, look: createHash('sha1').update(data).digest('hex') });
            await writeFile(copy, data);
          }
        }
      }));
      if (missing.length) throw new Error(`File not found: ${missing[0]}${missing.length > 1 ? ` and ${missing.length - 1} more` : ''}`);
      files.sort((a, b) => (a.path < b.path ? -1 : 1));
      const key = JSON.stringify([text, files.map(f => [f.path, f.look])]);
      if (this.last?.key !== key) {
        const data = this.request(['pack', text, { int: files.length }, ...files.flatMap(f => [f.path, f.file])]);
        const entry = (this.last = { key, data });
        data.catch(() => this.last === entry && (this.last = undefined));
      }
      return await this.last!.data;
    } finally {
      void rm(own, { recursive: true, force: true });
    }
  }
}
