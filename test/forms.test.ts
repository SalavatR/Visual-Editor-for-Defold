import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../src/core/compare';
import { changesUnder, markForm } from '../src/core/forms';
import { describe } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { ROOT_TYPES } from '../src/core/schema';
import { parse } from '../src/core/textproto';

const res = new Resources({ readText: async () => undefined, readBytes: async () => undefined });
const differ = async (ext: string, a: string, b: string) => {
  const [x, y] = await Promise.all([a, b].map(async t => markForm(await describe(res, parse(t), ROOT_TYPES[ext], []))));
  return compare(x, y);
};
const constant = (name: string, x: string) => `fragment_constants {\n  name: "${name}"\n  type: CONSTANT_TYPE_USER\n  value {\n    x: ${x}\n  }\n}\n`;

test('fields of a form are compared by value, and items by name', async () => {
  const base = 'name: "m"\nvertex_program: "/a.vp"\nfragment_program: "/a.fp"\n';
  // Only written in another way.
  assert.deepEqual(await differ('material', base + constant('tint', '1.0'), base + constant('tint', '1')), { before: {}, after: {} });
  const { before, after } = await differ('material', base + constant('tint', '1.0') + constant('old', '1.0'), base.replace('/a.fp', '/b.fp') + constant('new', '2.0') + constant('tint', '0.5'));
  assert.equal(after['/fragment_program'], 'changed');
  assert.equal(after['/fragment_constants/"new"'], 'added');
  assert.equal(before['/fragment_constants/"old"'], 'removed');
  // The value of "tint" changed, though it is at another place now.
  const tint = Object.keys(after).filter(k => k.startsWith('/fragment_constants/"tint"/'));
  assert.ok(tint.length > 0 && tint.every(k => after[k] === 'changed' && /value/.test(k)), tint.join());
  assert.equal(after['/fragment_constants/"tint"'], undefined);
  assert.ok(changesUnder(after, '/fragment_constants/"tint"'));
  assert.ok(!changesUnder(after, '/vertex_program'));
});

test('cells of a tile map are not in the form but count as a change', async () => {
  const map = (tile: number) => `tile_set: "/t.tilesource"\nlayers {\n  id: "ground"\n  z: 0.0\n  cell {\n    x: 0\n    y: 0\n    tile: ${tile}\n  }\n}\n`;
  assert.deepEqual((await differ('tilemap', map(1), map(2))).after, { '/layers/"ground"': 'changed' });
});
