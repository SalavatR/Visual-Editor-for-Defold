import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface DefoldInstall {
  /** The folder or app that was found. */
  dir: string;
  channel: string;
  version: string;
  sha1: string;
  jar: string;
  java: string;
}

export function readInstall(dir: string): DefoldInstall | undefined {
  const res = [join(dir, 'Contents', 'Resources'), dir].find(d => existsSync(join(d, 'config')));
  if (!res) return undefined;
  let config: string;
  try {
    config = readFileSync(join(res, 'config'), 'utf8');
  } catch {
    return undefined;
  }
  const value = (k: string) => new RegExp(`^${k}\\s*=\\s*(.+)$`, 'm').exec(config)?.[1].trim() ?? '';
  const packages = join(res, 'packages');
  const jar = join(packages, `defold-${value('editor_sha1')}.jar`);
  const jdk = existsSync(packages) ? readdirSync(packages).find(n => n.startsWith('jdk')) : undefined;
  if (!existsSync(jar) || !jdk) return undefined;
  return { dir, channel: value('channel'), version: value('version'), sha1: value('engine_sha1'), jar, java: join(packages, jdk, 'bin', process.platform === 'win32' ? 'java.exe' : 'java') };
}

const newest = (a: DefoldInstall, b: DefoldInstall) => b.version.localeCompare(a.version, 'en', { numeric: true });
const expand = (path: string) => path.replace(/^~(?=[/\\]|$)/, homedir());

/** Where Defold is usually put: the exact place first, then folders that may hold several. */
function places(): { first: string[]; folders: string[] } {
  const env = process.env;
  if (process.platform === 'darwin') {
    const folders = ['/Applications', join(homedir(), 'Applications')];
    return { first: folders.map(f => join(f, 'Defold.app')), folders };
  }
  const folders = process.platform === 'win32' ? [env.LOCALAPPDATA, env.ProgramFiles, env.USERPROFILE, 'C:\\'].filter(f => f !== undefined) : [homedir(), join(homedir(), '.local/share'), '/opt'];
  return { first: folders.flatMap(f => [join(f, 'Defold'), join(f, 'defold')]), folders };
}

/** Every Defold that can be found. The first one is used when nothing was chosen. */
export function listDefolds({ configured, downloads, more = [] }: { configured?: string; downloads?: string; more?: string[] } = {}, at = places()): DefoldInstall[] {
  const inside = (folder: string, name: RegExp) => {
    try {
      return readdirSync(folder).filter(n => name.test(n)).map(n => readInstall(join(folder, n))).filter(d => d !== undefined);
    } catch {
      return [];
    }
  };
  const read = (list: string[]) => list.map(readInstall).filter(d => d !== undefined);
  const other = at.folders.flatMap(f => inside(f, /^defold/i)).sort((a, b) => Number(b.channel === 'stable') - Number(a.channel === 'stable') || newest(a, b));
  const all = [...read(configured ? [expand(configured)] : []), ...read(at.first), ...(downloads ? inside(downloads, /^\d/).sort(newest) : []), ...other, ...read(more)];
  // The same folder can be found twice, on some disks also in other letters.
  return all.filter((d, i) => all.findIndex(o => o.jar.toLowerCase() === d.jar.toLowerCase()) === i);
}

/** Finds the Defold editor: the configured path, or else a usual install location. */
export function findDefold(configured?: string): DefoldInstall | undefined {
  return configured ? readInstall(expand(configured)) : listDefolds()[0];
}
