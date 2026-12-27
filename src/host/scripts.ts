// A program that runs the editor scripts of a project. It is only started once somebody asks for their commands, or a hook has to run.
import { ChildProcess, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { delimiter } from 'node:path';
import type { DefoldInstall } from './defold';
import { Zip } from './zip';

const IDLE = 180000;

/** Answers the questions of scripts, by the name of the question. */
export type Answer = (name: string, args: unknown[]) => Promise<unknown>;

export class ScriptProgram {
  private child?: ChildProcess;
  private starting?: Promise<void>;
  private data = Buffer.alloc(0);
  private waiting?: { done(value: unknown): void; fail(e: Error): void };
  private busy: Promise<unknown> = Promise.resolve();
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(private defold: DefoldInstall, private root: string, private files: { classes: string; lua: string }, private answer: Answer, private print: (text: string) => void) {}

  get running(): boolean {
    return !this.stopped;
  }

  private async start() {
    const zip = await Zip.open(this.defold.jar);
    const [program, prelude] = await Promise.all([readFile(this.files.lua), zip.read('prelude.lua')]);
    if (this.stopped) throw new Error('stopped');
    const arch = process.arch === 'arm64' && process.platform !== 'win32' ? 'arm64' : 'x86_64';
    const system = { darwin: 'macos', win32: 'win32' }[process.platform as string] ?? 'linux';
    const child = spawn(this.defold.java, ['-Xmx512m', '-XX:+UseSerialGC', '-XX:TieredStopAtLevel=1', '-Djava.awt.headless=true', '-Dfile.encoding=UTF-8', '-cp', [this.files.classes, this.defold.jar].join(delimiter), 'ScriptBridge'], { cwd: this.root, windowsHide: true });
    this.child = child;
    child.stderr.setEncoding('utf8').on('data', (s: string) => this.print(s));
    child.stdin.on('error', () => {});
    child.stdout.on('data', (b: Buffer) => this.read(b));
    child.on('error', e => this.stop(e.message)).on('exit', () => this.stop('The program for editor scripts has ended.'));
    this.write(program);
    this.write(Buffer.from(JSON.stringify({ platform: `${arch}-${system}`, version: this.defold.version, sha1: this.defold.sha1, prelude: prelude && Buffer.from(prelude).toString('utf8') })));
  }
  private write(text: Buffer) {
    const size = Buffer.alloc(4);
    size.writeInt32BE(text.length);
    this.child?.stdin?.write(Buffer.concat([size, text]));
  }
  private read(b: Buffer) {
    this.data = Buffer.concat([this.data, b]);
    while (this.data.length >= 4) {
      const end = 4 + this.data.readInt32BE(0);
      if (this.data.length < end) return;
      const kind = String.fromCharCode(this.data[4]);
      const message = JSON.parse(this.data.toString('utf8', 5, end)) as { name: string; args: unknown[]; value?: unknown; error?: string };
      this.data = this.data.subarray(end);
      if (kind === '?') void this.reply(message);
      else if (message.error !== undefined) this.waiting?.fail(new Error(message.error));
      else this.waiting?.done(message.value);
    }
  }
  private async reply(q: { name: string; args: unknown[] }) {
    let out: { value?: unknown; error?: string };
    try {
      out = { value: await this.answer(q.name, q.args) };
    } catch (e) {
      out = { error: (e as Error).message };
    }
    this.write(Buffer.from(JSON.stringify(out)));
  }

  /** Calls run one after another: scripts share one program. */
  call(name: string, ...args: unknown[]): Promise<unknown> {
    const next = this.busy.then(async () => {
      if (this.stopped) throw new Error('stopped');
      clearTimeout(this.timer);
      await (this.starting ??= this.start());
      try {
        return await new Promise((done, fail) => {
          this.waiting = { done, fail };
          this.write(Buffer.from(JSON.stringify({ call: name, args })));
          if (this.stopped) fail(new Error('stopped'));
        });
      } finally {
        this.waiting = undefined;
        this.timer = setTimeout(() => this.stop(), IDLE);
        this.timer.unref?.();
      }
    });
    this.busy = next.catch(() => {});
    return next;
  }

  stop(why = 'stopped') {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.timer);
    this.child?.kill();
    this.waiting?.fail(new Error(why));
  }
}
