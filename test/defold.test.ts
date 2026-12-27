import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dependenciesOf, layeredDependencies } from '../src/core/settings';
import { findDefold, listDefolds } from '../src/host/defold';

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

test('libraries of a project', () => {
  assert.deepEqual(dependenciesOf('[project]\ndependencies#0 = https://a/x.zip\ndependencies#1 = https://b/y.zip\n[other]\ndependencies = no\n'), ['https://a/x.zip', 'https://b/y.zip']);
  assert.deepEqual(dependenciesOf('[project]\ndependencies = https://a/x.zip,https://b/y.zip\n'), ['https://a/x.zip', 'https://b/y.zip']);
  assert.deepEqual(dependenciesOf(''), []);
  // As Bob does it: a later file with libraries replaces the whole list.
  const [a, b, none] = ['[project]\ndependencies#0 = https://a/x.zip\ndependencies#1 = https://a/y.zip\n', '[project]\ndependencies#5 = https://b/d.zip\ndependencies#1 = https://b/e.zip\n', '[project]\ntitle = x\n'];
  assert.deepEqual(layeredDependencies([a, b, none]), ['https://b/e.zip', 'https://b/d.zip']);
  assert.deepEqual(layeredDependencies([a, none]), ['https://a/x.zip', 'https://a/y.zip']);
});
