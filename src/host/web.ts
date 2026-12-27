// Serves a built HTML5 game to the browser on this computer.
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.woff2': 'font/woff2',
};

export class WebServer {
  private server: Server;
  constructor(private folder: string) {
    this.server = createServer((q, a) => {
      const none = (code: number) => void a.writeHead(code, { 'Content-Length': 0 }).end();
      // A page of another site must not read the game through a name of its own that points here.
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(q.headers.host ?? '')) return none(403);
      if (q.method !== 'GET' && q.method !== 'HEAD') return none(405);
      let path: string;
      try {
        path = decodeURIComponent((q.url ?? '/').replace(/[?#].*$/, ''));
      } catch {
        return none(400);
      }
      const file = normalize(join(this.folder, path.endsWith('/') ? path + 'index.html' : path));
      if (path.includes('\0') || !file.startsWith(this.folder + sep)) return none(404);
      stat(file).then(s => {
        if (!s.isFile()) return none(404);
        // Built again under the same names: nothing may be kept.
        a.writeHead(200, { 'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': s.size, 'Cache-Control': 'no-store' });
        if (q.method === 'HEAD') a.end();
        else createReadStream(file).on('error', () => a.destroy()).pipe(a);
      }, () => none(404));
    });
  }
  /** The address of the game. */
  start(): Promise<string> {
    return new Promise((done, fail) => {
      this.server.once('error', fail);
      this.server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(this.server.address() as AddressInfo).port}/`));
    });
  }
  stop() {
    this.server.close();
    this.server.closeAllConnections();
  }
}
