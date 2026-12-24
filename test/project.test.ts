import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readBake, stripAtlas } from '../src/core/spineBake';
import { ProjectSource } from '../src/host/project';

/** An archive with uncompressed files; readers here do not check sums. */
function zip(files: Record<string, string>): Buffer {
  const [local, central]: Buffer[][] = [[], []];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const [n, d] = [Buffer.from(name), Buffer.from(text)];
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt32LE(d.length, 18);
    head.writeUInt32LE(d.length, 22);
    head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt32LE(d.length, 20);
    entry.writeUInt32LE(d.length, 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(at, 42);
    local.push(head, n, d);
    central.push(entry, n);
    at += head.length + n.length + d.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, end]);
}

test('libraries are the ones that game.project names, not leftovers of other versions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'project-'));
  try {
    mkdirSync(join(root, '.internal/lib'), { recursive: true });
    const add = (url: string, text: string, time: number) => {
      const file = join(root, '.internal/lib', createHash('sha1').update(url).digest('hex') + '-tag.zip');
      writeFileSync(file, zip({ 'x-1/game.project': '[library]\ninclude_dirs = lib\n', 'x-1/lib/a.txt': text }));
      utimesSync(file, time, time);
    };
    add('https://e.com/1.zip', 'one', 100);
    add('https://e.com/2.zip', 'two', 200);
    add('https://e.com/3.zip', 'three', 300);
    const read = async (dependencies: string) => {
      writeFileSync(join(root, 'game.project'), `[project]\n${dependencies}\n`);
      return new ProjectSource(root).readText('/lib/a.txt');
    };
    assert.equal(await read('dependencies#0 = https://e.com/2.zip'), 'two');
    assert.equal(await read('dependencies = https://e.com/1.zip,https://e.com/2.zip'), 'one');
    // Not fetched yet: the newest of what is there.
    assert.equal(await read('dependencies#0 = https://e.com/4.zip'), 'three');
    assert.equal(await read(''), undefined);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('poses of the Spine plugin are split into images', () => {
  assert.ok(stripAtlas(['a', 'b']).length > 64);
  const v = (x: number, y: number, u: number, w: number) => [x, y, u, w, 1, 1, 1, 0.5, 0, 0, 0];
  // Two quads: the first shows image 1, the second image 0.
  const vertices = [v(0, 0, 4, 1), v(0, 2, 4, 0), v(2, 2, 5, 0), v(2, 0, 5, 1), v(5, 5, 0, 1), v(5, 6, 0, 0), v(6, 6, 1, 0), v(6, 5, 1, 1)].flat();
  const indices = [0, 1, 2, 2, 3, 0, 4, 5, 6, 6, 7, 4];
  const b = Buffer.alloc(8 + 12 + vertices.length * 4 + indices.length * 4 + 12);
  b.writeInt32LE(1, 0);
  b.writeFloatLE(30, 4);
  [8, 12, 1].forEach((n, i) => b.writeInt32LE(n, 8 + i * 4));
  vertices.forEach((n, i) => b.writeFloatLE(n, 20 + i * 4));
  indices.forEach((n, i) => b.writeInt32LE(n, 20 + vertices.length * 4 + i * 4));
  [0, 12, 1].forEach((n, i) => b.writeInt32LE(n, b.length - 12 + i * 4));
  const parts = readBake(b, ['a', 'b']).parts(0);
  assert.deepEqual(parts.map(p => p.region), ['b', 'a']);
  assert.deepEqual(parts[0].uvs, [0, 1, 0, 0, 1, 0, 1, 1]);
  assert.deepEqual(parts[1], { region: 'a', positions: [5, 5, 5, 6, 6, 6, 6, 5], uvs: [0, 1, 0, 0, 1, 0, 1, 1], indices: [0, 1, 2, 2, 3, 0], color: [1, 1, 1, 0.5], blend: 'additive' });
});
