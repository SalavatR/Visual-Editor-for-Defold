import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGui, describeGuiNode, flatten } from '../src/core/gui';
import * as gui from '../src/core/guiOps';
import { brokenNames } from '../src/core/names';
import { Resources } from '../src/core/resources';
import type { SceneNode } from '../src/core/scene';
import { apply, read } from '../src/core/scriptNodes';
import { parse } from '../src/core/textproto';

const SKELETON = JSON.stringify({
  skeleton: { spine: '4.2.0' }, bones: [{ name: 'root' }, { name: 'arm', parent: 'root' }, { name: 'leg', parent: 'root' }, { name: 'hand', parent: 'arm' }],
  slots: [], skins: [{ name: 'default' }, { name: 'red' }], animations: { idle: {}, run: {} },
});
const prop = (id: string, value: string | boolean) => `  custom_properties {\n    id: "${id}"\n    type: TYPE_${typeof value === 'string' ? 'STRING' : 'BOOLEAN'}\n    ${typeof value}: ${JSON.stringify(value)}\n  }\n`;
const spine = (id: string, more: string) => `nodes {\n  type: TYPE_CUSTOM\n  id: "${id}"\n  inherit_alpha: true\n  size_mode: SIZE_MODE_AUTO\n  custom_type_name: "Spine"\n${more}}\n`;
const RESOURCE = 'resources {\n  name: "hero"\n  path: "/hero.spinescene"\n}\n';
// As Defold with the Spine extension 4.10 saves it.
const NEW = spine('hero', prop('spine_default_animation', 'idle') + prop('spine_scene', 'hero')) + RESOURCE;
const OLD = spine('hero', '  spine_scene: "hero"\n  spine_default_animation: "idle"\n') + RESOURCE;
const files: Record<string, string> = { '/hero.spinescene': 'spine_json: "/hero.spinejson"\natlas: "/hero.atlas"\n', '/hero.spinejson': SKELETON, '/hero.atlas': '', '/new.gui': NEW };
const res = () => new Resources({ readText: async p => files[p], readBytes: async p => (files[p] === undefined ? undefined : Buffer.from(files[p])) });
const flat = (text: string, layout = '') => flatten(res(), parse(text), layout, '/main.gui');
const all = (nodes: SceneNode[]): SceneNode[] => nodes.flatMap(n => [n, ...all(n.children)]);
const node = async (text: string, key: string, layout = '') => all((await buildGui(res(), parse(text), '/main.gui', layout)).nodes).find(n => n.key === key)!;
const info = async (text: string, key: string, layout = '') => {
  const n = await node(text, key, layout);
  assert.equal(n.error, undefined);
  assert.ok(n.visual?.kind === 'gui' && n.visual.spine, 'has a skeleton');
  return n.visual.spine;
};
const edit = async (text: string, id: string, name: string, value: string | boolean | null, layout = '') => gui.edit(text, layout, await flat(text, layout), [{ op: 'set', path: ['node', id], names: [name], value }]);
const fields = async (text: string, id: string) => (await describeGuiNode(res(), parse(text), (await flat(text)).find(n => n.id === id)!)).fields;

test('a Spine node is the same with its values in fields and in properties', async () => {
  for (const text of [NEW, OLD]) {
    const { animation, json, skin } = await info(text, '/hero');
    assert.deepEqual([animation, json, skin], ['idle', '/hero.spinejson', 'default']);
    const list = await fields(text, 'hero');
    const f = list.find(v => v.name === 'spine_default_animation');
    assert.ok(f?.kind === 'string' && f.value === 'idle' && f.suggestions?.includes('run'));
    assert.ok(!list.some(v => v.name === 'custom_properties'));
  }
});

