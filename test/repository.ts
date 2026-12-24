// A repository on a local server, the way git reads it without a special server program.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';

export async function serveRepository(path: string, tags: string[], allow: (q: IncomingMessage) => boolean = () => true) {
  const dir = mkdtempSync(join(tmpdir(), 'ds-remote-'));
  const bare = join(dir, path + '.git');
  mkdirSync(bare, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'tag.gpgsign=false', '-c', 'commit.gpgsign=false', ...args], { cwd: bare, encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '--bare');
  const tree = git('hash-object', '-t', 'tree', '-w', '/dev/null');
  const commits: Record<string, string> = {};
  for (const tag of tags) {
    commits[tag] = git('commit-tree', tree, '-m', tag);
    git('tag', '-a', '-m', tag, tag, commits[tag]);
  }
  git('update-server-info');
  const seen: { url: string; authorization?: string; token?: string }[] = [];
  const server = createServer((q, r) => {
    seen.push({ url: q.url!, authorization: q.headers.authorization, token: q.headers['private-token'] as string | undefined });
    const file = join(dir, normalize(q.url!.split('?')[0]));
    if (!allow(q)) return void r.writeHead(401, { 'WWW-Authenticate': 'Basic realm="t"' }).end();
    if (!existsSync(file) || !statSync(file).isFile()) return void r.writeHead(404).end();
    r.end(readFileSync(file));
  }).listen(0, '127.0.0.1');
  await new Promise(done => server.once('listening', done));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, commits, seen, close: () => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true, force: true }); } };
}
