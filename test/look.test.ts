import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GuiInfo, layoutFor, placeNode } from '../src/core/gui';
import { lookOf } from '../src/core/look';
import type { MaterialPreview } from '../src/core/material';
import { Resources } from '../src/core/resources';
import { buildScene } from '../src/core/scene';
import { sceneShader } from '../src/core/shading';

const project = (files: Record<string, string>) => new Resources({ readText: async (p: string) => files[p], readBytes: async () => undefined } as unknown as ConstructorParameters<typeof Resources>[0]);
const constant = (kind: string, name: string, x: number) => `${kind}_constants { name: "${name}" type: CONSTANT_TYPE_USER value { x: ${x} y: ${x} z: ${x} w: 1.0 } }\n`;

test('a node on another screen is placed as by the engine', () => {
  const info = { design: [1000, 500] as [number, number], screen: [2000, 500] as [number, number], reference: 'PARENT' as const };
  const fit = { mode: 'FIT' as const, x: 'NONE', y: 'NONE' };
  // The middle stays the middle.
  assert.deepEqual(placeNode(fit, [500, 250], undefined, info), { p: [1000, 250], k: [1, 1] });
  assert.deepEqual(placeNode({ ...fit, x: 'RIGHT' }, [900, 100], undefined, info).p, [1800, 100]);
  assert.deepEqual(placeNode({ ...fit, mode: 'STRETCH' }, [100, 0], undefined, info), { p: [200, 0], k: [2, 1] });
  assert.deepEqual(placeNode({ ...fit, mode: 'ZOOM' }, [500, 250], undefined, info), { p: [1000, 250], k: [2, 2] });
  // A child of a stretched node keeps its shape.
  assert.deepEqual(placeNode(fit, [10, 10], [2, 1], info), { p: [10, 10], k: [1, 1], undo: [0.5, 1] });
  assert.deepEqual(placeNode(fit, [10, 10], [2, 1], { ...info, reference: 'LEGACY' }), { p: [10, 10], k: [1, 1] });
  assert.deepEqual(placeNode(fit, [10, 10], undefined, { ...info, reference: 'DISABLED' }), { p: [10, 10], k: [1, 1] });
});

test('the layout follows the shape of the screen', () => {
  const gui = { layouts: ['Portrait'], screens: { Landscape: [1280, 720], Portrait: [720, 1280] } } as unknown as GuiInfo;
  assert.equal(layoutFor(gui, [1080, 2340]), 'Portrait');
  assert.equal(layoutFor(gui, [1920, 1080]), '');
});

test('a material is only used where it shows something', async () => {
  const own = 'vertex_program: "/a.vp"\nfragment_program: "/a.fp"\n';
  const builtin = 'vertex_program: "/builtins/materials/sprite.vp"\nfragment_program: "/builtins/materials/sprite.fp"\n';
  const res = project({
    '/game.project': '[graphics]\ndefault_texture_mag_filter = nearest\n',
    '/plain.material': builtin + constant('fragment', 'tint', 1) + 'samplers { name: "t" wrap_u: WRAP_MODE_REPEAT wrap_v: WRAP_MODE_REPEAT filter_min: FILTER_MODE_MIN_LINEAR filter_mag: FILTER_MODE_MAG_LINEAR }',
    '/sharp.material': builtin,
    '/moving.material': own + constant('fragment', 'time', 0) + constant('fragment', 'tint', 0.5),
    '/scripted.material': own + constant('fragment', 'light', 0),
  });
  assert.equal(await lookOf(res, '/plain.material'), undefined);
  assert.deepEqual(await lookOf(res, '/sharp.material'), { material: '/sharp.material', nearest: true });
  assert.deepEqual(await lookOf(res, '/moving.material'), { material: '/moving.material', custom: true, moves: true, tint: [0.5, 0.5, 0.5, 1], nearest: true });
  assert.deepEqual(await lookOf(res, '/scripted.material'), { material: '/scripted.material', waits: true, nearest: true });
});

