// Draws neighboring sprites with the same picture in one go. The objects of the scene stay as they are, for clicks and dragging.
import * as THREE from 'three';

/** One thing to draw. The place in the order is found the same way as three.js does it. */
interface Item {
  object: THREE.Mesh;
  material: THREE.Material;
  geometry: THREE.BufferGeometry;
  flat: boolean;
  groupOrder: number;
  renderOrder: number;
  z: number;
}
interface Run {
  items: Item[];
  /** World matrices of the items when the run was made. */
  at: Float64Array;
  /** Where the items are, to know which of them the camera sees. */
  spheres: THREE.Sphere[];
  mesh: THREE.Mesh;
}

const ORIGIN = new THREE.Vector3();
/** The camera sees layer 0 only, so what a batch draws waits in this one. */
export const BATCHED = 1;
/** Without the depth: its last digits change with every step of the camera. What counts is the order. */
const same = (a: Item, b: Item) => a.object === b.object && a.material === b.material && a.geometry === b.geometry && a.groupOrder === b.groupOrder && a.renderOrder === b.renderOrder;
/** Objects at the same place are drawn in the order they were made; a batch counts as its first one. */
const rank = (o: THREE.Object3D) => (o.userData.rank as number | undefined) ?? o.id;
type Sorted = { groupOrder: number; renderOrder: number; z: number; object?: THREE.Object3D };
export const inOrder = (a: Sorted, b: Sorted) => a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || b.z - a.z || rank(a.object!) - rank(b.object!);

export class Batches {
  readonly group = new THREE.Group();
  private items: Item[] = [];
  /** Places in `items`, in the order of drawing. */
  private order: number[] = [];
  private runs: Run[] = [];
  private frustum = new THREE.Frustum();
  private view = new THREE.Matrix4();
  private camera?: THREE.Camera;

  /** To be called before each frame, once all matrices are right. Without a camera everything is drawn on its own. `changed` is false when only the camera moved. */
  update(content: THREE.Object3D, camera: THREE.Camera | undefined, changed: boolean) {
    if (camera) {
      camera.updateMatrixWorld();
      this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    }
    // Moving a flat view changes neither the objects nor their order.
    if (changed || camera !== this.camera) this.arrange(content, camera);
    this.camera = camera;
    if (!this.runs.length) return;
    // What is out of sight is not drawn, and one sprite alone does not need the whole batch.
    this.frustum.setFromProjectionMatrix(this.view);
    for (const { items, spheres, mesh } of this.runs) {
      let first = -1;
      let several = false;
      for (let i = 0; i < items.length && !several; i++) if (this.frustum.intersectsSphere(spheres[i])) first < 0 ? (first = i) : (several = true);
      mesh.visible = several;
      for (const i of items) i.object.layers.set(BATCHED);
      if (first >= 0 && !several) items[first].object.layers.set(0);
    }
  }
  private arrange(content: THREE.Object3D, camera?: THREE.Camera) {
    const items: Item[] = [];
    if (camera) this.collect(content, 0, items);
    const known = items.length === this.items.length && items.every((item, i) => same(item, this.items[i]));
    this.items = items;
    const ordered = known && this.order.every((at, i) => !i || inOrder(items[this.order[i - 1]], items[at]) < 0);
    if (ordered && this.runs.every(still)) return;
    if (!ordered) this.order = items.map((_, i) => i).sort((a, b) => inOrder(items[a], items[b]));

    const lists: Item[][] = [];
    let last: Item[] = [];
    for (const at of this.order) {
      const i = items[at];
      const [first] = last;
      if (first?.flat && i.flat && first.material === i.material && first.renderOrder === i.renderOrder && first.groupOrder === i.groupOrder) last.push(i);
      else lists.push((last = [i]));
    }
    const old = new Map(this.runs.map(r => [r.items[0].object, r]));
    for (const r of this.runs) for (const i of r.items) i.object.layers.set(0);
    this.runs = lists.filter(l => l.length > 1).map(list => {
      const was = old.get(list[0].object);
      if (!was || was.items.length !== list.length || !list.every((item, i) => same(item, was.items[i])) || !still(was)) return join(list);
      old.delete(list[0].object);
      return was;
    });
    for (const r of old.values()) r.mesh.geometry.dispose();
    this.group.clear();
    if (this.runs.length) this.group.add(...this.runs.map(r => r.mesh));
    this.group.updateMatrixWorld();
  }

