import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGui } from '../src/core/gui';
import { Resources } from '../src/core/resources';
import { buildSpineScene } from '../src/core/spineScene';
import { duration, parseSkeleton, pose, skeletonOf, SpinePart, triangulate } from '../src/core/spine';
import { loadSkeleton, markedBone, mixName, variant } from '../src/core/spineMix';
import { readSkel } from '../src/core/spineSkel';
import { parse } from '../src/core/textproto';
import { framePixel } from '../src/webview/quads';

const make = (more: object) => parseSkeleton(JSON.stringify({ skeleton: { spine: '4.2.36' }, ...more }));
const box = { width: 2, height: 2 };
const skin = (attachments: object) => [{ name: 'default', attachments }];
const close = (a: number[], b: number[]) => {
  assert.equal(a.length, b.length);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-3, `${a.map(n => n.toFixed(3))} is not ${b}`));
};
const center = (p: SpinePart) => [0, 1].map(k => p.positions.filter((_, i) => i % 2 === k).reduce((a, b) => a + b, 0) / (p.positions.length / 2));

test('bones pass position, rotation and scale on', () => {
  const s = make({ bones: [{ name: 'root', x: 10, rotation: 90, scaleX: 2 }, { name: 'arm', parent: 'root', x: 5 }], slots: [{ name: 'a', bone: 'arm', attachment: 'img', color: 'ff000080' }], skins: skin({ a: { img: { ...box, path: 'dir/img' } } }) });
  const [part] = pose(s, 'default', '', 0);
  close(center(part), [10, 10]);
  assert.equal(part.region, 'dir/img');
  close(part.color, [1, 0, 0, 128 / 255]);
});

test('noScale keeps the direction but not the size', () => {
  const s = make({ bones: [{ name: 'root', rotation: 90, scaleX: 3, scaleY: 3 }, { name: 'b', parent: 'root', x: 1, inherit: 'noScale' }], slots: [{ name: 'a', bone: 'b', attachment: 'img' }], skins: skin({ a: { img: box } }) });
  const [part] = pose(s, 'default', '', 0);
  close(part.positions, [-1, 2, -1, 4, 1, 4, 1, 2]);
});

test('timelines: linear, stepped, curves, alpha, attachment and draw order', () => {
  const s = make({
    bones: [{ name: 'root' }], slots: [{ name: 'a', bone: 'root', attachment: 'img' }, { name: 'b', bone: 'root', attachment: 'img' }],
    skins: skin({ a: { img: box, other: box }, b: { img: box } }),
    animations: { go: {
      bones: { root: { translate: [{ x: 0 }, { time: 1, x: 10, curve: 'stepped' }, { time: 2, x: 20 }], rotate: [{ value: 0, curve: [0.5, 0, 0.5, 90] }, { time: 1, value: 90 }] } },
      slots: { a: { attachment: [{ time: 1, name: 'other' }], alpha: [{ value: 0 }, { time: 1, value: 1 }] } },
      drawOrder: [{ time: 1.5, offsets: [{ slot: 'a', offset: 1 }] }],
    } },
  });
  assert.equal(duration(s.animations.get('go')), 2);
  assert.deepEqual(pose(s, 'default', 'go', 0).map(p => p.region), ['img']);
  const half = pose(s, 'default', 'go', 0.5);
  close([center(half[0])[0], half[0].color[3]], [5, 0.5]);
  close(half[1].positions.slice(0, 2), [5 - Math.SQRT2, 0]);
  close(center(pose(s, 'default', 'go', 1.4)[0]), [10, 0]);
  assert.deepEqual(pose(s, 'default', 'go', 1.4).map(p => p.region), ['other', 'img']);
  assert.deepEqual(pose(s, 'default', 'go', 1.6).map(p => p.region), ['img', 'other']);
});

