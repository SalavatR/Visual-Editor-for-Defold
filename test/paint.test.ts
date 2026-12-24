import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arcOf, guiScenes, mapOrder, paintOrder, paintTogether } from '../src/core/gui';
import type { SceneNode } from '../src/core/scene';
import { parse } from '../src/core/textproto';
import { readHulls } from '../src/core/tiles';
import { spreadTiles, tileUv } from '../src/webview/quads';

interface Info { layer?: number; enabled?: boolean; visible?: boolean; clip?: { inverted: boolean; visible: boolean } }
const infos = new Map<SceneNode, Info>();
const node = (key: string, info: Info = {}, ...children: SceneNode[]) => {
  const n = { key, children } as unknown as SceneNode;
  infos.set(n, info);
  return n;
};
const paint = (...roots: SceneNode[]) => paintOrder(roots, n => ({ layer: undefined, enabled: true, visible: true, ...infos.get(n) }));
const show = (steps: ReturnType<typeof paint>) => steps.map(s => (s.step === 'draw' ? s.key : `${s.step} ${s.key}`)).join(', ');

test('several GUIs: first nodes, then second ones, in the order of the file', () => {
  const [a, b] = [paint(node('a1'), node('a2', {}, node('a3'))), paint(node('b1', {}, node('b2')), node('b3'), node('b4'))];
  assert.equal(show(paintTogether([a, b])), 'a1, b1, a2, b2, a3, b3, b4');
  assert.equal(show(paintTogether([a])), show(a));
});

test('hidden nodes and layers count for the number', () => {
  const a = paint(node('off', { enabled: false }, node('child')), node('a3'), node('low', { layer: 1 }), node('a5'));
  assert.equal(show(a), 'a3, a5, low');
  assert.deepEqual(a.map(s => s.index), [3, 4, 5]);
  assert.equal(show(paintTogether([a, paint(node('b1'), node('b2'), node('b3'), node('b4'))])), 'b1, b2, a3, b3, a5, b4, low');
});

test('what a clipping node cuts stays together', () => {
  const clip = { inverted: false, visible: true };
  const a = paint(node('m', { clip }, node('in1'), node('n', { clip }, node('in2'))), node('after'));
  assert.equal(show(a), 'm, mask m, in1, n, mask n, in2, unmask n, unmask m, after');
  assert.equal(show(paintTogether([a, paint(node('b1'), node('b2'))])), 'm, mask m, in1, n, mask n, in2, unmask n, unmask m, b1, b2, after');
  assert.equal(show(paintTogether([a])), show(a));
});

test('objects of a large collection come in the order of a Clojure map', () => {
  const few = ['c', 'b', 'a'];
  assert.deepEqual([...mapOrder(few).keys()], few);
  const many = [...Array(9).keys()].map(i => `obj_${i}`);
  // Printed by Clojure itself: (keys (into {} ...))
  assert.deepEqual([...mapOrder(many).keys()], ['obj_6', 'obj_2', 'obj_0', 'obj_3', 'obj_4', 'obj_5', 'obj_7', 'obj_8', 'obj_1']);
  const t = { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };
  const go = (id: string, ...children: SceneNode[]) => ({ id, t, kind: 'go', children: [{ id: 'gui', t, kind: 'component', children: [], visual: { kind: 'guiScene', nodes: [], paint: [{ key: id }] } }, ...children] }) as unknown as SceneNode;
  const nested = { id: 'inner', t, kind: 'collection', children: [go('y'), go('x')] } as unknown as SceneNode;
  const list = guiScenes([nested, ...many.slice(1).map(id => go(id)), go('parent')]).map(s => s.paint[0].key);
  assert.deepEqual(list, [...[...mapOrder([...many.slice(1), 'parent']).keys()], 'y', 'x']);
});