  private collect(o: THREE.Object3D, group: number, out: Item[]) {
    if (!o.visible) return;
    if ((o as THREE.Group).isGroup) group = o.renderOrder;
    const object = o as THREE.Mesh;
    const material = object.material as THREE.Material | THREE.Material[] | undefined;
    if (material) {
      // What is not transparent is drawn before all of this.
      const first = Array.isArray(material) ? material.find(m => m.transparent) : material;
      if (first?.transparent && first.visible) {
        const { geometry } = object;
        let c = ORIGIN;
        if (!(o as THREE.Sprite).isSprite) {
          const own = object as unknown as THREE.SkinnedMesh;
          if (own.boundingSphere === null) own.computeBoundingSphere();
          else if (!own.boundingSphere && !geometry.boundingSphere) geometry.computeBoundingSphere();
          c = (own.boundingSphere ?? geometry.boundingSphere)!.center;
        }
        const m = o.matrixWorld.elements;
        const v = this.view.elements;
        const x = m[0] * c.x + m[4] * c.y + m[8] * c.z + m[12];
        const y = m[1] * c.x + m[5] * c.y + m[9] * c.z + m[13];
        const z = v[2] * x + v[6] * y + v[10] * (m[2] * c.x + m[6] * c.y + m[10] * c.z + m[14]) + v[14];
        out.push({ object, material: first, geometry, flat: !!o.userData.flat, groupOrder: group, renderOrder: o.renderOrder, z });
      }
    }
    for (const c of o.children) this.collect(c, group, out);
  }
}

/** Whether nothing in a run has moved. */
function still(run: Run): boolean {
  return run.items.every(({ object }, i) => {
    const m = object.matrixWorld.elements;
    for (let k = 0; k < 16; k++) if (m[k] !== run.at[i * 16 + k]) return false;
    return true;
  });
}

/** One mesh with the corners of all items, in the order in which they are drawn. */
function join(items: Item[]): Run {
  const at = new Float64Array(items.length * 16);
  let corners = 0;
  let count = 0;
  for (const { geometry } of items) (corners += geometry.attributes.position.count), (count += geometry.index!.count);
  const positions = new Float32Array(corners * 3);
  const uvs = new Float32Array(corners * 2);
  const index = new Uint32Array(count);
  // Counted from a place nearby: small numbers are more exact on the graphics card.
  const [x0, y0] = [items[0].object.matrixWorld.elements[12], items[0].object.matrixWorld.elements[13]];
  const p = new THREE.Vector3();
  let v = 0;
  let n = 0;
  items.forEach(({ object, geometry }, i) => {
    object.matrixWorld.toArray(at as unknown as number[], i * 16);
    const { position, uv } = geometry.attributes;
    uvs.set(uv.array as Float32Array, v * 2);
    for (let k = 0; k < geometry.index!.count; k++) index[n++] = v + geometry.index!.getX(k);
    for (let k = 0; k < position.count; k++, v++) {
      p.fromBufferAttribute(position, k).applyMatrix4(object.matrixWorld);
      positions[v * 3] = p.x - x0;
      positions[v * 3 + 1] = p.y - y0;
      positions[v * 3 + 2] = p.z;
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  const first = items[0];
  const mesh = new THREE.Mesh(geometry, first.material);
  mesh.position.set(x0, y0, 0);
  mesh.renderOrder = first.renderOrder;
  mesh.userData.rank = first.object.id;
  // Sorted by the middle of this sphere, which is that of the first item.
  const spheres = items.map(i => i.geometry.boundingSphere!.clone().applyMatrix4(i.object.matrixWorld));
  geometry.boundingSphere = new THREE.Sphere(spheres[0].center.clone().sub(mesh.position), Infinity);
  mesh.frustumCulled = false;
  return { items, at, spheres, mesh };
}
