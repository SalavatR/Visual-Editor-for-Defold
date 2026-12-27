import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Path } from '../src/core/edit';
import { apply, canAdd, canSet, Lua, names, read, Step } from '../src/core/scriptNodes';

const value = (text: string, file: string, path: Path, name: string, metas?: string[]) => {
  const got = read(text, file, path, name, metas);
  return got && 'value' in got ? got.value : undefined;
};
const nodes = (text: string, file: string, path: Path, name: string) => {
  const got = read(text, file, path, name);
  assert.ok(got && 'nodes' in got, `${name} is a list`);
  return got.nodes;
};
const add = (text: string, file: string, name: string, v: Lua, path: Path = []) => apply(text, file, { op: 'add', path, name, value: v }).text;

const COLLECTION = '/main/main.collection';
const EMPTY = 'name: "main"\nscale_along_z: 0\n';

test('a game object with components goes into a collection', () => {
  let text = add(EMPTY, COLLECTION, 'children', {
    type: 'go', id: 'hero', position: [10, 20, 0.5], rotation: [0, 0, 90],
    components: [{ type: 'component-reference', path: '/main/hero.script' }, { type: 'sprite', id: 'body', blend_mode: 'blend-mode-add', image: '/main/hero.atlas' }],
    children: [{ type: 'go-reference', path: '/main/gun.go' }],
  });
  const [hero] = nodes(text, COLLECTION, [], 'children');
  assert.equal(nodes(text, COLLECTION, [], 'children').length, 1);
  assert.deepEqual([value(text, COLLECTION, hero, 'id'), value(text, COLLECTION, hero, 'type'), value(text, COLLECTION, hero, 'position'), value(text, COLLECTION, hero, 'rotation'), value(text, COLLECTION, hero, 'scale')], ['hero', 'go', [10, 20, 0.5], [0, 0, 90], [1, 1, 1]]);
  const [gun] = nodes(text, COLLECTION, hero, 'children');
  assert.deepEqual([value(text, COLLECTION, gun, 'id'), value(text, COLLECTION, gun, 'path'), value(text, COLLECTION, gun, 'type')], ['gun', '/main/gun.go', 'go-reference']);
  const [script, sprite] = nodes(text, COLLECTION, hero, 'components');
  assert.equal(value(text, COLLECTION, script, 'path'), '/main/hero.script');
  assert.deepEqual([value(text, COLLECTION, sprite, 'type'), value(text, COLLECTION, sprite, 'id'), value(text, COLLECTION, sprite, 'blend_mode'), value(text, COLLECTION, sprite, 'image')], ['sprite', 'body', 'blend-mode-add', '/main/hero.atlas']);
  text = apply(text, COLLECTION, { op: 'set', path: hero, name: 'id', value: 'player' }).text;
  assert.equal(value(text, COLLECTION, hero, 'id'), 'player');
  // Its children go with it.
  assert.equal(nodes(apply(text, COLLECTION, { op: 'remove', path: [], name: 'children', child: hero }).text, COLLECTION, [], 'children').length, 0);
  assert.throws(() => add(text, COLLECTION, 'children', { type: 'go', id: 'player' }), /already used/);
  assert.throws(() => add(text, COLLECTION, 'children', { type: 'tree' }), /type has to be/);
});

test('nodes that scripts hold are found after others are gone', () => {
  let text = EMPTY;
  for (const id of ['a', 'b', 'c']) text = add(text, COLLECTION, 'children', { type: 'go', id });
  const held = nodes(text, COLLECTION, [], 'children');
  const out = apply(text, COLLECTION, { op: 'remove', path: [], name: 'children', child: held[0] }, [], held);
  assert.equal(out.follow[0], undefined);
  assert.deepEqual(out.follow.slice(1).map(p => value(out.text, COLLECTION, p!, 'id')), ['b', 'c']);
  const back = apply(text, COLLECTION, { op: 'reorder', path: [], name: 'children', children: [held[2], held[0], held[1]] }, [], held);
  assert.deepEqual(nodes(back.text, COLLECTION, [], 'children').map(p => value(back.text, COLLECTION, p, 'id')), ['c', 'a', 'b']);
  assert.deepEqual(back.follow.map(p => value(back.text, COLLECTION, p!, 'id')), ['a', 'b', 'c']);
  assert.equal(nodes(apply(text, COLLECTION, { op: 'clear', path: [], name: 'children' }).text, COLLECTION, [], 'children').length, 0);
});

