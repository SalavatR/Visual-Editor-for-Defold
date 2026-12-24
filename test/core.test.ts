import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOp, applyOps, Op } from '../src/core/edit';
import { describe as describeNode, describeInside } from '../src/core/properties';
import { parseScriptProperties, Resources, ResourceSource } from '../src/core/resources';
import { buildScene, SceneNode } from '../src/core/scene';
import * as ops from '../src/core/sceneOps';
import { ROOT_TYPES } from '../src/core/schema';
import { layoutFrame } from '../src/webview/quads';
import { decodeString, encodeString, formatFloat, parse } from '../src/core/textproto';

const COLL = ROOT_TYPES.collection;
const GO = ROOT_TYPES.go;
const source = (files: Record<string, string>): ResourceSource => ({
  readText: async p => files[p],
  readBytes: async p => (p in files ? new TextEncoder().encode(files[p]) : undefined),
});
const files = {
  '/a.atlas': 'images {\n  image: "/img/hero.png"\n}\nanimations {\n  id: "run"\n  images {\n    image: "/img/run1.png"\n  }\n}\n',
  '/hero.go': 'components {\n  id: "script"\n  component: "/hero.script"\n}\n',
  '/hero.script': 'go.property("speed", 10)\n-- go.property("old", 1)\ngo.property("dir", vmath.vector3(1, 0, 0))\ngo.property("target", msg.url())\n',
};
const MAIN = `name: "main"
scale_along_z: 0
embedded_instances {
  id: "parent"
  children: "child"
  data: "embedded_components {\\n"
  "  id: \\"sprite\\"\\n"
  "  type: \\"sprite\\"\\n"
  "  data: \\"default_animation: \\\\\\"run\\\\\\"\\\\n"
  "textures {\\\\n"
  "  sampler: \\\\\\"texture_sampler\\\\\\"\\\\n"
  "  texture: \\\\\\"/a.atlas\\\\\\"\\\\n"
  "}\\\\n"
  "\\"\\n"
  "}\\n"
  ""
  position {
    x: 5.0
  }
}
embedded_instances {
  id: "child"
  data: ""
}
instances {
  id: "hero"
  prototype: "/hero.go"
}
`;
const SPRITE = ['embedded_instances', 0, 'data', 0, '@', 'embedded_components', 0];

test('floats are written like Java writes them', () => {
  for (const [n, s] of [[0, '0.0'], [1, '1.0'], [-6, '-6.0'], [0.1, '0.1'], [0.70710677, '0.70710677'], [2e-4, '2.0E-4'], [0.001, '0.001'], [12345678, '1.2345678E7'], [1e6, '1000000.0'], [1.5e-7, '1.5E-7'], [100, '100.0']] as const)
    assert.equal(formatFloat(n), s);
  assert.equal(formatFloat(-0), '0.0');
});

test('strings survive encoding', () => {
  for (const s of ['', 'a "b" \\ \n\t', "it's", 'Привет 👋', 'line\n\nline\n']) {
    assert.equal(decodeString(encodeString(s)), s);
    assert.equal(decodeString(encodeString(s, '  ')), s);
  }
  assert.equal(encodeString('a\nb\n', '  '), '"a\\n"\n  "b\\n"\n  ""');
});

test('parser accepts the whole text format', () => {
  const m = parse('a: 1 # note\nb: [1, 2, 3]\nc < d: "x" \'y\' >\ne: { f: -1.5e3 }; g { }');
  assert.deepEqual(m.fields.map(f => f.name), ['a', 'b', 'b', 'b', 'c', 'e', 'g']);
  for (const bad of ['a {', 'a: "x', 'a: }', 'a 1', '}', 'a: [1 2]']) assert.throws(() => parse(bad), bad);
});

test('setting a deep value changes only that value', () => {
  const out = applyOp(MAIN, COLL, { op: 'set', path: [...SPRITE, 'data', 0, '@'], names: ['default_animation'], value: 'idle' });
  assert.equal(out, MAIN.replace('run', 'idle'));
});

test('set and reset is a round trip', () => {
  const set = (names: string[], value: number | null): Op => ({ op: 'set', path: SPRITE, names, value });
  const moved = applyOp(MAIN, COLL, set(['position', 'y'], 7));
  assert.match(moved, /"  position \{\\n"\n  "    y: 7\.0\\n"\n  "  \}\\n"/);
  assert.equal(applyOp(moved, COLL, set(['position', 'y'], 0)), MAIN);
  assert.equal(applyOp(MAIN, COLL, set(['position', 'y'], 0)), MAIN);
});