test('shaders are fitted to the scene', () => {
  const m = {
    vertex: { path: '', code: '#version 300 es\n\nstruct u\n{\n    mat4 view_proj;\n    mediump vec4 list[3];\n};\n\nuniform u _12;\n\nlayout(location = 0) in vec4 position;\nlayout(location = 1) in mediump vec4 sdf_params;\nout vec4 v;\n\nvoid main()\n{\n    gl_Position = _12.view_proj * vec4(position.xyz, 1.0);\n    v = sdf_params;\n}\n' },
    fragment: { path: '', code: '#version 300 es\nprecision highp float;\nstruct u\n{\n    vec4 tint;\n};\nuniform u _12;\nuniform mediump sampler2D tex;\nin vec4 v;\nlayout(location = 0) out vec4 o;\nvoid main()\n{\n    o = _12.tint * texture(tex, v.xy);\n}\n' },
    constants: [], samplers: [], attributes: [], pages: 0, world: true,
  } as MaterialPreview;
  const s = sceneShader(m);
  assert.deepEqual(s.uniforms, [{ block: 'v_12', type: 'mat4', name: 'view_proj', size: 0 }, { block: 'v_12', type: 'vec4', name: 'list', size: 3 }, { block: 'f_12', type: 'vec4', name: 'tint', size: 0 }]);
  assert.deepEqual(s.samplers, ['tex']);
  assert.deepEqual(s.attributes, { position: 'vec4', sdf_params: 'vec4' });
  assert.match(s.vertex, /void main\(\)\n\{\n    ds_sdf_params = .*\n    ds_position = ds_world \* vec4\(position\.xyz, 1\.0\);\n    gl_Position = v_12\.view_proj \* vec4\(ds_position\.xyz, 1\.0\);\n    v = ds_sdf_params;/);
  assert.match(s.fragment, /o = f_12\.tint/);
  assert.doesNotMatch(s.vertex + s.fragment, /#version/);
  assert.match(sceneShader({ ...m, world: false }).vertex, /view_proj \* vec4\(position\.xyz/);
});

test('instanced models get their place from the scene', () => {
  const vertex = { path: '', code: '#version 300 es\nin highp vec4 position;\nin highp mat4 mtx_world;\nlayout(location = 6) in mediump mat4 mtx_normal;\nuniform mat4 view_proj;\nvoid main()\n{\n    gl_Position = view_proj * mtx_world * position;\n}\n' };
  const s = sceneShader({ vertex, fragment: { path: '', code: '' }, constants: [], samplers: [], attributes: [], pages: 0, world: false } as MaterialPreview);
  assert.deepEqual(s.attributes, { position: 'vec4' });
  assert.deepEqual(s.uniforms.map(u => u.name), ['view_proj']);
  assert.match(s.vertex, /uniform highp mat4 ds_world;\n#define mtx_world ds_world/);
  assert.match(s.vertex, /#define mtx_normal ds_normal/);
});

test('every part of a model has its own material and images', async () => {
  const res = project({ '/a.material': 'vertex_program: "/a.vp"\nfragment_program: "/a.fp"\n', '/m.go': 'embedded_components { id: "m" type: "model" data: "mesh: \\"/m.glb\\" materials { name: \\"skin\\" material: \\"/a.material\\" textures { sampler: \\"t\\" texture: \\"/s.png\\" } } materials { name: \\"cloth\\" material: \\"/none.material\\" }" }\nembedded_components { id: "old" type: "model" data: "mesh: \\"/m.glb\\" material: \\"/a.material\\" textures: \\"/1.png\\" textures: \\"/2.png\\"" }\n' });
  const nodes = await buildScene(res, await res.message('/m.go'), 'go', '/m.go');
  assert.deepEqual(nodes.map(n => n.visual), [
    { kind: 'model', mesh: '/m.glb', materials: [{ name: 'skin', look: { material: '/a.material', custom: true }, textures: [{ sampler: 't', texture: '/s.png' }] }, { name: 'cloth', textures: [] }], animation: '' },
    { kind: 'model', mesh: '/m.glb', materials: [{ name: '', look: { material: '/a.material', custom: true }, textures: [{ sampler: '', texture: '/1.png' }, { sampler: '', texture: '/2.png' }] }], animation: '' },
  ]);
});

const TWO: Record<string, string> = {
  '/game.project': '',
  '/pic.atlas': 'animations {\n  id: "run"\n  images {\n    image: "/pic/hero.png"\n  }\n}\nimages {\n  image: "/pic/hero.png"\n}\nimages {\n  image: "/pic/lone.png"\n}\n',
  '/mask.atlas': 'images {\n  image: "/mask/hero.png"\n}\nrename_patterns: ""\n',
  '/renamed.atlas': 'images {\n  image: "/mask/hero_mask.png"\n}\nrename_patterns: "_mask="\n',
  '/two.material': 'name: "two"\nvertex_program: "/a.vp"\nfragment_program: "/a.fp"\nsamplers {\n  name: "pic"\n}\nsamplers {\n  name: "mask"\n}\n',
};
const layered = async (anim: string, order: [string, string][]) => {
  const { buildScene } = await import('../src/core/scene');
  const { Resources } = await import('../src/core/resources');
  const { parse } = await import('../src/core/textproto');
  const text = `default_animation: "${anim}"\nmaterial: "/two.material"\n` + order.map(([s, t]) => `textures {\n  sampler: "${s}"\n  texture: "/${t}.atlas"\n}\n`).join('');
  const go = 'components {\n  id: "s"\n  component: "/a.sprite"\n}\n';
  const res = new Resources({ readText: async p => (p === '/a.sprite' ? text : TWO[p]), readBytes: async () => undefined });
  const v = (await buildScene(res, parse(go), 'go', '/a.go'))[0].visual!;
  assert.ok(v.kind === 'sprite');
  return v;
};
test('a sprite with several textures finds the same picture in each', async () => {
  for (const anim of ['hero', 'run']) for (const order of [[['pic', 'pic'], ['mask', 'mask']], [['mask', 'mask'], ['pic', 'pic']]] as [string, string][][]) {
    const v = await layered(anim, order);
    assert.equal(v.frame.image, '/pic/hero.png');
    assert.equal(v.sampler, 'pic');
    assert.deepEqual(v.more?.map(m => [m.sampler, m.frame?.image]), [['mask', '/mask/hero.png']]);
  }
  assert.equal((await layered('hero', [['pic', 'pic'], ['mask', 'renamed']])).more![0].frame?.image, '/mask/hero_mask.png');
  assert.equal((await layered('lone', [['pic', 'pic'], ['mask', 'mask']])).more![0].frame, undefined);
  assert.equal((await layered('hero', [['pic', 'pic']])).more, undefined);
});
