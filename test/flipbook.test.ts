import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flipAt, flipbooksOf } from '../src/core/flipbook';
import { buildGui } from '../src/core/gui';
import { Resources } from '../src/core/resources';
import { buildScene } from '../src/core/scene';
import { encodeString, parse } from '../src/core/textproto';

const run = (playback: string, steps: number, gui = false, flip = {}, n = 4) =>
  Array.from({ length: steps }, (_, i) => flipAt({ frames: Array(n).fill({ image: '' }), playback: 'PLAYBACK_' + playback, fps: 10 }, flip, i / 10, gui)).join('');

test('frames follow each other as in the engine', () => {
  assert.equal(run('LOOP_FORWARD', 6), '012301');
  assert.equal(run('LOOP_BACKWARD', 6), '321032');
  assert.equal(run('LOOP_PINGPONG', 8), '01232101');
  assert.equal(run('LOOP_PINGPONG', 10, true), '0123321001', 'GUI nodes show the outer frames twice');
});

test('what plays once stays at its end', () => {
  assert.equal(run('ONCE_FORWARD', 6), '012333');
  assert.equal(run('ONCE_BACKWARD', 6), '321000');
  assert.equal(run('ONCE_PINGPONG', 8), '01232111');
  assert.equal(run('ONCE_PINGPONG', 10, true), '0123321000');
});

test('sprites have a start and a speed of their own', () => {
  assert.equal(run('LOOP_FORWARD', 4, false, { offset: 0.5 }), '2301');
  assert.equal(run('LOOP_FORWARD', 4, false, { rate: 2 }), '0202');
  assert.equal(run('LOOP_BACKWARD', 3, false, { offset: 0.25 }), '210');
});

const image = (name: string, more = '') => `  images {\n    image: "/${name}.png"\n${more}  }\n`;
const animation = (id: string, body: string) => `animations {\n  id: "${id}"\n${body}}\n`;
const files: Record<string, string> = {
  '/a.atlas': 'images {\n  image: "/a.png"\n}\n' + animation('run', image('a') + image('b', '    pivot_x: 0.25\n    pivot_y: 0.0\n') + '  playback: PLAYBACK_LOOP_FORWARD\n  fps: 12\n  flip_horizontal: 1\n') +
    animation('one', image('a')) + animation('still', image('a') + image('b') + '  playback: PLAYBACK_NONE\n'),
  '/n.atlas': 'images {\n  image: "/n/b.png"\n}\n',
  '/t.tilesource': 'image: "/t.png"\ntile_width: 8\ntile_height: 8\n' + animation('spin', '  start_tile: 3\n  end_tile: 5\n  playback: PLAYBACK_LOOP_PINGPONG\n'),
};
const res = () => new Resources({ readText: async p => files[p], readBytes: async () => undefined });
const sprite = (id: string, data: string) => `embedded_components {\n  id: "${id}"\n  type: "sprite"\n  data: ${encodeString(data)}\n}\n`;
const texture = (path: string, sampler = 'texture_sampler') => `textures {\n  sampler: "${sampler}"\n  texture: "${path}"\n}\n`;

test('a scene keeps every animation once, with all frames', async () => {
  const r = res();
  const nodes = await buildScene(r, parse(
    sprite('x', `default_animation: "run"\n${texture('/a.atlas')}`) + sprite('y', `default_animation: "run"\noffset: 0.5\nplayback_rate: 2.0\n${texture('/a.atlas')}`) +
    sprite('t', `default_animation: "spin"\n${texture('/t.tilesource')}`)), 'go', '/x.go');
  const [x, y, t] = nodes.map(n => (n.visual?.kind === 'sprite' ? n.visual.flip : undefined));
  const books = (await flipbooksOf(r, nodes))!;
  assert.equal(Object.keys(books).length, 2);
  assert.equal(x!.of, y!.of);
  assert.deepEqual([y!.offset, y!.rate], [0.5, 2]);
  assert.deepEqual(books[x!.of], { playback: 'PLAYBACK_LOOP_FORWARD', fps: 12, frames: [{ image: '/a.png', pivot: [0.5, 0.5], flipX: true }, { image: '/b.png', pivot: [0.25, 1], flipX: true }] });
  assert.deepEqual(books[t!.of].frames.map(f => f.tile!.index), [2, 3, 4]);
});

test('what stands still has nothing to play', async () => {
  const r = res();
  const nodes = await buildScene(r, parse(['a', 'one', 'still'].map(id => sprite(id, `default_animation: "${id}"\n${texture('/a.atlas')}`)).join('') +
    sprite('stopped', `default_animation: "run"\nplayback_rate: 0.0\n${texture('/a.atlas')}`)), 'go', '/x.go');
  assert.ok(nodes.every(n => n.visual?.kind === 'sprite' && !n.visual.flip && !n.error));
  assert.equal(await flipbooksOf(r, nodes), undefined);
});

test('the other textures of a sprite follow by name', async () => {
  const r = res();
  const nodes = await buildScene(r, parse(sprite('x', `default_animation: "run"\n${texture('/a.atlas')}${texture('/n.atlas', 'normal')}`)), 'go', '/x.go');
  const [book] = Object.values((await flipbooksOf(r, nodes))!);
  assert.deepEqual(book.more!.map(l => l.map(f => f?.image)), [[undefined, undefined]], 'b is no image of its own in the first atlas');
  files['/a.atlas'] += 'images {\n  image: "/b.png"\n}\n';
  const again = res();
  const [named] = Object.values((await flipbooksOf(again, await buildScene(again, parse(sprite('x', `default_animation: "run"\n${texture('/a.atlas')}${texture('/n.atlas', 'normal')}`)), 'go', '/x.go')))!);
  assert.deepEqual(named.more!.map(l => l.map(f => f?.image)), [[undefined, '/n/b.png']]);
});

test('GUI nodes play too, also inside of a scene', async () => {
  files['/m.gui'] = `script: ""\ntextures {\n  name: "a"\n  texture: "/a.atlas"\n}\nnodes {\n  type: TYPE_BOX\n  id: "n"\n  texture: "a/run"\n}\nnodes {\n  type: TYPE_BOX\n  id: "s"\n  texture: "a/a"\n}\n`;
  const r = res();
  const { nodes } = await buildGui(r, parse(files['/m.gui']), '/m.gui', '');
  assert.deepEqual(nodes.map(n => n.visual?.kind === 'gui' && !!n.visual.flip), [true, false]);
  const scene = await buildScene(r, parse('components {\n  id: "g"\n  component: "/m.gui"\n}\n'), 'go', '/x.go');
  assert.equal(Object.keys((await flipbooksOf(r, scene))!).length, 1);
});
