import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addEmitter, addModifier, buildParticles, copyItems, curveAt, moveItem, moveModifier, particleLimit, pasteItems, pointsOf, readParticles, removeItems, renameEmitter, resizeEmitter, setCurve } from '../src/core/particles';
import { describe } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { ROOT_TYPES } from '../src/core/schema';
import { all, parse, str } from '../src/core/textproto';

const FX = `emitters {
  id: "smoke" # keep
  mode: PLAY_MODE_LOOP
  space: EMISSION_SPACE_WORLD
  tile_source: "/fx.atlas"
  animation: "puff"
  material: "/m.material"
  max_particle_count: 10
  type: EMITTER_TYPE_BOX
  properties {
    key: EMITTER_KEY_SIZE_X
    points {
      x: 0.0
      y: 40.0
    }
    spread: 2.0
  }
  particle_properties {
    key: PARTICLE_KEY_ALPHA
    points { x: 0.0 y: 0.0 t_x: 1.0 t_y: 0.0 }
    points { x: 1.0 y: 1.0 t_x: 1.0 t_y: 0.0 }
  }
  modifiers {
    type: MODIFIER_TYPE_DRAG
  }
}
`;
const files: Record<string, string> = {
  '/fx.atlas': 'images { image: "/dot.png" }\nanimations { id: "puff" images { image: "/a.png" } images { image: "/b.png" } fps: 12 playback: PLAYBACK_LOOP_PINGPONG flip_horizontal: 1 }',
  '/tiles.tilesource': 'image: "/t.png" tile_width: 16 tile_height: 8 animations { id: "run" start_tile: 3 end_tile: 5 playback: PLAYBACK_ONCE_FORWARD }',
  '/game.project': '[particle_fx]\nmax_particle_count = 77\n',
};
const png = (w: number, h: number) => {
  const b = Buffer.alloc(24);
  b.writeUInt32BE(0x89504e47, 0);
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return new Uint8Array(b);
};
const res = () => new Resources({ readText: async p => files[p], readBytes: async p => ({ '/a.png': png(32, 20), '/b.png': png(8, 9), '/dot.png': png(1, 1) })[p] });
const keysOf = (text: string) => all(parse(text), 'emitters').map(e => str(e.msg, 'id'));

test('emitters get the frames, sizes and playback of their animation', async () => {
  const r = await readParticles(res(), parse(FX), '/x.particlefx');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.animations, [{ playback: 5, fps: 12, flipX: true, flipY: false, sizes: [[32, 20], [8, 9]] }]);
  assert.deepEqual(r.info.emitters[0].frames.map(f => f.image), ['/a.png', '/b.png']);
  assert.equal(await particleLimit(res()), 77);
});

test('tile sources give one frame for each tile, and problems name the emitter', async () => {
  const tiles = FX.replace('/fx.atlas', '/tiles.tilesource').replace('puff', 'run');
  const r = await readParticles(res(), parse(tiles), '/x.particlefx');
  assert.deepEqual(r.info.emitters[0].frames.map(f => f.tile!.index), [2, 3, 4]);
  assert.deepEqual(r.animations[0].sizes[0], [16, 8]);
  const { nodes } = await buildParticles(res(), parse(FX.replace('puff', 'gone')), '/x.particlefx');
  assert.match(nodes[0].error!, /No animation "gone"/);
});

test('the outline shows emitters, their modifiers and those of the whole effect', async () => {
  const { nodes } = await buildParticles(res(), parse(FX + 'modifiers {\n  type: MODIFIER_TYPE_VORTEX\n}\n'), '/x.particlefx');
  assert.deepEqual(nodes.map(n => [n.id, n.type, n.children.map(c => c.id)]), [['smoke', 'emitter', ['Drag']], ['Vortex', 'modifier', []]]);
  assert.deepEqual(nodes[0].visual, { kind: 'emitter', shape: 'box', size: [40, 0, 0] });
});

