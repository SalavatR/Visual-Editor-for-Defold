import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../src/core/compare';
import { buildGui, describeGuiNode, eulerToQuat, flatten } from '../src/core/gui';
import * as gui from '../src/core/guiOps';
import { Resources } from '../src/core/resources';
import { buildScene, SceneNode } from '../src/core/scene';
import { parse } from '../src/core/textproto';
import { layoutPie } from '../src/webview/quads';

const node = (type: string, id: string, more = '') => `nodes {\n  type: TYPE_${type}\n  id: "${id}"\n${more}}\n`;
const BUTTON = `textures {\n  name: "ui"\n  texture: "/ui.atlas"\n}\n` +
  node('BOX', 'back', '  texture: "ui/plate"\n  size_mode: SIZE_MODE_AUTO\n').replace('  type', '  position {\n    x: 5.0\n    y: 7.0\n  }\n  type') +
  node('BOX', 'icon', '  parent: "back"\n  layer: "top"\n  inherit_alpha: true\n  alpha: 0.5\n');
const MAIN = `script: ""\n` +
  node('BOX', 'root', '  alpha: 0.5\n') +
  node('TEMPLATE', 'ok', '  parent: "root"\n  inherit_alpha: true\n  template: "/button.gui"\n') +
  node('BOX', 'ok/back', '  parent: "ok"\n  template_node_child: true\n') +
  node('BOX', 'ok/icon', '  parent: "ok/back"\n  overridden_fields: 46\n  template_node_child: true\n  visible: false\n') +
  node('BOX', 'last', '  parent: "root"\n') +
  `layers {\n  name: "low"\n}\nlayers {\n  name: "top"\n}\nmaterial: "/builtins/materials/gui.material"\n`;
const PROFILES = 'profiles {\n  name: "Portrait"\n  qualifiers {\n    width: 720\n    height: 1280\n  }\n}\n';
const files: Record<string, string> = {
  '/button.gui': BUTTON, '/ui.atlas': 'images {\n  image: "/img/plate.png"\n}\n',
  '/game.project': '[display]\nwidth = 800\nheight = 600\ndisplay_profiles = /my.display_profilesc\n', '/my.display_profiles': PROFILES,
};
const res = () => new Resources({ readText: async p => files[p], readBytes: async () => undefined });
const build = (text: string, layout = '') => buildGui(res(), parse(text), '/main.gui', layout);
const flat = (text: string, layout = '') => flatten(res(), parse(text), layout, '/main.gui');
const all = (nodes: SceneNode[]): SceneNode[] => nodes.flatMap(n => [n, ...all(n.children)]);
const get = async (text: string, key: string, layout = '') => all((await build(text, layout)).nodes).find(n => n.key === key)!;
const edit = async (text: string, id: string, names: string[], value: string | number | boolean | null, layout = '') => gui.edit(text, layout, await flat(text, layout), [{ op: 'set', path: ['node', id], names, value }]);

test('templates are filled in, with overrides on top', async () => {
  const { nodes, gui: info } = await build(MAIN);
  assert.deepEqual(all(nodes).map(n => n.key), ['/root', '/ok', '/ok/back', '/ok/icon', '/last']);
  assert.deepEqual(info.size, [800, 600]);
  assert.deepEqual(info.profiles, ['Portrait']);
  const back = await get(MAIN, '/ok/back');
  assert.deepEqual(back.t.p, [5, 7, 0]);
  assert.ok(back.inherited && !back.overridden && !back.error);
  assert.ok(back.visual?.kind === 'gui' && back.visual.frame?.image === '/img/plate.png' && !back.visual.size);
  const icon = await get(MAIN, '/ok/icon');
  assert.ok(icon.overridden && icon.visual?.kind === 'gui');
  assert.equal(icon.visual.alpha, 0.5);
  assert.ok(!info.paint.some(s => s.key === '/ok/icon'), 'hidden by an override');
});

test('layers and clipping decide the drawing order', async () => {
  const text = MAIN.replace('  visible: false\n', '').replace('  overridden_fields: 46\n', '') +
    node('BOX', 'clip', '  clipping_mode: CLIPPING_MODE_STENCIL\n  clipping_visible: false\n') + node('BOX', 'inner', '  parent: "clip"\n  layer: "top"\n') +
    node('BOX', 'off', '  enabled: false\n') + node('BOX', 'below', '  parent: "off"\n');
  const steps = (await build(text)).gui.paint.map(s => `${s.step} ${s.key} ${s.depth}`);
  assert.deepEqual(steps, ['draw /root 0', 'draw /ok 0', 'draw /ok/back 0', 'draw /last 0', 'mask /clip 0', 'draw /inner 1', 'unmask /clip 0', 'draw /ok/icon 0']);
});

