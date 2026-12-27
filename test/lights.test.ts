import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBuffer, stripIndex } from '../src/core/buffer';
import { Light, lightValues, readLight, setLights } from '../src/core/lights';
import type { MaterialPreview } from '../src/core/material';
import { Resources } from '../src/core/resources';
import { buildScene } from '../src/core/scene';
import { isLight, sceneShader } from '../src/core/shading';
import { parse } from '../src/core/textproto';

const SPOT = 'data {\n struct {\n fields { key: "color" value { list { values { number: 1.0 } values { number: 0.5 } values { number: 0.0 } } } }\n fields { key: "intensity" value { number: 2.0 } }\n fields { key: "outer_cone_angle" value { number: 90.0 } }\n }\n}\n';

test('reads a light and hands it to the shaders', () => {
  const light = readLight('spot_light', parse(SPOT));
  assert.deepEqual(light, { type: 'spot', color: [1, 0.5, 0], intensity: 2, range: 10, inner: 0, outer: 90 });
  const values = lightValues();
  const [slot] = values.slots;
  // Not turned, at 5, 6, 7.
  setLights(values, [{ light, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 5, 6, 7, 1] }, { light: { ...light, type: 'ambient' } as Light, matrix: [] }]);
  assert.deepEqual(values.info, [2, 1, 0, 1]);
  assert.deepEqual(slot.position, [5, 6, 7, 1]);
  assert.deepEqual(slot.direction_range.map(v => v + 0), [0, 0, -1, 10]);
  assert.deepEqual(slot.params, [2, 2, 0, Math.PI / 2]);
  setLights(values, []);
  assert.deepEqual(values.info, [0.2, 0.2, 0.2, 1]);
  assert.equal(values.slots[0], slot);
});

test('finds the lights and cubemaps in shaders', () => {
  const fragment = '#version 300 es\nstruct LightBuffer\n{\n    highp vec4 light_info;\n};\nuniform LightBuffer _104;\nstruct Light\n{\n    highp vec4 position;\n    highp vec4 params;\n};\nuniform Light lights[8];\nuniform mediump samplerCube sky;\nvoid main() { c = lights[1].position + _104.light_info; }';
  const s = sceneShader({ vertex: { code: 'in vec4 position;\nvoid main() {}' }, fragment: { code: fragment } } as unknown as MaterialPreview);
  assert.deepEqual(s.uniforms.map(u => [u.block, u.name, u.blocks, isLight(u)]), [['f_104', 'light_info', undefined, true], ['flights', 'position', 8, true], ['flights', 'params', 8, true]]);
  assert.match(s.fragment, /flights\[1\]\.position \+ f_104\.light_info/);
  assert.deepEqual(s.cubes, ['sky']);
});

test('constants that do not reach the picture do not matter', () => {
  const vertex = 'struct vs\n{\n    highp mat4 mtx;\n    highp vec4 light;\n};\nuniform vs _19;\nin vec4 position;\nout mediump vec4 var_light;\nvoid main()\n{\n    var_light = _19.light;\n    gl_Position = _19.mtx * position;\n}';
  assert.deepEqual(sceneShader({ vertex: { code: vertex }, fragment: { code: '' } } as unknown as MaterialPreview).idle, ['light']);
});

test('meshes, lights and cubemaps in a scene', async () => {
  const files: Record<string, string> = {
    '/a.mesh': 'material: "/m.material"\nvertices: "/a.buffer"\ntextures: "/sky.cubemap"\ntextures: "/a.png"\nprimitive_type: PRIMITIVE_TRIANGLE_STRIP\nposition_stream: "at"\n',
    '/m.material': 'name: "m"\nvertex_program: "/m.vp"\nfragment_program: "/m.fp"\n',
    '/sky.cubemap': ['right', 'left', 'top', 'bottom', 'front', 'back'].map(s => `${s}: "/${s}.png"\n`).join(''),
    '/l.spot_light': SPOT,
  };
  const res = new Resources({ readText: async p => files[p], readBytes: async () => undefined });
  const [mesh, light] = await buildScene(res, parse('components { id: "m" component: "/a.mesh" }\ncomponents { id: "l" component: "/l.spot_light" }'), 'go', '/x.go');
  assert.equal(mesh.error, undefined);
  const v = mesh.visual!;
  assert.ok(v.kind === 'model');
  assert.deepEqual(v.buffer, { primitive: 'strip', position: 'at', normal: 'normal' });
  assert.deepEqual(v.materials[0].textures.map(t => t.sides?.slice(0, 3)), [['/right.png', '/left.png', '/top.png'], undefined]);
  assert.equal(light.visual?.kind, 'light');
});

test('what a camera sees', async () => {
  const files: Record<string, string> = { '/game.project': '[display]\nwidth = 800\nheight = 400\n' };
  const res = new Resources({ readText: async p => files[p], readBytes: async () => undefined });
  const see = async (data: string) => (await buildScene(res, parse(`embedded_components {\n id: "c"\n type: "camera"\n data: "aspect_ratio: 1.0\\nfov: 1.5707964\\nnear_z: 1.0\\nfar_z: 10.0\\n${data}"\n}`), 'go', '/x.go'))[0].visual;
  const near = (a: number[], b: number[]) => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) < 1e-4, `${a} is not ${b}`));
  const wide = await see('auto_aspect_ratio: 1\\n');
  assert.ok(wide?.kind === 'camera');
  near(wide.near, [2, 1, 1]);
  near(wide.far, [20, 10, 10]);
  const flat = await see('orthographic_projection: 1\\northographic_zoom: 2.0\\n');
  assert.ok(flat?.kind === 'camera' && flat.flat);
  near(flat.near, [200, 100, 1]);
});

test('buffers', () => {
  const b = readBuffer('[{"name":"position","type":"float32","count":3,"data":[0,0,0,1,0,0,0,1,0]},{"name":"c","type":"uint8","count":1,"data":[1,2]}]');
  assert.equal(b.vertices, 2);
  assert.throws(() => readBuffer('{}'), /list of streams/);
  assert.deepEqual(stripIndex(4), [0, 1, 2, 2, 1, 3]);
});
