import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FieldView, Section } from '../src/core/properties';
import type { ToHost, ToWebview } from '../src/core/protocol';
import { Resources } from '../src/core/resources';
import { EditorSession } from '../src/host/session';

const object = (id: string, x: number, extra = '') => `embedded_instances {\n  id: "${id}"\n  data: ""\n  position {\n    x: ${x}.0\n    y: 5.0\n  }\n${extra}}\n`;
function open(text: string, ext: string, files: Record<string, string> = {}) {
  const path = `/a.${ext}`;
  const now: Record<string, string> = { ...files, [path]: text };
  const source = { readText: async (p: string) => now[p], readBytes: async (p: string) => (now[p] === undefined ? undefined : new TextEncoder().encode(now[p])) };
  const sent: ToWebview[] = [];
  const res = new Resources(source);
  const session = new EditorSession({ getText: () => now[path], setText: async t => { now[path] = t; res.invalidate(path); await session.refresh(); }, post: m => void sent.push(m), pickResource: async () => undefined, pickResources: async () => [], openResource: () => {}, resourceUri: p => p }, res, path, ext);
  const send = async (m: ToHost) => {
    await session.handle(m);
    const error = sent.find(s => s.type === 'error');
    assert.equal(error, undefined);
  };
  const sections = () => (sent.filter(m => m.type === 'properties').pop() as { sections: Section[] }).sections;
  return { send, sections, text: () => now[path], refresh: () => session.refresh() };
}
const named = (s: Section, name: string) => s.fields.find(f => f.name === name) as FieldView & { value: unknown };

test('objects show what they have in common, and where they differ', async () => {
  const e = open('name: "a"\n' + object('one', 1) + object('two', 2), 'collection');
  await e.refresh();
  await e.send({ type: 'select', paths: [['embedded_instances', 0], ['embedded_instances', 1]] });
  const [s] = e.sections();
  assert.equal(s.title, '2 objects');
  assert.deepEqual(s.also, [['embedded_instances', 1]]);
  assert.equal(named(s, 'id'), undefined);
  assert.deepEqual(named(s, 'position').mixed, [true, false, false]);
  await e.send({ type: 'edit', ops: [s.path, ...s.also!].map(path => ({ op: 'set', path, names: ['position', 'y'], value: 9 })) });
  assert.equal(e.text().match(/y: 9\.0/g)?.length, 2);
  assert.match(e.text(), /x: 1\.0[\s\S]*x: 2\.0/);
});

test('components of different kinds share only their place', async () => {
  const of = (id: string, type: string, data: string) => `embedded_components {\n  id: "${id}"\n  type: "${type}"\n  data: "${data}"\n}\n`;
  const e = open(of('a', 'factory', 'prototype: \\"\\"\\n') + of('b', 'camera', 'aspect_ratio: 1.0\\nfov: 1.0\\nnear_z: 0.1\\nfar_z: 10.0\\n') + of('c', 'camera', 'aspect_ratio: 1.0\\nfov: 0.5\\nnear_z: 0.1\\nfar_z: 10.0\\n'), 'go');
  await e.refresh();
  const at = (i: number) => ['embedded_components', i];
  await e.send({ type: 'select', paths: [at(0), at(1)] });
  assert.equal(e.sections().length, 1);
  await e.send({ type: 'select', paths: [at(1), at(2)] });
  const [, camera] = e.sections();
  assert.equal(named(camera, 'fov').mixed, true);
  assert.equal(named(camera, 'far_z').mixed, undefined);
  await e.send({ type: 'edit', ops: [camera.path, ...camera.also!].map(path => ({ op: 'set', path, names: ['fov'], value: 0.25 })) });
  assert.equal(e.text().match(/fov: 0\.25/g)?.length, 2);
});

test('script properties are set for all objects with the script', async () => {
  const files = { '/h.go': 'components {\n  id: "s"\n  component: "/h.script"\n}\n', '/h.script': 'go.property("speed", 1)\ngo.property("at", vmath.vector3(1, 2, 3))' };
  const one = (id: string) => `instances {\n  id: "${id}"\n  prototype: "/h.go"\n}\n`;
  const e = open('name: "a"\n' + one('x') + one('y'), 'collection', files);
  await e.refresh();
  await e.send({ type: 'select', paths: [['instances', 0], ['instances', 1]] });
  const s = e.sections().find(s => s.script)!;
  assert.deepEqual(s.script!.props.map(p => [p.id, p.mixed]), [['speed', undefined], ['at', undefined]]);
  await e.send({ type: 'scriptProperty', path: s.path, componentId: 's', prop: { id: 'speed', type: 'PROPERTY_TYPE_NUMBER' }, value: '3.0', also: [{ path: s.also![0], value: '4.0' }] });
  assert.match(e.text(), /value: "3\.0"[\s\S]*value: "4\.0"/);
  // The page selects again once it has the new scene.
  await e.send({ type: 'select', paths: [s.path, ...s.also!] });
  assert.equal(e.sections().find(s => s.script)!.script!.props[0].mixed, true);
});

test('GUI nodes and emitters', async () => {
  const node = (id: string, type: string, a: string) => `nodes {\n  type: TYPE_${type}\n  id: "${id}"\n  alpha: ${a}\n}\n`;
  const gui = open('script: ""\n' + node('a', 'BOX', '0.5') + node('b', 'TEXT', '1.0'), 'gui');
  await gui.refresh();
  await gui.send({ type: 'select', paths: [['node', 'a'], ['node', 'b']] });
  const [s] = gui.sections();
  assert.equal(named(s, 'alpha').mixed, true);
  assert.equal(named(s, 'text'), undefined);

  const emitter = (id: string, y: string, spread: string) => `emitters {\n  id: "${id}"\n  mode: PLAY_MODE_LOOP\n  space: EMISSION_SPACE_WORLD\n  tile_source: ""\n  animation: ""\n  material: ""\n  max_particle_count: 1\n  type: EMITTER_TYPE_BOX\n  properties {\n    key: EMITTER_KEY_SPAWN_RATE\n    points {\n      x: 0.0\n      y: ${y}\n      t_x: 1.0\n      t_y: 0.0\n    }\n    spread: ${spread}\n  }\n}\n`;
  const fx = open(emitter('a', '1.0', '2.0') + emitter('b', '3.0', '4.0'), 'particlefx');
  await fx.refresh();
  await fx.send({ type: 'select', paths: [['emitters', 0], ['emitters', 1]] });
  const [form] = fx.sections();
  const rate = form.fields.find(f => f.name === 'EMITTER_KEY_SPAWN_RATE') as FieldView & { mixedSpread?: boolean };
  assert.deepEqual([rate.mixed, rate.mixedSpread], [true, true]);
  await fx.send({ type: 'curve', path: form.path, also: form.also!.map(path => ({ path, spread: 7 })), list: 'properties', key: 'EMITTER_KEY_SPAWN_RATE', spread: 7 });
  assert.equal(fx.text().match(/spread: 7\.0/g)?.length, 2);
  assert.match(fx.text(), /y: 1\.0[\s\S]*y: 3\.0/);
  // Each from its own value.
  await fx.send({ type: 'curve', path: form.path, list: 'properties', key: 'EMITTER_KEY_SPAWN_RATE', points: [[0, 11, 1, 0]], also: [{ path: form.also![0], points: [[0, 13, 1, 0]] }] });
  assert.match(fx.text(), /y: 11\.0[\s\S]*spread: 7\.0[\s\S]*y: 13\.0[\s\S]*spread: 7\.0/);
});