test('changing a template node writes an override and resetting removes it', async () => {
  const moved = await edit(MAIN, 'ok/back', ['position', 'x'], 50);
  assert.match(moved, /nodes \{\n  position \{\n    x: 50\.0\n    y: 7\.0\n  \}\n  type: TYPE_BOX\n  id: "ok\/back"\n  parent: "ok"\n  overridden_fields: 1\n  template_node_child: true\n\}/);
  assert.deepEqual((await get(moved, '/ok/back')).t.p, [50, 7, 0]);
  assert.equal(await edit(moved, 'ok/back', ['position'], null), MAIN);
  // Back to Defold's default, which is not the value in the template.
  const zero = await edit(await edit(MAIN, 'ok/back', ['position', 'x'], 0), 'ok/back', ['position', 'y'], 0);
  assert.ok(!zero.includes('position') && zero.includes('overridden_fields: 1\n'));
  assert.deepEqual((await get(zero, '/ok/back')).t.p, [0, 0, 0]);
  const two = await edit(MAIN, 'ok/icon', ['layer'], 'low');
  assert.match(two, /  layer: "low"\n  overridden_fields: 20\n  overridden_fields: 46\n/);
  // Files that Defold has not saved since the template grew lack an entry.
  const stale = MAIN.replace(/nodes \{\n[^}]*id: "ok\/back"[^}]*\}\n/, '');
  assert.deepEqual((await get(await edit(stale, 'ok/back', ['position', 'x'], 1), '/ok/back')).t.p, [1, 7, 0]);
});

test('layouts hold only what differs', async () => {
  const text = gui.addLayout(MAIN, 'Portrait');
  const changed = await edit(text, 'last', ['size', 'x'], 30, 'Portrait');
  assert.ok(changed.includes('layouts {\n  name: "Portrait"\n  nodes {\n    size {\n      x: 30.0\n    }\n    type: TYPE_BOX\n    id: "last"\n    parent: "root"\n    overridden_fields: 4\n  }\n}\n'), changed);
  const [a, b] = [await get(changed, '/last'), await get(changed, '/last', 'Portrait')];
  assert.ok(a.visual?.kind === 'gui' && b.visual?.kind === 'gui');
  assert.deepEqual([a.visual.size, b.visual.size], [[0, 0], [30, 0]]);
  assert.deepEqual((await build(changed, 'Portrait')).gui.size, [720, 1280]);
  assert.equal(gui.removeLayout(changed, 'Portrait'), MAIN);
  assert.ok(gui.rename(changed, 'last', 'end').includes('    id: "end"'));
});

test('structure edits keep templates and references together', async () => {
  const renamed = gui.rename(MAIN, 'ok', 'yes');
  assert.deepEqual(all((await build(renamed)).nodes).map(n => n.key), ['/root', '/yes', '/yes/back', '/yes/icon', '/last']);
  assert.equal(gui.rename(renamed, 'yes', 'ok'), MAIN);
  assert.throws(() => gui.rename(MAIN, 'ok/back', 'x'), /template/);
  assert.throws(() => gui.rename(MAIN, 'ok', 'last'), /already used/);
  assert.equal((await build(gui.remove(MAIN, [['node', 'root']]))).nodes.length, 0);
  assert.throws(() => gui.remove(MAIN, [['node', 'ok/back']]), /template/);
  assert.deepEqual(all((await build(gui.remove(MAIN, [['node', 'ok']]))).nodes).map(n => n.key), ['/root', '/last']);
  const up = gui.moveBy(MAIN, 'last', -1);
  assert.deepEqual(all((await build(up)).nodes).map(n => n.key), ['/root', '/last', '/ok', '/ok/back', '/ok/icon']);
  assert.equal(gui.moveBy(up, 'last', 1), MAIN);
  assert.throws(() => gui.reparent(MAIN, 'root', 'last'), /into itself/);
  assert.deepEqual((await build(gui.reparent(MAIN, 'last', null))).nodes.map(n => n.key), ['/root', '/last']);
  assert.equal(gui.rename(MAIN.replace(/\n/g, '\r\n'), 'last', 'end'), gui.rename(MAIN, 'last', 'end').replace(/\n/g, '\r\n'));
});

test('copies get new ids, adding brings in what a node needs', async () => {
  const copied = gui.paste(MAIN, gui.copy(MAIN, [['node', 'ok']]));
  assert.deepEqual(copied.ids, ['ok1']);
  assert.deepEqual(all((await build(copied.text)).nodes).filter(n => n.key.startsWith('/ok1')).map(n => n.key), ['/ok1', '/ok1/back', '/ok1/icon']);
  const text = gui.add(MAIN, 'text', undefined, 'root');
  const made = await get(text.text, '/text');
  assert.ok(made.visual?.kind === 'gui' && made.visual.text?.value === '<text>' && !made.error);
  assert.match(text.text, /fonts \{\n  name: "default"\n  font: "\/builtins\/fonts\/default.font"\n\}/);
  assert.throws(() => gui.add(MAIN, 'box', undefined, 'ok'), /template node/);
  const tex = gui.edit(BUTTON, '', [], [{ op: 'set', path: ['textures', 0], names: ['name'], value: 'atlas' }]);
  assert.ok(tex.includes('texture: "atlas/plate"'));
});