test('several GUIs: deeper ones first, also in nested and turned objects', () => {
  const place = (z: number, r = [0, 0, 0, 1], s = 1, p = [0, 0]) => ({ p: [...p, z], r, s: [s, s, s] });
  const gui = (id: string, t: object, ...more: number[]) => ({
    id, kind: 'go', t, children: [{
      id: 'gui', kind: 'component', t: place(0), children: [],
      visual: { kind: 'guiScene', nodes: [0, ...more].map((z, i) => ({ key: `${id}${i + 1}`, t: place(z), children: [] })), paint: [0, ...more].map((_, i) => ({ key: `${id}${i + 1}`, step: 'draw', depth: 0, index: i + 1 })) },
    }],
  });
  const order = (...nodes: object[]) => show(paintTogether(guiScenes(nodes as unknown as SceneNode[]).map(v => v.paint)));
  assert.equal(order(gui('a', place(0.5), 0), gui('b', place(0), 0)), 'b1, b2, a1, a2');
  assert.equal(order(gui('a', place(0), 0), gui('b', place(0), 0)), 'a1, b1, a2, b2');
  // Depth of a node counts, too.
  assert.equal(order(gui('a', place(0), 0.2), gui('b', place(0.1))), 'a1, b1, a2');
  // 0.5 in an object of half the size is 0.25.
  const holder = (t: object, ...children: object[]) => ({ id: 'c', kind: 'collection', t, children });
  assert.equal(order(holder(place(0, undefined, 0.5), gui('a', place(0.5))), gui('b', place(0.3))), 'a1, b1');
  // Turned by 90 degrees around x, up becomes near; around y, right becomes far.
  const half = Math.SQRT1_2;
  assert.equal(order(holder(place(0, [half, 0, 0, half]), gui('a', place(0, undefined, 1, [0, 5]))), gui('b', place(1))), 'b1, a1');
  assert.equal(order(gui('b', place(-1)), holder(place(0, [0, half, 0, half]), gui('a', place(0, undefined, 1, [5, 0])))), 'a1, b1');
});

test('a text follows an arc only with a valid angle', () => {
  assert.deepEqual(arcOf(parse('arc_angle: 90.0')), { arc: [100, 90] });
  assert.deepEqual(arcOf(parse('arc_radius: -50.0\narc_angle: 360.0')), { arc: [-50, 360] });
  for (const text of ['', 'arc_radius: 50.0', 'arc_angle: 0.0', 'arc_angle: -10.0', 'arc_angle: 400.0']) assert.deepEqual(arcOf(parse(text)), {});
});

test('collision outlines are read tile by tile', () => {
  const b = Buffer.alloc(4 * 11);
  [2, 0, 4].forEach((n, i) => b.writeInt32BE(n, i * 4));
  [0, 0, 7, 0, 7, 7, 0, 7].forEach((n, i) => b.writeFloatBE(n, 12 + i * 4));
  assert.deepEqual(readHulls(new Uint8Array(b)), [[], [0, 0, 7, 0, 7, 7, 0, 7]]);
  assert.deepEqual(readHulls(new Uint8Array()), []);
});

test('tiles get a place of their own, away from their neighbours', () => {
  const info = { w: 16, h: 8, margin: 0, spacing: 0 };
  const spread = spreadTiles(info, [7, 2, 7, 40, 3])!;
  assert.deepEqual([...spread.at.keys()], [2, 3, 7, 40]);
  const places = [...spread.at.values()];
  for (const p of places) assert.ok(p.x >= 4 && p.y >= 4 && p.x + 20 <= spread.w && p.y + 12 <= spread.h);
  places.forEach((a, i) => places.slice(i + 1).forEach(b => assert.ok(Math.abs(a.x - b.x) >= 24 || Math.abs(a.y - b.y) >= 16)));
  const p = spread.at.get(7)!;
  assert.deepEqual(tileUv(info, 7, spread.w, spread.h, 0, p), [p.x / spread.w, p.y / spread.h, (p.x + 16) / spread.w, p.y / spread.h, (p.x + 16) / spread.w, (p.y + 8) / spread.h, p.x / spread.w, (p.y + 8) / spread.h]);
  assert.equal(spreadTiles(info, []), undefined);
  assert.equal(spreadTiles({ ...info, w: 5000 }, [0]), undefined);
});
