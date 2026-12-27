import { all, bool, Field, get, Message, num, parse, scalarOf, str, sub } from './textproto';
import { signature } from './compare';
import type { FieldView, Section } from './properties';
import { section } from './properties';
import { Flip, flipOf } from './flipbook';
import { Look, lookOf } from './look';
import { Frame, projectValue, Resources, SpineInfo } from './resources';
import type { BoneInfo } from './spine';
import { listedFields, plainNode } from './spineNode';
import { ParticleInfo, readParticles } from './particles';
import { fieldDef, fieldsOf } from './schema';
import type { GuiScene, SceneNode } from './scene';

export const NODE = 'dmGuiDDF.NodeDesc';

export interface FontInfo {
  /** TrueType file the text is drawn with, if there is one. */
  file?: string;
  /** The `.font`, and the material it names. */
  path: string;
  material: string;
  /** Nodes and labels set the size of the text themselves. */
  vector: boolean;
  size: number;
  alpha: number;
  outlineWidth: number;
  outlineAlpha: number;
}
export interface GuiVisual {
  kind: 'gui';
  shape: 'box' | 'pie' | 'text' | 'spine' | 'icon' | 'none';
  /** Absent when the size comes from the texture. */
  size?: [number, number];
  /** 0..1 from the bottom left corner. */
  pivot: [number, number];
  color: [number, number, number];
  /** Including inherited alpha. */
  alpha: number;
  blend: string;
  frame?: Frame;
  flip?: Flip;
  slice9?: number[];
  pie?: { inner: number; vertices: number; angle: number; rectangle: boolean };
  spine?: SpineInfo;
  particles?: ParticleInfo;
  text?: { value: string; font: FontInfo; fontSize: number; pivot: string; lineBreak: boolean; leading: number; tracking: number; arc?: [number, number]; outline: number[]; shadow: number[] };
  look?: Look;
  /** How the node follows the size of the screen. */
  adjust: { mode: 'FIT' | 'ZOOM' | 'STRETCH'; x: string; y: string };
}
/** What to draw, back to front. Clipping nodes surround their children with `mask` and `unmask`. */
export interface PaintStep {
  key: string;
  step: 'draw' | 'mask' | 'unmask';
  /** How many clipping nodes are active around the step. */
  depth: number;
  inverted?: boolean;
  /** Number of the node in its GUI, by layer and then by place in the tree. */
  index: number;
  /** How deep the node is, where several GUIs are drawn together. */
  z?: number;
}
export interface GuiInfo {
  size: [number, number];
  /** The layout being edited; empty for the default one. */
  layout: string;
  layouts: string[];
  /** Layouts that can still be added: the project's display profiles. */
  profiles: string[];
  /** Screens the display profiles are made for. */
  screens: Record<string, [number, number]>;
  reference: 'LEGACY' | 'PARENT' | 'DISABLED';
  paint: PaintStep[];
}

/** A node as Defold sees it, after templates and layouts are applied. */
export interface FlatNode {
  id: string;
  parent: string;
  /** Effective values. */
  msg: Message;
  /** Comes from a template: can only be overridden. */
  inherited: boolean;
  /** Fields that are overridden where the user is editing: here, or in the current layout. */
  overridden: Set<string>;
  /** Scene in which the name in a field, such as `texture`, has to be looked up. */
  scopes: Map<string, Message>;
  scope: Message;
  error?: string;
}

const fieldName = (n: number) => fieldsOf(NODE).find(f => f.num === n)?.name ?? `#${n}`;
export const overriddenFields = (m: Message | undefined): Set<string> => new Set(all(m, 'overridden_fields').map(f => fieldName(Number(scalarOf(m!, f)))));

const slice = (m: Message, f: Field) => m.src.slice(f.start, f.end);
/** `base` with the fields that `over` lists in `overridden_fields`. A listed field without a value has its default. */
function override(base: Message, over: Message | undefined): Message {
  const names = overriddenHere(over);
  if (!over || !names.size) return base;
  over = plainNode(over);
  return parse([...base.fields.filter(f => !names.has(f.name)).map(f => slice(base, f)), ...over.fields.filter(f => names.has(f.name)).map(f => slice(over, f))].join('\n'));
}
/** Also the fields of a Spine node that are properties by name: those have no number, being there is enough. */
const overriddenHere = (m: Message | undefined) => new Set([...overriddenFields(m), ...listedFields(m)]);
const byId = (list: Field[]) => new Map(list.flatMap(f => (f.msg ? [[str(f.msg, 'id'), f.msg] as const] : [])));

