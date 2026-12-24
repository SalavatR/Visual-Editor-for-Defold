import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { describe } from '../src/core/properties';
import { Resources } from '../src/core/resources';
import { componentNode } from '../src/core/scene';
import { parse } from '../src/core/textproto';
import { buildModel } from '../src/core/models';
import { Pose, Skinner } from '../src/webview/pose';
import { modelGeometry } from '../src/webview/shade';

const gltf = (animations: [string, number, number][]) => JSON.stringify({
  asset: { version: '2.0' }, skins: [{ joints: [0, 1] }],
  accessors: animations.map(([, min, max]) => ({ min: [min], max: [max] })),
  animations: animations.map(([name], i) => ({ name, samplers: [{ input: i }], channels: [] })),
});
const glb = (json: string) => {
  const body = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const head = Buffer.alloc(20);
  [0x46546c67, 2, 20 + body.length, body.length, 0x4e4f534a].forEach((v, i) => head.writeUInt32LE(v, i * 4));
  return Buffer.concat([head, body, Buffer.from('rest')]);
};
const files: Record<string, string | Buffer> = {
  '/a.glb': glb(gltf([['idle', 0.5, 2], ['walk', 0, 1]])),
  '/b.gltf': gltf([['x', 0, 1], ['y', 0, 3]]),
  '/in.animationset': 'animations {\n  animation: "/b.gltf"\n}\n',
  '/out.animationset': 'animations {\n  animation: "/a.glb"\n}\nanimations {\n  animation: "/in.animationset"\n}\n',
  '/self.animationset': 'animations {\n  animation: "/self.animationset"\n}\n',
};
const res = () => new Resources({
  readText: async p => files[p]?.toString(),
  readBytes: async p => (files[p] === undefined ? undefined : new Uint8Array(Buffer.from(files[p]))),
  readHead: async (p, n) => (files[p] === undefined ? undefined : new Uint8Array(Buffer.from(files[p])).slice(0, n)),
});

test('animations are named and measured like Defold does', async () => {
  const short = async (p: string) => (await res().clips(p)).map(c => [c.name, c.duration, c.start]);
  assert.deepEqual(await short('/a.glb'), [['idle', 1.5, 0.5], ['walk', 1, 0]]);
  assert.deepEqual(await short('/out.animationset'), [['a', 1.5, 0.5], ['in/b', 3, 0]]);
  await assert.rejects(res().clips('/self.animationset'), /contains itself/);
});

test('a model lists its animations and says what is wrong', async () => {
  const show = async (text: string) => {
    const [r, root] = [res(), parse(text)];
    const node = await componentNode(r, 'model', root);
    return { node, ...(await buildModel(r, root, [node])) };
  };
  const good = await show('mesh: "/a.glb"\nanimations: "/a.glb"\ndefault_animation: "walk"\n');
  assert.deepEqual([good.bones, good.animations.map(a => a.name), good.problems], [2, ['idle', 'walk'], []]);
  assert.equal(good.node.visual?.kind === 'model' && good.node.visual.animation, 'walk');
  const bad = await show('mesh: "/no.glb"\nanimations: "/a.glb"\ndefault_animation: "fly"\n');
  assert.equal(bad.problems.length, 2);
  // The model is drawn even when its animations are not there.
  assert.equal((await show('mesh: "/a.glb"\nanimations: "/no.glb"\n')).node.visual?.kind, 'model');
  const [s] = await describe(res(), parse('mesh: "/a.glb"\nanimations: "/a.glb"\n'), 'dmModelDDF.ModelDesc', []);
  assert.deepEqual((s.fields.find(f => f.name === 'default_animation') as { suggestions?: string[] }).suggestions, ['idle', 'walk']);
});

test('vertices follow the bones as three.js moves them', () => {
  const geometry = new THREE.BoxGeometry(1, 4, 1, 1, 6, 1);
  const n = geometry.getAttribute('position').count;
  const [index, weight] = [new Uint16Array(n * 4), new Float32Array(n * 4)];
  for (let i = 0; i < n; i++) {
    const k = geometry.getAttribute('position').getY(i) / 4 + 0.5;
    index.set([0, 1, 0, 0], i * 4);
    weight.set([1 - k, k, 0, 0], i * 4);
  }
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4));
  const [a, b] = [new THREE.Bone(), new THREE.Bone()];
  a.name = 'a';
  b.name = 'b';
  a.position.y = -2;
  b.position.y = 2;
  a.add(b);
  const mesh = new THREE.SkinnedMesh(geometry);
  mesh.add(a);
  mesh.position.set(3, 1, 0);
  mesh.bind(new THREE.Skeleton([a, b]));
  const model = new THREE.Group().add(mesh);
  new THREE.Group().add(model).position.set(10, -5, 2);
  const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.5, 1.2));
  const clip = new THREE.AnimationClip('c', 2, [
    new THREE.QuaternionKeyframeTrack('b.quaternion', [1, 2], [0, 0, 0, 1, ...turn.toArray()]),
    new THREE.VectorKeyframeTrack('elsewhere.position', [1, 2], [0, 0, 0, 1, 1, 1]),
  ]);
  const skinner = new Skinner(mesh, modelGeometry(mesh, true));
  const pose = new Pose(model, { clip, start: 1, duration: 1 }, new Set(['a', 'b']), [{ skinner, drawn: mesh }]);
  const check = () => {
    model.updateMatrixWorld(true);
    mesh.skeleton.update();
    const p = skinner.geometry.getAttribute('position');
    for (let i = 0; i < n; i++) {
      const want = mesh.applyBoneTransform(i, new THREE.Vector3().fromBufferAttribute(geometry.getAttribute('position') as THREE.BufferAttribute, i));
      assert.ok(want.distanceTo(new THREE.Vector3().fromBufferAttribute(p as THREE.BufferAttribute, i)) < 1e-5, `vertex ${i}`);
    }
  };
  pose.update(1);
  assert.ok(b.quaternion.angleTo(turn) < 2e-3, 'the last key can be shown');
  check();
  pose.update(1.5);
  assert.ok(Math.abs(b.quaternion.angleTo(new THREE.Quaternion()) - turn.angleTo(new THREE.Quaternion()) / 2) < 2e-3, 'then it starts over');
  check();
  pose.update(0);
  assert.ok(b.quaternion.angleTo(new THREE.Quaternion()) < 2e-3);
});
