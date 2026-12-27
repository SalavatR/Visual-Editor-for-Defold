import * as THREE from 'three';
import type { Skeleton } from '../core/spine';
import type { SpineView } from './spine';

const COLOR = new THREE.Color('#5fb3ff');
const CHOSEN = new THREE.Color('#ffb84d');

/** The bones of a skeleton over its picture. */
export class BoneView {
  readonly object = new THREE.Group();
  private kites: THREE.Mesh;
  private joints: THREE.Points;
  /** The chosen joint once more: larger, and above all others. */
  private mark: THREE.Points;
  private chosen?: string;

  constructor(private view: SpineView, private skeleton: Skeleton) {
    const n = skeleton.bones.length;
    const buffer = (count: number) => {
      const g = new THREE.BufferGeometry();
      for (const name of ['position', 'color']) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * 3), 3));
      return g;
    };
    const look = { vertexColors: true, depthTest: false, depthWrite: false, transparent: true };
    // Every bone is a long kite of two triangles.
    this.kites = new THREE.Mesh(buffer(n * 6), new THREE.MeshBasicMaterial({ ...look, side: THREE.DoubleSide, opacity: 0.75 }));
    this.joints = new THREE.Points(buffer(n), new THREE.PointsMaterial({ ...look, size: 7, sizeAttenuation: false }));
    this.mark = new THREE.Points(buffer(1), new THREE.PointsMaterial({ ...look, size: 12, sizeAttenuation: false }));
    for (const [i, o] of [this.kites, this.joints, this.mark].entries()) {
      o.frustumCulled = false;
      // Bones far from the picture do not count when it is framed.
      o.geometry.boundingBox = new THREE.Box3();
      o.renderOrder = 1e6 + i;
      o.raycast = () => {};
      this.object.add(o);
    }
    this.object.userData.dispose = () => [this.kites, this.joints, this.mark].forEach(o => (o.geometry.dispose(), (o.material as THREE.Material).dispose()));
    view.onBones = () => this.update();
  }
  select(name: string | undefined) {
    this.chosen = name;
    this.update();
  }
  private update() {
    const [kites, joints, mark] = [this.kites.geometry, this.joints.geometry, this.mark.geometry];
    this.mark.visible = false;
    let [l, j] = [0, 0];
    // The chosen one last, on top of others at the same place.
    const order = this.skeleton.bones.map((b, i) => ({ b, i })).sort((p, q) => Number(p.b.name === this.chosen) - Number(q.b.name === this.chosen));
    order.forEach(({ b, i }) => {
      const at = this.view.bones.get(i);
      if (!at) return;
      const [x, y, ax, ay] = at;
      const [dx, dy] = [(ax - x) * b.length, (ay - y) * b.length];
      const color = b.name === this.chosen ? CHOSEN : COLOR;
      const put = (g: THREE.BufferGeometry, k: number, px: number, py: number) => {
        (g.attributes.position as THREE.BufferAttribute).setXYZ(k, px, py, 0);
        (g.attributes.color as THREE.BufferAttribute).setXYZ(k, color.r, color.g, color.b);
      };
      put(joints, j++, x, y);
      if (color === CHOSEN) {
        put(mark, 0, x, y);
        this.mark.visible = true;
      }
      if (!b.length) return;
      const side = (s: number) => [x + dx * 0.12 - dy * 0.06 * s, y + dy * 0.12 + dx * 0.06 * s];
      const [tip, up, down] = [[x + dx, y + dy], side(1), side(-1)];
      for (const p of [[x, y], up, tip, [x, y], tip, down]) put(kites, l++, p[0], p[1]);
    });
    kites.setDrawRange(0, l);
    joints.setDrawRange(0, j);
    for (const g of [kites, joints, mark]) for (const a of Object.values(g.attributes)) a.needsUpdate = true;
  }
}

/** Lets a material replace black with a color of the vertex, as the shader of the Spine extension does. */
export function secondColor(m: THREE.Material) {
  m.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 dark;\nvarying vec3 vDark;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvDark = dark;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vDark;
vec3 shown(vec3 c) { return mix(1.055 * pow(max(c, vec3(0.0)), vec3(0.41666)) - 0.055, 12.92 * c, vec3(lessThanEqual(c, vec3(0.0031308)))); }
vec3 linearOf(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, vec3(lessThanEqual(c, vec3(0.04045)))); }`)
      // The colors are mixed as numbers of the image, as in the game.
      .replace('#include <map_fragment>', `vec4 image = texture2D(map, vMapUv);
// Images are loaded premultiplied, with their colors as they are in the file.
vec3 rgb = image.a > 0.0 ? image.rgb / image.a : vec3(0.0);
diffuseColor = vec4(linearOf(clamp((1.0 - rgb) * vDark + rgb * shown(vColor.rgb), 0.0, 1.0)), diffuseColor.a * image.a * vColor.a);`)
      .replace('#include <color_fragment>', '');
  };
  m.customProgramCacheKey = () => 'second color';
}
