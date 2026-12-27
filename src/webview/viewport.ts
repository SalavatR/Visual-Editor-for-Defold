import * as THREE from 'three';
import { h } from './dom';
import { BufferUse, readBuffer, Stream, stripIndex } from '../core/buffer';
import { Light, lightValues, setLights } from '../core/lights';
import type { Snapping } from '../core/protocol';
import { hull, inFrame, Rect, surrounds, touches } from '../core/frame';
import { BATCHED, Batches, inOrder } from './batch';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { Changed } from '../core/paths';
import type { Op, Path } from '../core/edit';
import type { Change } from '../core/compare';
import { GuiInfo, GuiVisual, guiScenes, PaintStep, paintTogether, pivotOf, placeNode } from '../core/gui';
import type { FontInfo } from '../core/gui';
import { flipAt, Flipbook } from '../core/flipbook';
import type { Look } from '../core/look';
import { readTexts, SceneText, SceneTexts } from '../core/material';
import type { View } from '../core/protocol';
import { isTime } from '../core/look';
import type { Trials } from './trials';
import type { CameraView, ModelMaterial, SceneNode, Shape, Visual } from '../core/scene';
import { resizeShape, shapeData, shapeHalf } from '../core/sceneOps';
import { framePixel, layoutFrame, layoutPie, naturalSize, SpreadTiles, spreadTiles, tileRect, tileUv } from './quads';
import { Pose, Skinner } from './pose';
import { glyphGeometry, glyphTexture, glyphTextures, modelGeometry, plain, plainCube, readShaded, shade, Shaded, shadedGeometry, unfit, unmentioned, Use } from './shade';
import { textMesh } from './text';
import { regions, Skeleton, skeletonOf } from '../core/spine';
import { mixOf, variant } from '../core/spineMix';
import { Bake, readBake } from '../core/spineBake';
import type { SpineRequest } from '../core/protocol';
import type { Frame, SpineInfo, TileGridInfo } from '../core/resources';
import { ParticleStream, ParticleView } from './particles';
import { SpineView } from './spine';
import { BoneView, secondColor } from './bones';
import { FPS, ParticleInfo } from '../core/particles';

type Sprite = Extract<Visual, { kind: 'sprite' }>;
export type Tool = 'translate' | 'rotate' | 'scale' | 'size';
/** What an object is drawn with at one moment of its animation. */
interface Picture {
  objects: THREE.Object3D[];
  /** Of a GUI node. */
  size?: [number, number];
}
interface Flipping {
  /** Gets the images before they are needed. */
  prepare(): void;
  /** Shows a moment, or the picture of the file. True when something changed. */
  update(seconds?: number): boolean;
  /** What was drawn and is not on show. */
  waiting(): THREE.Object3D[];
}
interface Callbacks {
  bytes(path: string): Promise<Uint8Array | null>;
  select(key: string | null, additive: boolean): void;
  edit(ops: Op[]): void;
  resizeEmitter?(path: Path, size: { X?: number; Y?: number }): void;
  spine(request: SpineRequest): Promise<Uint8Array>;
  /** Why skeletons are shown with our own calculation; undefined when the project's plugin works. */
  spineProblem(message: string | undefined): void;
  particles(path: string, start: number, frames: number): Promise<Uint8Array>;
  /** Why particles cannot be played; undefined when they can. */
  particleProblem(message: string | undefined): void;
  /** The moment on show, while playing and after a jump. */
  time?(seconds: number): void;
  /** Text and shaders as Defold makes them. */
  texts?(font: string, items: SceneText[]): Promise<Uint8Array>;
  program?(material: string): Promise<Uint8Array>;
  /** Why text is drawn by the browser; undefined when it is not. */
  textProblem?(message: string | undefined): void;
  /** The camera moved, or the grid was switched. */
  moved(): void;
  /** Several objects at once, with a frame around them. */
  selectAll?(keys: string[], additive: boolean): void;
}

interface TextSpec {
  g: THREE.Group;
  key: string;
  font: FontInfo;
  material: string;
  blend: string;
  order?: number;
  depth?: number;
  pivot: [number, number];
  item: SceneText;
}
interface Glyphs {
  texts: SceneTexts;
  textures: THREE.Texture[];
  /** Where a text is, by all that makes its look. */
  index: Map<string, number>;
}
interface GlyphEntry {
  /** Absent for fonts made of an image. */
  file?: string;
  key: string;
  now?: Glyphs;
  next: Promise<Glyphs>;
}
interface Loaded {
  texture: THREE.Texture;
  w: number;
  h: number;
}

const ICONS: Record<string, [string, string]> = {
  script: ['S', '#d9a13b'], gui: ['G', '#5b9bd5'], factory: ['F', '#7bb661'], collectionfactory: ['CF', '#7bb661'], collectionproxy: ['P', '#a77bd0'],
  sound: ['♪', '#d0709b'], camera: ['C', '#4fb3bf'], particlefx: ['✦', '#e0733d'], spinemodel: ['Sp', '#e0533d'], model: ['M', '#8a9ba8'], mesh: ['M', '#8a9ba8'],
  ambient_light: ['☀', '#c9a227'], directional_light: ['☀', '#c9a227'], point_light: ['☀', '#c9a227'], spot_light: ['☀', '#c9a227'],
  acceleration: ['A', '#5b9bd5'], drag: ['D', '#d9a13b'], radial: ['R', '#7bb661'], vortex: ['V', '#a77bd0'],
};
const linePoints = (points: number[][]) => new THREE.BufferGeometry().setFromPoints(points.map(p => new THREE.Vector3(p[0], p[1], p[2] ?? 0)));

const isCone = (v: { shape: string }) => /cone$/.test(v.shape);
/** Everything above this is drawn over the content. */
const OVERLAY = 1e6;
/** With fewer sprites, drawing them together saves nothing that could be noticed. */
const MANY = 500;
const inGui = (o: THREE.Object3D | null): boolean => !!o && ((o.userData.node as SceneNode | undefined)?.visual?.kind === 'gui' || inGui(o.parent));
/** Not the shapes that only cut others, and not what is fully transparent. */
const canSee = (o: THREE.Object3D) => [(o as THREE.Mesh).material].flat().every(m => !m || (m.colorWrite && m.opacity > 0.01));
const CHANGE_COLORS: Record<Change, number> = { added: 0x4caf50, removed: 0xef5350, changed: 0xffb300 };
interface Model {
  scene: THREE.Object3D;
  clips: THREE.AnimationClip[];
  /** Vertex attributes of a `.buffer`. */
  streams?: string[];
}
let fontCount = 0;

const boxCorners = ({ min, max }: THREE.Box3) => (min.z === max.z ? [min.z] : [min.z, max.z]).flatMap(z => [[min.x, min.y], [max.x, min.y], [max.x, max.y], [min.x, max.y]].map(([x, y]) => new THREE.Vector3(x, y, z)));

// Images are uploaded with their color multiplied by alpha, like Defold does. Otherwise the color
// hidden in transparent pixels, often black, shows as a thin line around every image.
THREE.ShaderChunk.map_fragment = `
#ifdef USE_MAP
  vec4 texel = texture2D( map, vMapUv );
  if ( texel.a > 0.0 ) texel.rgb = min( texel.rgb / texel.a, 1.0 );
  diffuseColor *= sRGBTransferEOTF( texel );
#endif
`;

/** Once the graphics card has the picture, the page does not need its own copy: that would be the same memory again. */
function pictureOf(bitmap: ImageBitmap): THREE.Texture {
  const texture = new THREE.Texture(bitmap as unknown as HTMLImageElement);
  texture.onUpdate = () => bitmap.close();
  return texture;
}

