// A game on a phone or another computer. It loads its files from here over the network, as with the Defold editor.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo, connect, isIP, Socket } from 'node:net';
import { join, normalize, sep } from 'node:path';

/** Where the engine of a debug build listens. */
const PORT = 8001;
const PREFIX = '/build/';
/** More than any list of cached files. */
const MAX_BODY = 16e6;

export interface Running {
  readonly running: boolean;
  readonly ended: Promise<void>;
  /** Asks the engine to load these outputs again. */
  reload(paths: string[]): Promise<void>;
  stop(): void;
  /** Where its engine listens. */
  address(): Promise<string>;
}

const size = (n: number) => {
  const out: number[] = [];
  for (; n > 127; n >>>= 7) out.push((n & 127) | 128);
  return Buffer.from([...out, n]);
};
/** A protobuf message of strings: number of the field and text. */
const strings = (list: [number, string][]) => Buffer.concat(list.flatMap(([field, s]) => [Buffer.from([(field << 3) | 2]), size(Buffer.byteLength(s)), Buffer.from(s)]));

async function post(engine: string, message: string, body: Buffer): Promise<void> {
  const answer = await fetch(`${engine}/post/${message}`, { method: 'POST', body: new Uint8Array(body), signal: AbortSignal.timeout(5000) });
  if (!answer.ok) throw new Error(`The game did not accept the request (${answer.status}).`);
}
/** The message dmResourceDDF.Reload. */
export const postReload = (engine: string, paths: string[]) => post(engine, '@resource/reload', strings(paths.map(p => [1, p])));

/** Reads what people type: `192.168.1.20`, `phone.local:8001`. */
export function parseAddress(text: string): { host: string; port: number } | undefined {
  const m = /^(?:http:\/\/)?([a-z\d][a-z\d.-]*)(?::(\d{1,5}))?\/?$/i.exec(text.trim());
  if (!m || (/^[\d.]+$/.test(m[1]) && isIP(m[1]) !== 4)) return undefined;
  const port = Number(m[2] ?? PORT);
  return port > 0 && port < 65536 ? { host: m[1], port } : undefined;
}

/** Built files for one device. Nobody else in the network gets an answer. */
export class ResourceServer {
  private server: Server;
  private tags = new Map<string, { stamp: string; tag: string }>();

  constructor(private folder: string, private device: string) {
    this.server = createServer((q, a) => void this.answer(q, a).catch(() => (a.headersSent ? a.destroy() : a.writeHead(500).end())));
  }
  /** Listens at one address of this computer only, the one that the device can reach. */
  listen(address: string): Promise<number> {
    return new Promise((done, fail) => {
      this.server.once('error', fail);
      this.server.listen(0, address, () => done((this.server.address() as AddressInfo).port));
    });
  }
  close() {
    this.server.close();
    this.server.closeAllConnections();
  }

  private file(path: string): string | undefined {
    if (!path.startsWith(PREFIX) || path.includes('\0')) return undefined;
    const file = normalize(join(this.folder, path.slice(PREFIX.length)));
    return file.startsWith(this.folder + sep) ? file : undefined;
  }
  /** By content: a build may write the same file again. */
  private async tag(file: string): Promise<{ tag: string; size: number } | undefined> {
    const s = await stat(file).catch(() => undefined);
    if (!s?.isFile()) return undefined;
    const stamp = `${s.size} ${s.mtimeMs}`;
    let known = this.tags.get(file);
    if (known?.stamp !== stamp) this.tags.set(file, (known = { stamp, tag: createHash('sha1').update(await readFile(file)).digest('hex') }));
    return { tag: known!.tag, size: s.size };
  }

