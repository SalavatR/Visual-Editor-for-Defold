import { ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ProjectSource } from './project';

/** Reads stored versions of files with one long-running git. Never writes to the repository and never downloads anything. */
export class GitFiles {
  private child?: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private waiting: { done(d: { oid: string; data: Buffer } | undefined): void; fail(e: Error): void }[] = [];
  private idle?: NodeJS.Timeout;
  constructor(private dir: string, private git = 'git') {}

  /** `name` is anything git understands, such as `HEAD:./main/main.collection`; undefined when it does not exist. */
  read(name: string): Promise<{ oid: string; data: Buffer } | undefined> {
    if (/[\r\n]/.test(name)) return Promise.resolve(undefined);
    return new Promise((done, fail) => {
      clearTimeout(this.idle);
      this.waiting.push({ done, fail });
      this.start().stdin.write(name + '\n');
    });
  }
  dispose() {
    clearTimeout(this.idle);
    this.child?.kill();
    this.stop(new Error('Git was stopped'));
  }

  private start() {
    if (this.child) return this.child;
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
    const child = (this.child = spawn(this.git, ['cat-file', '--batch'], { cwd: this.dir, env, windowsHide: true }));
    const gone = (e: Error) => this.child === child && this.stop(e);
    child.on('error', gone);
    child.on('exit', () => gone(new Error('Git stopped unexpectedly')));
    child.stdin.on('error', () => {});
    child.stderr.resume();
    let parts: Buffer[] = [];
    let length = 0;
    let wanted = 0;
    child.stdout.on('data', (d: Buffer) => {
      if (this.child !== child) return;
      parts.push(d);
      // Large images arrive in many pieces: join them once.
      if ((length += d.length) < wanted) return;
      this.buffer = Buffer.concat([this.buffer, ...parts]);
      parts = [];
      wanted = this.take();
      length = this.buffer.length;
    });
    return child;
  }
  /** Hands out complete answers. Returns how many bytes the next one needs. */
  private take(): number {
    for (;;) {
      const line = this.buffer.indexOf(10);
      if (line < 0) return 0;
      const head = this.buffer.toString('utf8', 0, line);
      const found = /^([0-9a-f]{40,64}) \w+ (\d+)$/.exec(head);
      const end = found ? line + 1 + Number(found[2]) + 1 : line + 1;
      if (this.buffer.length < end) return end;
      const data = found && Buffer.from(this.buffer.subarray(line + 1, end - 1));
      this.buffer = this.buffer.subarray(end);
      this.waiting.shift()?.done(found && data ? { oid: found[1], data } : undefined);
      if (!this.waiting.length) this.idle = setTimeout(() => this.dispose(), 20000);
    }
  }
  private stop(e: Error) {
    this.child = undefined;
    this.buffer = Buffer.alloc(0);
    for (const w of this.waiting.splice(0)) w.fail(e);
  }
}

/** The project as it was in a commit, or as it is staged. Libraries come from the ones that are fetched. */
export class VersionSource extends ProjectSource {
  private files: GitFiles;
  private at?: string;
  private folder?: Promise<string | undefined>;
  /** `refs`: the first one that exists counts. An empty one is what is staged. */
  constructor(root: string, jar: string | undefined, private refs: string[], private git = 'git') {
    super(root, jar);
    this.files = new GitFiles(root, git);
  }

  /** Finds the commit again. Returns whether files may differ from before. */
  async update(): Promise<boolean> {
    const before = this.at;
    let at: string | undefined;
    for (const ref of this.refs) {
      at = ref && (await this.files.read(ref + '^{commit}').catch(() => undefined))?.oid;
      if (at !== undefined) break;
    }
    // Only now: files that are read meanwhile must not come from the disk.
    this.at = at;
    this.librariesChanged();
    return !this.at || this.at !== before;
  }
  dispose() {
    this.files.dispose();
  }

  protected async readOwn(path: string): Promise<Uint8Array | undefined> {
    if (this.at === undefined) return super.readOwn(path);
    const name = './' + path.replace(/^\/+/, '');
    const stored = await this.files.read(`${this.at}:${name}`);
    if (stored) return this.content(stored.data, path);
    // Files that git does not know have no history: the one on disk is as good as it gets.
    return this.at && !(await this.files.read(':' + name)) ? super.readOwn(path) : undefined;
  }
  onDisk(): undefined {
    return undefined;
  }
  readHead(path: string): Promise<Uint8Array | undefined> {
    return this.readBytes(path);
  }

  /** Git LFS stores a small text in place of the file. */
  private async content(data: Buffer, path: string): Promise<Uint8Array | undefined> {
    const oid = data.length < 1024 && /^version https:\/\/git-lfs[^\n]*\n(?:.*\n)*?oid sha256:([0-9a-f]{64})/.exec(data.toString('latin1'))?.[1];
    if (!oid) return data;
    const folder = await (this.folder ??= new Promise(done => execFile(this.git, ['rev-parse', '--git-common-dir'], { cwd: this.root }, (e, out) => done(e ? undefined : resolve(this.root, out.trim())))));
    const kept = folder && (await readFile(join(folder, 'lfs', 'objects', oid.slice(0, 2), oid.slice(2, 4), oid)).catch(() => undefined));
    return kept || super.readOwn(path);
  }
}