test('curves follow the engine: straight for one point, smooth between several', () => {
  assert.equal(curveAt([[0, 3, 1, 0]], 0.7), 3);
  assert.equal(curveAt([[0, 0, 1, 0], [1, 1, 1, 0]], 0.5), 0.5);
  const s = Math.SQRT1_2;
  assert.ok(Math.abs(curveAt([[0, 0, s, s], [1, 1, s, s]], 0.25) - 0.25) < 1e-9);
});

test('changing a curve touches only its numbers', () => {
  const next = setCurve(FX, ['emitters', 0], 'properties', 'EMITTER_KEY_SIZE_X', [[0, 41, 1, 0]], 2);
  assert.equal(next, FX.replace('y: 40.0', 'y: 41.0'));
  assert.equal(setCurve(FX, ['emitters', 0], 'properties', 'EMITTER_KEY_SIZE_X', [[0, 40, 1, 0]], 2), FX);
  const more = setCurve(FX, ['emitters', 0], 'particle_properties', 'PARTICLE_KEY_ALPHA', [[0, 0, 1, 0], [0.5, 2, 1, 0], [1, 1, 1, 0]]);
  const property = all(all(parse(more), 'emitters')[0].msg, 'particle_properties')[0].msg;
  assert.deepEqual(pointsOf(property), [[0, 0, 1, 0], [0.5, 2, 1, 0], [1, 1, 1, 0]]);
  const fresh = setCurve(FX, ['emitters', 0], 'properties', 'EMITTER_KEY_SPAWN_RATE', [[0, 9, 1, 0]], 1);
  assert.equal(all(all(parse(fresh), 'emitters')[0].msg, 'properties').length, 2);
  assert.ok(fresh.includes('# keep'));
});

test('Windows line endings survive', () => {
  const win = FX.replace(/\n/g, '\r\n');
  assert.equal(setCurve(win, ['emitters', 0], 'properties', 'EMITTER_KEY_SIZE_X', [[0, 41, 1, 0]], 2), win.replace('y: 40.0', 'y: 41.0'));
  const two = addEmitter(win, 'EMITTER_TYPE_BOX').text;
  assert.equal(/[^\r]\n/.test(moveItem(two, ['emitters', 0], 1).text), false);
});

test('emitters can be added, renamed, copied, moved and removed', () => {
  const a = addEmitter(FX, 'EMITTER_TYPE_CIRCLE', [5, 0]);
  assert.deepEqual(a.paths, [['emitters', 1]]);
  assert.ok(a.text.startsWith(FX));
  assert.throws(() => renameEmitter(a.text, ['emitters', 1], 'smoke'), /already used/);
  const renamed = renameEmitter(a.text, ['emitters', 1], 'fire');
  const pasted = pasteItems(renamed, copyItems(renamed, [['emitters', 0], ['emitters', 1]]), undefined);
  assert.deepEqual(keysOf(pasted.text), ['smoke', 'fire', 'smoke1', 'fire1']);
  const moved = moveItem(pasted.text, ['emitters', 1], -1);
  assert.deepEqual([keysOf(moved.text), moved.paths], [['fire', 'smoke', 'smoke1', 'fire1'], [['emitters', 0]]]);
  assert.equal(moveItem(moved.text, ['emitters', 1], -1).text, pasted.text);
  assert.equal(moveItem(FX, ['emitters', 0], 1).text, FX);
  assert.deepEqual(keysOf(removeItems(moved.text, [['emitters', 0], ['emitters', 0, 'modifiers', 0], ['emitters', 2]])), ['smoke', 'fire1']);
});

test('modifiers go to the selected emitter, or to the whole effect', () => {
  const own = addModifier(FX, ['emitters', 0], 'MODIFIER_TYPE_RADIAL');
  assert.deepEqual(own.paths, [['emitters', 0, 'modifiers', 1]]);
  const out = moveModifier(own.text, ['emitters', 0, 'modifiers', 0], null);
  const root = parse(out.text);
  assert.deepEqual(all(root, 'modifiers').map(m => str(m.msg, 'type')), ['MODIFIER_TYPE_DRAG']);
  assert.deepEqual(all(all(root, 'emitters')[0].msg, 'modifiers').map(m => str(m.msg, 'type')), ['MODIFIER_TYPE_RADIAL']);
  assert.throws(() => moveModifier(FX, ['emitters', 0], null));
});