test('weighted meshes and deform', () => {
  const mesh = { type: 'mesh', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], vertices: [1, 0, 1, 1, 1, 2, 0, 0, 0, 0.5, 1, 0, 0, 0.5, 1, 1, 0, 0, 1] };
  const s = make({ bones: [{ name: 'root' }, { name: 'b', parent: 'root', x: 10 }], slots: [{ name: 'a', bone: 'root', attachment: 'm' }], skins: skin({ a: { m: mesh } }),
    animations: { d: { attachments: { default: { a: { m: { deform: [{ offset: 6, vertices: [4] }] } } } } } } });
  close(pose(s, 'default', '', 0)[0].positions, [1, 1, 5, 0, 10, 0]);
  close(pose(s, 'default', 'd', 0)[0].positions, [1, 1, 5, 0, 14, 0]);
});

test('IK with two bones reaches the target, bending to either side', () => {
  for (const bendPositive of [true, false]) {
    const s = make({ bones: [{ name: 'root' }, { name: 'upper', parent: 'root', length: 5 }, { name: 'lower', parent: 'upper', x: 5, length: 5 }, { name: 'tip', parent: 'lower', x: 5 }, { name: 'goal', parent: 'root', x: 6, y: 0 }],
      slots: [{ name: 'tip', bone: 'tip', attachment: 'img' }, { name: 'elbow', bone: 'lower', attachment: 'img' }], skins: skin({ tip: { img: box }, elbow: { img: box } }), ik: [{ name: 'k', bones: ['upper', 'lower'], target: 'goal', bendPositive }] });
    const [tip, elbow] = pose(s, 'default', '', 0);
    close(center(tip), [6, 0]);
    close(center(elbow), [3, bendPositive ? -4 : 4]);
  }
});

test('clipping cuts to a concave shape', () => {
  const s = make({ bones: [{ name: 'root' }], slots: [{ name: 'c', bone: 'root', attachment: 'clip' }, { name: 'a', bone: 'root', attachment: 'img' }],
    skins: skin({ c: { clip: { type: 'clipping', end: 'a', vertexCount: 6, vertices: [0, 0, 4, 0, 4, 4, 2, 4, 2, 2, 0, 2] } }, a: { img: { x: 2, y: 2, width: 4, height: 4 } } }) });
  const [{ positions: p, indices }] = pose(s, 'default', '', 0);
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3);
    area += Math.abs((p[b * 2] - p[a * 2]) * (p[c * 2 + 1] - p[a * 2 + 1]) - (p[b * 2 + 1] - p[a * 2 + 1]) * (p[c * 2] - p[a * 2])) / 2;
  }
  close([area], [12]);
  assert.equal(triangulate([0, 0, 1, 0, 1, 1, 0, 1]).length, 2);
});

test('image points map through rotation and trimming', () => {
  const at = (f: object, u: number, v: number) => { const p = framePixel({ image: '', ...f } as never, 100, 100, u, v); return [p.x, p.y]; };
  assert.deepEqual(at({ rect: { x: 10, y: 20, w: 30, h: 40, rotated: false } }, 1, 0.5), [40, 40]);
  assert.deepEqual(at({ rect: { x: 10, y: 20, w: 30, h: 40, rotated: true } }, 0, 0), [40, 20]);
  assert.deepEqual(at({ rect: { x: 0, y: 0, w: 10, h: 10, rotated: false }, trim: { x: 5, y: 5, w: 20, h: 20 } }, 0.5, 0.5), [5, 5]);
});

test('GUI Spine nodes are found by number, and wrong names are reported', async () => {
  const files: Record<string, string> = {
    '/s.spinescene': 'spine_json: "/s.spinejson"\natlas: "/s.atlas"\n', '/s.atlas': 'images {\n  image: "/img.png"\n}\n',
    '/s.spinejson': JSON.stringify({ bones: [{ name: 'root' }], slots: [{ name: 'a', bone: 'root', attachment: 'img' }], skins: skin({ a: { img: box } }), animations: { idle: {} } }),
  };
  const gui = (animation: string) => buildGui(new Resources({ readText: async p => files[p], readBytes: async p => (files[p] === undefined ? undefined : Buffer.from(files[p])) }), parse(`nodes {\n  type: TYPE_CUSTOM\n  id: "n"\n  spine_scene: "s"\n  spine_default_animation: "${animation}"\n  custom_type: 405028931\n}\nresources {\n  name: "s"\n  path: "/s.spinescene"\n}\n`), '/m.gui', '');
  const [ok] = (await gui('idle')).nodes;
  assert.ok(ok.visual?.kind === 'gui' && ok.visual.spine?.frames.img.image === '/img.png' && !ok.error);
  assert.match((await gui('run')).nodes[0].error ?? '', /No animation "run"/);
});