  private async answer(q: IncomingMessage, a: ServerResponse) {
    const none = (code: number) => void a.writeHead(code, { 'Content-Length': 0 }).end();
    if (q.socket.remoteAddress?.replace(/^::ffff:/, '') !== this.device) return none(403);
    if (q.url === '/__verify_etags__' && q.method === 'POST') return this.verify(q, a);
    if (q.method !== 'GET' && q.method !== 'HEAD') return none(405);
    let path: string;
    try {
      path = decodeURIComponent((q.url ?? '').replace(/\?.*$/, ''));
    } catch {
      return none(400);
    }
    const file = this.file(path);
    const found = file && (await this.tag(file));
    if (!file || !found) return none(404);
    const headers = { ETag: found.tag, 'Content-Length': found.size };
    if (q.headers['if-none-match'] === found.tag) return void a.writeHead(304, { ETag: found.tag }).end();
    const range = /^bytes=(\d+)-(\d+)$/.exec(q.headers.range ?? '');
    if (range && q.method === 'GET') {
      const [start, end] = [Number(range[1]), Math.min(Number(range[2]), found.size - 1)];
      if (start > end) return none(416);
      a.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${found.size}` });
      return void createReadStream(file, { start, end }).on('error', () => a.destroy()).pipe(a);
    }
    a.writeHead(200, headers);
    if (q.method === 'HEAD') a.end();
    else createReadStream(file).on('error', () => a.destroy()).pipe(a);
  }
  /** The engine asks which files of its cache are still good: an address and a tag in each line. */
  private async verify(q: IncomingMessage, a: ServerResponse) {
    const parts: Buffer[] = [];
    let length = 0;
    for await (const p of q as AsyncIterable<Buffer>) {
      if ((length += p.length) > MAX_BODY) return void a.writeHead(413).end();
      parts.push(p);
    }
    const good: string[] = [];
    for (const line of Buffer.concat(parts).toString('utf8').split(/\r?\n/)) {
      const at = line.indexOf(' ');
      if (at < 0) continue;
      try {
        const file = this.file(decodeURIComponent(new URL(line.slice(0, at)).pathname));
        if (file && (await this.tag(file))?.tag === line.slice(at + 1)) good.push(line.slice(0, at));
      } catch {
        // Not an address: not good.
      }
    }
    const body = Buffer.from(good.join('\n'));
    a.writeHead(200, { 'Content-Length': body.length }).end(body);
  }
}

const reach = (host: string, port: number) => new Promise<Socket>((done, fail) => {
  const s = connect({ host, port, family: 4 });
  s.setTimeout(4000, () => s.destroy(new Error('It does not answer')));
  s.once('connect', () => (s.setTimeout(0), done(s))).once('error', fail);
});

/** A game on another device, restarted with the files of this project. */
export class DeviceGame implements Running {
  running = true;
  readonly ended: Promise<void>;
  private end!: () => void;
  private log?: Socket;

  private constructor(private engine: string, private server: ResourceServer, private logAt: { host: string; port: number } | undefined, private print: (text: string) => void) {
    this.ended = new Promise(done => (this.end = done));
    void this.follow();
  }

  /** `folder` has the built project. `version` is what it was built with. */
  static async start(address: { host: string; port: number }, folder: string, version: string, print: (text: string) => void): Promise<DeviceGame> {
    const engine = `http://${address.host}:${address.port}`;
    let info: { version?: string; platform?: string; log_port?: string };
    let own: string;
    let device: string;
    try {
      const socket = await reach(address.host, address.port);
      [own, device] = [socket.localAddress!, socket.remoteAddress!];
      socket.destroy();
      info = (await (await fetch(`${engine}/info`, { signal: AbortSignal.timeout(5000) })).json()) as typeof info;
    } catch (e) {
      throw new Error(`No game answers at ${address.host}:${address.port}. Start a debug build of the game on the device, in the same network as this computer. (${((e as Error).cause as Error | undefined)?.message ?? (e as Error).message})`);
    }
    print(`${address.host}: Defold ${info.version ?? '?'}, ${info.platform ?? 'unknown platform'}\n`);
    if (info.version && info.version !== version) print(`WARNING The game on the device has Defold ${info.version}, this project was built with ${version}. Files may not load.\n`);
    const server = new ResourceServer(normalize(folder), device);
    try {
      const from = `http://${own}:${await server.listen(own)}/build`;
      // The message dmSystemDDF.Reboot: the arguments of the engine, the project last.
      await post(engine, '@system/reboot', strings([`--config=resource.uri=${from}`, `${from}/game.projectc`].map((s, i) => [i + 1, s])));
    } catch (e) {
      server.close();
      throw e;
    }
    const port = Number(info.log_port);
    return new DeviceGame(engine, server, port > 0 ? { host: address.host, port } : undefined, print);
  }

  /** Shows what the game prints. When that ends and does not come back, so did the game. */
  private async follow() {
    if (!this.logAt) return;
    for (let failed = 0; this.running && failed < 5; ) {
      try {
        const s = (this.log = await reach(this.logAt.host, this.logAt.port));
        if (!this.running) return void s.destroy();
        s.setEncoding('utf8').setKeepAlive(true, 10000);
        let rest = '';
        let first = true;
        await new Promise<void>(done => {
          s.on('data', (text: string) => {
            const lines = (rest + text).split('\n');
            rest = lines.pop()!;
            for (const l of lines) {
              // The engine greets with "0 OK".
              if (!(first && /^0 OK/.test(l))) this.print(l + '\n');
              first = false;
              failed = 0;
            }
          }).on('error', () => {}).on('close', () => done());
        });
      } catch {
        // Tried again below: the engine may just be starting anew.
      }
      failed++;
      if (this.running) await new Promise(r => setTimeout(r, 1000));
    }
    if (this.running) this.print('The game on the device does not answer any more.\n');
    this.stop();
  }

  async reload(paths: string[]): Promise<void> {
    if (paths.length) await postReload(this.engine, paths);
  }
  address() {
    return Promise.resolve(this.engine);
  }
  /** Lets go of the game. It stays open on the device, but gets no more files. */
  stop() {
    if (!this.running) return;
    this.running = false;
    this.log?.destroy();
    this.server.close();
    this.end();
  }
}