test('the panel lists every curve, with a spread only where it has an effect', async () => {
  const [e] = await describe(res(), parse(FX), ROOT_TYPES.particlefx, ['emitters', 0]);
  const curve = (name: string) => e.fields.find(f => f.name === name);
  assert.deepEqual(curve('EMITTER_KEY_SIZE_X'), { kind: 'curve', name: 'EMITTER_KEY_SIZE_X', label: 'Emitter Size X', set: true, list: 'properties', key: 'EMITTER_KEY_SIZE_X', points: [[0, 40, 1, 0]], spread: 2 });
  assert.equal('spread' in curve('PARTICLE_KEY_ALPHA')!, false);
  const animation = e.fields.find(f => f.name === 'animation');
  assert.deepEqual(animation?.kind === 'string' && animation.suggestions, ['dot', 'puff']);
  const [m] = await describe(res(), parse(FX), ROOT_TYPES.particlefx, ['emitters', 0, 'modifiers', 0]);
  assert.equal(m.title, 'Drag');
  assert.equal(m.fields.some(f => f.name === 'MODIFIER_KEY_MAX_DISTANCE'), false);
});

test('a new size scales the curve of an emitter, and creates it when there is none', () => {
  const once = resizeEmitter(FX, ['emitters', 0], { X: 80 });
  assert.equal(once, FX.replace('y: 40.0', 'y: 80.0'));
  assert.equal(resizeEmitter(once, ['emitters', 0], { X: 40 }), FX);
  const curve = setCurve(FX, ['emitters', 0], 'properties', 'EMITTER_KEY_SIZE_X', [[0, 40, 1, 0], [1, 10, 1, -30]]);
  const p = (t: string, key: string) => pointsOf(all(all(parse(t), 'emitters')[0].msg, 'properties').find(f => str(f.msg, 'key').includes(key))!.msg);
  assert.deepEqual(p(resizeEmitter(curve, ['emitters', 0], { X: 20 }), 'SIZE_X'), [[0, 20, 1, 0], [1, 5, 1, -15]]);
  assert.deepEqual(p(resizeEmitter(FX, ['emitters', 0], { Y: 7 }), 'SIZE_Y'), [[0, 7, 1, 0]]);
});

test('the length of an effect covers delays, spreads and the last particles', async () => {
  const { info } = await readParticles(res(), parse(FX.replace('mode: PLAY_MODE_LOOP', 'mode: PLAY_MODE_ONCE\n  duration: 2.0\n  start_delay: 0.5').replace('  modifiers {', '  properties {\n    key: EMITTER_KEY_PARTICLE_LIFE_TIME\n    points { x: 0 y: 1 }\n    points { x: 1 y: 3 }\n    spread: 0.5\n  }\n  modifiers {')), '/x.particlefx');
  assert.deepEqual([info.length, info.loops], [6, false]);
  assert.equal((await readParticles(res(), parse(FX), '/x.particlefx')).info.loops, true);
});

test('an emitter carries the look of its material', async () => {
  const constant = 'fragment_constants { name: "tint" type: CONSTANT_TYPE_USER value { x: 1.0 y: 0.5 z: 1.0 w: 1.0 } }\n';
  const all: Record<string, string> = {
    ...files,
    '/m.material': 'vertex_program: "/m.vp"\nfragment_program: "/m.fp"\n' + constant,
    '/plain.material': 'vertex_program: "/builtins/materials/particlefx.vp"\nfragment_program: "/builtins/materials/particlefx.fp"\n' + constant.replace('0.5', '1.0'),
  };
  const of = async (text: string) => (await readParticles(new Resources({ readText: async p => all[p], readBytes: async p => (/png$/.test(p) ? png(4, 4) : undefined) }), parse(text), '/x.particlefx')).info.emitters[0].look;
  assert.deepEqual(await of(FX), { material: '/m.material', custom: true, tint: [1, 0.5, 1, 1] });
  assert.equal(await of(FX.replace('/m.material', '/plain.material')), undefined);
  assert.equal(await of(FX.replace('/m.material', '/gone.material')), undefined);
});