test('the editor of a Spine scene lists animations, events and skins, and says what is missing', async () => {
  const files: Record<string, string> = {
    '/s.spinejson': JSON.stringify({
      skeleton: { spine: '4.2.43' }, bones: [{ name: 'root' }], slots: [{ name: 'a', bone: 'root' }],
      skins: [{ name: 'default' }, { name: 'empty' }, { name: 'red', attachments: { a: { 'x/img': {}, gone: {} } } }],
      animations: { idle: {}, hit: { bones: { root: { rotate: [{}, { time: 0.5, value: 9 }] } }, events: [{ name: 'boom', time: 0.25 }, { name: 'end', time: 0.8 }] } },
    }),
    '/s.atlas': 'images {\n  image: "/img.png"\n}\n',
  };
  const build = async (text: string) => (await buildSpineScene(new Resources({ readText: async p => files[p], readBytes: async p => (files[p] === undefined ? undefined : Buffer.from(files[p])) }), parse(text))).scene;
  const s = await build('spine_json: "/s.spinejson"\natlas: "/s.atlas"\n');
  assert.deepEqual(s.animations, [{ name: 'idle', duration: 0, events: [] }, { name: 'hit', duration: 0.8, events: [{ name: 'boom', time: 0.25 }, { name: 'end', time: 0.8 }] }]);
  assert.deepEqual([s.skins, s.skin, s.version, s.bones, s.slots], [['default', 'empty', 'red'], 'red', '4.2.43', 1, 1]);
  assert.deepEqual([Object.keys(s.frames), s.missing, s.problems], [['x/img'], ['gone'], []]);
  // One broken file does not hide the other.
  const half = await build('spine_json: "/s.spinejson"\natlas: "/no.atlas"\n');
  assert.equal(half.animations.length, 2);
  assert.deepEqual(half.problems, ['Atlas: File not found: /no.atlas']);
  assert.deepEqual((await build('')).problems, ['No skeleton is set', 'No atlas is set']);
});

test('a second color of a slot, also in timelines', () => {
  const s = make({ bones: [{ name: 'root' }], slots: [{ name: 'a', bone: 'root', attachment: 'img', dark: 'ff0000' }], skins: skin({ a: { img: box } }),
    animations: { go: { slots: { a: { rgba2: [{ light: 'ffffffff', dark: '000000' }, { time: 1, light: 'ff0000ff', dark: '0000ff' }] } } } } });
  assert.deepEqual(pose(s, 'default', '', 0)[0].dark, [1, 0, 0]);
  close(pose(s, 'default', 'go', 0.5)[0].dark!, [0, 0, 0.5]);
  close(pose(s, 'default', 'go', 0.5)[0].color, [1, 0.5, 0.5, 1]);
});

test('skins put together', () => {
  const mesh = { type: 'mesh', uvs: [0, 0, 1, 0, 0, 1], triangles: [0, 1, 2], vertices: [0, 0, 1, 0, 0, 1] };
  const text = JSON.stringify({ skeleton: { spine: '4.2.36' }, bones: [{ name: 'root' }, { name: 'tail', parent: 'root', skin: true }], slots: ['a', 'b'].map(name => ({ name, bone: 'root', attachment: 'x' })),
    skins: [{ name: 'red', attachments: { a: { x: { ...box, path: 'red' } } } }, { name: 'blue', bones: ['tail'], attachments: { a: { x: { ...box, path: 'blue' } }, b: { x: { ...mesh, path: 'hat' } } } }],
    animations: { go: { attachments: { blue: { b: { x: { deform: [{ vertices: [5] }] } } } } } } });
  const data = new TextEncoder().encode(text);
  const both = (...names: string[]) => skeletonOf(variant('/s.spinejson', data, { skin: mixName(names) }));
  assert.deepEqual(pose(both('red', 'blue'), mixName(['red', 'blue']), '', 0).map(p => p.region), ['blue', 'hat']);
  assert.deepEqual(pose(both('blue', 'red'), mixName(['blue', 'red']), '', 0).map(p => p.region), ['red', 'hat']);
  close(pose(both('blue', 'red'), mixName(['blue', 'red']), 'go', 0)[1].positions, [5, 0, 1, 0, 0, 1]);
  assert.deepEqual(both('red', 'blue').skins.get(mixName(['red', 'blue']))!.bones, ['tail']);
  // One skin leaves the skeleton as it is.
  assert.equal(both('red').skins.size, 2);
});

