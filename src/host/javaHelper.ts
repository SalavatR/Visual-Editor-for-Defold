import { ChildProcess, spawn } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { DefoldInstall } from './defold';

const OPTIONS = ['-Xmx256m', '-XX:+UseSerialGC', '-XX:TieredStopAtLevel=1', '-Djava.awt.headless=true', '--enable-native-access=ALL-UNNAMED'];

export interface Launch {
  /** Class in `resources/java`. */
  main: string;
  args: string[];
  options: string[];
  classPath: string[];
}

/** Shared by all helpers: they put their answers in one folder, also those of other projects. */
let ids = 0;

type Value = string | Uint8Array | { int: number } | { float: number };

/** A Java program that answers requests with files, run with the Java that comes with Defold. */
export abstract class JavaHelper {
  private child?: ChildProcess;
  private starting?: Promise<ChildProcess>;
  private waiting = new Map<string, (error?: string) => void>();
  private timer?: NodeJS.Timeout;
  /** Goes up with every stop, so that a program that is still being started notices it. */
  private stops = 0;
  /** Set once it is clear that the program cannot work here. */
  private failure?: string;
  /** The process ends when nobody asked for anything during this time. */
  protected idle = 20000;
  /** Receives what the program prints besides its answers. */
  protected log?: (text: string) => void;

  /** `storage` is a folder for unpacked files, `classes` the one with our classes. */
  constructor(protected defold: DefoldInstall | undefined, protected storage: string, private classes: string, private name: string) {}

  protected abstract prepare(defold: DefoldInstall): Promise<Launch>;

  /** Goes on with another Defold. */
  use(defold: DefoldInstall | undefined) {
    this.defold = defold;
    this.reset();
  }
  reset() {
    this.failure = undefined;
    this.dispose();
  }
  dispose() {
    this.stops++;
    clearTimeout(this.timer);
    this.child?.kill();
    this.child = this.starting = undefined;
    for (const done of [...this.waiting.values()]) done('stopped');
    this.waiting.clear();
  }

  private async start(): Promise<ChildProcess> {
    if (!this.defold) throw new Error('Defold was not found');
    const { defold, stops } = this;
    const launch = await this.prepare(defold);
    await mkdir(this.storage, { recursive: true });
    // Nobody would stop it any more.
    if (this.stops !== stops) throw new Error('stopped');
    const child = spawn(
      defold.java,
      [...OPTIONS, ...launch.options, '-cp', [this.classes, ...launch.classPath, defold.jar].join(delimiter), launch.main, ...launch.args],
      { stdio: ['pipe', 'pipe', this.log ? 'pipe' : 'ignore'], cwd: this.storage, windowsHide: true },
    );
    let text = '';
    child.stdout!.setEncoding('utf8').on('data', (s: string) => {
      const lines = (text + s).split('\n');
      text = lines.pop()!;
      for (const line of lines) {
        const m = /^@(\d+) (ok|error ?(.*))$/.exec(line.trim());
        if (m) this.waiting.get(m[1])?.(m[2] === 'ok' ? undefined : m[3] || 'failed');
      }
    });
    child.stderr?.setEncoding('utf8').on('data', (s: string) => this.log?.(s));
    child.stdin!.on('error', () => {});
    const gone = () => {
      if (this.child !== child) return;
      this.child = this.starting = undefined;
      for (const done of [...this.waiting.values()]) done(`${this.name} stopped unexpectedly`);
    };
    child.on('error', gone).on('exit', gone);
    return (this.child = child);
  }

  protected async request(values: Value[]): Promise<Uint8Array> {
    if (this.failure) throw new Error(this.failure);
    const starting = (this.starting ??= this.start());
    const child = await starting.catch(e => {
      // After a stop the next one may already be starting.
      if (this.starting === starting) {
        this.starting = undefined;
        this.failure = (e as Error).message;
      }
      throw e;
    });
    const id = String(++ids);
    const out = join(this.storage, `${this.constructor.name}-${process.pid}-${id}`);
    const encode = (v: Value): Buffer => {
      const b = Buffer.alloc(4);
      if (typeof v === 'object' && 'int' in v) b.writeInt32BE(v.int);
      else if (typeof v === 'object' && 'float' in v) b.writeFloatBE(v.float);
      else {
        const data = Buffer.from(v as Uint8Array);
        b.writeInt32BE(data.length);
        return Buffer.concat([b, data]);
      }
      return b;
    };
    clearTimeout(this.timer);
    try {
      await new Promise<void>((done, fail) => {
        this.waiting.set(id, error => (this.waiting.delete(id), error === undefined ? done() : fail(new Error(error))));
        child.stdin!.write(Buffer.concat([id, out, ...values].map(encode)));
      });
      return await readFile(out);
    } finally {
      void rm(out, { force: true });
      if (!this.waiting.size) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.dispose(), this.idle);
        this.timer.unref?.();
      }
    }
  }
}
