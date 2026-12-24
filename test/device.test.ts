import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DeviceGame, parseAddress, ResourceServer } from '../src/host/device';

const built = () => {
  const dir = mkdtempSync(join(tmpdir(), 'device-'));
  mkdirSync(join(dir, 'out/main'), { recursive: true });
  writeFileSync(join(dir, 'secret'), 'no');
  writeFileSync(join(dir, 'out/game.projectc'), 'project');
  writeFileSync(join(dir, 'out/main/a b.texturec'), '0123456789');
  return { dir, out: join(dir, 'out') };
};

test('addresses of devices', () => {
  assert.deepEqual(parseAddress(' 192.168.1.20 '), { host: '192.168.1.20', port: 8001 });
  assert.deepEqual(parseAddress('phone.local:9000'), { host: 'phone.local', port: 9000 });
  assert.deepEqual(parseAddress('http://10.0.0.2:8001/'), { host: '10.0.0.2', port: 8001 });
  for (const bad of ['', '192.168.1', '1.2.3.400', '10.0.0.1:99999', '10.0.0.1:0', 'a b', '-x', 'https://10.0.0.1/path']) assert.equal(parseAddress(bad), undefined, bad);
});

test('built files are served to the device, and only they', async () => {
  const { dir, out } = built();
  const server = new ResourceServer(out, '127.0.0.1');
  const stranger = new ResourceServer(out, '10.1.2.3');
  try {
    const at = `http://127.0.0.1:${await server.listen('127.0.0.1')}`;
    const file = `${at}/build/main/a%20b.texturec`;
    const whole = await fetch(file);
    const tag = whole.headers.get('etag')!;
    assert.equal(await whole.text(), '0123456789');
    const head = await fetch(file, { method: 'HEAD' });
    assert.deepEqual([head.status, head.headers.get('content-length')], [200, '10']);
    const part = await fetch(file, { headers: { Range: 'bytes=3-5' } });
    assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 3-5/10', '345']);
    assert.equal((await fetch(file, { headers: { Range: 'bytes=20-25' } })).status, 416);
    assert.equal((await fetch(file, { headers: { 'If-None-Match': tag } })).status, 304);
    for (const path of ['/build/none', '/build/main', '/build/..%2fsecret', '/build/%2e%2e/secret', '/secret', '/', '/__resource_index__']) assert.equal((await fetch(at + path)).status, 404, path);
    assert.equal((await fetch(`${at}/build/%zz`)).status, 400);
    assert.equal((await fetch(file, { method: 'PUT', body: 'x' })).status, 405);
    const verify = async (body: string) => (await fetch(`${at}/__verify_etags__`, { method: 'POST', body })).text();
    assert.equal(await verify(`${file} ${tag}\n${file} other\n${at}/build/none ${tag}\nnonsense`), file);
    writeFileSync(join(out, 'main/a b.texturec'), 'changed');
    assert.equal(await verify(`${file} ${tag}`), '');
    assert.equal((await fetch(`http://127.0.0.1:${await stranger.listen('127.0.0.1')}/build/game.projectc`)).status, 403);
  } finally {
    server.close();
    stranger.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the engine on the device is restarted with an address of this computer', async () => {
  const { dir, out } = built();
  const posted: [string, Buffer][] = [];
  const engine = createServer(async (q, a) => {
    if (q.url === '/info') return void a.end(JSON.stringify({ version: '1.0.0', platform: 'arm64-ios', log_port: '0' }));
    const parts: Buffer[] = [];
    for await (const p of q) parts.push(p as Buffer);
    posted.push([q.url!, Buffer.concat(parts)]);
    a.end('OK');
  });
  await new Promise<void>(r => engine.listen(0, '127.0.0.1', r));
  let log = '';
  try {
    const game = await DeviceGame.start({ host: '127.0.0.1', port: (engine.address() as AddressInfo).port }, out, '1.14.1', t => (log += t));
    assert.match(log, /Defold 1\.0\.0, arm64-ios\nWARNING The game on the device has Defold 1\.0\.0/);
    const [url, body] = posted[0];
    assert.equal(url, '/post/@system/reboot');
    const second = 2 + body[1];
    const args = [body.subarray(2, second).toString(), body.subarray(second + 2).toString()];
    assert.deepEqual([body[0], body[second], body[second + 1]], [10, 18, args[1].length]);
    assert.match(args[0], /^--config=resource\.uri=http:\/\/127\.0\.0\.1:\d+\/build$/);
    assert.equal(args[1], args[0].replace(/^.*?uri=/, '') + '/game.projectc');
    assert.equal(await (await fetch(args[1])).text(), 'project');
    await game.reload(['/main/a.scriptc', '/b.goc']);
    assert.deepEqual(posted[1], ['/post/@resource/reload', Buffer.from('\n\x0f/main/a.scriptc\n\x06/b.goc')]);
    game.stop();
    await game.ended;
    await assert.rejects(fetch(args[1]));
  } finally {
    engine.close();
    engine.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
  await assert.rejects(DeviceGame.start({ host: '127.0.0.1', port: 1 }, out, '1', () => {}), /No game answers at 127\.0\.0\.1:1/);
});
