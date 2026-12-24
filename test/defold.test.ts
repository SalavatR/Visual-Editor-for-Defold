import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dependenciesOf, layeredDependencies } from '../src/core/settings';
import { findDefold, listDefolds } from '../src/host/defold';
import { downloadDefold, latestDefold } from '../src/host/download';

/** The parts of an installed Defold that are looked at. */
function fake(dir: string, version: string, channel = 'stable') {
  const res = dir.endsWith('.app') ? join(dir, 'Contents/Resources') : dir;
  mkdirSync(join(res, 'packages/jdk-25/bin'), { recursive: true });
  const sha = createHash('sha1').update(dir + version).digest('hex');
  writeFileSync(join(res, 'config'), `[build]\nversion = ${version}\neditor_sha1 = ${sha}\nengine_sha1 = ${sha}\nchannel = ${channel}\n`);
  writeFileSync(join(res, `packages/defold-${sha}.jar`), 'jar');
  return dir;
}
const temp = () => mkdtempSync(join(tmpdir(), 'ds-defold-'));

test('every Defold is found, the usual one first', () => {
  const dir = temp();
  try {
    const apps = join(dir, 'apps');
    const usual = fake(join(apps, 'Defold.app'), '1.9.0');
    const beta = fake(join(apps, 'Defold beta.app'), '1.15.0', 'beta');
    const second = fake(join(apps, 'Defold 2.app'), '1.10.0');
    mkdirSync(join(apps, 'Defold broken.app'));
    const downloads = join(dir, 'downloads');
    const loaded = fake(join(downloads, '1.14.2'), '1.14.2');
    // Left over from a download that was cut off.
    fake(join(downloads, '.new-x'), '1.0.0');
    const own = fake(join(dir, 'own'), '1.2.3');
    const at = { first: [usual, join(dir, 'none')], folders: [apps, join(dir, 'missing')] };
    const dirs = (o: Parameters<typeof listDefolds>[0]) => listDefolds(o, at).map(d => d.dir);
    assert.deepEqual(dirs({ downloads, more: [own, join(dir, 'gone')] }), [usual, loaded, second, beta, own]);
    assert.deepEqual(dirs({ configured: own, more: [own] }), [own, usual, second, beta]);
    assert.deepEqual(dirs({ configured: join(dir, 'gone') })[0], usual);
    assert.equal(findDefold(own)?.version, '1.2.3');
    assert.equal(findDefold(join(dir, 'gone')), undefined);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('a release is verified and unpacked, or leaves nothing behind', async () => {
  const dir = temp();
  fake(join(dir, 'src/Defold'), '1.14.2');
  fake(join(dir, 'app/Defold.app'), '1.14.2');
  execFileSync('tar', ['-czf', join(dir, 'Defold-x86_64-linux.tar.gz'), '-C', join(dir, 'src'), 'Defold']);
  const kinds = ['linux x64'];
  if (process.platform === 'darwin') {
    execFileSync('hdiutil', ['create', '-quiet', '-fs', 'HFS+', '-srcfolder', join(dir, 'app'), join(dir, 'Defold-arm64-macos.dmg')]);
    kinds.push('darwin arm64');
  }
  let damaged = false;
  const assets = () => readdirSync(dir).filter(n => /^Defold-/.test(n)).map(name => {
    const data = readFileSync(join(dir, name));
    return { name, size: data.length, digest: 'sha256:' + createHash('sha256').update(damaged ? 'x' : data).digest('hex'), browser_download_url: `${base}/${name}` };
  });
  let stall = false;
  const server = createServer((q, r) => {
    if (q.url === '/latest') return void r.end(JSON.stringify({ tag_name: '1.14.2', assets: assets() }));
    const data = readFileSync(join(dir, q.url!));
    if (stall) return void r.write(data.subarray(0, 100));
    r.end(data);
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const downloads = join(dir, 'downloads');
  const signal = new AbortController().signal;
  try {
    for (const system of kinds) {
      const offer = await latestDefold({ url: base + '/latest', system });
      assert.equal(offer.version, '1.14.2');
      let last = 0;
      const found = await downloadDefold(offer, downloads, { signal, progress: n => (last = n) });
      assert.deepEqual([found.dir, found.version, last], [join(downloads, '1.14.2'), '1.14.2', offer.size]);
      assert.deepEqual(readdirSync(downloads), ['1.14.2']);
    }
    await assert.rejects(latestDefold({ url: base + '/latest', system: 'sunos sparc' }), /no Defold for this kind/);
    rmSync(downloads, { recursive: true });
    damaged = true;
    const bad = await latestDefold({ url: base + '/latest', system: 'linux x64' });
    await assert.rejects(downloadDefold(bad, downloads, { signal, progress: () => {} }), /damaged/);
    stall = true;
    const stop = new AbortController();
    await assert.rejects(downloadDefold(bad, downloads, { signal: stop.signal, progress: () => stop.abort() }), /^Error: Cancelled$/);
    assert.deepEqual(readdirSync(downloads), []);
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true });
  }
});

test('libraries of a project', () => {
  assert.deepEqual(dependenciesOf('[project]\ndependencies#0 = https://a/x.zip\ndependencies#1 = https://b/y.zip\n[other]\ndependencies = no\n'), ['https://a/x.zip', 'https://b/y.zip']);
  assert.deepEqual(dependenciesOf('[project]\ndependencies = https://a/x.zip,https://b/y.zip\n'), ['https://a/x.zip', 'https://b/y.zip']);
  assert.deepEqual(dependenciesOf(''), []);
  // As Bob does it: a later file with libraries replaces the whole list.
  const [a, b, none] = ['[project]\ndependencies#0 = https://a/x.zip\ndependencies#1 = https://a/y.zip\n', '[project]\ndependencies#5 = https://b/d.zip\ndependencies#1 = https://b/e.zip\n', '[project]\ntitle = x\n'];
  assert.deepEqual(layeredDependencies([a, b, none]), ['https://b/e.zip', 'https://b/d.zip']);
  assert.deepEqual(layeredDependencies([a, none]), ['https://a/x.zip', 'https://a/y.zip']);
});