export async function flatten(res: Resources, root: Message, layout: string, self: string, stack: string[] = []): Promise<FlatNode[]> {
  const nodes = all(root, 'nodes').flatMap(f => (f.msg ? [f.msg] : []));
  const children = new Map(nodes.filter(m => bool(m, 'template_node_child')).map(m => [str(m, 'id'), m]));
  const inLayout = layout ? all(root, 'layouts').find(l => str(l.msg, 'name') === layout)?.msg : undefined;
  const layoutNodes = byId(all(inLayout, 'nodes'));
  const out: FlatNode[] = [];
  const push = (node: FlatNode) => {
    const over = layoutNodes.get(node.id);
    if (layout) node.overridden = overriddenHere(over);
    for (const name of overriddenHere(over)) node.scopes.set(name, root);
    node.msg = override(node.msg, over);
    out.push(node);
  };
  for (const m of nodes) {
    if (bool(m, 'template_node_child')) continue;
    const id = str(m, 'id');
    const node: FlatNode = { id, parent: str(m, 'parent'), msg: plainNode(m), inherited: false, overridden: new Set(), scopes: new Map(), scope: root };
    push(node);
    if (str(m, 'type') !== 'TYPE_TEMPLATE') continue;
    const path = str(m, 'template');
    try {
      if (!path) throw new Error('No template is set');
      if (path === self || stack.includes(path)) throw new Error(`Circular reference: ${path}`);
      const inner = await flatten(res, await res.message(path), layout, path, [...stack, self]);
      for (const n of inner) {
        const innerId = `${id}/${n.id}`;
        const over = children.get(innerId);
        const names = overriddenHere(over);
        push({
          ...n, id: innerId, parent: n.parent ? `${id}/${n.parent}` : id, inherited: true, overridden: names,
          msg: override(n.msg, over), scopes: new Map([...n.scopes, ...[...names].map(k => [k, root] as const)]),
        });
      }
    } catch (e) {
      node.error = e instanceof Error ? e.message : String(e);
    }
  }
  return out;
}

const PIVOTS: Record<string, [number, number]> = { N: [0.5, 1], NE: [1, 1], E: [1, 0.5], SE: [1, 0], S: [0.5, 0], SW: [0, 0], W: [0, 0.5], NW: [0, 1] };
export const pivotOf = (name: string): [number, number] => PIVOTS[name.replace('PIVOT_', '')] ?? [0.5, 0.5];

/** Defold keeps GUI rotation as angles in degrees, applied in the order Y, Z, X. */
export function eulerToQuat(x: number, y: number, z: number): [number, number, number, number] {
  const [a, b, c] = [x, y, z].map(d => (d * Math.PI) / 360);
  const [sx, cx, sy, cy, sz, cz] = [Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b), Math.sin(c), Math.cos(c)];
  return [sx * cy * cz + cx * sy * sz, cx * sy * cz + sx * cy * sz, cx * cy * sz - sx * sy * cz, cx * cy * cz - sx * sy * sz];
}

const find = (scope: Message, list: string, name: string) => all(scope, list).find(f => str(f.msg, 'name') === name)?.msg;
/** An override may still use a name that only the template declares: the build merges both lists. */
const findFor = (n: FlatNode, field: string, list: string, name: string) => find(n.scopes.get(field) ?? n.scope, list, name) ?? find(n.scope, list, name);
const lookup = (n: FlatNode, field: string, list: string) => {
  const name = str(n.msg, field);
  const found = name ? findFor(n, field, list, name) : undefined;
  if (name && !found) throw new Error(`No ${field.replace('_', ' ')} named "${name}" in the file`);
  return found;
};

export async function fontInfo(res: Resources, path: string): Promise<FontInfo> {
  const m = path ? await res.message(path).catch(() => undefined) : undefined;
  const file = str(m, 'font');
  return { ...(/\.(ttf|otf)$/i.test(file) && { file }), path, material: str(m, 'material'), vector: str(m, 'vector_font_mode') === 'VECTOR_FONT_MODE_VECTOR', size: num(m, 'size', 16) || 16, alpha: num(m, 'alpha', 1), outlineWidth: num(m, 'outline_width'), outlineAlpha: num(m, 'outline_alpha') };
}