test('properties show overrides and suggestions', async () => {
  const icon = (await flat(MAIN)).find(n => n.id === 'ok/icon')!;
  const s = await describeGuiNode(res(), parse(MAIN), icon);
  assert.equal(s.fields.find(f => f.name === 'visible')!.overridden, true);
  assert.ok(!s.fields.some(f => f.name === 'id'));
  const layer = s.fields.find(f => f.name === 'layer')!;
  assert.deepEqual(layer.kind === 'string' && layer.suggestions, ['low', 'top']);
  const b = await describeGuiNode(res(), parse(BUTTON), (await flat(BUTTON))[0]);
  const texture = b.fields.find(f => f.name === 'texture')!;
  assert.deepEqual(texture.kind === 'string' && texture.suggestions, ['ui/plate']);
});

test('rotation and pies match Defold', () => {
  const near = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} != ${b}`));
  near(eulerToQuat(0, 0, 90), [0, 0, Math.SQRT1_2, Math.SQRT1_2]);
  near(eulerToQuat(90, 0, 0), [Math.SQRT1_2, 0, 0, Math.SQRT1_2]);
  near(eulerToQuat(90, 90, 0), [0.5, 0.5, -0.5, 0.5]);
  const p = layoutPie([100, 50], [0.5, 0.5], { inner: 0, vertices: 4, angle: 90, rectangle: true }, (u, v) => [u, v]);
  assert.ok(p.uvs.some((_, i) => i % 2 === 0 && p.uvs[i] === 1 && Math.abs(p.uvs[i + 1] - 1) < 1e-9), 'has the corner');
});

test('versions are compared by content, not by formatting', async () => {
  const a = (await build(MAIN)).nodes;
  const next = gui.remove(await edit(gui.add(MAIN, 'box', undefined, null).text, 'root', ['alpha'], 0.25), [['node', 'last']]);
  assert.deepEqual(compare(a, (await build(next)).nodes), { before: { '/root': 'changed', '/last': 'removed' }, after: { '/root': 'changed', '/box': 'added' } });
  assert.deepEqual(compare(a, (await build(MAIN.replace(/\n {2}/g, '\n      '))).nodes), { before: {}, after: {} });
  const scene = (x: string) => buildScene(res(), parse(`embedded_instances {\n  id: "a"\n  data: "embedded_components {\\n  id: \\"l\\"\\n  type: \\"label\\"\\n  data: \\"text: \\\\\\"${x}\\\\\\"\\"\\n}"\n}\n`), 'collection', '/x.collection');
  assert.deepEqual(compare(await scene('x'), await scene('y')).after, { '/a/l': 'changed' });
});

test('files with mixed line endings change only where they are edited', () => {
  const mixed = MAIN.replace('script: ""\n', 'script: ""\r\n').replace('id: "last"\n', 'id: "last"\r\n');
  const out = gui.rename(mixed, 'root', 'top');
  assert.equal(out, mixed.replace(/"root"/g, '"top"'));
});

test('values taken over from a template with CRLF line endings are clean', async () => {
  const text = files['/button.gui'];
  files['/button.gui'] = text.replace(/\n/g, '\r\n');
  try {
    const out = await edit(MAIN, 'ok/back', ['position', 'x'], 50);
    assert.ok(out.includes('  position {\n    x: 50.0\n    y: 7.0\n  }\n'));
  } finally {
    files['/button.gui'] = text;
  }
});

test('a scene shows the GUI of its components', async () => {
  const project = { ...files, '/main.gui': MAIN, '/empty.gui': 'script: "/a.gui_script"\n', '/hud.go': 'components {\n  id: "hud"\n  component: "/main.gui"\n}\n' } as Record<string, string>;
  const res = new Resources({ readText: async p => project[p], readBytes: async () => undefined });
  const go = 'components {\n  id: "a"\n  component: "/main.gui"\n}\ncomponents {\n  id: "b"\n  component: "/empty.gui"\n}\ncomponents {\n  id: "c"\n  component: "/none.gui"\n}\n';
  const [a, b, c] = await buildScene(res, parse(go), 'go', '/x.go');
  const v = a.visual!;
  assert.ok(v.kind === 'guiScene');
  assert.deepEqual(v.size, [800, 600]);
  assert.deepEqual(all(v.nodes).map(n => n.key), ['/a/root', '/a/ok', '/a/ok/back', '/a/ok/icon', '/a/last']);
  // They are edited in their own file.
  assert.ok(all(v.nodes).every(n => !n.path));
  assert.ok(v.paint.length && v.paint.every(s => s.key.startsWith('/a/')));
  // Nothing to see yet: a script makes it, so there is an icon to click.
  assert.deepEqual([b.visual, b.error], [{ kind: 'icon' }, undefined]);
  assert.match(c.error!, /none\.gui/);
  // The same GUI twice in one collection stays apart.
  const both = await buildScene(res, parse('instances {\n  id: "p"\n  prototype: "/hud.go"\n}\ninstances {\n  id: "q"\n  prototype: "/hud.go"\n}\n'), 'collection', '/x.collection');
  const keys = both.flatMap(n => (n.children[0].visual as { nodes: SceneNode[] }).nodes.flatMap(m => all([m]))).map(n => n.key);
  assert.equal(new Set(keys).size, 10);
});
