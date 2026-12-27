import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMaterial, placeError, resolvePath, shaderSource, richText, textJob } from '../src/core/material';
import { Resources } from '../src/core/resources';
import { parse } from '../src/core/textproto';

const FILES: Record<string, string> = {
  '/a/x.vp': '#version 140\nvoid main() {}\n',
  '/a/x.fp': '#version 140\n#include "../lib/one.glsl"\nvoid main() {}\n',
  '/lib/one.glsl': '#include "/lib/two.glsl"\nfloat one;\n',
  '/lib/two.glsl': 'float two;',
  '/lib/loop.glsl': '#include "loop.glsl"\n',
  '/f/bitmap.fnt': 'info face="A"\npage id=0 file="bitmap.png"\n',
  '/f/bitmap.png': 'image',
};
const res = new Resources({
  readText: async p => FILES[p],
  readBytes: async p => (FILES[p] === undefined ? undefined : new TextEncoder().encode(FILES[p])),
} as ConstructorParameters<typeof Resources>[0]);

test('includes are put in, and every line knows its file', async () => {
  const s = await shaderSource(res, '/a/x.fp');
  assert.equal(s.text, '#version 140\nfloat two;\nfloat one;\n\nvoid main() {}\n');
  assert.deepEqual(s.from.slice(0, 5).map(f => `${f.path}:${f.line}`), ['/a/x.fp:1', '/lib/two.glsl:1', '/lib/one.glsl:2', '/lib/one.glsl:3', '/a/x.fp:3']);
  await assert.rejects(shaderSource(res, '/lib/loop.glsl'), /includes itself/);
  await assert.rejects(shaderSource(res, '/a/none.fp'), /File not found/);
  assert.equal(resolvePath('/a/b/c.fp', '../d/./e.glsl'), '/a/d/e.glsl');
});

test('messages of the shader compiler point at the right file', async () => {
  const { from } = await shaderSource(res, '/a/x.fp');
  const message = "/tmp/x.fp.frag18.glsl:3: 'oops' : undeclared identifier \nERROR: /tmp/x.fp.frag18.glsl:5: '' : compilation terminated \nERROR: 2 compilation errors.  No code generated.\n\n\nSPIR-V is not generated for failed compile or link";
  assert.equal(placeError(message, from), "/lib/one.glsl:2: 'oops': undeclared identifier");
  assert.equal(placeError("C:\\T\\x.glsl:7: '' :  syntax error", from, '/a/x.fp', true), '/a/x.fp: syntax error');
  assert.equal(placeError('something else', from), 'something else');
});

test('a material is read with its constants and samplers', async () => {
  const m = await buildMaterial(res, parse('vertex_program: "/a/x.vp"\nfragment_program: "/a/none.fp"\nfragment_constants {\n  name: "tint"\n  type: CONSTANT_TYPE_USER\n  value {\n    x: 0.5\n    w: 1.0\n  }\n}\nsamplers {\n  name: "tex"\n  wrap_u: WRAP_MODE_CLAMP_TO_EDGE\n  filter_min: FILTER_MODE_MIN_LINEAR\n}\nattributes {\n  name: "extra"\n  double_values {\n    v: 0.25\n    v: 2.0\n  }\n}\nmax_page_count: 2\n'), async j => `${j.path} ${j.pages}`);
  assert.deepEqual([m.vertex, m.fragment], [{ path: '/a/x.vp', code: '/a/x.vp 2' }, { path: '/a/none.fp', error: 'File not found: /a/none.fp' }]);
  assert.deepEqual(m.constants, [{ name: 'tint', type: 'USER', value: [0.5, 0, 0, 1] }]);
  assert.deepEqual(m.samplers, [{ name: 'tex', wrapU: 'CLAMP_TO_EDGE', wrapV: 'REPEAT', min: 'LINEAR', mag: 'NEAREST' }]);
  assert.deepEqual(m.attributes, [{ name: 'extra', value: [0.25, 2] }]);
});

test('a bitmap font brings its image', async () => {
  const r = { text: 'a', width: 0, scale: 1, colors: [], style: 'default', markup: true, effects: true };
  const job = await textJob(res, parse('font: "/f/bitmap.fnt"\nmaterial: "/m"\n'), r);
  assert.deepEqual([job.imagePath, job.image?.length], ['/f/bitmap.png', 5]);
  await assert.rejects(textJob(res, parse('font: ""\n'), r), /No font file/);
});

test('markup is followed unless the app manifest leaves it out', async () => {
  const files: Record<string, string> = { '/game.project': '[native_extension]\napp_manifest = /own.appmanifest\n' };
  const rich = () => richText(new Resources({ readBytes: async () => undefined, readText: async p => files[p] }));
  assert.equal(await rich(), true);
  files['/own.appmanifest'] = 'platforms:\n  arm64-ios:\n    context:\n      libs: ["font_richtext"]\n';
  assert.equal(await rich(), true);
  files['/own.appmanifest'] = 'platforms:\n  arm64-ios:\n    context:\n      excludeLibs: ["font_richtext"]\n      libs: ["font_richtext_null"]\n';
  assert.equal(await rich(), false);
});
