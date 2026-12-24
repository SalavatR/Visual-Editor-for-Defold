import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersion, newest, parseLibrary } from '../src/core/libraries';
import { checkLibraries } from '../src/host/libraries';
import { serveRepository } from './repository';

test('addresses of the usual hosts, and the same address for another version', () => {
  const cases: [string, string, string, string][] = [
    ['https://github.com/o/r/archive/refs/tags/1.0.zip', 'https://github.com/o/r', '1.0', 'https://github.com/o/r/archive/refs/tags/v2.zip'],
    ['https://github.com/o/r/archive/1.0.zip', 'https://github.com/o/r', '1.0', 'https://github.com/o/r/archive/v2.zip'],
    ['https://gitlab.example.com/a/b/r/-/archive/v1.0/r-v1.0.zip?private_token=abc', 'https://gitlab.example.com/a/b/r', 'v1.0', 'https://gitlab.example.com/a/b/r/-/archive/v2/r-v2.zip?private_token=abc'],
    ['https://me:pw@bitbucket.org/o/r/get/1.0.zip', 'https://bitbucket.org/o/r', '1.0', 'https://me:pw@bitbucket.org/o/r/get/v2.zip'],
  ];
  for (const [url, repository, ref, next] of cases) {
    const l = parseLibrary(url)!;
    assert.deepEqual([l.repository, l.ref, l.withTag!('v2')], [repository, ref, next]);
    assert.doesNotMatch(l.page, /abc|pw/);
    assert.equal(l.withTag!(ref), url);
  }
  assert.equal(parseLibrary('https://github.com/o/r/releases/download/1.0/lib.zip')!.withTag, undefined);
  for (const other of ['https://example.com/lib.zip', 'file:///x/archive/1.zip', 'ext::sh -c x', '']) assert.equal(parseLibrary(other), undefined);
});

test('the newest version is found by number', () => {
  assert.equal(newest(['1.9.0', '1.10.0', '1.2.0'], '1.2.0'), '1.10.0');
  assert.equal(newest(['v1.0.1', '1.1.0', 'other-9.0'], 'v1.0.1'), '1.1.0');
  assert.equal(newest(['21', '22', '20210101'], '21'), '22');
  assert.equal(newest(['1.0', '2.0-beta1'], '1.0'), '1.0');
  assert.equal(newest(['2.0-beta1', '2.0-beta10', '2.0-beta2'], '2.0-beta1'), '2.0-beta10');
  assert.equal(newest(['2.0-beta1', '2.0'], '2.0-beta1'), '2.0');
  assert.equal(newest(['nightly'], undefined), undefined);
});

test('versions, commits and branches', () => {
  const id = 'a'.repeat(40);
  const tags = new Map([['1.0', id], ['1.5', 'b'.repeat(40)], ['2.0', 'c'.repeat(40)]]);
  const at = (ref: string) => compareVersion(parseLibrary(`https://github.com/o/r/archive/${ref}.zip`)!, tags);
  assert.deepEqual([at('1.0').latest, at('1.0').major], ['2.0', true]);
  assert.deepEqual([at('2.0').latest, at('2.0').next], ['2.0', undefined]);
  assert.equal(at(id).current, '1.0');
  assert.deepEqual([at('d'.repeat(40)).fixed, at('master').fixed, at('master').latest, at('master').next], ['commit', 'branch', '2.0', undefined]);
});

test('asking a server: found, refused, missing, and secrets stay where they belong', async () => {
  const open = await serveRepository('o/r', ['1.0', '1.1']);
  const secret = `Basic ${Buffer.from('oauth2:s3cret').toString('base64')}`;
  const closed = await serveRepository('a/b/lib', ['v1.0', 'v2.0'], q => q.headers.authorization === secret);
  try {
    const good = `${open.origin}/o/r/archive/refs/tags/1.0.zip`;
    const commit = `${open.origin}/o/r/archive/${open.commits['1.1']}.zip`;
    const none = `${open.origin}/o/none/archive/1.0.zip`;
    const own = `${closed.origin}/a/b/lib/-/archive/v1.0/lib-v1.0.zip`;
    const found = await checkLibraries([good, commit, none, own, `${own}?private_token=s3cret`, `${own}?private_token=wrong`, 'http://127.0.0.1:1/o/r/archive/1.zip', 'https://example.com/lib.zip']);
    assert.deepEqual(found[good], { current: '1.0', latest: '1.1', page: `${open.origin}/o/r/releases`, next: `${open.origin}/o/r/archive/refs/tags/1.1.zip` });
    assert.equal(found[commit].current, '1.1');
    assert.equal(found[none].error, 'No such repository');
    assert.match(found[own].error!, /^Access denied/);
    assert.match(found[`${own}?private_token=wrong`].error!, /^Access denied/);
    assert.equal(found[`${own}?private_token=s3cret`].next, `${closed.origin}/a/b/lib/-/archive/v2.0/lib-v2.0.zip?private_token=s3cret`);
    assert.equal(found['http://127.0.0.1:1/o/r/archive/1.zip'].error, 'The server cannot be reached');
    assert.match(found['https://example.com/lib.zip'].error!, /does not tell/);
    assert.ok(open.seen.length && open.seen.every(s => !s.authorization && !s.token));
    assert.ok(closed.seen.every(s => !s.url.includes('s3cret')));
    assert.ok(closed.seen.some(s => s.token === 's3cret' && s.url.startsWith('/api/v4/projects/a%2Fb%2Flib/repository/tags')));
  } finally {
    open.close();
    closed.close();
  }
});