test('marks tell where the bones are', () => {
  const data = new TextEncoder().encode(JSON.stringify({ skeleton: { spine: '4.2.36' }, bones: [{ name: 'root', x: 3 }, { name: 'b', parent: 'root', x: 10, rotation: 90 }], slots: [{ name: 'a', bone: 'b', attachment: 'img' }], skins: skin({ a: { img: box } }) }));
  const parts = pose(skeletonOf(variant('/s.spinejson', data, { skin: '', marks: true })), 'default', '', 0);
  assert.deepEqual(parts.map(p => markedBone(p.region)), [0, 1, undefined]);
  close(center(parts[1]), [13, 0]);
  close(parts[1].positions.slice(0, 4), [12.5, -0.5, 12.5, 0.5]);
});

test('binary skeletons', () => {
  const out: number[] = [];
  const w = {
    int(n: number) { for (; n > 127; n >>>= 7) out.push((n & 127) | 128); out.push(n); return w; },
    raw(...n: number[]) { out.push(...n); return w; },
    f(...n: number[]) { for (const v of n) { const b = new DataView(new ArrayBuffer(4)); b.setFloat32(0, v); out.push(...new Uint8Array(b.buffer)); } return w; },
    s(t: string) { const b = new TextEncoder().encode(t); w.int(b.length + 1); out.push(...b); return w; },
  };
  w.raw(0, 0, 0, 0, 0, 0, 0, 0).s('4.2.43').f(0, 0, 2, 2, 100).raw(0);
  w.int(2).s('img').s('dir/img');
  // Bones: rotation, x, y, scale, shear, length, inherit, needs a skin.
  w.int(2).s('root').f(0, 10, 0, 1, 1, 0, 0, 0).int(0).raw(0).s('arm').int(0).f(90, 5, 0, 1, 1, 0, 0, 7).int(3).raw(0);
  w.int(1).s('a').int(1).raw(255, 0, 0, 128).raw(0, 0, 255, 0).int(1).int(1);
  // No constraints. The default skin has one image with a path of its own.
  w.int(0).int(0).int(0).int(0).int(1).int(0).int(1).int(1).raw(16).int(2).f(1, 0, 1, 1, 2, 2);
  w.int(0).int(1).s('hit').int(3).f(0.5).s('').int(0);
  // One animation: the bone turns with a curve, then an event.
  w.int(1).s('go').int(2).int(0).int(1).int(1).int(1).raw(0).int(2).int(1).f(0, 0, 1, 90).raw(2).f(0.5, 0, 0.5, 90);
  w.int(0).int(0).int(0).int(0).int(0).int(0).int(1).f(0.25).int(0).int(4).f(0).int(0);
  const data = Uint8Array.from(out);
  const j = readSkel(data);
  assert.equal(j.slots[0].dark, '00ff00');
  assert.equal(j.bones[1].inherit, 'noScale');
  assert.deepEqual(j.animations.go.events.map((e: any) => [e.time, e.name, e.int]), [[0.25, 'hit', 2]]);
  const s = loadSkeleton('/s.skel', data);
  const [part] = pose(s, 'default', '', 0);
  assert.equal(part.region, 'dir/img');
  assert.equal(part.blend, 'additive');
  close(center(part), [15, 1]);
  close(center(pose(s, 'default', 'go', 1)[0]), [14, 0]);
  assert.throws(() => readSkel(data.subarray(0, 60)), /damaged/);
  assert.throws(() => readSkel(new TextEncoder().encode('{"skeleton": {}}')), /Not a binary|damaged/);
});