test('fields are inserted in protobuf order', () => {
  const out = applyOp('id: "a"\nposition {\n  x: 1.0\n}\nscale3 {\n  x: 2.0\n}\n', 'dmGameObjectDDF.EmbeddedInstanceDesc', { op: 'set', path: [], names: ['rotation', 'z'], value: 1 });
  assert.equal(out, 'id: "a"\nposition {\n  x: 1.0\n}\nrotation {\n  z: 1.0\n}\nscale3 {\n  x: 2.0\n}\n');
});

test('CRLF files stay CRLF', () => {
  const crlf = MAIN.replace(/\n/g, '\r\n');
  const out = applyOp(crlf, COLL, { op: 'set', path: SPRITE, names: ['position', 'x'], value: 3 });
  assert.ok(!/[^\r]\n/.test(out));
});

test('enum values cannot inject text', () => {
  assert.throws(() => applyOp('', ROOT_TYPES.sprite, { op: 'set', path: [], names: ['blend_mode'], value: 'X\nfoo: 1' }));
});

test('scene has hierarchy, frames and errors', async () => {
  const res = new Resources(source(files));
  const nodes = await buildScene(res, parse(MAIN), 'collection', '/main.collection');
  assert.deepEqual(nodes.map(n => n.id), ['hero', 'parent']);
  const parent = nodes[1];
  assert.deepEqual(parent.children.map(n => n.id), ['sprite', 'child']);
  const v = parent.children[0].visual!;
  assert.equal(v.kind === 'sprite' && v.frame.image, '/img/run1.png');
  assert.equal(nodes[0].children[0].path, undefined);
  const broken = await buildScene(res, parse('instances {\n id: "x"\n prototype: "/nope.go"\n}'), 'collection', '/m.collection');
  assert.match(broken[0].error!, /not found/);
});

test('collections that contain themselves are reported', async () => {
  const text = 'collection_instances {\n  id: "me"\n  collection: "/loop.collection"\n}\n';
  const nodes = await buildScene(new Resources(source({ '/loop.collection': text })), parse(text), 'collection', '/loop.collection');
  assert.match(nodes[0].error!, /Circular/);
});

test('rename updates children lists and rejects duplicates', () => {
  const out = ops.rename(MAIN, COLL, ['embedded_instances', 1], 'kid');
  assert.match(out, /children: "kid"/);
  assert.match(out, /id: "kid"/);
  assert.throws(() => ops.rename(MAIN, COLL, ['embedded_instances', 1], 'hero'), /already used/);
  assert.throws(() => ops.rename(MAIN, COLL, ['embedded_instances', 1], ''), /empty/);
});

test('remove takes children along', () => {
  const out = ops.remove(MAIN, COLL, [['embedded_instances', 0]]);
  assert.doesNotMatch(out, /parent|child/);
  assert.match(out, /hero/);
  const only = ops.remove(MAIN, COLL, [['embedded_instances', 1]]);
  assert.doesNotMatch(only, /child/);
  assert.match(only, /parent/);
});

test('reparent refuses loops', () => {
  assert.throws(() => ops.reparent(MAIN, COLL, ['embedded_instances', 0], ['embedded_instances', 1]), /into itself/);
  const out = ops.reparent(MAIN, COLL, ['embedded_instances', 1], ['instances', 0]);
  assert.match(out, /id: "hero"\n  prototype: "\/hero.go"\n  children: "child"/);
  assert.equal(out.match(/children/g)!.length, 1);
});