test('atlases, tile sources, tile maps, particles and collision objects', () => {
  const atlas = add('', '/a.atlas', 'animations', { id: 'run', fps: 12, playback: 'playback-loop-forward', images: [{ image: '/a.png' }, { image: '/b.png' }] });
  const [run] = nodes(atlas, '/a.atlas', [], 'animations');
  assert.deepEqual([value(atlas, '/a.atlas', run, 'fps'), nodes(atlas, '/a.atlas', run, 'images').map(i => value(atlas, '/a.atlas', i, 'image'))], [12, ['/a.png', '/b.png']]);

  let source = add('image: "/t.png"\ntile_width: 16\ntile_height: 16\n', '/t.tilesource', 'collision_groups', { id: 'wall' });
  source = add(source, '/t.tilesource', 'collision_groups', { id: 'floor' });
  const groups = nodes(source, '/t.tilesource', [], 'collision_groups');
  assert.deepEqual(groups.map(g => value(source, '/t.tilesource', g, 'id')), ['wall', 'floor']);

  const map = add('tile_set: "/t.tilesource"\n', '/m.tilemap', 'layers', { id: 'ground', visible: false, tiles: { $tiles: [0, 1, 5, 0, -2, 3, 7, 5] } });
  const [layer] = nodes(map, '/m.tilemap', [], 'layers');
  assert.deepEqual(value(map, '/m.tilemap', layer, 'tiles'), { $tiles: [0, 1, 5, 0, -2, 3, 7, 5] });
  assert.deepEqual([value(map, '/m.tilemap', layer, 'visible'), value(map, '/m.tilemap', [], 'tile_source')], [false, '/t.tilesource']);

  const fx = add('', '/f.particlefx', 'emitters', { type: 'emitter-type-sphere', id: 'smoke', modifiers: [{ type: 'modifier-type-vortex' }] });
  const [emitter] = nodes(fx, '/f.particlefx', [], 'emitters');
  assert.deepEqual([value(fx, '/f.particlefx', emitter, 'type'), nodes(fx, '/f.particlefx', emitter, 'modifiers').map(m => value(fx, '/f.particlefx', m, 'type'))], ['emitter-type-sphere', ['modifier-type-vortex']]);

  let box = 'type: COLLISION_OBJECT_TYPE_DYNAMIC\nmass: 1.0\nfriction: 0.1\nrestitution: 0.5\ngroup: "default"\n';
  box = add(box, '/c.collisionobject', 'shapes', { type: 'shape-type-sphere', diameter: 10 });
  box = add(box, '/c.collisionobject', 'shapes', { type: 'shape-type-box', dimensions: [20, 30, 40], position: [1, 2, 3] });
  const [sphere, cube] = nodes(box, '/c.collisionobject', [], 'shapes');
  assert.deepEqual([value(box, '/c.collisionobject', sphere, 'diameter'), value(box, '/c.collisionobject', cube, 'dimensions'), value(box, '/c.collisionobject', cube, 'type')], [10, [20, 30, 40], 'shape-type-box']);
  box = apply(box, '/c.collisionobject', { op: 'remove', path: [], name: 'shapes', child: sphere }).text;
  assert.deepEqual(value(box, '/c.collisionobject', nodes(box, '/c.collisionobject', [], 'shapes')[0], 'dimensions'), [20, 30, 40]);
});

test('nodes of a GUI', () => {
  let text = add('script: ""\n', '/a.gui', 'layers', { name: 'front' });
  text = add(text, '/a.gui', 'fonts', { name: 'big', font: '/big.font' });
  text = add(text, '/a.gui', 'nodes', { type: 'gui-node-type-box', id: 'panel', size: [300, 100, 0], color: [1, 0, 0, 1], layer: 'front', nodes: [{ type: 'gui-node-type-text', text: 'Hi', font: 'big' }] });
  const [panel] = nodes(text, '/a.gui', [], 'nodes');
  const [label] = nodes(text, '/a.gui', panel, 'nodes');
  assert.deepEqual([value(text, '/a.gui', panel, 'type'), value(text, '/a.gui', panel, 'size'), value(text, '/a.gui', panel, 'color'), value(text, '/a.gui', label, 'text')], ['gui-node-type-box', [300, 100, 0], [1, 0, 0, 1], 'Hi']);
  text = apply(text, '/a.gui', { op: 'set', path: [], name: 'script', value: '/a.gui_script' }).text;
  assert.equal(value(text, '/a.gui', [], 'script'), '/a.gui_script');
});

test('game.project, texts, and what cannot be done', () => {
  const metas = ['[display]\nwidth.type = integer\nwidth.default = 960\nvsync.type = bool\nvsync.default = 1\n[bootstrap]\nmain_collection.type = resource\nmain_collection.default = /logic/main.collectionc\n'];
  const text = '[display]\nwidth = 640\n\n[own]\nkey = text\n';
  const get = (name: string) => value(text, '/game.project', [], name, metas);
  assert.deepEqual([get('display.width'), get('display.vsync'), get('bootstrap.main_collection'), get('own.key'), get('own.other')], [640, true, '/logic/main.collection', 'text', undefined]);
  const step: Step = { op: 'set', path: [], name: 'display.vsync', value: false };
  assert.match(apply(text, '/game.project', step, metas).text, /vsync = 0/);
  assert.equal(value('print(1)', '/a.lua', [], 'text'), 'print(1)');
  assert.equal(apply('a', '/a.lua', { op: 'set', path: [], name: 'text', value: 'b' }).text, 'b');
  assert.equal(read('print(1)', '/a.lua', [], 'position'), undefined);
  assert.throws(() => apply(EMPTY, COLLECTION, { op: 'set', path: [], name: 'speed', value: 1 }), /not a property/);
  assert.throws(() => apply(EMPTY, COLLECTION, { op: 'set', path: [], name: 'name', value: 1 }), /has to be a string/);
  assert.deepEqual([canAdd(EMPTY, COLLECTION, [], 'children'), canAdd(EMPTY, COLLECTION, [], 'name'), canSet(EMPTY, COLLECTION, [], 'name'), canSet(EMPTY, COLLECTION, [], 'path')], [true, false, true, false]);
  assert.ok(names(EMPTY, COLLECTION, []).includes('children'));
});