// Flat pictures look the same from both sides, so their materials have `forceSinglePass`: three.js would draw them twice.
export class Viewport {
  private canvas = document.createElement('canvas');
  /** Missing when the page gets no WebGL: then all but the picture still works. */
  private renderer?: THREE.WebGLRenderer;
  private notice = h('div', { class: 'no-picture', role: 'alert', hidden: true });
  private scene = new THREE.Scene();
  private content = new THREE.Group();
  private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200000);
  private persp = new THREE.PerspectiveCamera(45, 1, 1, 100000);
  private camera: THREE.OrthographicCamera | THREE.PerspectiveCamera = this.ortho;
  private orbit: OrbitControls;
  private gizmo: TransformControls;
  private grid = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthTest: false, depthWrite: false }));
  private gridKey = '';
  private boxes = new THREE.Group();
  private batches = new Batches();
  /** How many sprites the scene has. */
  private flat = 0;
  private groups = new Map<string, THREE.Group>();
  private images = new Map<string, Promise<Loaded>>();
  private models = new Map<string, Promise<Model>>();
  /** Names of the vertex attributes of meshes, by their material. */
  private streamsOf = new Map<string, string[]>();
  /** Parts of models, prepared for the shaders of the project. */
  private modelParts = new Map<THREE.Object3D, THREE.BufferGeometry>();
  private stillParts = new Map<THREE.Object3D, THREE.BufferGeometry>();
  /** Animations chosen for models, by mesh. */
  poses: Record<string, string> = {};
  private materials = new Map<string, THREE.Material>();
  private iconMaterials = new Map<string, THREE.PointsMaterial>();
  private selection: string[] = [];
  private dragStart = new Map<string, THREE.Matrix4>();
  private dragging = false;
  private pending?: Parameters<Viewport['setScene']>;
  private frameQueued = false;
  private framed = false;
  private loading = 0;
  private generation = 0;
  private gui?: GuiInfo;
  private steps = new Map<string, (PaintStep & { order: number })[]>();
  /** GUI components of a scene, and how far apart their steps are in the order of drawing. */
  private screens: { g: THREE.Group; size: [number, number] }[] = [];
  private gap = 1;
  private cubemaps = new Map<string, Promise<THREE.Texture>>();
  private lights: { g: THREE.Group; light: Light }[] = [];
  /** What the shaders read of the lights. */
  private lit = lightValues();
  private cameras: { g: THREE.Group; view: CameraView }[] = [];
  private sizes = new Map<string, [number, number]>();
  /** What a text on an arc covers. */
  private arcs = new Map<string, [number, number, number, number]>();
  private fonts = new Map<string, Promise<string>>();
  private changes: Record<string, Change> = {};
  private texts: TextSpec[] = [];
  private glyphs = new Map<string, GlyphEntry>();
  private lastText = new Map<string, string>();
  private shaders = new Map<string, Promise<Shaded | undefined>>();
  private ready = new Map<string, Shaded | undefined>();
  /** Materials that the graphics card refused. */
  private unusable = new Set<string>();
  private drawing = '';
  private made = new Set<THREE.Material>();
  private trash: { dispose(): void }[] = [];
  /** Some shader changes with time. */
  private moving = false;
  private last?: Parameters<Viewport['setScene']>;
  /** A screen of another size than the GUI was made for. */
  private screen?: [number, number];
  private tool: Tool = 'translate';
  private resizing?: { g: THREE.Group; x: number; y: number; corners: THREE.Vector3[]; now: THREE.Vector3[]; shape?: { object: THREE.Object3D; was: Shape; now: Shape } };
  private lastClick?: [number, number];
  /** The frame that is being drawn to select what is in it, in page pixels. */
  private marquee?: { from: [number, number]; to: [number, number]; el: HTMLElement; additive: boolean };
  private snapping: Snapping = {};
  private shown = '';
  readonly = false;
  private skeletons = new Map<string, Promise<Skeleton>>();
  /** Poses from the plugin, by skeleton and skin, then by animation. */
  private bakes = new Map<string, Map<string, Promise<Bake>>>();
  /** When skeletons and their poses were shown last. */
  private lastSpines = new Map<string, number>();
  private loaded = new Map<string, Loaded>();
  /** `key`: the GUI node they belong to. */
  private boneViews: { bones: BoneView; key?: string }[] = [];
  private bone?: string;
  private spines: { view: { readonly duration: number; update(time: number): void; readonly bounds?: SpineView['bounds'] }; key?: string; bake(all: boolean): void }[] = [];
  private particles: { view: ParticleView; icon?: THREE.Object3D }[] = [];
  /** Simulations by file, while playing. */
  private streams = new Map<string, { version: string; stream: ParticleStream }>();
  /** The animations of sprites and GUI nodes, by name, and the objects that play them. */
  private flipbooks: Record<string, Flipbook> = {};
  private flips: Flipping[] = [];
  /** The effect that is being edited. */
  private effect?: ParticleInfo;
  private playing = false;
  /** Particles stand still at a moment that was chosen. */
  private frozen = false;
  /** Moment of the animations, in seconds. */
  private position = 0;
  speed = 1;
  /** Pausing stays at the moment on show instead of going back to the start. */
  hold = false;
  /** Whether there is anything to play. */
  animated = false;
  private width = 1;
  private height = 1;

  constructor(private el: HTMLElement, private cb: Callbacks) {
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true, stencil: true });
    } catch (e) {
      console.error(e);
      this.explain('The picture cannot be drawn: WebGL 2 is not available here.');
    }
    this.renderer?.setPixelRatio(devicePixelRatio);
    this.scene.matrixWorldAutoUpdate = false;
    this.renderer?.setTransparentSort(inOrder);
    if (this.renderer) this.renderer.debug.onShaderError = () => {
      const path = this.drawing;
      if (this.unusable.has(path)) return;
      this.unusable.add(path);
      this.shaders.clear();
      this.ready.clear();
      setTimeout(() => this.again());
    };
    el.append(this.canvas, this.notice);
    // The graphics card has lost all pictures, and the page has none to give it again.
    this.canvas.addEventListener('webglcontextlost', () => this.explain('The connection to the graphics card was lost. If the picture does not come back, close this file and open it again.'));
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.notice.hidden = true;
      this.forget(new Changed());
      this.again();
    });
    // Light and shadow need something to fall on: the canvas is opaque, in the color of the page.
    const paper = () => {
      const color = getComputedStyle(document.body).backgroundColor;
      if (/^rgb\(/.test(color)) this.renderer?.setClearColor(new THREE.Color(color), 1);
      this.render();
    };
    new MutationObserver(paper).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    new MutationObserver(paper).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    paper();
    const dom = this.canvas;
    this.grid.renderOrder = -1000;
    this.grid.frustumCulled = false;
    const sun = new THREE.DirectionalLight(0xffffff, 2);
    sun.position.set(0.4, 1, 0.8);
    this.scene.add(this.grid, this.content, this.batches.group, this.boxes, new THREE.AmbientLight(0xffffff, 1.6), sun);
    this.ortho.position.set(0, 0, 100000);
    this.ortho.zoom = 1;

    this.orbit = new OrbitControls(this.camera, dom);
    this.orbit.zoomToCursor = true;
    this.orbit.screenSpacePanning = true;
    this.orbit.enableDamping = false;
    this.orbit.minZoom = 0.002;
    this.orbit.maxZoom = 200;
    this.orbit.addEventListener('change', () => {
      this.render(false);
      const view = JSON.stringify(this.getView());
      if (view !== this.shown) {
        this.shown = view;
        this.cb.moved();
      }
    });
    this.gizmo = new TransformControls(this.camera, dom);
    this.gizmo.setSize(0.85);
    this.gizmo.addEventListener('change', () => this.render());
    this.gizmo.addEventListener('objectChange', () => this.dragOthers());
    this.gizmo.addEventListener('dragging-changed', e => (e.value ? this.beginDrag() : this.endDrag()));
    this.scene.add(this.gizmo.getHelper());
    this.updateButtons(false, false);
    this.applyMode();

    let down: [number, number] | undefined;
    dom.addEventListener('pointerdown', e => {
      dom.focus();
      if (e.button === 0 && !this.spaceDown && this.grab(e)) return void (down = undefined);
      down = e.button === 0 && !this.gizmo.axis && !e.altKey && !this.spaceDown ? [e.clientX, e.clientY] : undefined;
    });
    dom.addEventListener('pointermove', e => {
      if (this.resizing) return this.dragSize(e);
      if (down && !this.marquee && this.cb.selectAll && Math.hypot(e.clientX - down[0], e.clientY - down[1]) >= 4) {
        this.marquee = { from: down, to: down, el: h('div', { class: 'marquee' }), additive: e.shiftKey || e.metaKey || e.ctrlKey };
        el.append(this.marquee.el);
        dom.setPointerCapture(e.pointerId);
      }
      if (this.marquee) this.drawMarquee([e.clientX, e.clientY]);
    });
    dom.addEventListener('pointercancel', () => {
      this.endMarquee();
      down = undefined;
      if (!this.resizing) return;
      const { shape } = this.resizing;
      this.resizing = undefined;
      this.orbit.enabled = true;
      shape ? this.again() : this.render();
    });
    dom.addEventListener('pointerup', e => {
      if (this.resizing) return this.endSize();
      if (this.marquee) {
        const { additive } = this.marquee;
        const keys = this.within(this.marqueeRect());
        this.endMarquee();
        down = undefined;
        return this.cb.selectAll!(keys, additive);
      }
      if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 4) this.pick(e);
      down = undefined;
    });
    dom.addEventListener('contextmenu', e => e.preventDefault());
    dom.tabIndex = 0;
    addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !this.marquee) return;
      e.stopImmediatePropagation();
      this.endMarquee();
      down = undefined;
    }, true);
    const keys = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !(e.target as HTMLElement).closest?.('input,textarea,button,select')) {
        this.spaceDown = e.type === 'keydown';
        e.preventDefault();
      }
      this.updateButtons(this.spaceDown, e.altKey);
      this.updateSnap(e.shiftKey);
    };
    addEventListener('keydown', keys);
    addEventListener('keyup', keys);
    addEventListener('blur', () => this.updateButtons((this.spaceDown = false), false));
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
  }
  private spaceDown = false;

  /** Says why there is no picture, in its place. */
  private explain(message: string) {
    this.notice.replaceChildren(h('p', {}, message), h('p', {}, 'The lists and properties at the side still work.'),
      ...(/Linux/.test(navigator.userAgent) ? [h('p', {}, 'On Linux it can help to start VS Code with ', h('code', {}, 'code --ozone-platform=x11'), '.')] : []));
    this.notice.hidden = false;
  }

  // ---- camera ------------------------------------------------------------

  get is3d() {
    return this.camera === this.persp;
  }
  private updateButtons(space: boolean, alt: boolean) {
    this.orbit.mouseButtons = {
      LEFT: space ? THREE.MOUSE.PAN : alt ? (this.is3d ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN) : null,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: this.is3d ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN,
    };
  }
  /** Whether handles go in steps right now. */
  private snaps(shift: boolean) {
    return shift !== !!this.snapping.always;
  }
  private moveStep() {
    return this.snapping.move || this.gridStep();
  }
  private updateSnap(shift: boolean) {
    const on = this.snaps(shift);
    this.gizmo.setTranslationSnap(on ? this.moveStep() : null);
    this.gizmo.setRotationSnap(on ? THREE.MathUtils.degToRad(this.snapping.rotate || 15) : null);
    this.gizmo.setScaleSnap(on ? this.snapping.scale || 0.1 : null);
  }
  setSnapping(s: Snapping) {
    this.snapping = s;
    this.gizmo.setSpace(s.local ? 'local' : 'world');
    this.updateSnap(false);
    this.updateAxes();
    this.render();
  }
  private applyMode() {
    this.orbit.object = this.camera;
    this.orbit.enableRotate = this.is3d;
    this.gizmo.camera = this.camera;
    this.updateAxes();
    this.updateButtons(this.spaceDown, false);
  }
  private updateAxes() {
    const flat = !this.is3d;
    const rotate = this.gizmo.mode === 'rotate';
    this.gizmo.showX = this.gizmo.showY = !(flat && rotate);
    this.gizmo.showZ = !flat || rotate;
  }
  setTool(tool: Tool) {
    this.tool = tool;
    if (tool !== 'size') this.gizmo.setMode(tool);
    this.updateAxes();
    this.setSelection(this.selection);
  }
  toggle3d(): boolean {
    const { target } = this.orbit;
    const viewHeight = this.worldPerPixel() * this.height;
    if (this.is3d) {
      this.camera = this.ortho;
      this.ortho.position.set(target.x, target.y, 100000);
      this.ortho.quaternion.identity();
      this.ortho.zoom = this.height / viewHeight;
      target.z = 0;
    } else {
      this.camera = this.persp;
      const d = viewHeight / 2 / Math.tan((this.persp.fov * Math.PI) / 360);
      this.persp.position.set(target.x + d * 0.35, target.y + d * 0.35, target.z + d * 0.87);
    }
    this.applyMode();
    this.resize();
    this.orbit.update();
    return this.is3d;
  }
  private worldPerPixel(): number {
    if (!this.is3d) return 1 / this.ortho.zoom;
    const d = this.persp.position.distanceTo(this.orbit.target);
    return (2 * d * Math.tan((this.persp.fov * Math.PI) / 360)) / this.height;
  }
  private resize() {
    this.width = Math.max(1, this.el.clientWidth);
    this.height = Math.max(1, this.el.clientHeight);
    this.renderer?.setSize(this.width, this.height);
    Object.assign(this.ortho, { left: -this.width / 2, right: this.width / 2, top: this.height / 2, bottom: -this.height / 2 });
    this.persp.aspect = this.width / this.height;
    this.ortho.updateProjectionMatrix();
    this.persp.updateProjectionMatrix();
    this.maybeFrame();
    this.render();
  }
  /** Fits the selection, or everything, into view. */
  /** `room`: how much more than the selection to show. */
  frame(room = 1) {
    this.content.updateMatrixWorld();
    const box = new THREE.Box3();
    const targets = this.selection.map(k => this.groups.get(k)).filter(g => g !== undefined);
    if (this.gui) {
      for (const k of this.selection) {
        const g = this.groups.get(k);
        for (const c of (g && this.corners(k)) ?? []) box.expandByPoint(c.applyMatrix4(g!.matrixWorld));
        if (g && box.isEmpty()) box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(g.matrixWorld));
      }
      if (box.isEmpty()) box.expandByPoint(new THREE.Vector3()).expandByPoint(new THREE.Vector3(...(this.screen ?? this.gui.size), 0));
    } else for (const o of targets.length ? targets : [this.content]) this.reach(o, box);
    // Flat cameras show an area. Others can reach any distance, so their place has to do.
    for (const c of this.cameras) if (c.view.flat && targets.some(o => o === c.g || this.isInside(c.g, o))) for (const p of this.cameraCorners(c.g, c.view)) box.expandByPoint(p);
    // Emitters are small, and what comes out of them is not.
    if (this.effect && !box.isEmpty()) box.expandByVector(new THREE.Vector3(150, 150, 0));
    if (box.isEmpty() || box.getSize(new THREE.Vector3()).length() < 1e-3) (box.isEmpty() ? box.expandByPoint(new THREE.Vector3()) : box).expandByVector(new THREE.Vector3(300, 200, 0));
    const c = box.getCenter(new THREE.Vector3());
    const s = box.getSize(new THREE.Vector3());
    if (this.is3d) {
      const r = Math.max(s.length() / 2, 1);
      const dir = this.persp.position.clone().sub(this.orbit.target).normalize();
      this.orbit.target.copy(c);
      this.persp.position.copy(c).addScaledVector(dir, (r / Math.sin((this.persp.fov * Math.PI) / 360)) * 1.1);
    } else {
      this.ortho.zoom = Math.min(200, (0.85 / room) * Math.min(this.width / Math.max(s.x, 0.1), this.height / Math.max(s.y, 0.1)));
      this.orbit.target.set(c.x, c.y, 0);
      this.ortho.position.set(c.x, c.y, 100000);
      this.ortho.updateProjectionMatrix();
    }
    this.orbit.update();
    this.render();
  }

  /** The space an object takes up. A GUI takes its screen: what waits outside of it is not on show. */
  private reach(o: THREE.Object3D, box = new THREE.Box3()): THREE.Box3 {
    const inside = this.screens.filter(s => s.g === o || this.isInside(s.g, o));
    const screen = inside.find(s => s.g === o);
    if (screen) for (const c of this.screenCorners(screen)) box.expandByPoint(c);
    else if (inside.length) for (const c of o.children) this.reach(c, box);
    else box.expandByObject(o);
    return box;
  }
  private screenCorners({ g, size: [w, h] }: { g: THREE.Group; size: [number, number] }) {
    return [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => new THREE.Vector3(x, y, 0).applyMatrix4(g.matrixWorld));
  }

  // ---- drawing -----------------------------------------------------------

  /** Whether the next frame may show more than another view of the same. */
  private changed = true;
  private render(changed = true) {
    this.changed ||= changed;
    if (this.frameQueued) return;
    this.frameQueued = true;
    requestAnimationFrame(() => {
      this.frameQueued = false;
      // A big parallax-free depth range is not needed up close, and it costs precision.
      if (this.is3d) {
        const d = this.persp.position.distanceTo(this.orbit.target);
        this.persp.near = Math.max(0.01, d / 500);
        this.persp.far = d * 100 + 10000;
        this.persp.updateProjectionMatrix();
      }
      this.updateGrid();
      // Once for all that follows: thousands of objects take a while.
      this.scene.updateMatrixWorld();
      setLights(this.lit, this.lights.filter(l => this.shownInView(l.g)).map(({ g, light }) => ({ light, matrix: g.matrixWorld.elements })));
      this.updateBoxes();
      this.boxes.updateMatrixWorld();
      // In 3D the order changes with every turn of the camera, and the nodes of a GUI have a place of their own each.
      this.batches.update(this.content, this.is3d || this.gui || this.flat < MANY ? undefined : this.camera, this.changed);
      this.changed = false;
      this.renderer?.render(this.scene, this.camera);
      // Not earlier: the new materials take over the programs of the old ones.
      for (const t of this.trash.splice(0)) t.dispose();
    });
  }
  private gridStep(): number {
    const own = this.snapping.move;
    // Lines where things snap to, as long as they are not too close to each other.
    if (own) return own * 10 ** Math.max(0, Math.ceil(Math.log10((this.worldPerPixel() * 8) / own)));
    return 10 ** Math.ceil(Math.log10(Math.max(1e-4, this.worldPerPixel() * 8)));
  }
  private updateGrid() {
    if (!this.grid.visible) return;
    // Lines exactly between two pixel rows may not be drawn at all.
    this.grid.position.set(0.25 * this.worldPerPixel(), 0.25 * this.worldPerPixel(), 0);
    const step = this.gridStep();
    const { x, y } = this.orbit.target;
    const [cx, cy] = [Math.round(x / step / 10), Math.round(y / step / 10)];
    const cells = Math.ceil((Math.max(this.width, this.height) * this.worldPerPixel()) / step / 10) * 10 * (this.is3d ? 2 : 1) + 10;
    const key = [step, cx, cy, cells].join();
    if (key === this.gridKey) return;
    this.gridKey = key;
    const pos: number[] = [];
    const col: number[] = [];
    const line = (vertical: boolean, i: number) => {
      const v = i * step;
      const mid = vertical ? cy * 10 * step : cx * 10 * step;
      const reach = cells * step;
      if (vertical) pos.push(v, mid - reach, 0, v, mid + reach, 0);
      else pos.push(mid - reach, v, 0, mid + reach, v, 0);
      const c = i === 0 ? (vertical ? [0.35, 0.75, 0.35, 0.8] : [0.85, 0.35, 0.35, 0.8]) : [0.5, 0.5, 0.5, i % 10 ? 0.12 : 0.32];
      col.push(...c, ...c);
    };
    for (let i = -cells; i <= cells; i++) {
      line(true, cx * 10 + i);
      line(false, cy * 10 + i);
    }
    this.grid.geometry.dispose();
    this.grid.geometry = new THREE.BufferGeometry();
    this.grid.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.grid.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 4));
  }
  toggleGrid(): boolean {
    this.grid.visible = !this.grid.visible;
    this.render();
    return this.grid.visible;
  }
  private updateBoxes() {
    for (const b of this.boxes.children) (b as THREE.Box3Helper).dispose();
    this.boxes.clear();
    const line = (points: THREE.Vector3[], color: number, order = OVERLAY) => {
      const l = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true })) as unknown as THREE.Box3Helper;
      l.renderOrder = order;
      l.dispose = () => {
        l.geometry.dispose();
        (l.material as THREE.Material).dispose();
      };
      this.boxes.add(l);
    };
    if (this.gui) {
      const [w, h] = this.screen ?? this.gui.size;
      line([[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => new THREE.Vector3(x, y, 0)), 0x7a8896, -900);
    }
    for (const c of this.cameras) if (this.shownInView(c.g)) this.drawCamera(c);
    for (const l of this.lights) if (this.shownInView(l.g) && this.isChosen(l.g)) this.drawLight(l);
    for (const s of this.screens) if (this.shownInView(s.g)) line(this.screenCorners(s), 0x7a8896, -900);
    const marks = [...Object.entries(this.changes).map(([k, c]) => [k, CHANGE_COLORS[c]] as const), ...this.selection.map(k => [k, 0xffa726] as const)];
    for (const [k, color] of marks) {
      const g = this.groups.get(k);
      const resized = this.resizing && this.resizing.g === g ? this.resizing.now : undefined;
      const corners = g && (resized ?? this.corners(k));
      if (g && g === this.sizable() && (g.userData.node as SceneNode).visual?.kind === 'shapes') {
        for (const o of this.shapesOf(g)) {
          const at = this.shapeCorners(o.userData.shape as Shape);
          line(at.map(c => c.clone().applyMatrix4(o.matrixWorld)), color);
          this.drawHandles(at, o.matrixWorld, line);
        }
        continue;
      }
      if (corners) {
        const at = corners.map(c => c.clone().applyMatrix4(g.matrixWorld));
        line(at, color);
        if (g === this.sizable()) this.drawHandles(corners, g.matrixWorld, line);
        continue;
      }
      const visual = (g?.userData.node as SceneNode | undefined)?.visual;
      if (g && visual?.kind === 'modifier') {
        const r = visual.reach ?? 0;
        if (r > 0) line(Array.from({ length: 72 }, (_, i) => (i / 36) * Math.PI).map(a => new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0).applyMatrix4(g.matrixWorld)), color);
        continue;
      }
      const screen = this.screens.find(s => s.g === g);
      if (screen) {
        line(this.screenCorners(screen), color);
        continue;
      }
      const box = g && this.reach(g);
      if (!box || box.isEmpty() || box.getSize(new THREE.Vector3()).length() < 1e-6) continue;
      const helper = new THREE.Box3Helper(box, color);
      Object.assign(helper.material as THREE.LineBasicMaterial, { depthTest: false, transparent: true });
      helper.renderOrder = OVERLAY;
      this.boxes.add(helper);
    }
  }

  /** The space that a camera sees: both ends, and the lines between them. */
  private drawCamera({ g, view }: { g: THREE.Group; view: CameraView }) {
    const at = this.cameraCorners(g, view);
    const pairs = [0, 1, 2, 3].flatMap(i => [i, (i + 1) % 4, i + 4, ((i + 1) % 4) + 4, i, i + 4]);
    const chosen = this.isChosen(g);
    this.outline(pairs.map(i => at[i]), chosen ? 0xffa726 : 0x4fb3bf, chosen ? 1 : 0.6);
  }
  private isChosen(g: THREE.Group) {
    const { key } = g.userData.node as SceneNode;
    return this.selection.some(k => key === k || key.startsWith(k + '/'));
  }
  /** How far a light reaches, and where to. */
  private drawLight({ g, light }: { g: THREE.Group; light: Light }) {
    if (light.type === 'ambient') return;
    const [p, r, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    g.matrixWorld.decompose(p, r, s);
    const pairs: THREE.Vector3[] = [];
    const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(r).add(p);
    const ring = (point: (a: number) => THREE.Vector3) => {
      for (let i = 0; i < 48; i++) pairs.push(point((i / 24) * Math.PI), point(((i + 1) / 24) * Math.PI));
    };
    if (light.type === 'point') {
      const n = light.range;
      ring(a => at(Math.cos(a) * n, Math.sin(a) * n, 0));
      ring(a => at(Math.cos(a) * n, 0, Math.sin(a) * n));
      ring(a => at(0, Math.cos(a) * n, Math.sin(a) * n));
    } else if (light.type === 'spot') {
      const half = (Math.min(180, light.outer) * Math.PI) / 360;
      const [n, z] = [Math.sin(half) * light.range, -Math.cos(half) * light.range];
      ring(a => at(Math.cos(a) * n, Math.sin(a) * n, z));
      for (let i = 0; i < 4; i++) pairs.push(p, at(Math.cos((i * Math.PI) / 2) * n, Math.sin((i * Math.PI) / 2) * n, z));
    } else {
      // It has no place and no end: an arrow of the same size at any zoom.
      const n = this.worldPerPixel() * 70;
      pairs.push(p, at(0, 0, -n), at(0, 0, -n), at(n / 8, 0, -n * 0.8), at(0, 0, -n), at(-n / 8, 0, -n * 0.8), at(0, 0, -n), at(0, n / 8, -n * 0.8), at(0, 0, -n), at(0, -n / 8, -n * 0.8));
    }
    this.outline(pairs, 0xffa726, 1);
  }
  /** Lines above everything, from each first point to the second. */
  private outline(pairs: THREE.Vector3[], color: number, opacity: number) {
    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pairs), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity })) as unknown as THREE.Box3Helper;
    lines.renderOrder = OVERLAY - 1;
    lines.frustumCulled = false;
    lines.dispose = () => {
      lines.geometry.dispose();
      (lines.material as THREE.Material).dispose();
    };
    this.boxes.add(lines);
  }
  /** Near and far end, four each. The size of an object does not change what its camera sees. */
  private cameraCorners(g: THREE.Group, view: CameraView): THREE.Vector3[] {
    const [p, r, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    g.matrixWorld.decompose(p, r, s);
    return [view.near, view.far].flatMap(([x, y, z]) => [[-x, -y], [x, -y], [x, y], [-x, y]].map(([a, b]) => new THREE.Vector3(a, b, -z).applyQuaternion(r).add(p)));
  }

  private drawHandles(corners: THREE.Vector3[], matrix: THREE.Matrix4, line: (points: THREE.Vector3[], color: number, order: number) => void) {
    for (const p of this.handlePoints(corners)) {
      const c = p.at.applyMatrix4(matrix);
      // White inside, dark outside: visible on any picture.
      for (const [px, shade] of [[4, 0xffffff], [5, 0x202020]]) {
        const d = px * this.worldPerPixel();
        line([[-d, -d], [d, -d], [d, d], [-d, d]].map(([x, y]) => new THREE.Vector3(c.x + x, c.y + y, c.z)), shade, OVERLAY + 1);
      }
    }
  }

  // ---- content -----------------------------------------------------------

  setScene(nodes: SceneNode[], gui?: GuiInfo, effect?: ParticleInfo, flipbooks: Record<string, Flipbook> = {}) {
    if (this.dragging) {
      this.pending = [nodes, gui, effect, flipbooks];
      return;
    }
    this.last = [nodes, gui, effect, flipbooks];
    this.flipbooks = flipbooks;
    this.generation++;
    this.flat = 0;
    this.dropSpines();
    this.trash.push(...this.made);
    this.made.clear();
    this.moving = false;
    this.resizing = undefined;
    this.orbit.enabled = true;
    this.gui = gui;
    this.effect = effect;
    this.sizes.clear();
    this.arcs.clear();
    this.steps.clear();
    this.screens = [];
    this.cameras = [];
    this.lights = [];
    // A GUI is in front of the objects. Shapes and icons stay above it.
    const paint = gui?.paint ?? paintTogether(guiScenes(nodes).map(v => v.paint));
    this.gap = gui ? 1 : Math.min(1, 3500 / (paint.length + 1));
    paint.forEach((s, i) => {
      const list = this.steps.get(s.key);
      const step = { ...s, order: (gui ? 0 : 100) + (i + 1) * this.gap };
      if (list) list.push(step);
      else this.steps.set(s.key, [step]);
    });
    this.gizmo.detach();
    for (const f of this.flips) f.waiting().forEach(o => this.discard(o));
    this.flips = [];
    this.discard(this.content);
    this.content.clear();
    this.spines = [];
    this.boneViews = [];
    this.particles = [];
    this.animated = false;
    this.groups.clear();
    for (const n of nodes) this.content.add(this.build(n));
    this.drawTexts();
    this.iconFor(nodes, this.content);
    if (effect) this.addParticles(this.content, effect, { tint: [1, 1, 1, 1], order: 3000 });
    this.updateStreams();
    this.setSelection(this.selection);
    this.maybeFrame();
  }
  private discard(object: THREE.Object3D) {
    object.traverse(o => {
      const mesh = o as THREE.Mesh;
      o.userData.dispose?.();
      if (mesh.geometry && !o.userData.shared) mesh.geometry.dispose();
      if (o.userData.ownMaterial) {
        const m = mesh.material as THREE.MeshBasicMaterial;
        if (o.userData.ownMap) m.map?.dispose();
        m.dispose();
      }
    });
  }
  /** Fits the view once, after the first images have reported their size. */
  private maybeFrame() {
    if (this.framed || this.width < 2 || this.loading || !(this.gui || this.content.children.length)) return;
    this.framed = true;
    this.frame();
  }

  /** Draws the same scene once more. */
  private again() {
    if (this.last) this.setScene(...this.last);
    this.render();
  }
  /** Shows a GUI as on a screen of this size. */
  setScreen(size: [number, number] | undefined) {
    this.screen = size;
    if (!this.last) return;
    this.again();
    const keep = this.selection;
    this.selection = [];
    this.frame();
    this.setSelection(keep);
  }

  private build(node: SceneNode, parent?: [number, number]): THREE.Object3D {
    const g = new THREE.Group();
    g.position.set(...node.t.p);
    g.quaternion.set(...node.t.r).normalize();
    g.scale.set(...node.t.s);
    let outer: THREE.Object3D = g;
    let scale: [number, number] | undefined;
    if (this.gui && this.screen && node.visual?.kind === 'gui') {
      const { p, k, undo } = placeNode(node.visual.adjust, node.t.p, parent, { design: this.gui.size, screen: this.screen, reference: this.gui.reference });
      g.position.set(p[0], p[1], node.t.p[2]);
      g.scale.set(node.t.s[0] * k[0], node.t.s[1] * k[1], node.t.s[2]);
      if (undo) (outer = new THREE.Group().add(g)).scale.set(undo[0], undo[1], 1);
      scale = k;
    }
    g.userData.node = node;
    g.visible = !this.hidden.has(node.key);
    this.groups.set(node.key, g);
    for (const c of node.children) g.add(this.build(c, scale));
    this.iconFor(node.children, g);
    if (node.visual?.kind === 'gui') this.buildGuiNode(g, node, node.visual);
    else if (node.visual?.kind === 'guiScene') {
      this.screens.push({ g, size: node.visual.size });
      for (const n of node.visual.nodes) g.add(this.build(n));
    } else if (node.visual && node.visual.kind !== 'icon') this.addVisual(g, node.visual);
    return outer;
  }

  /** Objects with nothing visible get one icon, so that they can be found and clicked. */
  private iconFor(nodes: SceneNode[], parent: THREE.Object3D) {
    const parts = nodes.filter(n => n.kind === 'component');
    if (!parts.length || parts.some(n => n.visual && !/^(icon|camera|light)$/.test(n.visual.kind))) return;
    const best = parts.find(n => n.type !== 'script') ?? parts[0];
    const points = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), this.icon(best.error ? 'error' : best.type));
    points.renderOrder = 5000;
    (this.groups.get(best.key) ?? parent).add(points);
  }
  private icon(type: string): THREE.PointsMaterial {
    let m = this.iconMaterials.get(type);
    if (!m) {
      const [text, color] = type === 'error' ? ['!', '#e05252'] : ICONS[type] ?? ['•', '#8a9ba8'];
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const x = c.getContext('2d')!;
      x.fillStyle = color;
      x.beginPath();
      x.roundRect(4, 4, 56, 56, 14);
      x.fill();
      x.fillStyle = '#fff';
      x.font = `bold ${text.length > 1 ? 28 : 38}px sans-serif`;
      x.textAlign = 'center';
      x.textBaseline = 'middle';
      x.fillText(text, 32, 35);
      const map = new THREE.CanvasTexture(c);
      map.premultiplyAlpha = true;
      map.colorSpace = THREE.SRGBColorSpace;
      m = new THREE.PointsMaterial({ map, size: 20, sizeAttenuation: false, transparent: true, depthTest: false });
      this.iconMaterials.set(type, m);
    }
    return m;
  }

  /** `flip` turns the picture the way Defold's shaders expect it. */
  private image(path: string, { nearest = false, flip = false, wrap = [] as string[] } = {}): Promise<Loaded> {
    const repeats = wrap.some(w => /REPEAT/.test(w));
    const key = path + (nearest ? '#nearest' : '') + (flip ? '#flip' : '') + (repeats ? '#' + wrap.join() : '');
    let p = this.images.get(key);
    if (!p) {
      p = this.cb.bytes(path).then(async data => {
        if (!data) throw new Error(`Image not found: ${path}`);
        const bitmap = await createImageBitmap(new Blob([data as BlobPart]), { premultiplyAlpha: 'premultiply', ...(flip && { imageOrientation: 'flipY' }) });
        const texture = pictureOf(bitmap);
        texture.flipY = false;
        if (nearest) texture.magFilter = THREE.NearestFilter;
        if (repeats) [texture.wrapS, texture.wrapT] = wrap.map(w => (/MIRRORED/.test(w) ? THREE.MirroredRepeatWrapping : /REPEAT/.test(w) ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping));
        texture.needsUpdate = true;
        const image = { texture, w: bitmap.width, h: bitmap.height };
        this.loaded.set(key, image);
        return image;
      });
      this.images.set(key, p);
    }
    return p;
  }
  /** The tiles of an image with their own edges around them. Next to each other, as in the file, their colors would mix. */
  private tiles(path: string, info: TileGridInfo, used: Iterable<number>, how: { nearest?: boolean; flip?: boolean }): Promise<Loaded & { spread?: SpreadTiles }> {
    const spread = spreadTiles(info, used);
    if (!spread) return this.image(path, how);
    const key = [path, JSON.stringify([info, [...spread.at.keys()]]), how.nearest, how.flip].join('#');
    let p = this.images.get(key);
    if (!p) {
      p = (async () => {
        const data = await this.cb.bytes(path);
        if (!data) throw new Error(`Image not found: ${path}`);
        const sheet = await createImageBitmap(new Blob([data as BlobPart]));
        const canvas = new OffscreenCanvas(spread.w, spread.h);
        const c = canvas.getContext('2d')!;
        c.imageSmoothingEnabled = false;
        const { edge } = spread;
        for (const [tile, to] of spread.at) {
          const r = tileRect(info, tile, sheet.width);
          // From, size there, to, size here: the edge before, the tile, the edge after.
          const cut = (at: number, size: number, out: number) => [[at, 1, out - edge, edge], [at, size, out, size], [at + size - 1, 1, out + size, edge]];
          for (const [sx, sw, dx, dw] of cut(r.x, r.w, to.x)) for (const [sy, sh, dy, dh] of cut(r.y, r.h, to.y)) c.drawImage(sheet, sx, sy, sw, sh, dx, dy, dw, dh);
        }
        sheet.close();
        const texture = pictureOf(await createImageBitmap(canvas, { premultiplyAlpha: 'premultiply', ...(how.flip && { imageOrientation: 'flipY' }) }));
        texture.flipY = false;
        if (how.nearest) texture.magFilter = THREE.NearestFilter;
        texture.needsUpdate = true;
        const image = { texture, w: spread.w, h: spread.h };
        this.loaded.set(key, image);
        return image;
      })();
      this.images.set(key, p);
    }
    return p.then(image => ({ ...image, spread }));
  }
  /** Drops files after they changed on disk. The others stay: loading hundreds of images again takes a while. */
  forget(changed: Changed) {
    for (const [key, p] of this.images) if (changed.has(key)) {
      this.images.delete(key);
      this.loaded.delete(key);
      p.then(i => {
        i.texture.dispose();
        // It may have arrived only now.
        if (this.loaded.get(key)?.texture === i.texture) this.loaded.delete(key);
      }, () => {});
    }
    for (const [key, m] of this.materials) if (changed.has(key)) {
      m.dispose();
      this.materials.delete(key);
    }
    for (const key of this.lastSpines.keys()) if ((JSON.parse(key) as unknown[]).slice(0, 2).some(p => typeof p === 'string' && changed.has(p))) {
      this.lastSpines.delete(key);
      this.skeletons.delete(key);
      this.bakes.delete(key);
    }
    for (const [key, p] of this.cubemaps) if (changed.has(key) || key.split('#')[2].split(',').some(side => changed.has(side))) {
      this.cubemaps.delete(key);
      p.then(t => this.trash.push(t), () => {});
    }
    if (changed.any('glb', 'gltf', 'bin', 'buffer')) {
      // A `.bin` belongs to some model that does not say so here.
      for (const path of this.models.keys()) if (changed.has(path) || changed.any('bin')) this.models.delete(path);
      for (const parts of [this.modelParts, this.stillParts]) {
        for (const p of parts.values()) p.dispose();
        parts.clear();
      }
    }
    for (const file of this.fonts.keys()) if (changed.has(file)) this.fonts.delete(file);
    // Fonts made of an image do not name it here, so any image may be theirs.
    for (const [font, { file, now }] of this.glyphs) if (changed.has(font) || (file ? changed.has(file) : changed.any('fnt', 'png', 'jpg', 'jpeg', 'webp'))) {
      if (now) this.trash.push(...now.textures.filter(t => t !== plain()));
      this.glyphs.delete(font);
    }
    // Any material can include a changed piece of shader code.
    const code = changed.any('vp', 'fp', 'glsl');
    for (const known of [this.shaders, this.ready, this.unusable]) for (const key of [...known.keys()]) if (code || changed.has(key)) known.delete(key);
  }
  private spriteMaterial(path: string, map: THREE.Texture, additive = false, look?: Look) {
    const key = [path, additive, look?.nearest, look?.tint].join('|');
    let m = this.materials.get(key);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending });
      if (look?.tint) {
        const [r, g, b, a] = look.tint;
        (m as THREE.MeshBasicMaterial).color.setRGB(r, g, b, THREE.SRGBColorSpace);
        m.opacity = a;
      }
      this.materials.set(key, m);
    }
    return m;
  }
  private mesh(positions: number[], uvs: number[], index: number[], material: THREE.Material) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(index);
    const mesh = new THREE.Mesh(geo, material);
    mesh.userData.flat = true;
    this.flat++;
    return mesh;
  }

  /** Uses a value when it arrives, unless the scene was rebuilt in the meantime. */
  private load<T>(g: THREE.Group, p: Promise<T>, use: (value: T) => void) {
    const generation = this.generation;
    this.loading++;
    p.then(value => generation === this.generation && use(value), () => generation === this.generation && g.add(this.placeholder()))
      .finally(() => {
        this.loading--;
        this.maybeFrame();
        this.render();
      });
  }
  /** An image together with the shaders it is drawn with, if they are special. */
  private async dressed(path: string, look: Look | undefined, use: Use = 'node', tiles?: { info: TileGridInfo; used: Iterable<number> }): Promise<Loaded & { shaded?: Shaded; spread?: SpreadTiles }> {
    if (look?.moves && this.wears(look)) this.animated = this.moving = true;
    const shaded = this.wears(look) ? await this.program(look!.material, use) : undefined;
    const how = { nearest: look?.nearest, flip: !!shaded };
    return { ...(await (tiles ? this.tiles(path, tiles.info, tiles.used, how) : this.image(path, how))), ...(shaded && { shaded }) };
  }
  private addVisual(g: THREE.Group, v: Visual) {
    const load = <T>(p: Promise<T>, use: (value: T) => void) => this.load(g, p, use);
    switch (v.kind) {
      case 'sprite':
        this.addPicture(g, v, frame => (v.more && this.wears(v.look) ? this.layered(frame ? { ...v, ...frame } : v, frame?.more ?? v.more) : this.sprite(frame ? { ...v, ...frame } : v, frame?.tiles)));
        break;
      case 'tilemap':
        load(this.dressed(v.image, v.look, 'node', { info: v.info, used: v.layers.flatMap(l => l.cells.filter((_, i) => i % 4 === 2)) }), ({ texture, w, h, shaded, spread }) => {
          for (const layer of v.layers) {
            const pos: number[] = [];
            const uv: number[] = [];
            const index: number[] = [];
            for (let i = 0; i < layer.cells.length; i += 4) {
              const [x, y, tile, flags] = layer.cells.slice(i, i + 4);
              const n = pos.length / 3;
              const { w: tw, h: th } = v.info;
              pos.push(x * tw, (y + 1) * th, 0, (x + 1) * tw, (y + 1) * th, 0, (x + 1) * tw, y * th, 0, x * tw, y * th, 0);
              uv.push(...tileUv(v.info, tile, w, h, flags, spread?.at.get(tile)));
              index.push(n, n + 2, n + 1, n, n + 3, n + 2);
            }
            const m = shaded ? this.shadedMesh(shaded, v.look!, texture, { positions: pos, uvs: uv, index }, 'ALPHA') : this.mesh(pos, uv, index, this.spriteMaterial(`${v.image}#${texture.uuid}`, texture, false, v.look));
            m.position.z = layer.z;
            g.add(m);
          }
        });
        break;
      case 'model':
        load(Promise.all([this.model(v.mesh, v.buffer), Promise.all(v.materials.map(m => this.modelMaterial(m, v))), this.clip(v)]), ([source, materials, clip]) => this.addModel(g, source.scene, v, materials, clip));
        break;
      case 'label':
        this.addLabel(g, v);
        break;
      case 'spine':
        this.addSpine(g, v.spine, { tint: [1, 1, 1, 1], blend: v.additive ? 'ADD' : 'ALPHA', dress: v.look });
        break;
      case 'particles':
        this.addParticles(g, v.particles, { tint: [1, 1, 1, 1], icon: 'particlefx' });
        break;
      case 'emitter':
        g.add(this.emitter(v));
        break;
      case 'modifier': {
        const icon = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), this.icon(v.modifier));
        icon.renderOrder = 5000;
        g.add(icon);
        if (v.modifier !== 'acceleration') break;
        const y = v.negative ? -45 : 45;
        const arrow = new THREE.LineSegments(linePoints([[0, 0], [0, y], [0, y], [-6, y * 0.8], [0, y], [6, y * 0.8]]), new THREE.LineBasicMaterial({ color: 0x5b9bd5, depthTest: false }));
        arrow.renderOrder = 4500;
        g.add(arrow);
        break;
      }
      case 'light':
        this.lights.push({ g, light: v.light });
        break;
      case 'camera':
        this.cameras.push({ g, view: v });
        break;
      case 'shapes':
        for (const s of v.shapes) g.add(this.shape(s, v.trigger ? 0xffca28 : 0x66bb6a));
        break;
    }
  }
  /** Draws a sprite or a GUI node, and the other pictures of its animation once they are asked for. */
  private addPicture(g: THREE.Group, v: Sprite | GuiVisual, draw: (at?: { frame: Frame; more?: Sprite['more']; tiles?: number[] }) => Promise<Picture>, key?: string) {
    const flip = v.flip;
    const book = flip && this.flipbooks[flip.of];
    if (book) this.animated = true;
    const put = (p: Picture) => {
      if (p.objects.length) g.add(...p.objects);
      if (key && p.size) this.sizes.set(key, p.size);
    };
    this.load(g, draw(), still => {
      put(still);
      if (!book) return;
      const { generation } = this;
      const tiles = book.frames.flatMap(f => (f.tile ? [f.tile.index] : []));
      const pictures = new Map<number, Picture>();
      const asked = new Set<number>();
      let shown = still;
      let want = -1;
      const show = (p: Picture) => {
        g.remove(...shown.objects);
        put(p);
        shown = p;
      };
      const flipping: Flipping = {
        prepare: () => {
          const shaded = this.wears(v.look);
          for (const f of new Map(book.frames.map(f => [f.image, f])).values()) void this.dressed(f.image, v.look, shaded && v.kind === 'sprite' && v.more ? 'sprite' : 'node', v.kind === 'sprite' && !v.more && f.tile ? { info: f.tile, used: tiles } : undefined).catch(() => {});
        },
        update: seconds => {
          const at = seconds === undefined ? -1 : flipAt(book, flip!, seconds, v.kind === 'gui');
          if (at === want) return false;
          want = at;
          const known = at < 0 ? still : pictures.get(at);
          if (known) show(known);
          else if (!asked.has(at)) {
            asked.add(at);
            const more = v.kind === 'sprite' ? v.more?.map(({ sampler }, i) => ({ sampler, ...(book.more?.[i][at] && { frame: book.more[i][at] }) })) : undefined;
            draw({ frame: book.frames[at], ...(more && { more }), ...(tiles.length && { tiles }) }).then(p => {
              // Only what the file shows counts as part of the scene.
              if (generation !== this.generation) return p.objects.forEach(o => this.discard(o));
              this.flat -= p.objects.filter(o => o.userData.flat).length;
              // In the order of drawing they stand for the first picture.
              p.objects.forEach((o, i) => (o.userData.rank = still.objects[i]?.id ?? o.id));
              pictures.set(at, p);
              if (want !== at) return;
              show(p);
              this.render();
            }, () => {});
          }
          return !!known;
        },
        waiting: () => [still, ...pictures.values()].filter(p => p !== shown).flatMap(p => p.objects),
      };
      this.flips.push(flipping);
      if (!this.playing) return;
      flipping.prepare();
      flipping.update(this.position);
    });
  }
  /** `tiles`: all that an animation shows, to keep them in one image. */
  private async sprite(v: Sprite, tiles?: number[]): Promise<Picture> {
    const { tile } = v.frame;
    const { texture, w, h, shaded, spread } = await this.dressed(v.frame.image, v.look, 'node', tile && { info: tile, used: tiles ?? [tile.index] });
    const alone = spread && tile && spread.at.get(tile.index);
    const q = layoutFrame(alone ? { ...v.frame, tile: undefined, rect: { ...alone, rotated: false } } : v.frame, w, h, v.size, v.slice9);
    return { objects: [shaded ? this.shadedMesh(shaded, v.look!, texture, q, v.additive ? 'ADD' : 'ALPHA') : this.mesh(q.positions, q.uvs, q.index, this.spriteMaterial(v.frame.image + (alone ? `#${tiles ? texture.uuid : tile!.index}` : ''), texture, v.additive, v.look))] };
  }
  /** A sprite whose shaders read several textures. */
  private async layered(v: Sprite, more: NonNullable<Sprite['more']>): Promise<Picture> {
    const others = Promise.all(more.map(m => (m.frame ? this.image(m.frame.image, { flip: true }).catch(() => undefined) : undefined)));
    const [first, images] = await Promise.all([this.dressed(v.frame.image, v.look, 'sprite'), others]);
    const q = layoutFrame(v.frame, first.w, first.h, v.size, v.slice9);
    const names = [v.sampler, ...more.map(m => m.sampler)];
    const textures = [first.texture, ...images.map(i => i?.texture)];
    const { shaded } = first;
    const at = (name: string, i: number) => (names.includes(name) ? names.indexOf(name) : names.some(Boolean) ? -1 : i);
    if (!shaded || shaded.shader.samplers.some((s, i) => at(s, i) < 0 || at(s, i) >= textures.length)) {
      return { objects: [this.mesh(q.positions, q.uvs, q.index, this.spriteMaterial(v.frame.image, first.texture, v.additive, v.look))] };
    }
    // Where the same spot is in the other pictures. One that is missing has only its corner, as in the game.
    const uvs = more.map((m, i) => q.units.flatMap((_, k) => {
      const image = images[i];
      if (k % 2 || !m.frame) return k % 2 ? [] : [0, 1];
      if (!image) return [0, 1];
      const p = framePixel(m.frame, image.w, image.h, q.units[k], q.units[k + 1]);
      return [p.x / image.w, p.y / image.h];
    }));
    const material = shade(shaded, { textures: (s, i) => textures[at(s, i)] ?? plain(), blend: v.additive ? 'ADD' : 'ALPHA', constants: this.trials[v.look!.material], values: v.look!.values });
    return { objects: [this.shaded(material, shadedGeometry(q.positions, q.uvs, q.index, shaded.shader, uvs), v.look!.material)] };
  }
  private placeholder() {
    const p = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), this.icon('error'));
    p.renderOrder = 5000;
    return p;
  }
  /** The shaders and images of one material of a model. */
  private async modelMaterial({ look, textures }: ModelMaterial, v: Extract<Visual, { kind: 'model' }>) {
    // The vertices of a `.mesh` have any attributes. Without the file it says why below.
    const streams = v.buffer && this.wears(look) ? await this.model(v.mesh, v.buffer).then(m => m.streams, () => undefined) : undefined;
    if (streams) this.streamsOf.set(look!.material, streams);
    const shaded = this.wears(look) ? await this.program(look!.material, 'model', streams) : undefined;
    const flat = textures.find(t => !t.sides);
    if (!shaded) return { map: flat && (await this.image(flat.texture).catch(() => undefined))?.texture };
    if (look!.moves) this.animated = this.moving = true;
    const images = await Promise.all(shaded.shader.samplers.map((name, i) => {
      const t = textures.find(t => t.sampler === name) ?? textures.filter(t => !t.sampler)[i];
      const how = shaded.samplers.find(s => s.name === name);
      if (shaded.shader.cubes.includes(name)) return t?.sides && this.cubemap(t.texture, t.sides, how).catch(() => undefined);
      return t ? this.image(t.texture, { flip: true, nearest: /^NEAREST/.test(how?.mag ?? ''), wrap: [how?.wrapU ?? '', how?.wrapV ?? ''] }).then(l => l.texture, () => undefined) : undefined;
    }));
    return { shaded, images };
  }
  /** The animation a model plays, unless it stands in the pose of its file. */
  private async clip(v: Extract<Visual, { kind: 'model' }>): Promise<{ clip: THREE.AnimationClip; start: number; duration: number } | undefined> {
    const name = this.poses[v.mesh] ?? v.animation;
    const from = name ? v.clips?.find(c => c.name === name) : undefined;
    // Known before the file is there, so that Play can be offered at once.
    if (from?.duration) this.animated = true;
    const clip = from && (await this.model(from.file).catch(() => undefined))?.clips[from.at];
    return clip && { clip, start: from!.start, duration: from!.duration };
  }
  /** Lets every model with this mesh play an animation. */
  pose(mesh: string, name: string) {
    this.poses[mesh] = name;
    this.position = 0;
    this.again();
  }
  private addModel(g: THREE.Group, source: THREE.Object3D, v: Extract<Visual, { kind: 'model' }>, materials: { map?: THREE.Texture; shaded?: Shaded; images?: (THREE.Texture | undefined)[] }[], clip?: { clip: THREE.AnimationClip; start: number; duration: number }) {
    const model = cloneSkinned(source);
    const originals: THREE.Object3D[] = [];
    source.traverse(o => originals.push(o));
    let at = 0;
    const swaps: [THREE.Object3D, THREE.Object3D][] = [];
    const bones = new Set<string>();
    const skins: { skinner: Skinner; drawn: THREE.Object3D }[] = [];
    model.traverse(o => {
      const original = originals[at++] as THREE.Mesh;
      o.userData = { ...o.userData, shared: true };
      const mesh = o as THREE.Mesh;
      const lines = (o as THREE.LineSegments).isLineSegments;
      if (!mesh.isMesh && !lines) return;
      const skinned = clip && (mesh as THREE.SkinnedMesh).isSkinnedMesh ? (mesh as THREE.SkinnedMesh) : undefined;
      if (skinned) {
        for (const b of skinned.skeleton.bones) bones.add(b.name);
        skinned.frustumCulled = false;
      }
      const index = Math.max(0, v.materials.findIndex(m => m.name === (original.material as THREE.Material).name));
      const { map, shaded, images } = materials[index] ?? {};
      if (!shaded) {
        if (lines) return;
        mesh.material = new THREE.MeshStandardMaterial({ map: map ?? null, color: map ? 0xffffff : 0xb8c0c8, roughness: 0.9, side: THREE.DoubleSide, flatShading: !mesh.geometry.getAttribute('normal') });
        return;
      }
      const parts = skinned ? this.stillParts : this.modelParts;
      let geometry = parts.get(original);
      if (!geometry) parts.set(original, (geometry = modelGeometry(original, !!skinned)));
      const skinner = skinned && new Skinner(skinned, geometry);
      if (skinner) geometry = skinner.geometry;
      const { look } = v.materials[index];
      const drawn = this.shaded(shade(shaded, { textures: (s, i) => images?.[i] ?? (shaded.shader.cubes.includes(s) ? plainCube() : plain()), blend: 'ALPHA', solid: true, lights: this.lit, constants: this.trials[look!.material], values: { color: [1, 1, 1, 1], ...look!.values } }), geometry, look!.material, !mesh.isMesh);
      drawn.position.copy(mesh.position);
      drawn.quaternion.copy(mesh.quaternion);
      drawn.scale.copy(mesh.scale);
      drawn.userData = { shared: !skinner };
      if (skinner) skins.push({ skinner, drawn });
      swaps.push([mesh, drawn]);
    });
    for (const [mesh, drawn] of swaps) {
      if (mesh.children.length) drawn.add(...mesh.children);
      mesh.parent!.add(drawn);
      mesh.removeFromParent();
    }
    g.add(model);
    // Many meshes get their vertices from a script and are empty until then.
    if (v.buffer) {
      const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
      if (!(size.length() > 0)) {
        const points = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), this.icon('mesh'));
        points.renderOrder = 5000;
        g.add(points);
      }
    }
    if (!clip || !bones.size) return;
    const view = new Pose(model, clip, bones, skins);
    view.update(this.position);
    this.spines.push({ view, bake() {} });
  }
  /** Vertices of a `.mesh`. */
  private async buffer(path: string, use: BufferUse): Promise<Model> {
    const data = await this.cb.bytes(path);
    if (!data) throw new Error(`Cannot show ${path}`);
    const { vertices, streams } = readBuffer(new TextDecoder().decode(data));
    const g = new THREE.BufferGeometry();
    const find = (name: string) => streams.find(s => s.name === name);
    const add = (s: Stream | undefined, name = s?.name, size = s?.size ?? 0, change = (v: number) => v) => {
      if (!s || !name) return;
      const out = new Float32Array(vertices * size);
      for (let i = 0; i < vertices; i++) for (let c = 0; c < size; c++) out[i * size + c] = c < s.size ? change(s.data[i * s.size + c]) : 0;
      g.setAttribute(name, new THREE.BufferAttribute(out, size));
    };
    for (const s of streams) add(s);
    // Clicks and the standard look need these names.
    if (!find(use.position)) throw new Error(`${path} has no stream "${use.position}"`);
    add(find(use.position), 'position', 3);
    if (find(use.normal)) add(find(use.normal), 'normal', 3);
    const uv = find('texcoord0');
    if (uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(Array.from({ length: vertices }, (_, i) => [uv.data[i * uv.size], 1 - (uv.data[i * uv.size + 1] ?? 0)]).flat(), 2));
    if (use.primitive === 'strip') g.setIndex(stripIndex(vertices));
    g.userData.streams = streams.map(s => s.name);
    const mesh = use.primitive === 'lines' ? new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xb8c0c8 })) : new THREE.Mesh(g, new THREE.MeshStandardMaterial());
    return { scene: new THREE.Group().add(mesh), clips: [], streams: g.userData.streams as string[] };
  }
  /** The six sides of a cubemap. */
  private cubemap(path: string, sides: string[], how: { min: string; mag: string } | undefined): Promise<THREE.Texture> {
    const nearest = /^NEAREST/.test(how?.mag ?? '');
    const key = `${path}#${nearest}#${sides.join()}`;
    let p = this.cubemaps.get(key);
    if (!p) {
      p = Promise.all(sides.map(async side => {
        const data = side && (await this.cb.bytes(side));
        if (!data) throw new Error(`${path} needs an image for every side`);
        return createImageBitmap(new Blob([data as BlobPart]), { premultiplyAlpha: 'premultiply' });
      })).then(images => {
        const cube = new THREE.CubeTexture(images);
        if (nearest) cube.magFilter = THREE.NearestFilter;
        cube.needsUpdate = true;
        return cube;
      });
      this.cubemaps.set(key, p);
    }
    return p;
  }
  private model(path: string, buffer?: BufferUse): Promise<Model> {
    const key = buffer ? `${path}#${Object.values(buffer).join()}` : path;
    let p = this.models.get(key);
    if (!p && buffer) this.models.set(key, (p = this.buffer(path, buffer)));
    if (!p) {
      p = this.cb.bytes(path).then(async data => {
        if (!data || !/\.gl(b|tf)$/i.test(path)) throw new Error(`Cannot show ${path}`);
        const gltf = await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, '');
        // Animations find what they move by name, also in copies.
        gltf.scene.traverse(o => (o.name ||= o.uuid));
        gltf.scene.updateMatrixWorld(true);
        return { scene: gltf.scene, clips: gltf.animations };
      });
      this.models.set(path, p);
    }
    return p;
  }
  /** Where particles of an emitter come from. */
  private emitter(v: Extract<Visual, { kind: 'emitter' }>) {
    const [x, y, z] = v.size;
    const g = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: 0xe0733d, depthTest: false });
    const loop = (points: number[][]) => {
      const l = new THREE.LineLoop(linePoints(points), mat);
      l.renderOrder = 4000;
      g.add(l);
    };
    const circle = (r: number) => Array.from({ length: 48 }, (_, i) => (i / 24) * Math.PI).map(a => [Math.cos(a) * r, Math.sin(a) * r]);
    if (v.shape === 'box') {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(x, y, z)), mat);
      edges.renderOrder = 4000;
      g.add(edges);
    } else if (v.shape === '2dcone' || v.shape === 'cone') {
      loop([[-x / 2, y], [0, 0], [x / 2, y]]);
      if (v.shape === 'cone') loop(circle(x / 2).map(([a, b]) => [a, y, b]));
    } else {
      loop(circle(x / 2));
      if (v.shape === 'sphere') loop(circle(x / 2).map(([a, b]) => [a, 0, b])), loop(circle(x / 2).map(([a, b]) => [0, a, b]));
    }
    // A handle to click on, as the shape itself can be tiny.
    const dot = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), this.dot);
    dot.renderOrder = 4900;
    g.add(dot);
    return g;
  }
  private dot = new THREE.PointsMaterial({ color: 0xe0733d, size: 8, sizeAttenuation: false, depthTest: false });
  private shape(s: Shape, color: number) {
    const g = new THREE.Group();
    g.userData.shape = s;
    g.userData.color = color;
    const mat = new THREE.LineBasicMaterial({ color, depthTest: false });
    const loop = (pts: number[][]) => {
      const l = new THREE.LineLoop(linePoints(pts), mat);
      l.renderOrder = 4000;
      g.add(l);
    };
    const arc = (r: number, from: number, to: number, dy = 0) =>
      Array.from({ length: 25 }, (_, i) => from + ((to - from) * i) / 24).map(a => [Math.cos(a) * r, Math.sin(a) * r + dy]);
    if (s.type === 'box') {
      const [x, y, z] = [s.data[0] ?? 0, s.data[1] ?? 0, s.data[2] ?? 0];
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(x * 2, y * 2, z * 2)), mat);
      edges.renderOrder = 4000;
      g.add(edges);
    } else {
      const r = s.data[0] ?? 0;
      const h = s.type === 'capsule' ? (s.data[1] ?? 0) / 2 : 0;
      const outline = [...arc(r, 0, Math.PI, h), ...arc(r, Math.PI, Math.PI * 2, -h)];
      loop(outline);
      loop(outline.map(([x, y]) => [0, y, x]));
      loop(arc(r, 0, Math.PI * 2).map(([x, y]) => [x, 0, y]));
    }
    g.position.set(...s.t.p);
    g.quaternion.set(...s.t.r).normalize();
    return g;
  }
  // ---- text and shaders of the project

  /** Whether to draw with the shaders of a material. Those that wait for a script start with the first value to try. */
  private wears(look: Look | undefined) {
    return !!this.cb.program && !!look && (!!look.custom || (!!look.waits && !!this.trials[look.material]));
  }
  /** Values that replace those of a material, only on the screen. */
  trials: Trials = {};
  /** The constants of a material that scripts may set. */
  async constants(path: string, use: Use): Promise<{ list: { name: string; value: number[] }[]; problem?: string }> {
    const m = await this.cb.program?.(path).then(readShaded, () => undefined);
    const seen = new Set<string>();
    if (!m) return { list: [], problem: 'Its shaders cannot be read. Open the material to see why.' };
    const list = m.constants.filter(c => /^USER$/.test(c.type) && !isTime(c.name) && m.shader.uniforms.some(u => u.name === c.name) && !seen.has(c.name) && seen.add(c.name)).map(({ name, value }) => ({ name, value: value.length ? value : [0, 0, 0, 0] }));
    for (const u of unmentioned(m)) if (!seen.has(u.name) && !isTime(u.name) && seen.add(u.name)) list.push({ name: u.name, value: Array.from({ length: 4 * Math.max(1, u.size) }, () => 0) });
    return { list, problem: this.unusable.has(path) ? 'The graphics card does not accept its shaders.' : unfit(m, use, true, use === 'model' ? this.streamsOf.get(path) : undefined) };
  }
  tryConstant(path: string, name: string, value: number[] | undefined) {
    const drawn = [...this.made].filter(m => m.userData.path === path);
    // The first or the last value may change which shaders are used.
    if (!drawn.length || !this.trials[path]) return this.again();
    for (const m of drawn) m.userData.constant(name, value);
    this.render();
  }

  /** The shaders of a material; undefined when they cannot be used here. */
  private program(path: string, use: Use, streams: string[] = []): Promise<Shaded | undefined> {
    const trying = !!this.trials[path];
    const key = path + (use === 'node' ? '' : '#' + use) + (trying ? '#try' : '') + (streams.length ? '#' + streams.join() : '');
    let p = this.shaders.get(key);
    if (!p) {
      p = this.cb.program!(path).then(readShaded).then(m => (this.unusable.has(path) || unfit(m, use, trying, streams) ? undefined : m), () => undefined);
      p.then(m => this.ready.set(key, m));
      this.shaders.set(key, p);
    }
    return p;
  }
  /** The same without waiting: null while they are on their way. */
  private prepared(path: string, use: Use): Shaded | undefined | null {
    const key = `${path}#${use}${this.trials[path] ? '#try' : ''}`;
    if (this.ready.has(key)) return this.ready.get(key);
    const { generation } = this;
    if (!this.shaders.has(key)) void this.program(path, use).then(() => generation === this.generation && this.showParticles());
    return null;
  }
  private shaded(material: THREE.RawShaderMaterial, geometry: THREE.BufferGeometry, path: string, lines = false) {
    const mesh = lines ? (new THREE.LineSegments(geometry, material) as unknown as THREE.Mesh) : new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.onBeforeRender = (_r, _s, camera) => {
      this.drawing = path;
      material.userData.draw(mesh, camera, { time: this.position, pixels: devicePixelRatio / this.worldPerPixel() });
    };
    material.userData.path = path;
    this.made.add(material);
    return mesh;
  }
  /** Sprites, tile maps and GUI nodes with shaders of their own. */
  private shadedMesh(m: Shaded, look: Look, texture: THREE.Texture | null, q: { positions: number[]; uvs: number[]; index: number[] }, mode: string, color?: number[]) {
    const material = shade(m, { textures: () => texture ?? plain(), blend: mode, constants: this.trials[look.material], values: { ...look.values, ...(color && { color }) } });
    return this.shaded(material, shadedGeometry(q.positions, q.uvs, q.index, m.shader), look.material);
  }

  /** Draws the texts of the scene, which wait in a list until all of them are known. */
  private drawTexts() {
    const fonts = new Map<string, TextSpec[]>();
    for (const t of this.texts) fonts.set(t.font.path, [...(fonts.get(t.font.path) ?? []), t]);
    this.texts = [];
    for (const [font, list] of fonts) {
      const names = list.map(t => JSON.stringify(t.item));
      const key = names.join('\n');
      let entry = this.glyphs.get(font);
      const old = entry?.now;
      const known = !!old && names.every(n => old.index.has(n));
      if (!known && entry?.key !== key) {
        const index = new Map(names.map((n, i) => [n, i]));
        const items = [...index.keys()].map(n => JSON.parse(n) as SceneText);
        const next: GlyphEntry = { key, file: list[0].font.file, now: old, next: this.cb.texts!(font, items).then(data => {
          const texts = readTexts(data);
          const glyphs = { texts, textures: glyphTextures(texts), index: new Map(items.map((t, i) => [JSON.stringify(t), i])) };
          if (this.glyphs.get(font) === next) {
            next.now = glyphs;
            if (old) this.trash.push(...old.textures.filter(t => t !== plain()));
          }
          return glyphs;
        }) };
        this.glyphs.set(font, (entry = next));
      }
      const use = (glyphs: Glyphs, exact: boolean) => list.flatMap((t, i) => {
        const m = this.ready.get(t.material + '#text');
        const at = glyphs.index.get(names[i]) ?? (exact ? undefined : glyphs.index.get(this.lastText.get(t.key) ?? ''));
        const geometry = m && at !== undefined ? glyphGeometry(glyphs.texts, at) : undefined;
        if (!m || !geometry) return [];
        const kind = [t.material, font, t.blend, t.depth].join('|');
        let material = kinds.get(kind);
        if (!material) {
          material = shade(m, { textures: s => glyphTexture(glyphs.textures, s), blend: t.blend, cache: [glyphs.texts.cacheWidth, glyphs.texts.cacheHeight] });
          if (t.depth !== undefined) this.stencil(material, t.depth);
          kinds.set(kind, material);
        }
        const mesh = this.shaded(material, geometry, t.material);
        // The centre of an arc is the origin of the node.
        const { arc } = glyphs.texts.items[at!];
        if (arc) this.bent(t, arc);
        else mesh.position.set(-t.pivot[0] * t.item.size[0], -t.pivot[1] * t.item.size[1], 0);
        if (t.order !== undefined) mesh.renderOrder = t.order;
        t.g.add(mesh);
        return [mesh];
      });
      let kinds = new Map<string, THREE.RawShaderMaterial>();
      const settled = list.every(t => this.ready.has(t.material + '#text'));
      if (known && settled) use(old, true);
      else if (entry) {
        // Until the new glyphs arrive, the old ones are better than a gap.
        const before = old && settled ? use(old, false) : [];
        const generation = this.generation;
        this.loading++;
        Promise.all([known ? old : entry.next, ...list.map(t => this.program(t.material, 'text'))]).then(([glyphs]) => {
          if (generation !== this.generation) return;
          for (const m of before) (m.removeFromParent(), m.geometry.dispose());
          kinds = new Map();
          use(glyphs, true);
          const lost = list.filter(t => !this.ready.get(t.material + '#text'));
          if (lost.length) this.approximate(lost, 'The shaders of its material cannot be used');
          else this.cb.textProblem?.(undefined);
        }).catch((e: Error) => {
          this.glyphs.delete(font);
          if (generation !== this.generation) return;
          for (const m of before) (m.removeFromParent(), m.geometry.dispose());
          this.approximate(list, e.message);
        }).finally(() => {
          this.loading--;
          this.maybeFrame();
          this.render();
        });
      }
      list.forEach((t, i) => this.lastText.set(t.key, names[i]));
    }
  }
  /** Selecting and clicking a text on an arc goes by what the arc covers, not by the size of the node. */
  private bent(t: TextSpec, arc: [number, number, number, number]) {
    this.arcs.set(t.key, arc);
    const box = t.g.children.find(c => c.userData.box) as THREE.Mesh | undefined;
    if (!box) return;
    const [l, b, r, top] = arc;
    box.geometry.dispose();
    box.geometry = new THREE.PlaneGeometry(Math.max(1, r - l), Math.max(1, top - b));
    box.position.set((l + r) / 2, (b + top) / 2, 0);
  }
  /** Text drawn by the browser, for when Defold cannot help. */
  private approximate(list: TextSpec[], why: string) {
    this.cb.textProblem?.(why);
    for (const { g, font, item, order, depth } of list)
      this.load(g, this.font(font.file), family => {
        const [face, outline] = item.colors;
        const m = textMesh({
          text: item.text, family, size: font.vector ? item.fontSize : font.size, leading: item.leading, tracking: item.tracking, pivot: item.pivot,
          color: [...face.slice(0, 3), face[3] * font.alpha], ...(item.lineBreak && { width: item.size[0] }),
          ...(font.outlineWidth > 0 && { outline: { width: font.outlineWidth, color: [...outline.slice(0, 3), outline[3] * font.outlineAlpha] } }),
        });
        m.frustumCulled = false;
        if (order !== undefined) m.renderOrder = order;
        if (depth !== undefined) this.stencil(m.material as THREE.Material, depth);
        g.add(m);
      });
  }
  private addLabel(g: THREE.Group, v: Extract<Visual, { kind: 'label' }>) {
    const pivot = pivotOf(v.pivot);
    const [w, hh] = v.size;
    // Clicks anywhere in the box count, not only those on a letter.
    const box = new THREE.Mesh(new THREE.PlaneGeometry(Math.max(1, w), Math.max(1, hh)), new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
    box.position.set((0.5 - pivot[0]) * w, (0.5 - pivot[1]) * hh, 0);
    box.userData.box = true;
    box.userData.ownMaterial = true;
    g.add(box);
    if (!v.text) return;
    const alpha = v.color[3];
    this.texts.push({
      g, key: (g.userData.node as SceneNode).key, font: v.font, material: v.material || v.font.material, blend: v.blend, pivot,
      item: { text: v.text, size: v.size, lineBreak: v.lineBreak, leading: v.leading, tracking: v.tracking, fontSize: v.fontSize, ...(v.arc && { arc: v.arc }), pivot: v.pivot, colors: [v.color, ...[v.outline, v.shadow].map(c => [...c.slice(0, 3), c[3] * alpha])] },
    });
  }
  /** Loads a project font and returns the CSS family to draw with. */
  private font(file?: string): Promise<string> {
    if (!file) return Promise.resolve('sans-serif');
    let p = this.fonts.get(file);
    if (!p) {
      const family = `defold-${++fontCount}`;
      p = this.cb.bytes(file).then(async data => {
        if (!data) return 'sans-serif';
        const face = new FontFace(family, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
        document.fonts.add(await face.load());
        return `"${family}", sans-serif`;
      }).catch(() => 'sans-serif');
      this.fonts.set(file, p);
    }
    return p;
  }

  // ---- GUI ---------------------------------------------------------------

  private stencil(m: THREE.Material, depth: number) {
    Object.assign(m, { stencilWrite: true, stencilRef: depth, stencilFunc: THREE.EqualStencilFunc, stencilFail: THREE.KeepStencilOp, stencilZFail: THREE.KeepStencilOp, stencilZPass: THREE.KeepStencilOp });
    return m;
  }
  private guiMaterial(v: GuiVisual, map: THREE.Texture | null, depth: number) {
    const m = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: v.alpha, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
    m.color.setRGB(...v.color, THREE.SRGBColorSpace);
    this.blend(m, v.blend);
    return this.stencil(m, depth);
  }
  /** Geometry of a node, once the size of its texture is known. */
  private guiGeometry(v: GuiVisual, image?: Loaded) {
    const plain = { image: '' };
    const frame = { ...(v.frame ?? plain), pivot: v.pivot };
    const [w, h] = image ? [image.w, image.h] : [1, 1];
    if (!v.pie) {
      const q = layoutFrame(frame, w, h, v.size, v.slice9);
      return { ...q, size: v.size ?? naturalSize(frame, w, h) };
    }
    const size = v.size ?? naturalSize(frame, w, h);
    // Corners of the frame on the page, to map the pie into it.
    const { uvs } = layoutFrame({ ...frame, polygon: undefined }, w, h, size);
    const [ax, ay, bx, by, cx, cy] = uvs;
    return { ...layoutPie(size, v.pivot, v.pie, (u, t) => [ax + (bx - ax) * u + (cx - ax) * (1 - t), ay + (by - ay) * u + (cy - ay) * (1 - t)]), size };
  }

  // ---- Spine

  /** Every combination of skins is a skeleton with poses of its own, megabytes each. Those of the last few scenes stay, to go back and forth. */
  private dropSpines() {
    for (const [key, shown] of this.lastSpines) if (this.generation - shown > 2) {
      this.lastSpines.delete(key);
      this.skeletons.delete(key);
      this.bakes.delete(key);
    }
  }
  private skeleton({ json: path, skin, marks }: SpineInfo): Promise<Skeleton> {
    const key = JSON.stringify([path, mixOf(skin).length > 1 && skin, !!marks]);
    this.lastSpines.set(key, this.generation);
    let p = this.skeletons.get(key);
    if (!p) {
      p = this.cb.bytes(path).then(data => {
        if (!data) throw new Error(`File not found: ${path}`);
        return skeletonOf(variant(path, data, { skin, marks }));
      });
      this.skeletons.set(key, p);
    }
    return p;
  }
  /** Adds a skeleton to a node. `mask` draws its shape into the stencil buffer instead of the picture. */
  private addSpine(g: THREE.Group, info: SpineInfo, look: { tint: number[]; blend: string; order?: number; key?: string; prepare?: (m: THREE.Material) => void; mask?: () => THREE.Material; gui?: boolean; dress?: Look }) {
    if (info.animation) this.animated = true;
    const { dress } = look;
    if (dress?.moves && this.wears(dress)) this.animated = this.moving = true;
    let own: Shaded | undefined;
    const image = (path: string) => this.image(path, { nearest: dress?.nearest, flip: !!own });
    const generation = this.generation;
    const dressed = JSON.stringify(['poses', info.json, info.skin, info.marks]);
    this.lastSpines.set(dressed, generation);
    let bakes = this.bakes.get(dressed);
    if (!bakes) this.bakes.set(dressed, (bakes = new Map()));
    const bake = (view: SpineView, skeleton: Skeleton, all: boolean) => {
      // Long animations get fewer frames; the view blends between them.
      const fps = all ? Math.min(30, 600 / (view.duration || 1)) : 30;
      const frames = all ? Math.max(2, Math.round(view.duration * fps)) : 1;
      const key = JSON.stringify([info.animation, frames]);
      let p = bakes.get(key);
      if (!p) {
        const names = regions(skeleton);
        // A skeleton without a default skin has nothing by that name.
        const skin = skeleton.skins.has(info.skin) ? info.skin : '';
        p = this.cb.spine({ json: info.json, names, skin, ...(info.marks && { marks: true }), animation: info.animation, fps, frames }).then(data => readBake(data, names));
        bakes.set(key, p);
        p.then(() => this.cb.spineProblem(undefined), e => this.cb.spineProblem((e as Error).message));
      }
      p.then(b => {
        if (generation !== this.generation) return;
        view.use(b);
        this.render();
      }, () => {});
    };
    let shape: Skeleton;
    const ready = this.skeleton(info).then(async skeleton => {
      shape = skeleton;
      if (this.wears(dress)) own = await this.program(dress!.material, 'spine');
      const view = new SpineView(skeleton, info, {
        tint: own || !dress?.tint ? look.tint : look.tint.map((v, i) => v * dress.tint![i]), blend: look.blend,
        dark: !look.gui, raw: !!own,
        material: (map, blend, dark) => {
          if (look.mask) return look.mask();
          if (own) {
            const m = shade(own, { textures: () => map ?? plain(), blend, constants: this.trials[dress!.material], values: dress!.values });
            m.userData.path = dress!.material;
            this.made.add(m);
            look.prepare?.(m);
            return m;
          }
          const m = new THREE.MeshBasicMaterial({ map, vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
          this.blend(m, blend);
          if (dark) secondColor(m);
          look.prepare?.(m);
          return m;
        },
        image: path => {
          const known = this.loaded.get(path + (dress?.nearest ? '#nearest' : '') + (own ? '#flip' : ''));
          if (!known) void image(path).then(() => generation === this.generation && (view.refresh(), this.render()), () => {});
          return known;
        },
      });
      // Everything visible at first appears at once.
      const first = new Set(view.parts(0).flatMap(p => info.frames[p.region]?.image ?? []));
      await Promise.all([...first].map(p => image(p).catch(() => undefined)));
      return view;
    });
    this.load(g, ready, view => {
      view.update(this.position);
      if (look.order !== undefined) view.mesh.renderOrder = look.order;
      if (own) view.mesh.onBeforeRender = (_r, _s, camera, _g, m) => {
        this.drawing = dress!.material;
        m.userData.draw?.(view.mesh, camera, { time: this.position, pixels: devicePixelRatio / this.worldPerPixel() });
      };
      const entry = { view, key: look.key, bake: (all: boolean) => bake(view, shape, all) };
      this.spines.push(entry);
      g.add(view.mesh);
      if (info.marks && !look.mask) {
        const bones = new BoneView(view, shape);
        const entry = { bones, key: look.key };
        this.boneViews.push(entry);
        this.showBones(entry);
        g.add(bones.object);
        view.refresh();
      }
      entry.bake((this.playing || this.position > 0) && view.duration > 0);
    });
  }
  /** Particles show only while playing; an icon stands for them otherwise. */
  private addParticles(g: THREE.Object3D, info: ParticleInfo, look: { tint: number[]; order?: number; icon?: string; prepare?: (m: THREE.Material) => void; plain?: boolean }) {
    this.animated = true;
    const generation = this.generation;
    const view = new ParticleView(info, {
      tint: look.tint,
      hidden: key => info === this.effect && this.hidden.has(key),
      material: (map, blend, dress) => {
        if (!look.plain && this.wears(dress)) {
          const shaded = this.prepared(dress!.material, 'particles');
          if (shaded === null) return undefined;
          if (shaded) {
            const m = shade(shaded, { textures: () => map ?? plain(), blend, constants: this.trials[dress!.material], values: dress!.values });
            m.userData.path = dress!.material;
            this.made.add(m);
            return m;
          }
        }
        const m = new THREE.MeshBasicMaterial({ map, vertexColors: true, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true });
        this.blend(m, blend);
        if (!look.plain && dress?.tint) {
          m.color.setRGB(dress.tint[0], dress.tint[1], dress.tint[2], THREE.SRGBColorSpace);
          m.opacity = dress.tint[3];
        }
        // The colors of particles are the ones on the screen, as the shaders of the project want them.
        m.onBeforeCompile = s => {
          s.vertexShader = s.vertexShader.replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb = mix(pow((vColor.rgb + 0.055) / 1.055, vec3(2.4)), vColor.rgb / 12.92, vec3(lessThanEqual(vColor.rgb, vec3(0.04045))));');
        };
        m.customProgramCacheKey = () => 'particles';
        look.prepare?.(m);
        return m;
      },
      image: (path, dress) => {
        const own = !look.plain && this.wears(dress) ? this.prepared(dress!.material, 'particles') : undefined;
        if (own === null) return undefined;
        const how = { nearest: !look.plain && !!dress?.nearest, flip: !!own };
        const image = this.loaded.get(path + (how.nearest ? '#nearest' : '') + (how.flip ? '#flip' : ''));
        if (!image) void this.image(path, how).then(() => generation === this.generation && this.showParticles(), () => {});
        return image;
      },
    });
    if (look.order !== undefined) view.mesh.renderOrder = look.order;
    view.mesh.onBeforeRender = (_r, _s, camera, _g, m) => {
      if (!m.userData.draw) return;
      this.drawing = m.userData.path as string;
      m.userData.draw(view.mesh, camera, { time: this.position, pixels: devicePixelRatio / this.worldPerPixel() });
    };
    g.add(view.mesh);
    let icon: THREE.Points | undefined;
    if (look.icon) {
      icon = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), this.icon(look.icon));
      icon.renderOrder = 5000;
      icon.visible = !this.playing;
      g.add(icon);
    }
    this.particles.push({ view, icon });
  }
  /** Keeps one simulation for every file on screen. A changed file goes on at the same moment. */
  private updateStreams() {
    const old = this.streams;
    this.streams = new Map();
    if (!this.playing && !this.frozen) return;
    if (!this.particles.length) this.cb.particleProblem(undefined);
    for (const { view } of this.particles) {
      const { path, version } = view.info;
      if (this.streams.has(path)) continue;
      const was = old.get(path);
      const stream: ParticleStream = was?.version === version ? was.stream
        : new ParticleStream(path, this.cb.particles, e => this.streams.get(path)?.stream === stream && this.cb.particleProblem(e?.message),
          () => !this.playing && this.streams.get(path)?.stream === stream && this.showParticles(), was?.stream.position);
      this.streams.set(path, { version, stream });
    }
    for (const { view } of this.particles) view.update(this.streams.get(view.info.path)?.stream.now());
  }

  private showParticles() {
    for (const { view } of this.particles) view.update(this.streams.get(view.info.path)?.stream.now());
    this.render();
  }
  /** Stops particles at a moment, in seconds. At zero there is nothing to see. */
  scrub(seconds: number) {
    this.playing = false;
    const was = this.frozen;
    this.frozen = seconds > 0;
    if (!this.frozen) this.streams.clear();
    else if (!was && !this.streams.size) this.updateStreams();
    for (const { stream } of this.streams.values()) stream.seek(seconds * FPS);
    this.showParticles();
  }

  get isPlaying() {
    return this.playing;
  }
  get time() {
    return this.position;
  }
  /** Highlights a bone, where bones are shown. */
  selectBone(name: string | undefined) {
    this.bone = name;
    this.boneViews.forEach(b => this.showBones(b));
    this.render();
  }
  /** In a GUI they would cover the picture: they show when one of them is selected. */
  private showBones({ bones, key }: { bones: BoneView; key?: string }) {
    if (key === undefined) return bones.select(this.bone);
    const inside = this.selection.filter(k => k.startsWith(key + '/')).pop();
    bones.object.visible = !!this.gui && inside !== undefined;
    bones.select(inside?.slice(key.length + 1));
  }
  /** Starts over; for what is shown next. */
  rewind() {
    this.position = 0;
  }
  /** Shows one moment. */
  seek(time: number) {
    this.position = time;
    for (const { view, bake } of this.spines) {
      if (view.duration) bake(true);
      view.update(time);
    }
    this.cb.time?.(time);
    this.render();
  }

  /** Plays all animations. Nothing is redrawn while they stand still. */
  togglePlay(): boolean {
    this.playing = !this.playing;
    this.frozen = false;
    if (this.playing) for (const s of this.spines) if (s.view.duration) s.bake(true);
    if (this.playing) for (const f of this.flips) f.prepare();
    for (const { icon } of this.particles) if (icon) icon.visible = !this.playing;
    this.updateStreams();
    let last = performance.now();
    const tick = () => {
      if (!this.playing) return;
      const moving = this.spines.filter(s => s.view.duration);
      const now = performance.now();
      // A page in the background gets no frames; it goes on where it stopped.
      const passed = Math.min(0.1, (now - last) / 1000);
      this.position += passed * this.speed;
      if (this.hold && moving.length) this.position %= moving[0].view.duration;
      for (const { view } of moving) view.update(this.position);
      for (const { stream } of this.streams.values()) stream.advance(passed);
      const own = this.effect && this.streams.get(this.effect.path);
      this.cb.time?.(own ? own.stream.position / FPS : this.position);
      last = now;
      let turned = false;
      for (const f of this.flips) turned = f.update(this.position) || turned;
      for (const { view } of this.particles) view.update(this.streams.get(view.info.path)?.stream.now());
      if (moving.length || this.particles.length || this.moving || turned) this.render();
      requestAnimationFrame(tick);
    };
    if (this.playing) tick();
    else {
      if (!this.hold) this.position = 0;
      for (const { view } of this.spines) view.update(this.position);
      for (const { view } of this.particles) view.update(undefined);
      for (const f of this.flips) f.update();
      if (this.effect) this.cb.time?.(0);
      this.render();
    }
    return this.playing;
  }

  private blend(m: THREE.Material, mode: string) {
    if (/ADD/.test(mode)) m.blending = THREE.AdditiveBlending;
    else if (mode === 'MULT' || mode === 'SCREEN')
      Object.assign(m, { blending: THREE.CustomBlending, premultipliedAlpha: true, ...(mode === 'MULT' ? { blendSrc: THREE.DstColorFactor, blendDst: THREE.OneMinusSrcAlphaFactor } : { blendSrc: THREE.OneMinusDstColorFactor, blendDst: THREE.OneFactor }) });
  }

  private buildGuiNode(g: THREE.Group, node: SceneNode, v: GuiVisual) {
    const steps = this.steps.get(node.key) ?? [];
    if (v.size && v.shape !== 'spine') this.sizes.set(node.key, v.size);
    if (node.error || v.shape === 'icon') {
      const icon = new THREE.Points(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3()]), this.icon(node.error ? 'error' : node.type === 'spine' ? 'spinemodel' : node.type));
      icon.renderOrder = OVERLAY - 1;
      g.add(icon);
    }
    if (v.particles) {
      const at = steps.find(s => s.step === 'draw');
      if (at) this.addParticles(g, v.particles, { tint: [...v.color, v.alpha], order: at.order, prepare: m => this.stencil(m, at.depth), plain: true });
    }
    if (v.shape === 'none' || v.shape === 'icon') return;
    const mask = (depth: number, up: boolean) => {
      const m = this.stencil(new THREE.MeshBasicMaterial({ colorWrite: false, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true }), depth);
      m.stencilZPass = up ? THREE.IncrementStencilOp : THREE.DecrementStencilOp;
      return m;
    };
    const cover = (material: THREE.Material, order: number, into?: THREE.Object3D[]) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2e6, 2e6), material);
      m.renderOrder = order;
      m.userData.ownMaterial = true;
      m.frustumCulled = false;
      into ? into.push(m) : g.add(m);
    };
    /** Turns the steps of a clipping node into stencil passes; `shape` draws the node itself. */
    const passes = (shape: (material: () => THREE.Material, order: number) => void, into?: THREE.Object3D[]) => {
      for (const { order, step, depth, inverted } of steps) {
        if (step === 'draw') continue;
        if (!inverted) shape(() => mask(step === 'mask' ? depth : depth + 1, step === 'mask'), order);
        else if (step === 'mask') {
          // Let everything in, then take the shape out again.
          cover(mask(depth, true), order, into);
          shape(() => mask(depth + 1, false), order + this.gap / 2);
        } else cover(mask(depth + 1, false), order, into);
      }
    };
    if (v.spine) {
      const { spine } = v;
      const at = steps.find(s => s.step === 'draw');
      if (at) this.addSpine(g, spine, { tint: [...v.color, v.alpha], blend: v.blend, order: at.order, key: node.key, gui: true, dress: v.look, prepare: m => this.stencil(m, at.depth) });
      passes((material, order) => this.addSpine(g, spine, { tint: [1, 1, 1, 1], blend: 'ALPHA', order, key: node.key, mask: material }));
      return;
    }
    const paint = (image?: Loaded, shaded?: Shaded, frame = v.frame): Picture => {
      const objects: THREE.Object3D[] = [];
      const geometry = this.guiGeometry({ ...v, frame }, image);
      const add = (material: THREE.Material, order: number) => {
        const m = this.mesh(geometry.positions, geometry.uvs, geometry.index, material);
        m.renderOrder = order;
        m.userData.ownMaterial = true;
        m.frustumCulled = false;
        objects.push(m);
      };
      for (const s of steps) if (s.step === 'draw' && shaded) {
        const m = this.shadedMesh(shaded, v.look!, image?.texture ?? null, geometry, v.blend, [...v.color, v.alpha]);
        this.stencil(m.material as THREE.Material, s.depth);
        m.renderOrder = s.order;
        objects.push(m);
      } else if (s.step === 'draw' && v.shape !== 'text') add(this.guiMaterial(v, image?.texture ?? null, s.depth), s.order);
      passes((material, order) => add(material(), order), objects);
      return { objects, size: geometry.size as [number, number] };
    };
    const put = ({ objects, size }: Picture) => {
      if (objects.length) g.add(...objects);
      this.sizes.set(node.key, size!);
    };
    if (v.frame) this.addPicture(g, v, async at => {
      const { frame } = at ?? v;
      const image = await this.dressed(frame!.image, v.look);
      return paint(image, image.shaded, frame);
    }, node.key);
    else if (this.wears(v.look) && v.shape !== 'text') this.load(g, this.program(v.look!.material, 'node'), shaded => put(paint(undefined, shaded)));
    else put(paint());
    const draw = steps.find(s => s.step === 'draw');
    if (v.text && draw && v.text.value) {
      const { text } = v;
      const [r, green, blue] = v.color;
      this.texts.push({
        g, key: node.key, font: text.font, material: v.look?.material || text.font.material, blend: v.blend, order: draw.order, depth: draw.depth, pivot: v.pivot,
        item: {
          text: text.value, size: v.size ?? [0, 0], lineBreak: text.lineBreak, leading: text.leading, tracking: text.tracking, fontSize: text.fontSize, ...(text.arc && { arc: text.arc }), pivot: text.pivot,
          colors: [[r, green, blue, v.alpha], [...text.outline.slice(0, 3), text.outline[3] * v.alpha], [...text.shadow.slice(0, 3), text.shadow[3] * v.alpha]],
        },
      });
    }
  }
  /** Left, bottom, right, top of a GUI node in its own space. */
  private rect(key: string): [number, number, number, number] | undefined {
    const arc = this.arcs.get(key);
    if (arc) return arc;
    const v = (this.groups.get(key)?.userData.node as SceneNode | undefined)?.visual;
    const size = this.sizes.get(key);
    if (v?.kind !== 'gui' || !size) return this.spines.find(s => s.key === key)?.view.bounds;
    const [l, b] = [-v.pivot[0] * size[0], -v.pivot[1] * size[1]];
    return [l, b, l + size[0], b + size[1]];
  }
  /** Corners of a GUI node in its own space, counterclockwise from the bottom left. */
  private corners(key: string): THREE.Vector3[] | undefined {
    const v = (this.groups.get(key)?.userData.node as SceneNode | undefined)?.visual;
    if (v?.kind === 'emitter') {
      if (this.tool !== 'size') return undefined;
      const [x, y] = [v.size[0] / 2, isCone(v) || v.shape === 'box' ? v.size[1] : v.size[0]];
      const [b, t] = isCone(v) ? [0, y] : [-y / 2, y / 2];
      return [[-x, b], [x, b], [x, t], [-x, t]].map(p => new THREE.Vector3(p[0], p[1], 0));
    }
    const rect = this.rect(key);
    if (v?.kind !== 'gui' || !rect) return undefined;
    const [l, b, r, t] = rect;
    return [[l, b], [r, b], [r, t], [l, t]].map(([x, y]) => new THREE.Vector3(x, y, 0));
  }
  private pointer(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
  }
  /** The pointer in the plane of a node. */
  private local(e: PointerEvent, matrix: THREE.Matrix4): THREE.Vector3 | undefined {
    if (Math.abs(matrix.determinant()) < 1e-12) return undefined;
    const p = new THREE.Vector3(this.pointer(e).x, this.pointer(e).y, 0).unproject(this.camera);
    return p.applyMatrix4(matrix.clone().invert());
  }
  private pickGui(e: PointerEvent) {
    const order = new Map([...this.steps].flatMap(([k, list]) => list.filter(s => s.step === 'draw').map(s => [k, s.order] as const)));
    const hits: { node: SceneNode; rank: number }[] = [];
    for (const [key, g] of this.groups) {
      const node = g.userData.node as SceneNode;
      const [rect, v] = [this.rect(key), node.visual];
      if (v?.kind !== 'gui' || !node.path || !this.shownInView(g)) continue;
      const p = this.local(e, g.matrixWorld);
      if (!p) continue;
      const icon = v.shape === 'icon' && new THREE.Vector3().setFromMatrixPosition(g.matrixWorld).project(this.camera).sub(new THREE.Vector3(this.pointer(e).x, this.pointer(e).y, 0)).multiply(new THREE.Vector3(this.width / 2, this.height / 2, 0)).length() < 12;
      const inside = rect && rect[2] > rect[0] && rect[3] > rect[1] && p.x >= rect[0] && p.x <= rect[2] && p.y >= rect[1] && p.y <= rect[3];
      if (!icon && !inside) continue;
      const at = order.get(key);
      // What can be seen comes first, then containers, the smallest one on top.
      const seen = icon || (at !== undefined && v.alpha > 0.01);
      if (at === undefined && !this.steps.has(key) && !icon) continue;
      hits.push({ node, rank: seen ? 1e6 + (at ?? 1e6) : rect ? -((rect[2] - rect[0]) * (rect[3] - rect[1])) / 1e6 : 0 });
    }
    hits.sort((a, b) => b.rank - a.rank);
    const list = hits.map(h => this.templateFor(h.node)).filter((n, i, all) => all.indexOf(n) === i);
    // Clicking the same spot again reaches what lies below.
    const same = this.lastClick && Math.hypot(e.clientX - this.lastClick[0], e.clientY - this.lastClick[1]) < 4;
    this.lastClick = [e.clientX, e.clientY];
    const now = same ? list.findIndex(n => this.selection.includes(n.key)) : -1;
    this.cb.select(list[now < 0 ? 0 : (now + 1) % list.length]?.key ?? null, e.shiftKey || e.metaKey || e.ctrlKey);
  }
  /** Nodes of a template are reached by clicking again inside the selected template. */
  private templateFor(node: SceneNode): SceneNode {
    if (!node.inherited) return node;
    const inside = this.selection.some(k => {
      const n = this.groups.get(k)?.userData.node as SceneNode | undefined;
      return n && (n.type === 'template' || n.inherited) && node.key.split('/')[1] === k.split('/')[1];
    });
    return inside ? node : ((this.groups.get('/' + node.key.split('/')[1])?.userData.node as SceneNode | undefined) ?? node);
  }

  // ---- resizing GUI nodes, emitters and collision shapes

  private sizable(): THREE.Group | undefined {
    const g = this.selection.length === 1 ? this.groups.get(this.selection[0]) : undefined;
    const node = g?.userData.node as SceneNode | undefined;
    const kind = node?.visual?.kind;
    const fits = kind === 'emitter' ? !this.is3d : kind === 'shapes' ? !this.is3d && !node!.resource && !node!.inherited : node?.visual?.kind === 'gui' && ['box', 'pie', 'text'].includes(node.visual.shape) && !this.arcs.has(node.key);
    return this.tool === 'size' && !this.readonly && !this.screen && node?.path && fits ? g : undefined;
  }
  private handlePoints(corners: THREE.Vector3[]): { x: number; y: number; at: THREE.Vector3 }[] {
    const [a, , c] = corners;
    return [-1, 0, 1].flatMap(x => [-1, 0, 1].flatMap(y => (x || y ? [{ x, y, at: new THREE.Vector3(a.x + ((c.x - a.x) * (x + 1)) / 2, a.y + ((c.y - a.y) * (y + 1)) / 2, 0) }] : [])));
  }
  private shapesOf(g: THREE.Group): THREE.Object3D[] {
    return g.children.filter(o => o.userData.shape);
  }
  private shapeCorners(s: Shape): THREE.Vector3[] {
    const [x, y] = shapeHalf(s);
    return [[-x, -y], [x, -y], [x, y], [-x, y]].map(p => new THREE.Vector3(p[0], p[1], 0));
  }
  private grab(e: PointerEvent): boolean {
    const g = this.sizable();
    if (!g) return false;
    const node = g.userData.node as SceneNode;
    const own = this.corners(node.key);
    const frames: { matrix: THREE.Matrix4; corners: THREE.Vector3[]; object?: THREE.Object3D }[] =
      node.visual?.kind === 'shapes' ? this.shapesOf(g).map(object => ({ matrix: object.matrixWorld, corners: this.shapeCorners(object.userData.shape as Shape), object })) : own ? [{ matrix: g.matrixWorld, corners: own }] : [];
    if (!frames.length) return false;
    const p = this.pointer(e);
    const near = frames
      .flatMap(f => this.handlePoints(f.corners).map(h => ({ f, h })))
      .map(({ f, h }) => ({ f, h, d: h.at.clone().applyMatrix4(f.matrix).project(this.camera).sub(new THREE.Vector3(p.x, p.y, 0)).multiply(new THREE.Vector3(this.width / 2, this.height / 2, 0)).length() }))
      .sort((a, b) => a.d - b.d)[0];
    if (near.d > 9) return false;
    const { corners, object } = near.f;
    const was = object?.userData.shape as Shape | undefined;
    this.resizing = { g, x: near.h.x, y: near.h.y, corners, now: corners, ...(object && was && { shape: { object, was, now: was } }) };
    this.orbit.enabled = false;
    this.canvas.setPointerCapture(e.pointerId);
    return true;
  }
  private dragSize(e: PointerEvent) {
    const r = this.resizing!;
    if (r.shape) return this.dragShape(e, r.x, r.y, r.shape);
    const p = this.local(e, r.g.matrixWorld);
    if (!p) return;
    const step = this.snaps(e.shiftKey) ? this.moveStep() : 1;
    const v = (r.g.userData.node as SceneNode).visual;
    if (v?.kind === 'emitter') {
      // Emitters grow around their place, a cone from its tip. Circles stay round.
      const round = (n: number) => Math.max(0, Math.round(n / step) * step);
      const [, , was] = r.corners;
      const flat = isCone(v) || v.shape === 'box';
      let x = r.x ? round(Math.abs(p.x) * 2) / 2 : was.x;
      let t = !r.y ? was.y : isCone(v) ? round(p.y) : round(Math.abs(p.y) * 2) / 2;
      if (!flat) x = t = !r.x ? t : !r.y ? x : round(Math.hypot(p.x, p.y) * Math.SQRT2) / 2;
      const b = isCone(v) ? 0 : -t;
      r.now = [[-x, b], [x, b], [x, t], [-x, t]].map(q => new THREE.Vector3(q[0], q[1], 0));
      return this.render();
    }
    const [a, , c] = r.corners;
    let [x0, y0, x1, y1] = [a.x, a.y, c.x, c.y];
    const fit = (fixed: number, v: number, sign: number) => fixed + sign * Math.max(0, Math.round((sign * (v - fixed)) / step) * step);
    if (r.x > 0) x1 = fit(x0, p.x, 1);
    if (r.x < 0) x0 = fit(x1, p.x, -1);
    if (r.y > 0) y1 = fit(y0, p.y, 1);
    if (r.y < 0) y0 = fit(y1, p.y, -1);
    r.now = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => new THREE.Vector3(x, y, 0));
    this.render();
  }
  /** Shapes grow around their middle, as in Defold. With Alt the other side of a box stays in place. */
  private dragShape(e: PointerEvent, hx: number, hy: number, r: { object: THREE.Object3D; was: Shape; now: Shape }) {
    const { was } = r;
    const place = new THREE.Matrix4().compose(new THREE.Vector3(...was.t.p), new THREE.Quaternion(...was.t.r).normalize(), new THREE.Vector3(1, 1, 1));
    const p = this.local(e, r.object.parent!.matrixWorld.clone().multiply(place));
    if (!p) return;
    const step = this.snaps(e.shiftKey) ? this.moveStep() : 10 ** Math.min(0, Math.ceil(Math.log10(this.worldPerPixel())));
    const round = (n: number) => Math.max(step, Math.round(n / step) * step);
    const half = shapeHalf(was);
    const oneSide = e.altKey && was.type === 'box';
    const middle = [0, 0];
    const side = (v: number, sign: number, i: number) => {
      if (!sign) return null;
      if (!oneSide) return round(Math.abs(v) * 2) / 2;
      const size = round(sign * v + half[i]);
      middle[i] = sign * (size / 2 - half[i]);
      return size / 2;
    };
    const [x, y] = was.type === 'sphere' && hx && hy ? [round(Math.hypot(p.x, p.y) * Math.SQRT2) / 2, null] : [side(p.x, hx, 0), side(p.y, hy, 1)];
    const at = new THREE.Vector3(middle[0], middle[1], 0).applyMatrix4(place).toArray();
    r.now = { ...was, data: shapeData(was, x, y), t: { ...was.t, p: oneSide ? at : was.t.p } };
    const { parent } = r.object;
    this.dropShape(r.object);
    r.object = this.shape(r.now, r.object.userData.color as number);
    parent!.add(r.object);
    this.render();
  }
  private dropShape(o: THREE.Object3D) {
    o.removeFromParent();
    o.traverse(c => {
      const l = c as THREE.LineSegments;
      l.geometry?.dispose();
      (l.material as THREE.Material | undefined)?.dispose();
    });
  }
  private endSize() {
    const { g, now, corners, shape } = this.resizing!;
    this.resizing = undefined;
    this.orbit.enabled = true;
    const node = g.userData.node as SceneNode;
    if (shape) {
      const ops = resizeShape(node.path!, shape.was, shape.now.data, shape.now.t.p);
      if (ops.length) this.cb.edit(ops);
      return this.render();
    }
    if (node.visual?.kind === 'emitter') {
      const [w, h] = [now[1].x - now[0].x, now[2].y - now[1].y];
      const [ow, oh] = [corners[1].x - corners[0].x, corners[2].y - corners[1].y];
      const both = isCone(node.visual) || node.visual.shape === 'box';
      const size = { ...(Math.abs(w - ow) > 1e-6 && { X: w }), ...(both && Math.abs(h - oh) > 1e-6 && { Y: h }) };
      if (Object.keys(size).length) this.cb.resizeEmitter?.(node.path!, size);
      return this.render();
    }
    const v = node.visual as GuiVisual;
    const path = node.path!;
    const [a, , c] = now;
    const size = [c.x - a.x, c.y - a.y];
    const tidy = (n: number) => Number(n.toFixed(3)) + 0;
    if (now === corners || (Math.abs(size[0] - (corners[2].x - corners[0].x)) < 1e-6 && Math.abs(size[1] - (corners[2].y - corners[0].y)) < 1e-6)) return this.render();
    // The node sits at its pivot, which moves when the opposite edge stays in place.
    const at = new THREE.Vector3(a.x + v.pivot[0] * size[0], a.y + v.pivot[1] * size[1], 0).applyMatrix4(g.matrix);
    this.cb.edit([
      ...(v.size ? [] : [{ op: 'set', path, names: ['size_mode'], value: 'SIZE_MODE_MANUAL' } as Op]),
      ...['x', 'y'].flatMap((k, i): Op[] => [{ op: 'set', path, names: ['size', k], value: tidy(size[i]) }]),
      ...['x', 'y'].flatMap((k, i): Op[] => (Math.abs(at.getComponent(i) - node.t.p[i]) > 1e-4 ? [{ op: 'set', path, names: ['position', k], value: tidy(at.getComponent(i)) }] : [])),
    ]);
  }

  // ---- comparing versions

  getView(): View | undefined {
    return this.is3d || !this.framed ? undefined : { x: this.orbit.target.x, y: this.orbit.target.y, zoom: this.ortho.zoom };
  }
  /** Moves the camera without telling the other side about it. */
  setView(v: View) {
    if (this.is3d) return;
    this.framed = true;
    this.shown = JSON.stringify(v);
    this.ortho.zoom = v.zoom;
    this.orbit.target.set(v.x, v.y, 0);
    this.ortho.position.set(v.x, v.y, 100000);
    this.ortho.updateProjectionMatrix();
    this.render();
  }
  /** Hides nodes, with everything below them, in the view only. */
  setHidden(keys: Set<string>) {
    this.hidden = keys;
    for (const [k, g] of this.groups) g.visible = !keys.has(k);
    this.render();
  }
  private hidden = new Set<string>();
  private shownInView(g: THREE.Object3D): boolean {
    for (let o: THREE.Object3D | null = g; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  setChanges(changes: Record<string, Change> | null) {
    this.changes = changes ?? {};
    this.render();
  }

  // ---- selection and dragging --------------------------------------------

  setSelection(keys: string[]) {
    this.selection = keys;
    const main = keys.length ? this.groups.get(keys[keys.length - 1]) : undefined;
    if (main && !this.readonly && !this.screen && this.tool !== 'size' && (main.userData.node as SceneNode).path) this.gizmo.attach(main);
    else this.gizmo.detach();
    this.boneViews.forEach(b => b.key !== undefined && this.showBones(b));
    this.render();
  }

  private pick(e: PointerEvent) {
    if (this.gui) return this.pickGui(e);
    const r = this.canvas.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.layers.enable(BATCHED);
    ray.params.Points!.threshold = 11 * this.worldPerPixel();
    ray.params.Line!.threshold = 4 * this.worldPerPixel();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
    const hits = ray.intersectObject(this.content, true);
    // Icons are drawn over everything, so they win.
    const seen = hits.filter(h => this.shownInView(h.object) && canSee(h.object));
    // A GUI is in front of the rest, and in it what was drawn last.
    const front = seen.filter(h => inGui(h.object)).sort((a, b) => b.object.renderOrder - a.object.renderOrder)[0];
    const hit = seen.find(h => (h.object as THREE.Points).isPoints) ?? front ?? seen[0];
    const chain: SceneNode[] = [];
    for (let o: THREE.Object3D | null = hit?.object ?? null; o; o = o.parent) if (o.userData.node) chain.push(o.userData.node);
    const editable = chain.filter(n => n.path);
    // First click takes the object, the next one goes into its component.
    const object = editable.find(n => n.kind !== 'component') ?? editable[0];
    const component = editable.find(n => n.kind === 'component');
    // The content of a nested collection has properties that can be set from here.
    const nested = component ? undefined : chain.find(n => n.kind === 'go' && !n.path && n.inside);
    if (object && nested && !e.shiftKey && this.selection.some(k => k === object.key || k.startsWith(object.key + '/'))) return this.cb.select(nested.key, e.metaKey || e.ctrlKey);
    const target = object && component && this.selection.includes(object.key) && !e.shiftKey ? component : object;
    this.cb.select(target?.key ?? null, e.shiftKey || e.metaKey || e.ctrlKey);
  }

  // ---- a frame around objects

  private drawMarquee(to: [number, number]) {
    const m = this.marquee!;
    m.to = to;
    const r = this.canvas.getBoundingClientRect();
    const [l, t] = [Math.min(m.from[0], to[0]) - r.left, Math.min(m.from[1], to[1]) - r.top];
    Object.assign(m.el.style, { left: `${l}px`, top: `${t}px`, width: `${Math.abs(to[0] - m.from[0])}px`, height: `${Math.abs(to[1] - m.from[1])}px` });
  }
  private endMarquee() {
    this.marquee?.el.remove();
    this.marquee = undefined;
  }
  /** Left, bottom, right, top on the screen, from -1 to 1. */
  private marqueeRect(): Rect {
    const { from, to } = this.marquee!;
    const r = this.canvas.getBoundingClientRect();
    const x = [from[0], to[0]].map(v => ((v - r.left) / r.width) * 2 - 1).sort((a, b) => a - b);
    const y = [from[1], to[1]].map(v => 1 - ((v - r.top) / r.height) * 2).sort((a, b) => a - b);
    return [x[0], y[0], x[1], y[1]];
  }
  /** The outline of points on the screen; undefined when a part is behind the camera. */
  private onScreen(points: THREE.Vector3[], matrix: THREE.Matrix4): number[][] | undefined {
    const out: number[][] = [];
    for (const point of points) {
      const p = point.clone().applyMatrix4(matrix).applyMatrix4(this.camera.matrixWorldInverse);
      if (this.is3d && p.z > -this.persp.near) return undefined;
      p.applyMatrix4(this.camera.projectionMatrix);
      out.push([p.x, p.y]);
    }
    return hull(out);
  }
  /** What a frame touches. Something that surrounds the whole frame, such as a background, is not meant. */
  private within(rect: Rect): string[] {
    const found = new Set<string>();
    this.scene.updateMatrixWorld();
    const hit = (outline: number[][] | undefined) => !!outline && touches(outline, rect) && !surrounds(outline, rect);
    if (this.gui) {
      for (const [key, g] of this.groups) {
        const node = g.userData.node as SceneNode;
        const v = node.visual;
        if (v?.kind !== 'gui' || !node.path || !this.shownInView(g) || (!this.steps.has(key) && v.shape !== 'icon')) continue;
        const corners = v.shape === 'icon' ? [new THREE.Vector3()] : this.corners(key);
        if (corners && hit(this.onScreen(corners, g.matrixWorld))) found.add(this.templateFor(node).key);
      }
      return [...found];
    }
    const walk = (o: THREE.Object3D, owner?: SceneNode) => {
      if (!o.visible) return;
      const node = o.userData.node as SceneNode | undefined;
      // Objects are taken as a whole; in a game object file the components are the objects.
      if (node?.path && (node.kind !== 'component' || !owner)) owner = node;
      const screen = this.screens.find(s => s.g === o);
      if (screen) {
        const outline = this.onScreen(this.screenCorners(screen), new THREE.Matrix4());
        // Its nodes are not looked at: a frame on top of a GUI is about what is below.
        if (owner && outline && inFrame(outline, rect)) found.add(owner.key);
        return;
      }
      const { geometry } = o as THREE.Mesh;
      if (owner && geometry && !found.has(owner.key) && canSee(o)) {
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        const box = geometry.boundingBox;
        if (box && !box.isEmpty() && hit(this.onScreen(boxCorners(box), o.matrixWorld))) found.add(owner.key);
      }
      for (const c of o.children) walk(c, owner);
    };
    walk(this.content);
    return [...found];
  }

  private movable(): [string, THREE.Group][] {
    // A child already moves with its selected parent.
    return this.selection.flatMap((k): [string, THREE.Group][] => {
      const g = this.groups.get(k);
      const inside = this.selection.some(o => o !== k && k.startsWith(o + '/')) || (g && this.selection.some(o => o !== k && this.isInside(g, this.groups.get(o))));
      return g && !inside && (g.userData.node as SceneNode).path ? [[k, g]] : [];
    });
  }
  private isInside(g: THREE.Object3D, other?: THREE.Object3D): boolean {
    for (let p = g.parent; p; p = p.parent) if (p === other) return true;
    return false;
  }
  private beginDrag() {
    this.dragging = true;
    this.orbit.enabled = false;
    this.dragStart.clear();
    const main = this.gizmo.object;
    if (main) this.dragStart.set((main.userData.node as SceneNode).key, main.matrixWorld.clone());
    for (const [k, g] of this.movable()) this.dragStart.set(k, g.matrixWorld.clone());
  }
  private dragOthers() {
    const main = this.gizmo.object;
    if (!main || this.gizmo.mode !== 'translate' || this.dragStart.size < 2) return;
    main.updateWorldMatrix(true, false);
    const start = this.dragStart.get((main.userData.node as SceneNode).key)!;
    const delta = new THREE.Vector3().setFromMatrixPosition(main.matrixWorld).sub(new THREE.Vector3().setFromMatrixPosition(start));
    for (const [k, g] of this.movable()) {
      if (g === main) continue;
      const p = new THREE.Vector3().setFromMatrixPosition(this.dragStart.get(k)!).add(delta);
      g.position.copy(g.parent!.worldToLocal(p));
    }
  }
  private endDrag() {
    this.dragging = false;
    this.orbit.enabled = true;
    const ops: Op[] = [];
    const main = this.gizmo.object;
    const { mode } = this.gizmo;
    // Round to what the eye can tell apart at this zoom, to keep files tidy.
    // A step of one's own can be finer than that.
    const step = this.snapping.move ? 0.001 : 10 ** Math.min(0, Math.ceil(Math.log10(this.worldPerPixel())));
    const tidy = (n: number, s: number) => Number((Math.round(n / s) * s).toFixed(6));
    for (const [, g] of mode === 'translate' ? this.movable() : main ? [['', main] as const] : []) {
      const node = g.userData.node as SceneNode;
      const path = node.path!;
      const set = (field: string, was: number[], now: number[], axes: string) => {
        if (now.some((n, i) => Math.abs(n - was[i]) > 1e-6)) [...axes].forEach((a, i) => ops.push({ op: 'set', path, names: [field, a], value: now[i] }));
      };
      if (mode === 'translate') {
        const now = g.position.toArray().map((n, i) => (Math.abs(n - node.t.p[i]) < 1e-6 ? node.t.p[i] : tidy(n, step)));
        set('position', node.t.p, now, 'xyz');
      } else if (this.gui && mode === 'rotate') {
        const e = new THREE.Euler().setFromQuaternion(g.quaternion, 'YZX');
        const was = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(...node.t.r), 'YZX');
        const degrees = (r: THREE.Euler) => [r.x, r.y, r.z].map(a => tidy(THREE.MathUtils.radToDeg(a), 0.01) + 0);
        set('rotation', degrees(was), degrees(e), 'xyz');
      } else if (mode === 'rotate') set('rotation', node.t.r, g.quaternion.toArray(), 'xyzw');
      else {
        const plain = node.kind === 'component' || node.kind === 'node';
        set(plain ? 'scale' : 'scale3', node.t.s, g.scale.toArray().map(n => tidy(n, 0.001)), 'xyz');
        // `scale3` replaces the old uniform scale.
        if (ops.length && !plain) ops.unshift({ op: 'set', path, names: ['scale'], value: null });
      }
    }
    if (this.pending) {
      const next = this.pending;
      this.pending = undefined;
      this.setScene(...next);
    }
    if (ops.length) this.cb.edit(ops);
  }

  /** Where new objects should appear. */
  center(): number[] {
    const { x, y } = this.orbit.target;
    return [Math.round(x), Math.round(y), 0];
  }
}
