// Gets the official Defold release from GitHub, for those who have none installed.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { DefoldInstall, readInstall } from './defold';

const LATEST = 'https://api.github.com/repos/defold/defold/releases/latest';
const FILES: Record<string, string> = {
  'darwin arm64': 'Defold-arm64-macos.dmg', 'darwin x64': 'Defold-x86_64-macos.dmg',
  'win32 x64': 'Defold-x86_64-win32.zip', 'win32 arm64': 'Defold-x86_64-win32.zip', 'linux x64': 'Defold-x86_64-linux.tar.gz',
};
export interface Offer {
  version: string;
  size: number;
  url: string;
  sha256: string;
}
const run = promisify(execFile);

/** The newest stable release for this computer. Only asks for its description. */
export async function latestDefold({ url = LATEST, system = `${process.platform} ${process.arch}`, signal = AbortSignal.timeout(20000) } = {}): Promise<Offer> {
  const name = FILES[system];
  if (!name) throw new Error('There is no Defold for this kind of computer');
  const answer = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'defold-setup' }, signal });
  if (!answer.ok) throw new Error(`GitHub answered with status ${answer.status}`);
  const release = (await answer.json()) as { tag_name: string; assets: { name: string; size: number; digest?: string; browser_download_url: string }[] };
  const file = release.assets.find(a => a.name === name);
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(file?.digest ?? '')?.[1];
  // The version becomes the name of a folder.
  if (!file || !sha256 || !/^\d+(\.\d+)+$/.test(release.tag_name)) throw new Error('The latest release has no download that can be verified');
  return { version: release.tag_name, size: file.size, url: file.browser_download_url, sha256 };
}

/** Downloads, verifies and unpacks a release into a folder of its own below `folder`. Leaves nothing behind when it fails. */
export async function downloadDefold(offer: Offer, folder: string, { signal, progress }: { signal: AbortSignal; progress(done: number, what: 'download' | 'unpack'): void }): Promise<DefoldInstall> {
  await mkdir(folder, { recursive: true });
  const temp = await mkdtemp(join(folder, '.new-'));
  try {
    const file = join(temp, offer.url.replace(/^.*\//, ''));
    const answer = await fetch(offer.url, { headers: { 'user-agent': 'defold-setup' }, signal });
    if (!answer.ok || !answer.body) throw new Error(`The download failed with status ${answer.status}`);
    const hash = createHash('sha256');
    let done = 0;
    await pipeline(Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]), new Transform({
      transform(part: Buffer, _, next) {
        hash.update(part);
        progress((done += part.length), 'download');
        next(undefined, part);
      },
    }), createWriteStream(file), { signal });
    if (hash.digest('hex') !== offer.sha256) throw new Error('The downloaded file is damaged: its checksum is not the one of the release');
    progress(done, 'unpack');
    const out = join(temp, 'out');
    await mkdir(out);
    if (file.endsWith('.dmg')) {
      const disk = join(temp, 'disk');
      await mkdir(disk);
      await run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', disk, file], { signal });
      try {
        const app = (await readdir(disk)).find(n => n.endsWith('.app'));
        if (!app) throw new Error('The download has no app inside');
        await run('/usr/bin/ditto', [join(disk, app), out], { signal });
      } finally {
        await run('/usr/bin/hdiutil', ['detach', '-force', disk]).catch(() => {});
      }
    } else await run(process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xf', file, '-C', out], { signal });
    // Archives have everything in one folder.
    const found = [out, ...(await readdir(out)).map(n => join(out, n))].find(d => readInstall(d));
    if (!found) throw new Error('The download is not a Defold that can be used');
    const target = join(folder, offer.version);
    if (existsSync(target)) await rm(target, { recursive: true, force: true });
    await rename(found, target);
    return readInstall(target)!;
  } catch (e) {
    if (signal.aborted) throw new Error('Cancelled');
    throw e;
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
