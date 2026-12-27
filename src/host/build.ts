import { ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, chmod, constants, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { DefoldInstall } from './defold';
import { postReload, Running } from './device';
import { JavaHelper, Launch } from './javaHelper';
import { ProjectSource } from './project';
import { unpack, Zip } from './zip';

export interface BuildError {
  /** Project path, or empty when the error belongs to no file. */
  path: string;
  line: number;
  message: string;
}
export interface BuildResult {
  errors: BuildError[];
  /** Outputs with other content than before, such as `/main/hero.scriptc`. */
  changed: string[];
}

// A folder of our own, so that builds from other tools are left alone.
export const OUTPUT = 'build/defold-studio';
/** For the browser: other textures and shaders, so a folder of its own. */
const WEB_OUTPUT = 'build/defold-studio-web';

export function hostPlatform(): string {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  if (process.platform === 'darwin') return `${arch}-macos`;
  if (process.platform === 'win32') return 'x86_64-win32';
  return `${arch}-linux`;
}
const ENGINE = process.platform === 'win32' ? 'dmengine.exe' : 'dmengine';

async function stockEngine(defold: DefoldInstall, cache: string): Promise<string> {
  const dir = join(cache, defold.sha1);
  const file = join(dir, ENGINE);
  // It is made executable last, which marks a complete unpack.
  if (await access(file, constants.X_OK).then(() => true, () => false)) return file;
  // What an interrupted unpack may have left.
  await rm(file, { force: true });
  const zip = await Zip.open(defold.jar);
  const platform = hostPlatform();
  // The copy the Defold editor runs is signed; macOS kills the unsigned one bob uses for bundling.
  const bin = `_unpack/${platform}/bin/`;
  const names = [...zip.entries.keys()].filter(n => n.startsWith(bin) && (n === bin + ENGINE || /^[^/]+\.dll$/i.test(n.slice(bin.length))));
  if (!names.includes(bin + ENGINE)) names.push(`libexec/${platform}/${ENGINE}`);
  // The engine goes last: on Windows its presence is the mark.
  for (const n of names.sort((x, y) => Number(x.endsWith(ENGINE)) - Number(y.endsWith(ENGINE)))) {
    await unpack(join(dir, basename(n)), async () => {
      const data = await zip.read(n);
      if (!data) throw new Error(`Defold ${defold.version} has no engine for ${platform}`);
      return data;
    });
  }
  await chmod(file, 0o755);
  return file;
}

/** Hands over a stream of text line by line. */
function byLine(take: (line: string) => void): (text: string) => void {
  let rest = '';
  return text => {
    const lines = (rest + text).split('\n');
    rest = lines.pop()!;
    lines.forEach(take);
  };
}

/** URLs of private libraries carry a token or a password. */
export const hideSecrets = (text: string) => text.replace(/([?&][^=&\s]*(?:token|key|secret|password|auth)[^=&\s]*=)[^&\s'"]+/gi, '$1…').replace(/(\w:\/\/)[^\s/@]+@/g, '$1…@');

const project = (root: string, layers: string[]) => Object.assign(new ProjectSource(root), { layers });

/** Bob does not always notice that other settings files are used, or another order, and would keep the old settings. */
async function freshSettings(root: string, layers: string[], output: string) {
  const hash = createHash('sha1');
  for (const l of layers) hash.update(`${l}\n`).update(await readFile(join(root, l))).update('\n');
  const key = layers.length ? hash.digest('hex') : '';
  const mark = join(root, output, '.settings');
  if ((await readFile(mark, 'utf8').catch(() => '')) === key) return;
  await rm(join(root, output, 'game.projectc'), { force: true });
  await mkdir(join(root, output), { recursive: true });
  await writeFile(mark, key);
}

/** Bob, the builder of Defold. It stays loaded for a while, so that small builds are fast. */
export class Builder extends JavaHelper {
  constructor(defold: DefoldInstall, storage: string, classes: string, print: (text: string) => void) {
    super(defold, storage, classes, 'The builder');
    // Bob describes every step of its own work.
    this.log = byLine(l => {
      // It also prints the errors that come back with the result.
      if (l.trim() && !/^ERROR: \S+:\d+: '|^\d{4}-\d\d-\d\d [\d:]+ (INFO|FINE)/.test(l)) print(hideSecrets(l) + '\n');
    });
    this.idle = 180000;
  }
  protected async prepare(): Promise<Launch> {
    return { main: 'BuildBridge', args: [], options: ['-Xmx2g'], classPath: [] };
  }

  private async run(root: string, inputs: string[], mode: 'engine' | 'fetch' | 'web' | '', layers: string[]): Promise<BuildResult> {
    const absent = layers.find(l => !existsSync(join(root, l)));
    if (absent) throw new Error(`The settings file ${absent} does not exist. Choose the files again in Defold: Setup.`);
    const output = mode === 'web' ? WEB_OUTPUT : OUTPUT;
    if (mode !== 'fetch') await freshSettings(root, layers, output);
    const resolve = mode === 'fetch' || (!inputs.length && (await project(root, layers).needsLibraries()));
    const platform = mode === 'web' ? 'wasm-web' : hostPlatform();
    const answer = await this.request([root, output, join(root, output, mode === 'web' ? 'bundle' : platform), platform, inputs.join('\n'), layers.map(l => l.replace(/^\/+/, '')).join('\n'), resolve ? 'resolve' : '', mode]).catch(e => {
      throw new Error(hideSecrets((e as Error).message));
    });
    const out: BuildResult = { errors: [], changed: [] };
    for (const line of Buffer.from(answer).toString('utf8').split(/\r?\n/)) {
      const [kind, path, at, ...message] = line.split('\t');
      if (kind === 'changed') {
        if (path !== '/_BobBuildState_') out.changed.push(path);
      }
      else if (kind === 'error') out.errors.push({ path, line: Number(at), message: message.join(' ') });
    }
    return out;
  }
  /** Builds everything, with an engine of its own when the project has native extensions. */
  build(root: string, layers: string[] = []): Promise<BuildResult> {
    return this.run(root, [], 'engine', layers);
  }
  /** Builds a game for the browser and gives the folder with its page. */
  async web(root: string, layers: string[] = []): Promise<BuildResult & { folder?: string }> {
    const bundle = join(root, WEB_OUTPUT, 'bundle');
    // What a game with another title has left.
    await rm(bundle, { recursive: true, force: true });
    const result = await this.run(root, [], 'web', layers);
    if (result.errors.length) return result;
    const name = (await readdir(bundle, { withFileTypes: true }).catch(() => [])).find(d => d.isDirectory() && existsSync(join(bundle, d.name, 'index.html')))?.name;
    if (!name) throw new Error('Defold has made no page for the browser.');
    return { ...result, folder: join(bundle, name) };
  }
  /** Forgets all that was built, so that the next build starts from nothing. */
  async clean(root: string): Promise<void> {
    for (const folder of [OUTPUT, WEB_OUTPUT]) await rm(join(root, folder), { recursive: true, force: true, maxRetries: 10 });
  }
  /** Builds everything but the engine, for a game that has one. */
  content(root: string, layers: string[] = []): Promise<BuildResult> {
    return this.run(root, [], '', layers);
  }
  /** Builds some files and what they need. */
  rebuild(root: string, inputs: string[], layers: string[] = []): Promise<BuildResult> {
    return this.run(root, inputs, '', layers);
  }
  /** Downloads the libraries named in game.project, or in the settings files on top of it. */
  async fetch(root: string, layers: string[] = []): Promise<void> {
    await this.run(root, [], 'fetch', layers);
  }

  /** The program to run a built project with. */
  async engine(root: string, layers: string[] = []): Promise<string> {
    // Projects with native extensions get an engine of their own from the build server.
    const native = (await project(root, layers).list(['manifest'])).some(p => p.endsWith('/ext.manifest'));
    const own = join(root, OUTPUT, hostPlatform(), ENGINE);
    return native && existsSync(own) ? own : stockEngine(this.defold!, this.storage);
  }
}

/** A running game. */
export class Game implements Running {
  private child: ChildProcess;
  private port: Promise<number>;
  readonly ended: Promise<void>;
  running = true;

  constructor(engine: string, root: string, log: (text: string) => void) {
    // A free port: another game may already use the usual one.
    const child = (this.child = spawn(engine, [join(root, OUTPUT, 'game.projectc')], { cwd: root, env: { ...process.env, DM_SERVICE_PORT: 'dynamic' } }));
    this.port = new Promise((found, fail) => {
      const line = (l: string) => {
        // Such as a GUI template: its content is part of the GUI that uses it.
        const absent = /^ERROR:RESOURCE: (?:(\S+) could not be reloaded since it was never loaded|Failed to reload '(.+)': a resource was not found)/.exec(l);
        log(absent ? `Not in the game by itself: ${absent[1] ?? absent[2]}\n` : l + '\n');
        const m = /Engine service started on port (\d+)/.exec(l);
        if (m) found(Number(m[1]));
      };
      child.stdout!.setEncoding('utf8').on('data', byLine(line));
      child.stderr!.setEncoding('utf8').on('data', byLine(line));
      child.on('close', () => fail(new Error('The game is not running.')));
    });
    this.port.catch(() => {});
    this.ended = new Promise(done => {
      child.on('error', e => (log(`${e.message}\n`), (this.running = false), done()));
      child.on('close', (code, signal) => {
        this.running = false;
        log(`Game exited${code ? ` with code ${code}` : signal ? ` (${signal})` : ''}\n`);
        done();
      });
    });
  }

  /** Asks the engine to load these outputs again. */
  async reload(paths: string[]): Promise<void> {
    if (!paths.length) return;
    await postReload(await this.address(), paths);
  }
  async address() {
    return `http://127.0.0.1:${await this.port}`;
  }
  stop() {
    this.child.kill();
  }
}