test('values are changed where the file keeps them', async () => {
  const run = await edit(NEW, 'hero', 'spine_default_animation', 'run');
  assert.equal(run, NEW.replace('"idle"', '"run"'));
  assert.equal(await edit(OLD, 'hero', 'spine_default_animation', 'run'), OLD.replace('"idle"', '"run"'));
  const red = await edit(NEW, 'hero', 'spine_skin', 'red');
  assert.ok(red.includes(prop('spine_skin', 'red')) && !/^  spine_skin/m.test(red));
  assert.equal((await info(red, '/hero')).skin, 'red');
  assert.equal(await edit(red, 'hero', 'spine_skin', null), NEW);
  assert.ok((await edit(NEW, 'hero', 'spine_create_bones', true)).includes(prop('spine_create_bones', true)));
  assert.match(await edit(OLD, 'hero', 'spine_skin', 'red'), /^  spine_skin: "red"$/m);
});

test('bones are listed where the game makes nodes for them', async () => {
  assert.equal((await node(NEW, '/hero')).children.length, 0);
  for (const text of [NEW, OLD]) {
    const on = await edit(text, 'hero', 'spine_create_bones', true);
    const { nodes, gui: scene } = await buildGui(res(), parse(on), '/main.gui', '');
    assert.deepEqual(all(nodes).map(n => n.key), ['/hero', '/hero/root', '/hero/arm', '/hero/hand', '/hero/leg']);
    assert.deepEqual(nodes[0].children[0].children.map(n => n.id), ['arm', 'leg']);
    assert.ok(all(nodes).slice(1).every(n => !n.path && !n.visual));
    assert.deepEqual(scene.paint.map(s => s.key), ['/hero']);
  }
});

test('templates and layouts change them by name', async () => {
  const main = 'nodes {\n  type: TYPE_TEMPLATE\n  id: "t"\n  template: "/new.gui"\n}\n' +
    `nodes {\n  type: TYPE_CUSTOM\n  id: "t/hero"\n  parent: "t"\n  template_node_child: true\n${prop('spine_default_animation', 'run')}}\n`;
  assert.equal((await info(main, '/t/hero')).animation, 'run');
  const f = (await fields(main, 't/hero')).find(v => v.name === 'spine_default_animation');
  assert.ok(f?.overridden);
  assert.equal((await info(await edit(main, 't/hero', 'spine_default_animation', null), '/t/hero')).animation, 'idle');
  const red = await edit(main, 't/hero', 'spine_skin', 'red');
  assert.equal((await info(red, '/t/hero')).skin, 'red');
  assert.ok(!red.includes('overridden_fields'));
  const wide = await edit(NEW + 'layouts {\n  name: "Wide"\n}\n', 'hero', 'spine_default_animation', 'run', 'Wide');
  assert.deepEqual([(await info(wide, '/hero', 'Wide')).animation, (await info(wide, '/hero')).animation], ['run', 'idle']);
});

test('new nodes, renamed scenes, names of animations and scripts know both', async () => {
  const added = gui.add(NEW, 'spine', '/hero.spinescene', null);
  assert.ok((await info(added.text, '/' + added.id)).json && !/^  spine_scene/m.test(added.text));
  assert.match(gui.add(OLD, 'spine', '/hero.spinescene', null).text, /spine_scene: "hero"[\s\S]*spine_scene: "hero"/);
  for (const text of [NEW, OLD]) {
    const renamed = gui.edit(text, '', await flat(text), [{ op: 'set', path: ['resources', 0], names: ['name'], value: 'boss' }]);
    assert.equal((await info(renamed, '/hero')).animation, 'idle');
    assert.equal((await brokenNames(res(), '/main.gui', text)).length, 0);
    const wrong = text.replace('"idle"', '"gone"');
    const [problem, ...more] = await brokenNames(res(), '/main.gui', wrong);
    assert.equal(more.length, 0);
    assert.match(wrong.slice(problem.start, problem.end), /^spine_default_animation[\s\S]*"gone"$/);
    assert.deepEqual(read(text, '/main.gui', ['nodes', 0], 'spine_default_animation'), { value: 'idle' });
    const set = apply(text, '/main.gui', { op: 'set', path: ['nodes', 0], name: 'spine_default_animation', value: 'run' });
    assert.equal(set.text, text.replace('"idle"', '"run"'));
  }
});
