import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import data from '../resources/schema.json';
import { applyOp } from '../src/core/edit';
import { describeGuiNode, flatten, overriddenFields } from '../src/core/gui';
import * as gui from '../src/core/guiOps';
import { merge } from '../src/core/merge';
import { describe } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { enumOf, fieldDef, FieldDef, isSchema, ROOT_TYPES, Schema, schemaVersion, useSchema } from '../src/core/schema';
import { parse } from '../src/core/textproto';

const NODE = 'dmGuiDDF.NodeDesc';
const SPRITE = ROOT_TYPES.sprite;
/** Another version: with more fields, or without some. */
function version(changes: Record<string, { add?: FieldDef[]; drop?: string[] }>): Schema {
  const s = structuredClone(data) as unknown as Schema;
  for (const [type, { add = [], drop = [] }] of Object.entries(changes)) s.messages[type] = [...s.messages[type].filter(f => !drop.includes(f.name)), ...add];
  return s;
}
const files: Record<string, string> = { '/part.gui': `nodes {\n  type: TYPE_TEXT\n  id: "title"\n  text: "hi"\n}\n` };
const res = () => new Resources({ readText: async p => files[p], readBytes: async () => undefined });
const node = async (text: string, id: string) => {
  const root = parse(text);
  const n = (await flatten(res(), root, '', '/a.gui')).find(f => f.id === id)!;
  return describeGuiNode(res(), root, n);
};
afterEach(() => useSchema());

test('new fields and values of a newer Defold are in the form', async () => {
  const s = version({ [SPRITE]: { add: [{ name: 'glow', num: 90, type: 'float', default: 0.5 }, { name: 'new_mode', num: 91, type: 'enum', ref: 'New.Mode', default: 'MODE_A' }] } });
  s.enums['New.Mode'] = [['MODE_A', 'MODE_A'], ['MODE_B', 'MODE_B']];
  useSchema(s, '9.9');
  assert.equal(schemaVersion(), '9.9');
  const [form] = await describe(res(), parse('default_animation: "a"\n'), SPRITE, []);
  assert.deepEqual(form.fields.filter(f => /glow|new_mode/.test(f.name)).map(f => [f.kind, f.label, 'def' in f && f.def]), [['number', 'Glow', 0.5], ['enum', 'New mode', 'MODE_A']]);
  assert.equal(applyOp('default_animation: "a"\n', SPRITE, { op: 'set', path: [], names: ['glow'], value: 2 }), 'default_animation: "a"\nglow: 2.0\n');
  useSchema();
  assert.equal(fieldDef(SPRITE, 'glow'), undefined);
  assert.deepEqual(enumOf('New.Mode'), []);
});

test('fields that an older Defold lacks are not offered, and stay when the file has them', async () => {
  useSchema(version({ [SPRITE]: { drop: ['playback_rate'] } }), '1.0');
  const text = 'default_animation: "a"\nplayback_rate: 2.0\n';
  assert.ok(!(await describe(res(), parse('default_animation: "a"\n'), SPRITE, []))[0].fields.some(f => f.name === 'playback_rate'));
  const field = (await describe(res(), parse(text), SPRITE, []))[0].fields.find(f => f.name === 'playback_rate')!;
  assert.deepEqual([field.kind, 'value' in field && field.value], ['unknown', '2.0']);
  assert.match(field.help!, /Defold 1\.0/);
  assert.equal(applyOp(text, SPRITE, { op: 'set', path: [], names: ['default_animation'], value: 'b' }), text.replace('"a"', '"b"'));
  assert.equal(applyOp(text, SPRITE, { op: 'set', path: [], names: ['playback_rate'], value: null }), 'default_animation: "a"\n');
});

test('formats of extensions stay when Defold brings its own list', () => {
  useSchema(version({}), '9.9');
  assert.ok(fieldDef('Spine.SpineModelDesc', 'spine_scene') && fieldDef('TexturePacker.AtlasAnimation', 'images') && enumOf('Spine.BlendMode').length);
});

test('GUI nodes show what a newer Defold added', async () => {
  const text = 'nodes {\n  type: TYPE_TEXT\n  id: "t"\n}\nnodes {\n  type: TYPE_BOX\n  id: "b"\n  arc_angle: 5.0\n}\n';
  const names = async (id: string) => (await node(text, id)).fields.map(f => f.name);
  assert.ok(!(await names('t')).includes('arc_radius'));
  assert.equal((await node(text, 'b')).fields.find(f => f.name === 'arc_angle')?.kind, 'unknown');
  useSchema(version({ [NODE]: { add: [{ name: 'arc_radius', num: 53, type: 'float', default: 100 }, { name: 'arc_angle', num: 54, type: 'float', default: 0 }, { name: 'sparkle', num: 60, type: 'bool', default: false }] } }), '1.14.3');
  assert.ok((await names('t')).includes('arc_radius') && (await names('t')).includes('sparkle'));
  assert.ok(!(await names('b')).includes('arc_radius') && (await names('b')).includes('sparkle'));
});

test('an override of a field that this Defold does not know is kept', async () => {
  const text = `nodes {\n  type: TYPE_TEMPLATE\n  id: "p"\n  template: "/part.gui"\n}\nnodes {\n  type: TYPE_TEXT\n  id: "p/title"\n  parent: "p"\n  overridden_fields: 54\n  template_node_child: true\n  arc_angle: 90.0\n}\n`;
  const flat = await flatten(res(), parse(text), '', '/a.gui');
  const out = gui.edit(text, '', flat, [{ op: 'set', path: ['node', 'p/title'], names: ['text'], value: 'yo' }]);
  assert.match(out, /arc_angle: 90\.0/);
  assert.deepEqual([...overriddenFields(parse(out).fields[1].msg)].sort(), ['#54', 'text']);
  assert.match(out, /overridden_fields: 54/);
});

test('unknown fields go through a merge', () => {
  const file = (x: number, more = '') => `nodes {\n  type: TYPE_TEXT\n  id: "t"\n  alpha: 0.${x}\n${more}}\n`;
  const m = merge('gui', file(1), file(2), file(1, '  brand_new: 7\n'));
  assert.deepEqual(m.conflicts, []);
  assert.match(m.text, /alpha: 0\.2/);
  assert.match(m.text, /brand_new: 7/);
});

test('an answer that is not a field list is not used', () => {
  assert.ok(isSchema(data));
  // What Java makes of STRING in lower case on a Turkish system.
  const turkish = JSON.parse(JSON.stringify(data).replaceAll('"type":"string"', '"type":"strıng"'));
  for (const bad of [turkish, undefined, null, {}, { messages: {} }, { messages: { [NODE]: [] }, enums: {} }, []]) assert.equal(isSchema(bad), false);
});
