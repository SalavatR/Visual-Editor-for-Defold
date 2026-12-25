import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { BATCHED, Batches, inOrder } from '../src/webview/batch';

const picture = () => new THREE.MeshBasicMaterial({ transparent: true });
function sprite(material: THREE.Material, x: number, z = 0, flat = true) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), material);
  mesh.position.set(x, 0, z);
  mesh.userData.flat = flat;
  return mesh;
}
function stage(...objects: THREE.Object3D[]) {
  const content = new THREE.Group().add(...objects);
  const camera = new THREE.OrthographicCamera(-100, 100, 100, -100, 0.1, 2000);
  camera.position.z = 1000;
  const batches = new Batches();
  const draw = (changed = true) => (content.updateMatrixWorld(), batches.update(content, camera, changed));
  /** What the camera sees, in the order of three.js: the x of every sprite, those of a batch in brackets. */
  const drawn = () => {
    const view = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const list: { object: THREE.Mesh; groupOrder: number; renderOrder: number; z: number }[] = [];
    for (const root of [content, batches.group]) root.traverseVisible(o => {
      const object = o as THREE.Mesh;
      if (!object.isMesh || !object.layers.test(camera.layers)) return;
      const c = object.geometry.boundingSphere!.center;
      list.push({ object, groupOrder: 0, renderOrder: o.renderOrder, z: new THREE.Vector4(c.x, c.y, c.z, 1).applyMatrix4(o.matrixWorld).applyMatrix4(view).z });
    });
    return list.sort(inOrder).map(({ object }) => {
      const p = object.geometry.attributes.position;
      const xs = Array.from({ length: p.count / 4 }, (_, i) => Math.round(object.position.x + (p.getX(i * 4) + p.getX(i * 4 + 1)) / 2));
      return xs.length > 1 ? `[${xs.join(' ')}]` : String(xs[0]);
    }).join(' ');
  };
  return { content, camera, batches, draw, drawn };
}

test('neighbors with one picture are drawn together, in the same order', () => {
  const [a, b] = [picture(), picture()];
  // By depth: 1 3 5, then 2 of another picture, then 4 6.
  const s = stage(sprite(a, 4, 7), sprite(a, 1), sprite(b, 2, 6), sprite(a, 3, 1), sprite(a, 6, 8), sprite(a, 5, 2));
  s.draw();
  assert.equal(s.drawn(), '[1 3 5] 2 [4 6]');
});

test('at the same depth a batch stays before what was made after it', () => {
  const [a, b] = [picture(), picture()];
  const s = stage(sprite(a, 1), sprite(a, 2), sprite(b, 3, 0, false), sprite(a, 4), sprite(a, 5));
  s.draw();
  assert.equal(s.drawn(), '[1 2] 3 [4 5]');
});

test('moving, hiding and removing sprites is seen at once', () => {
  const a = picture();
  const list = [1, 2, 3].map(x => sprite(a, x));
  const s = stage(...list);
  s.draw();
  list[1].position.x = 20;
  s.draw();
  assert.equal(s.drawn(), '[1 20 3]');
  list[0].visible = false;
  s.draw();
  assert.equal(s.drawn(), '[20 3]');
  s.content.remove(list[2]);
  s.draw();
  assert.equal(s.drawn(), '20');
  list[0].visible = true;
  s.batches.update(s.content, undefined, true);
  assert.equal(s.drawn(), '1 20');
});

test('what is out of sight is not drawn, and a lone sprite is drawn by itself', () => {
  const a = picture();
  const s = stage(sprite(a, 0), sprite(a, 50), sprite(a, 500));
  s.draw();
  assert.equal(s.drawn(), '[0 50 500]');
  s.camera.position.x = 500;
  s.draw(false);
  assert.equal(s.drawn(), '500');
  s.camera.position.x = 5000;
  s.draw(false);
  assert.equal(s.batches.group.children.some(m => m.visible), false);
});

test('clicks still find the sprites of a batch', () => {
  const list = [0, 50].map(x => sprite(picture(), x));
  list[1].material = list[0].material;
  const s = stage(...list);
  s.draw();
  const ray = new THREE.Raycaster();
  ray.layers.enable(BATCHED);
  ray.setFromCamera(new THREE.Vector2(0.52, 0.01), s.camera);
  assert.deepEqual(ray.intersectObject(s.content, true).map(h => h.object), [list[1]]);
});