const ownAlpha = (m: Message) => (get(m, 'alpha') ? num(m, 'alpha', 1) : num(sub(m, 'color'), 'w', 1));
export const nodeType = (m: Message) => {
  const t = str(m, 'type', 'TYPE_BOX').replace('TYPE_', '').toLowerCase();
  // Defold itself writes only the number, a hash of the name.
  return t === 'custom' ? (str(m, 'custom_type_name') || (str(m, 'custom_type') === '405028931' ? 'spine' : 'custom')).toLowerCase() : t;
};

async function visualOf(res: Resources, n: FlatNode, alpha: number, material: string): Promise<{ visual: GuiVisual; error?: string }> {
  const { msg } = n;
  const type = nodeType(msg);
  const color = sub(msg, 'color');
  const size = sub(msg, 'size');
  const visual: GuiVisual = {
    kind: 'gui',
    shape: type === 'template' ? 'none' : type === 'box' || type === 'pie' || type === 'text' ? type : 'icon',
    size: [num(size, 'x'), num(size, 'y')],
    pivot: pivotOf(str(msg, 'pivot')),
    color: [num(color, 'x', 1), num(color, 'y', 1), num(color, 'z', 1)],
    alpha,
    blend: str(msg, 'blend_mode', 'BLEND_MODE_ALPHA').replace('BLEND_MODE_', ''),
    adjust: { mode: str(msg, 'adjust_mode', 'ADJUST_MODE_FIT').slice(12) as 'FIT', x: str(msg, 'xanchor', 'XANCHOR_NONE').slice(8), y: str(msg, 'yanchor', 'YANCHOR_NONE').slice(8) },
  };
  try {
    if (type === 'text' || type === 'box' || type === 'pie') {
      // The node's own material, or the one of the scene the node is shown in.
      const own = lookup(n, 'material', 'materials');
      const look = own ? { material: str(own, 'material') } : undefined;
      visual.look = type === 'text' ? look : await lookOf(res, look?.material || material).catch(() => undefined);
      if (!visual.look) delete visual.look;
    }
    if (type === 'text') {
      const outline = sub(msg, 'outline');
      const shadow = sub(msg, 'shadow');
      const font = lookup(n, 'font', 'fonts');
      const info = await fontInfo(res, str(font, 'font'));
      visual.text = {
        value: str(msg, 'text'), font: info, pivot: str(msg, 'pivot', 'PIVOT_CENTER'), lineBreak: bool(msg, 'line_break'), fontSize: num(msg, 'font_size', 16),
        leading: num(msg, 'text_leading', 1), tracking: num(msg, 'text_tracking'), ...arcOf(msg),
        outline: [num(outline, 'x'), num(outline, 'y'), num(outline, 'z'), num(msg, 'outline_alpha', 1)],
        shadow: [num(shadow, 'x'), num(shadow, 'y'), num(shadow, 'z'), num(msg, 'shadow_alpha', 1)],
      };
      if (!font) throw new Error('No font is set');
    }
    if (type === 'pie')
      visual.pie = { inner: num(msg, 'innerRadius'), vertices: num(msg, 'perimeterVertices', 32), angle: num(msg, 'pieFillAngle', 360), rectangle: str(msg, 'outerBounds') === 'PIEBOUNDS_RECTANGLE' };
    const texture = type === 'box' || type === 'pie' ? str(msg, 'texture') : '';
    if (texture) {
      // `atlas/animation`, or only the name for a plain image.
      const [name, ...anim] = texture.split('/');
      const entry = findFor(n, 'texture', 'textures', name);
      if (!entry) throw new Error(`No texture named "${name}" in the file`);
      const path = str(entry, 'texture');
      const frames = await res.frames(path);
      const frame = anim.length ? frames.get(anim.join('/')) : frames.size === 1 ? [...frames.values()][0] : undefined;
      if (!frame) throw new Error(`No animation "${anim.join('/')}" in ${path}`);
      visual.frame = frame;
      const flip = anim.length ? await flipOf(res, path, anim.join('/')) : undefined;
      if (flip) visual.flip = flip;
      if (str(msg, 'size_mode') === 'SIZE_MODE_AUTO') delete visual.size;
      const s9 = sub(msg, 'slice9');
      if (s9) visual.slice9 = ['x', 'y', 'z', 'w'].map(k => num(s9, k));
    }
    if (type === 'spine' && str(msg, 'spine_scene')) {
      const name = str(msg, 'spine_scene');
      // Older files keep Spine scenes in a list of their own.
      const entry = findFor(n, 'spine_scene', 'resources', name) ?? findFor(n, 'spine_scene', 'spine_scenes', name);
      if (!entry) throw new Error(`No spine scene named "${name}" in the file`);
      const bones = bool(msg, 'spine_create_bones');
      visual.spine = await res.spineInfo(str(entry, 'path') || str(entry, 'spine_scene'), str(msg, 'spine_default_animation'), str(msg, 'spine_skin'));
      if (bones) visual.spine.marks = true;
      visual.shape = 'spine';
    }
    if (type === 'particlefx' && str(msg, 'particlefx')) {
      const path = str(lookup(n, 'particlefx', 'particlefxs'), 'particlefx');
      const { info, problems } = await readParticles(res, await res.message(path), path);
      visual.particles = info;
      const at = problems.findIndex(p => p);
      if (at >= 0) throw new Error(`${info.emitters[at].key.slice(1)}: ${problems[at]}`);
    }
    return { visual };
  } catch (e) {
    return { visual, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The arc that a text follows. Without a valid angle it is straight. */
export function arcOf(m: Message | undefined): { arc?: [number, number] } {
  const angle = num(m, 'arc_angle');
  return angle > 0 && angle <= 360 ? { arc: [num(m, 'arc_radius', 100), angle] } : {};
}

/** Order of drawing: by layer, then by position in the tree; every clipping node is a world of its own. */
export function paintOrder(roots: SceneNode[], info: (n: SceneNode) => { layer: number | undefined; enabled: boolean; visible: boolean; clip?: { inverted: boolean; visible: boolean } }): PaintStep[] {
  const out: PaintStep[] = [];
  // Numbered like in the Defold editor: hidden nodes count, and a visible clipping node counts twice.
  const numbered: { n?: SceneNode; layer: number }[] = [];
  const count = (list: SceneNode[], inherited: number) => {
    for (const n of list) {
      const { layer = inherited, clip } = info(n);
      numbered.push({ n, layer });
      if (clip?.visible) numbered.push({ layer });
      count(n.children, layer);
    }
  };
  count(roots, 0);
  const index = new Map(numbered.sort((a, b) => a.layer - b.layer).map(({ n }, i) => [n, i + 1]));
  const scope = (nodes: SceneNode[], parentLayer: number, depth: number) => {
    const items: { n: SceneNode; layer: number }[] = [];
    const collect = (list: SceneNode[], inherited: number) => {
      for (const n of list) {
        const i = info(n);
        if (!i.enabled) continue;
        const layer = i.layer ?? inherited;
        items.push({ n, layer });
        if (!i.clip) collect(n.children, layer);
      }
    };
    collect(nodes, parentLayer);
    items.sort((a, b) => a.layer - b.layer);
    for (const { n, layer } of items) {
      const { visible, clip } = info(n);
      if (visible && (!clip || clip.visible)) out.push({ key: n.key, step: 'draw', depth, index: index.get(n)! });
      if (!clip) continue;
      const mark = clip.inverted ? { inverted: true } : {};
      out.push({ key: n.key, step: 'mask', depth, ...mark, index: index.get(n)! });
      scope(n.children, layer, depth + 1);
      out.push({ key: n.key, step: 'unmask', depth, ...mark, index: index.get(n)! });
    }
  };
  scope(roots, 0, 0);
  return out;
}

/** The hash by which Clojure, the language of the Defold editor, keeps strings in a map. */
function clojureHash(s: string): number {
  let k = 0;
  for (let i = 0; i < s.length; i++) k = (Math.imul(k, 31) + s.charCodeAt(i)) | 0;
  if (!k) return 0;
  const turn = (v: number, n: number) => (v << n) | (v >>> (32 - n));
  k = Math.imul(turn(Math.imul(k, 0xcc9e2d51), 15), 0x1b873593);
  let h = (Math.imul(turn(k, 13), 5) + 0xe6546b64) ^ 4;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return h ^ (h >>> 16);
}
/**
 * The order in which the Defold editor holds the objects of one collection after it was opened: that of a Clojure map,
 * as in the file for up to eight and by hash for more. It decides what is in front when nothing else does.
 */
export function mapOrder(ids: string[]): Map<string, number> {
  const list = [...new Set(ids)];
  if (list.length > 8) {
    const hashes = new Map(list.map(id => [id, clojureHash(id)]));
    list.sort((a, b) => {
      const [x, y] = [hashes.get(a)!, hashes.get(b)!];
      for (let shift = 0; shift < 32; shift += 5) {
        const d = ((x >>> shift) & 31) - ((y >>> shift) & 31);
        if (d) return d;
      }
      return 0;
    });
  }
  return new Map(list.map((id, i) => [id, i]));
}

/** The GUIs among these objects, in the order in which the Defold editor comes across them. */
export function guiScenes(nodes: SceneNode[], parent: Place = HERE): GuiScene[] {
  const objects = (list: SceneNode[]): string[] => list.flatMap(n => (n.kind === 'go' ? [n.id, ...objects(n.children)] : []));
  const order = mapOrder(objects(nodes));
  const rank = (n: SceneNode) => (n.kind === 'go' ? order.get(n.id)! : n.kind === 'collection' ? Infinity : -1);
  const visit = (list: SceneNode[], outer: Place): GuiScene[] =>
    list.map(n => ({ n, r: rank(n) })).sort((a, b) => (a.r === b.r ? 0 : a.r - b.r))
      .flatMap(({ n }) => {
        const at = inside(outer, n.t);
        return [...(n.visual?.kind === 'guiScene' ? [withDepth(n.visual, at)] : []), ...(n.kind === 'collection' ? guiScenes(n.children, at) : visit(n.children, at))];
      });
  return visit(nodes, parent);
}
/** The part of a place that says how deep something is: how x, y and z of what is inside add to it. */
type Place = [x: number, y: number, z: number, at: number];
const HERE: Place = [0, 0, 1, 0];
function inside([x, y, z, at]: Place, { p, r: [i, j, k, w], s }: SceneNode['t']): Place {
  const n = 2 / (i * i + j * j + k * k + w * w || 1);
  return [
    s[0] * (x * (1 - n * (j * j + k * k)) + y * n * (i * j + k * w) + z * n * (i * k - j * w)),
    s[1] * (x * n * (i * j - k * w) + y * (1 - n * (i * i + k * k)) + z * n * (j * k + i * w)),
    s[2] * (x * n * (i * k + j * w) + y * n * (j * k - i * w) + z * (1 - n * (i * i + j * j))),
    at + x * p[0] + y * p[1] + z * p[2],
  ];
}
/** Adds to every step how deep its node is in the scene. */
function withDepth(scene: GuiScene, place: Place): GuiScene {
  const z = new Map<string, number>();
  const visit = (list: SceneNode[], outer: Place) => {
    for (const n of list) {
      const at = inside(outer, n.t);
      z.set(n.key, Math.round(at[3] * 1e6) / 1e6);
      visit(n.children, at);
    }
  };
  visit(scene.nodes, place);
  return { ...scene, paint: scene.paint.map(s => ({ ...s, z: z.get(s.key) })) };
}

/**
 * Several GUIs in one collection, as the Defold editor shows them: it draws all first nodes, then all second ones and so on,
 * whatever their depth. The game draws one GUI after the other. What a clipping node cuts stays together with it.
 */
export function paintTogether(scenes: PaintStep[][]): PaintStep[] {
  const blocks = scenes.flatMap(steps => {
    const list: PaintStep[][] = [];
    let open = false;
    for (const s of steps) {
      if (open) list[list.length - 1].push(s);
      else list.push([s]);
      if (s.depth === 0 && s.step !== 'draw') open = s.step === 'mask';
    }
    return list;
  });
  return blocks.sort((a, b) => (a[0].z ?? 0) - (b[0].z ?? 0) || a[0].index - b[0].index).flat();
}

/** Display size and the layouts the project knows, from game.project. */
async function display(res: Resources): Promise<{ size: [number, number]; profiles: Map<string, [number, number]> }> {
  const value = (k: string) => projectValue(res, 'display', k);
  const path = ((await value('display_profiles')) || '/builtins/render/default.display_profiles').replace(/profilesc$/, 'profiles');
  const list = all(await res.message(path).catch(() => undefined), 'profiles');
  const profiles = new Map(list.map(p => {
    const q = all(p.msg, 'qualifiers')[0]?.msg;
    return [str(p.msg, 'name'), [num(q, 'width'), num(q, 'height')] as [number, number]] as const;
  }));
  return { size: [Number(await value('width')) || 960, Number(await value('height')) || 640], profiles };
}

export async function buildGui(res: Resources, root: Message, self: string, layout: string): Promise<{ nodes: SceneNode[]; gui: GuiInfo }> {
  const [flat, screen] = await Promise.all([flatten(res, root, layout, self), display(res)]);
  const material = str(root, 'material') || '/builtins/materials/gui.material';
  const layers = new Map(all(root, 'layers').map((l, i) => [str(l.msg, 'name'), i + 1]));
  const index = new Map<string, FlatNode>();
  for (const n of flat) if (!index.has(n.id)) index.set(n.id, n);
  const alphas = new Map<string, number>();
  const alphaOf = (n: FlatNode, seen = new Set<string>()): number => {
    const known = alphas.get(n.id);
    if (known !== undefined) return known;
    const parent = bool(n.msg, 'inherit_alpha') && !seen.has(n.id) ? index.get(n.parent) : undefined;
    seen.add(n.id);
    const a = ownAlpha(n.msg) * (parent ? alphaOf(parent, seen) : 1);
    alphas.set(n.id, a);
    return a;
  };
  const count = new Map<string, number>();
  const source = new Map<SceneNode, FlatNode>();
  const made = await Promise.all(
    flat.map(async (n): Promise<SceneNode> => {
      const nth = (count.get(n.id) ?? 0) + 1;
      count.set(n.id, nth);
      const [p, r, s] = [sub(n.msg, 'position'), sub(n.msg, 'rotation'), sub(n.msg, 'scale')];
      const { visual, error } = await visualOf(res, n, index.get(n.id) === n ? alphaOf(n) : ownAlpha(n.msg), material);
      const type = nodeType(n.msg);
      const node: SceneNode = {
        key: `/${n.id}${nth > 1 ? '#' + nth : ''}`,
        // The outline shows the tree, so the template prefix would only repeat it.
        id: n.inherited ? n.id.slice(n.id.lastIndexOf('/') + 1) : n.id,
        kind: 'node', type,
        t: {
          p: [num(p, 'x'), num(p, 'y'), num(p, 'z')],
          r: eulerToQuat(num(r, 'x'), num(r, 'y'), num(r, 'z')),
          s: [num(s, 'x', 1), num(s, 'y', 1), num(s, 'z', 1)],
        },
        ...(nth === 1 && { path: ['node', n.id] }),
        ...(type === 'template' && { resource: str(n.msg, 'template') }),
        ...(n.inherited && { inherited: true }),
        ...(n.overridden.size && { overridden: true }),
        sig: signature(n.msg, ['id', 'parent', 'template_node_child', 'overridden_fields']),
        visual, error: n.error ?? error, children: [],
      };
      if (nth > 1) node.error = `Duplicate id "${n.id}"`;
      source.set(node, n);
      return node;
    }),
  );
  const owners = new Map(made.filter(n => n.path).map(n => [n.path![1] as string, n]));
  const roots: SceneNode[] = [];
  for (const node of made) {
    const n = source.get(node)!;
    let up = index.get(n.parent);
    for (let hops = 0; up && up !== n && hops < flat.length; hops++) up = index.get(up.parent);
    const parent = up === n ? undefined : owners.get(n.parent);
    if (up === n) node.error ??= 'Parent loop';
    else if (n.parent && !parent) node.error ??= `Missing parent "${n.parent}"`;
    (parent?.children ?? roots).push(node);
  }
  const paint = paintOrder(roots, node => {
    const { msg } = source.get(node)!;
    const name = str(msg, 'layer');
    const shaped = node.visual?.kind === 'gui' && ['box', 'pie', 'spine'].includes(node.visual.shape);
    return {
      layer: name ? layers.get(name) ?? 0 : undefined,
      enabled: bool(msg, 'enabled', true),
      visible: bool(msg, 'visible', true),
      ...(shaped && str(msg, 'clipping_mode') === 'CLIPPING_MODE_STENCIL' && { clip: { inverted: bool(msg, 'clipping_inverted'), visible: bool(msg, 'clipping_visible', true) } }),
    };
  });
  // Only now: the game draws nothing for bones, so they have no place in the order.
  await Promise.all(made.map(async node => {
    const spine = node.visual?.kind === 'gui' ? node.visual.spine : undefined;
    if (spine?.marks) node.children.push(...bonesOf(node.key, (await res.skeleton(spine.json)).tree));
  }));
  const layouts = all(root, 'layouts').map(l => str(l.msg, 'name'));
  const size = screen.profiles.get(layout);
  return { nodes: roots, gui: { size: size?.[0] && size[1] ? size : screen.size, layout, layouts, profiles: [...screen.profiles.keys()].filter(p => !layouts.includes(p)), screens: Object.fromEntries(screen.profiles), reference: str(root, 'adjust_reference', 'ADJUST_REFERENCE_LEGACY').slice(17) as GuiInfo['reference'], paint } };
}

/** The nodes that the game makes for the bones of a Spine node. All are called `node/bone`, whatever bone they hang on. */
function bonesOf(key: string, tree: BoneInfo[]): SceneNode[] {
  const roots: SceneNode[] = [];
  const open: SceneNode[] = [];
  for (const { name, depth } of tree) {
    const bone: SceneNode = { key: `${key}/${name}`, id: name, kind: 'node', type: 'bone', inherited: true, t: { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }, children: [] };
    (depth ? open[depth - 1].children : roots).push(bone);
    open[depth] = bone;
  }
  return roots;
}

/** Where the engine puts a node on a screen of another size. */
export interface Placed {
  p: [number, number];
  /** On top of the scale of the node. */
  k: [number, number];
  /** Taken back from the parent, before anything else. */
  undo?: [number, number];
}
/** The same steps as in the engine. `parent` is the scale its parent got here; undefined for a node without one. */
export function placeNode(v: GuiVisual['adjust'], p: readonly number[], parent: [number, number] | undefined, info: { design: [number, number]; screen: [number, number]; reference: GuiInfo['reference'] }): Placed {
  if (info.reference === 'DISABLED' || (info.reference === 'LEGACY' && parent)) return { p: [p[0], p[1]], k: [1, 1] };
  const ref = parent ?? ([0, 1].map(i => info.screen[i] / info.design[i]) as [number, number]);
  const same = v.mode === 'FIT' ? Math.min(...ref) : v.mode === 'ZOOM' ? Math.max(...ref) : undefined;
  const k = same === undefined ? ref : ([same, same] as [number, number]);
  // Without an anchor a node keeps its distance to the middle of the screen, otherwise to a side.
  const at = [v.x, v.y].map((anchor, i) => (anchor !== 'NONE' ? p[i] * ref[i] : p[i] * k[i] + (parent ? 0 : (info.screen[i] - info.design[i] * k[i]) / 2)));
  return { p: at as [number, number], k, ...(parent && { undo: [1 / ref[0], 1 / ref[1]] as [number, number] }) };
}
/** The layout the engine takes for a screen: the one with the most similar shape. */
export function layoutFor(gui: GuiInfo, screen: [number, number]): string {
  let best = '';
  let least = Infinity;
  for (const [name, [w, h]] of Object.entries(gui.screens)) {
    const off = Math.abs(1 - (screen[0] / screen[1]) / (w / h));
    if (w && h && off < least) [best, least] = [name, off];
  }
  return gui.layouts.includes(best) ? best : '';
}


// ---- properties ------------------------------------------------------------

const PLACE = ['position', 'rotation', 'scale'];
const LOOK = ['color', 'alpha', 'inherit_alpha', 'blend_mode', 'layer', 'material'];
const SCREEN = ['pivot', 'adjust_mode', 'xanchor', 'yanchor', 'visible', 'enabled'];
const CLIP = ['clipping_mode', 'clipping_visible', 'clipping_inverted'];
const FIELDS: Record<string, string[]> = {
  box: ['id', ...PLACE, 'size_mode', 'size', 'texture', 'slice9', ...LOOK, ...SCREEN, ...CLIP],
  pie: ['id', ...PLACE, 'size_mode', 'size', 'texture', 'innerRadius', 'outerBounds', 'perimeterVertices', 'pieFillAngle', ...LOOK, ...SCREEN, ...CLIP],
  text: ['id', ...PLACE, 'size', 'text', 'font', 'line_break', 'text_leading', 'text_tracking', 'arc_radius', 'arc_angle', ...LOOK, 'outline', 'outline_alpha', 'shadow', 'shadow_alpha', ...SCREEN],
  template: ['id', 'template', ...PLACE, 'alpha', 'inherit_alpha', 'layer', 'enabled'],
  particlefx: ['id', 'particlefx', ...PLACE, 'layer', 'adjust_mode', 'xanchor', 'yanchor', 'visible', 'enabled'],
};
const SPINE = ['id', ...PLACE, 'spine_scene', 'spine_default_animation', 'spine_skin', 'spine_create_bones', ...LOOK, ...SCREEN.slice(1), ...CLIP];
/** Newer or rarer fields, shown when a file uses them. */
const RARE = ['font_size', 'style', 'custom_properties'];
const INTERNAL = ['type', 'parent', 'overridden_fields', 'template_node_child', 'spine_node_child', 'custom_type', 'custom_type_name'];
const LISTED = new Set([...Object.values(FIELDS).flat(), ...SPINE, ...RARE, ...INTERNAL]);

export async function describeGuiNode(res: Resources, root: Message, n: FlatNode, layout = ''): Promise<Section> {
  const type = nodeType(n.msg);
  const names = [...(FIELDS[type] ?? SPINE), ...RARE.filter(f => get(n.msg, f))];
  const s = section(n.msg, NODE, ['node', n.id], n.id);
  // Added by a Defold that is newer than this list. Which nodes they are for is not known.
  names.push(...s.fields.filter(f => (f.kind === 'unknown' || !LISTED.has(f.name)) && !names.includes(f.name) && (type !== 'template' || get(n.msg, f.name))).map(f => f.name));
  const auto = str(n.msg, 'size_mode') === 'SIZE_MODE_AUTO';
  s.fields = names.flatMap((name): FieldView[] => {
    const f = s.fields.find(v => v.name === name);
    if (!f || (name === 'id' && n.inherited) || (name === 'size' && auto && get(n.msg, 'texture')) || (name.startsWith('clipping_') && name !== 'clipping_mode' && !get(n.msg, 'clipping_mode'))) return [];
    if (name === 'alpha' && f.kind === 'number') f.value = ownAlpha(n.msg);
    // Where values are inherited, only overrides can be reset.
    if (n.inherited || layout) return f.kind === 'unknown' ? [] : [{ ...f, set: n.overridden.has(name), ...(n.overridden.has(name) && { overridden: true }) }];
    return [f];
  });
  const listed = (list: string) => all(root, list).map(f => str(f.msg, 'name'));
  const lists: Record<string, string> = { font: 'fonts', layer: 'layers', material: 'materials', particlefx: 'particlefxs', spine_scene: 'resources' };
  for (const f of s.fields) {
    if (f.kind !== 'string') continue;
    if (lists[f.name]) f.suggestions = listed(lists[f.name]);
    if (f.name === 'spine_scene') f.suggestions = [...listed('resources'), ...listed('spine_scenes')];
    if (f.name === 'spine_default_animation' || f.name === 'spine_skin') {
      const scene = str(n.msg, 'spine_scene');
      const entry = scene ? findFor(n, 'spine_scene', 'resources', scene) ?? findFor(n, 'spine_scene', 'spine_scenes', scene) : undefined;
      const names = entry && (await res.spine(str(entry, 'path') || str(entry, 'spine_scene')).catch(() => undefined));
      f.suggestions = names ? (f.name === 'spine_skin' ? names.skins : names.animations) : [];
    }
    if (f.name === 'texture')
      f.suggestions = (await Promise.all(all(root, 'textures').map(async t => {
        const name = str(t.msg, 'name');
        const frames = await res.frames(str(t.msg, 'texture')).catch(() => new Map<string, Frame>());
        return [...frames.values()].some(v => !v.rect && !v.tile && v.image === str(t.msg, 'texture')) ? [name] : [...frames.keys()].map(k => `${name}/${k}`);
      }))).flat();
  }
  return s;
}
export const fieldNumber = (name: string) => (name.startsWith('#') ? Number(name.slice(1)) : fieldDef(NODE, name)?.num ?? 0);
