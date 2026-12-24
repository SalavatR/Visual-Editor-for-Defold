import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../src/core/compare';
import { Resources } from '../src/core/resources';
import { parse } from '../src/core/textproto';
import { addTileAnimation, buildTileMap, buildTileSource, cellsOf, paint, setGroup, showLayer } from '../src/core/tiles';

const png = (w: number, h: number) => {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return new Uint8Array(b);
};
const cell = (x: number, y: number, tile: number, more = '') => `  cell {\n    x: ${x}\n    y: ${y}\n    tile: ${tile}\n${more}  }\n`;
const old = '    h_flip: 0\n    v_flip: 0\n';
const map = (cells: string) => `tile_set: "/a.tilesource"\nlayers {\n  id: "ground"\n  z: 0.0\n${cells}}\nlayers {\n  id: "top"\n  z: 0.1\n}\nmaterial: "/m.material"\n`;
const read = (text: string, layer = 0) => cellsOf(parse(text.replace(/\r\n/g, '\n')).fields.filter(f => f.name === 'layers')[layer].msg);

test('painting changes only the cells it is about', () => {
  const text = map(cell(0, 0, 1) + cell(2, 0, 2, old) + cell(-1, 1, 3));
  assert.equal(paint(text, 0, [1, 0, 9, 0]), map(cell(0, 0, 1) + cell(1, 0, 9) + cell(2, 0, 2, old) + cell(-1, 1, 3)));
  assert.equal(paint(text, 0, [2, 0, 2, 1]), text.replace('h_flip: 0', 'h_flip: 1'));
  assert.equal(paint(text, 0, [0, 0, 1, 4]), map(cell(0, 0, 1, '    rotate90: 1\n') + cell(2, 0, 2, old) + cell(-1, 1, 3)));
  assert.equal(paint(text, 0, [2, 0, -1, 0]), map(cell(0, 0, 1) + cell(-1, 1, 3)));
  assert.equal(paint(text, 0, [0, 0, 1, 0, 7, 7, -1, 0]), text);
  // Back to where it was, also with Windows line endings.
  assert.equal(paint(paint(text, 0, [5, 5, 1, 0, 0, -3, 2, 3]), 0, [0, -3, -1, 0, 5, 5, -1, 0]), text);
  const windows = text.replace(/\n/g, '\r\n');
  assert.equal(paint(windows, 0, [1, 0, 9, 0]), paint(text, 0, [1, 0, 9, 0]).replace(/\n/g, '\r\n'));
  // Neighbours, some new, some replaced, some erased, in one stroke.
  assert.deepEqual(read(paint(text, 0, [2, 0, -1, 0, 1, 0, 4, 0, 3, 0, 5, 0, 0, 0, 6, 0])), [0, 0, 6, 0, 1, 0, 4, 0, 3, 0, 5, 0, -1, 1, 3, 0]);
  // An empty layer, and one whose cells are in no order.
  assert.equal(paint(text, 1, [1, 1, 2, 0]), text.replace('  z: 0.1\n', '  z: 0.1\n' + cell(1, 1, 2)));
  assert.deepEqual(read(paint(map(cell(5, 5, 1) + cell(0, 0, 1)), 0, [1, 1, 2, 0])), [5, 5, 1, 0, 0, 0, 1, 0, 1, 1, 2, 0]);
  // The same cell twice.
  assert.equal(paint(map(cell(0, 0, 1) + cell(0, 0, 2)), 0, [0, 0, 7, 0]), map(cell(0, 0, 7)));
  assert.throws(() => paint(text, 5, [0, 0, 1, 0]), /no longer exists/);
  assert.match(showLayer(text, 1, false), /id: "top"\n  z: 0.1\n  is_visible: 0\n/);
  assert.equal(showLayer(showLayer(text, 1, false), 1, true), text);
});

test('random strokes leave a file that holds the same cells', () => {
  let text = map('');
  const truth = new Map<string, number[]>();
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 200; i++) {
    const stroke = Array.from({ length: 1 + next(8) }, () => [next(12) - 6, next(12) - 6, next(3) ? next(20) : -1, next(8)]);
    text = paint(text, 0, stroke.flat());
    for (const [x, y, tile, flags] of stroke) tile < 0 ? truth.delete(`${x},${y}`) : truth.set(`${x},${y}`, [x, y, tile, flags]);
  }
  assert.deepEqual(read(text), [...truth.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]).flat());
  assert.equal(paint(text, 0, [...truth.values()].flatMap(([x, y]) => [x, y, -1, 0])), map(''));
});

test('tile sources: sheet, groups and animations', async () => {
  const text = 'image: "/t.png"\ntile_width: 16\ntile_height: 16\ntile_margin: 1\ntile_spacing: 2\ncollision: ""\nmaterial_tag: "tile"\nconvex_hulls {\n  index: 0\n  count: 8\n  collision_group: "wall"\n}\ncollision_groups: "wall"\n';
  const load = (t: string, size: [number, number] = [78, 38]) => buildTileSource(new Resources({ readBytes: async p => (p === '/t.png' ? png(...size) : undefined), readText: async () => undefined }), parse(t));
  const { tiles, nodes } = await load(text);
  assert.deepEqual([tiles.sheet!.columns, tiles.sheet!.rows, tiles.groups, tiles.tileGroups], [4, 2, ['wall'], ['wall']]);
  assert.match((await load(text, [10, 10])).tiles.problem!, /too small/);
  assert.match((await load(text.replace('/t.png', '/no.png'))).tiles.problem!, /not found/);

  const more = setGroup(text, [2], 'water');
  const after = await load(more);
  assert.deepEqual([after.tiles.tileGroups, after.tiles.groups], [['wall', '', 'water'], ['wall', 'water']]);
  assert.deepEqual(compare(nodes, after.nodes).after, { 'g:2': 'added' });
  // The shape that Defold worked out stays with its tile.
  assert.match(setGroup(text, [0], 'water'), /index: 0\n  count: 8\n  collision_group: "water"/);
  assert.match(setGroup(text, [0, 9], ''), /collision_group: ""/);
  assert.equal(setGroup(text, [9], ''), text);
  const moving = addTileAnimation(addTileAnimation(text, 1, 3), 0, 0);
  assert.deepEqual((await load(moving)).tiles.animations!.map(a => [a.id, a.from, a.to]), [['animation', 1, 3], ['animation_1', 0, 0]]);
});

test('tile maps compare cell by cell and tell what is missing', async () => {
  const res = (source?: string) => new Resources({ readBytes: async () => png(64, 32), readText: async () => source });
  const at = async (text: string, source?: string) => buildTileMap(res(source), parse(text));
  const text = map(cell(0, 0, 1) + cell(1, 0, 2));
  const [a, b] = [await at(text, 'image: "/t.png"\ntile_width: 16\ntile_height: 16\n'), await at(paint(text, 0, [0, 0, 5, 0, 1, 0, -1, 0, 3, 3, 1, 0]))];
  assert.deepEqual([a.tiles.sheet!.columns, a.tiles.sheet!.rows, a.tiles.problem], [4, 2, undefined]);
  assert.match(b.tiles.problem!, /not found/);
  assert.deepEqual(compare(a.nodes, b.nodes), { before: { 'c:ground/0,0': 'changed', 'c:ground/1,0': 'removed' }, after: { 'c:ground/0,0': 'changed', 'c:ground/3,3': 'added' } });
});
