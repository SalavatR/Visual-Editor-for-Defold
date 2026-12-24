import assert from 'node:assert/strict';
import { test } from 'node:test';
import { packJob } from '../src/core/atlas';
import { readPacked } from '../src/core/packed';
import { parse } from '../src/core/textproto';

test('the packer gets every file once', () => {
  const text = 'images { image: "/a.png" }\nanimations { id: "x" images { image: "/a.png" } images { image: "/b.png" } }\n';
  assert.deepEqual(packJob(parse(text)), { text, images: ['/a.png', '/b.png'] });
  assert.throws(() => packJob(parse('images { }')), /no file/);
});

test('the answer of the packer is read, with outlines from the top', () => {
  const out: Buffer[] = [];
  const int = (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n); out.push(b); };
  const float = (n: number) => { const b = Buffer.alloc(4); b.writeFloatBE(n); out.push(b); };
  const block = (b: Buffer) => (int(b.length), out.push(b));
  [1, 100, 50].forEach(int);
  block(Buffer.from('png'));
  int(2);
  for (let i = 0; i < 2; i++) {
    block(Buffer.from('/é.png'));
    [0, 1, 8].forEach(int);
    [0, 1, 0.5, 1, 0.5, 0, 0, 0].forEach(float);
  }
  const p = readPacked(new Uint8Array(Buffer.concat(out)));
  assert.deepEqual(p.images[0], { image: '/é.png', page: 0, rotated: true, points: [0, 0, 50, 0, 50, 50, 0, 50] });
  assert.equal(p.pages[0].used, 0.5, 'a file that is used twice takes its place once');
  assert.equal(Buffer.from(p.pages[0].png).toString(), 'png');
});