test('add picks free ids and valid data', async () => {
  let t = ops.add(MAIN, COLL, null, { what: 'go' }, [1, 2, 0]);
  t = ops.add(t.text, COLL, ['embedded_instances', 0], { what: 'go' });
  assert.equal(t.id, 'go1');
  const c = ops.add(t.text, COLL, [...SPRITE.slice(0, 5)], { what: 'component', type: 'sprite' });
  assert.equal(c.id, 'sprite1');
  const nodes = await buildScene(new Resources(source(files)), parse(c.text), 'collection', '/m');
  assert.deepEqual(nodes.find(n => n.id === 'parent')!.children.map(n => n.id), ['sprite', 'sprite1', 'child', 'go1']);
  const go = ops.add('', GO, null, { what: 'component', type: 'label' });
  assert.match(go.text, /^embedded_components \{\n  id: "label"\n  type: "label"\n  data: "size \{\\n"\n  "  x: 128/);
});

test('copy and paste keeps structure and layout', () => {
  const { text, ids } = ops.paste(MAIN, COLL, null, ops.copy(MAIN, COLL, [['embedded_instances', 0]]));
  assert.deepEqual(ids, ['parent1']);
  assert.match(text, /id: "parent1"\n  children: "child1"/);
  // The copied game object is laid out exactly like the original.
  const block = (id: string) => new RegExp(`id: "${id}"[\\s\\S]*?\n}`).exec(text)![0];
  assert.equal(block('parent1').replace(/1"/g, '"'), block('parent'));
  const go = ops.paste('', GO, null, ops.copy(MAIN, COLL, [SPRITE]));
  assert.match(go.text, /  data: "default_animation: \\"run\\"\\n"\n  "textures/);
});

test('script properties are read and overridden', async () => {
  assert.deepEqual(parseScriptProperties(files['/hero.script']).map(p => [p.id, p.value]), [['speed', '10.0'], ['dir', '1.0, 0.0, 0.0'], ['target', '']]);
  const prop = { id: 'speed', type: 'PROPERTY_TYPE_NUMBER' };
  const out = ops.setScriptProperty(MAIN, COLL, ['instances', 0], 'script', prop, '20.0');
  assert.match(out, /component_properties \{\n    id: "script"\n    properties \{\n      id: "speed"\n      value: "20.0"\n      type: PROPERTY_TYPE_NUMBER/);
  const sections = await describeNode(new Resources(source(files)), parse(out), COLL, ['instances', 0]);
  assert.equal(sections[1].script!.props[0].override, '20.0');
  assert.equal(ops.setScriptProperty(out, COLL, ['instances', 0], 'script', prop, null), MAIN);
});

test('script properties inside nested collections are overridden from outside', async () => {
  const T = 'PROPERTY_TYPE_NUMBER';
  const nested: Record<string, string> = {
    ...files,
    '/inner.collection': 'name: "inner"\ninstances {\n  id: "hero"\n  prototype: "/hero.go"\n  component_properties {\n    id: "script"\n    properties {\n      id: "speed"\n      value: "11.0"\n      type: PROPERTY_TYPE_NUMBER\n    }\n  }\n}\nembedded_instances {\n  id: "made"\n  data: "components {\\n"\n  "  id: \\"s\\"\\n"\n  "  component: \\"/hero.script\\"\\n"\n  "}\\n"\n  ""\n}\n',
    '/middle.collection': 'name: "middle"\ncollection_instances {\n  id: "in"\n  collection: "/inner.collection"\n}\n',
  };
  nested['/middle.collection'] = ops.setScriptProperty(nested['/middle.collection'], COLL, ['collection_instances', 0], 'script', { id: 'dir', type: 'PROPERTY_TYPE_VECTOR3' }, '0.0, 2.0, 0.0', 'hero');
  const res = new Resources(source(nested));
  const main = 'name: "main"\ncollection_instances {\n  id: "mid"\n  collection: "/middle.collection"\n  position {\n    x: 5.0\n  }\n}\n';
  const path: Op['path'] = ['collection_instances', 0];
  const scene = async (text: string) => {
    const [mid] = await buildScene(res, parse(text), 'collection', '/main.collection');
    return mid.children[0].children;
  };
  const [hero, made] = await scene(main) as [SceneNode, SceneNode];
  assert.deepEqual([hero.inside, hero.children[0].inside], [{ path, instance: 'in/hero' }, { path, instance: 'in/hero', component: 'script' }]);
  assert.equal(hero.path, undefined);
  const props = async (text: string, inside = hero.inside!) => (await describeInside(res, parse(text), COLL, inside)).map(s => [s.script!.componentId, ...s.script!.props.map(p => [p.id, p.value, p.override])]);
  // Values come from the closest file outside that sets them.
  assert.deepEqual(await props(main), [['script', ['speed', '11.0', undefined], ['dir', '0.0, 2.0, 0.0', undefined], ['target', '', undefined]]]);
  let out = ops.setScriptProperty(main, COLL, path, 'script', { id: 'speed', type: T }, '12.0', 'in/hero');
  out = ops.setScriptProperty(out, COLL, path, 's', { id: 'speed', type: T }, '13.0', 'in/made');
  assert.match(out, /  instance_properties \{\n    id: "in\/hero"\n    properties \{\n      id: "script"\n      properties \{\n        id: "speed"\n        value: "12.0"\n        type: PROPERTY_TYPE_NUMBER\n      \}\n    \}\n  \}\n  instance_properties \{\n    id: "in\/made"/);
  assert.equal((await props(out))[0][1]?.[2], '12.0');
  assert.equal((await props(out, made.inside))[0][1]?.[2], '13.0');
  const [changed] = await scene(out);
  assert.deepEqual([changed.overridden, changed.children[0].overridden], [true, true]);
  // Nothing is left behind when the last one goes.
  out = ops.setScriptProperty(out, COLL, path, 'script', { id: 'speed', type: T }, null, 'in/hero');
  assert.equal(ops.setScriptProperty(out, COLL, path, 's', { id: 'speed', type: T }, null, 'in/made'), main);
});

test('a script component below a referenced object overrides for that object', async () => {
  const res = new Resources(source(files));
  const hero = (await buildScene(res, parse(MAIN), 'collection', '/m')).find(n => n.id === 'hero')!;
  assert.deepEqual(hero.children[0].inside, { path: ['instances', 0], component: 'script' });
  const [s] = await describeInside(res, parse(MAIN), COLL, hero.children[0].inside!);
  assert.equal(s.script!.componentId, 'script');
});

test('frames are laid out around the pivot', () => {
  // 10x20 image packed rotated on a 100x100 page, displayed at its own size.
  const q = layoutFrame({ image: '', rect: { x: 30, y: 40, w: 20, h: 10, rotated: true } }, 100, 100);
  assert.deepEqual(q.positions.slice(0, 3), [-5, 10, 0]);
  // Top-left of the image sits at the top-right of the packed rect.
  assert.deepEqual(q.uvs.slice(0, 2), [0.5, 0.4]);
  const s9 = layoutFrame({ image: '' }, 30, 30, [100, 60], [10, 10, 10, 10]);
  assert.equal(s9.positions.length / 3, 16);
  assert.equal(s9.positions[3], -40);
  const poly = layoutFrame({ image: '', polygon: { points: [0, 0, 10, 0, 0, 10], indices: [0, 1, 2] } }, 10, 10);
  assert.deepEqual(poly.positions, [-5, 5, 0, 5, 5, 0, -5, -5, 0]);
});

test('collision shapes share one data array', () => {
  let t = ops.add('', GO, null, { what: 'component', type: 'collisionobject' }).text;
  t = ops.addShape(t, GO, ['embedded_components', 0], 'box');
  t = ops.addShape(t, GO, ['embedded_components', 0], 'sphere');
  return buildScene(new Resources(source({})), parse(t), 'go', '/a.go').then(([n]) => {
    assert.deepEqual(n.visual!.kind === 'shapes' && n.visual!.shapes.map(s => [s.type, s.data]), [['box', [16, 16, 16]], ['sphere', [16]]]);
  });
});

test('collision shapes are resized where they are written', async () => {
  let t = ops.add('', COLL, null, { what: 'go' }).text;
  t = ops.add(t, COLL, ['embedded_instances', 0, 'data', 0, '@'], { what: 'component', type: 'collisionobject' }).text;
  const component = ['embedded_instances', 0, 'data', 0, '@', 'embedded_components', 0];
  for (const kind of ['box', 'capsule', 'sphere'] as const) t = ops.addShape(t, COLL, component, kind);
  const shapes = async (text: string) => {
    const [n] = await buildScene(new Resources(source({})), parse(text), 'collection', '/a.collection');
    const v = n.children[0].visual!;
    return v.kind === 'shapes' ? v.shapes : [];
  };
  const [box, capsule, ball] = await shapes(t);
  assert.deepEqual([box, capsule, ball].map(ops.shapeHalf), [[16, 16], [16, 32], [16, 16]]);
  const next = applyOps(t, COLL, [
    ...ops.resizeShape(component, box, ops.shapeData(box, 20.5, null), [4.5, 0, 0]),
    ...ops.resizeShape(component, capsule, ops.shapeData(capsule, null, 40), capsule.t.p),
    ...ops.resizeShape(component, ball, ops.shapeData(ball, null, 7), ball.t.p),
  ]);
  const now = await shapes(next);
  assert.deepEqual(now.map(s => s.data), [[20.5, 16, 16], [16, 48], [7]]);
  assert.deepEqual(now.map(s => s.t.p), [[4.5, 0, 0], [0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(ops.resizeShape(component, box, box.data, box.t.p), []);
});
