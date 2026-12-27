import type { Clip } from './models';
import { all, bool, decodeString, get, Message, num, parse, rawOf, scalarOf, str, sub } from './textproto';
import { extOf, ROOT_TYPES } from './schema';
import type { Path } from './edit';
import { signature } from './compare';
import { arcOf, buildGui, fontInfo, FontInfo, GuiVisual, PaintStep } from './gui';
import { Flip, flipOf, nameOf } from './flipbook';
import type { BufferUse } from './buffer';
import { Light, LIGHT_EXT, readLight } from './lights';
import { attributeValues, Look, lookOf } from './look';
import { ParticleInfo, readParticles } from './particles';
import { displaySize, Frame, Resources, SpineInfo, TileGridInfo, tileInfo } from './resources';

export interface Transform {
  p: [number, number, number];
  r: [number, number, number, number];
  s: [number, number, number];
}
export interface Shape {
  type: 'sphere' | 'box' | 'capsule';
  data: number[];
  t: Transform;
  /** Which shape of the component it is, and where its sizes start in their shared list. */
  n: number;
  at: number;
}
/** What a part of a model is drawn with. The parts name their material. */
export interface ModelMaterial {
  name: string;
  look?: Look;
  /** `sides`: the images of a cubemap, +X, -X, +Y, -Y, +Z, -Z. */
  textures: { sampler: string; texture: string; sides?: string[] }[];
}
export type Visual =
  /** `more` are the other textures of the material, `sampler` is the name of the first. A picture they lack has no frame. */
  | { kind: 'sprite'; frame: Frame; flip?: Flip; sampler?: string; more?: { sampler: string; frame?: Frame }[]; size?: [number, number]; slice9?: [number, number, number, number]; additive?: boolean; look?: Look }
  | { kind: 'label'; text: string; size: [number, number]; color: number[]; outline: number[]; shadow: number[]; pivot: string; lineBreak: boolean; font: FontInfo; material: string; leading: number; tracking: number; fontSize: number; arc?: [number, number]; blend: string }
  | { kind: 'model'; mesh: string; materials: ModelMaterial[]; clips?: Clip[]; animation: string; /** The mesh is a `.buffer`. */ buffer?: BufferUse }
  | { kind: 'light'; light: Light }
  | { kind: 'shapes'; shapes: Shape[]; trigger: boolean }
  | CameraView
  | { kind: 'tilemap'; image: string; info: TileGridInfo; layers: { z: number; cells: number[] }[]; look?: Look }
  | { kind: 'spine'; spine: SpineInfo; additive?: boolean; look?: Look }
  | { kind: 'particles'; particles: ParticleInfo }
  /** Outlines in the editor of particle effects. */
  | { kind: 'emitter'; shape: string; size: [number, number, number]; look?: Look }
  | { kind: 'modifier'; modifier: string; negative: boolean; reach?: number }
  | GuiVisual
  /** A whole GUI, on the component that shows it. */
  | GuiScene
  | { kind: 'icon' };
/** In the order of the graphics card. */
export const CUBE_SIDES = ['right', 'left', 'top', 'bottom', 'front', 'back'];
/** What a camera sees: half of the width and height, and how far away, at both ends. */
export interface CameraView {
  kind: 'camera';
  near: [number, number, number];
  far: [number, number, number];
  flat: boolean;
}
export interface GuiScene {
  kind: 'guiScene';
  size: [number, number];
  nodes: SceneNode[];
  paint: PaintStep[];
}

/** Something in a referenced file whose script properties the open file can override. */
export interface Inside {
  /** The instance in the open file that stores the overrides. */
  path: Path;
  /** Object in a nested collection, as `collection/object`. Absent for the .go that `path` itself refers to. */
  instance?: string;
  /** One script component of the object. */
  component?: string;
}

export interface SceneNode {
  /** Stable across edits as long as ids do not change: `/parent/child`. */
  key: string;
  id: string;
  kind: 'collection' | 'go' | 'component' | 'node';
  /** Component type, or how an instance is stored. */
  type: string;
  t: Transform;
  /** Where the node lives in the open file. Absent for the content of referenced files. */
  path?: Path;
  /** Nodes without a path whose script properties can still be set here. */
  inside?: Inside;
  /** Referenced file. */
  resource?: string;
  visual?: Visual;
  /** GUI nodes: comes from a template. */
  inherited?: boolean;
  /** Comes from another file, and has values of its own on top of that. */
  overridden?: boolean;
  /** Fingerprint of what the file says about the node, for comparing versions. */
  sig?: string;
  error?: string;
  children: SceneNode[];
}

const vec3 = (m: Message | undefined, d: number): [number, number, number] => [num(m, 'x', d), num(m, 'y', d), num(m, 'z', d)];
const vec4 = (m: Message | undefined, x: number, w: number): [number, number, number, number] => [
  num(m, 'x', x), num(m, 'y', x), num(m, 'z', x), num(m, 'w', w),
];

export function transformOf(m: Message): Transform {
  const uniform = num(m, 'scale', 1);
  // `scale3` on instances, `scale` as a message on components, `scale` as a number in old files.
  const s = sub(m, 'scale3') ?? sub(m, 'scale');
  return { p: vec3(sub(m, 'position'), 0), r: vec4(sub(m, 'rotation'), 0, 1), s: s ? vec3(s, 1) : [uniform, uniform, uniform] };
}

/** The GUI of a component as it is drawn in a scene. Its nodes can only be changed in their own file. */
async function guiScene(res: Resources, resource: string, key: string): Promise<GuiScene | undefined> {
  const { nodes, gui } = await buildGui(res, await res.message(resource), resource, '');
  if (!gui.paint.length) return undefined;
  const inside = ({ path: _, sig: _s, ...n }: SceneNode): SceneNode => ({ ...n, key: key + n.key, children: n.children.map(inside) });
  return { kind: 'guiScene', size: gui.size, nodes: nodes.map(inside), paint: gui.paint.map(s => ({ ...s, key: key + s.key })) };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const idsOf = (m: Message, field: string) => all(m, field).filter(f => all(f.msg, 'properties').length).map(f => str(f.msg, 'id'));
/** What an instance overrides: objects of a nested collection, and `object:component`. */
function overriddenBy(m: Message): Set<string> {
  const out = new Set(idsOf(m, 'component_properties').map(c => ':' + c));
  for (const f of all(m, 'instance_properties'))
    for (const c of f.msg ? idsOf(f.msg, 'properties') : []) out.add(str(f.msg, 'id')).add(`${str(f.msg, 'id')}:${c}`);
  return out;
}
/** Where overrides for the content of a referenced file go, and which there are. */
type Owner = Inside & { has: Set<string> };

class Builder {
  constructor(private res: Resources) {}

  /** `path` is undefined inside referenced files, which makes everything below read-only. */
  async collection(msg: Message, path: Path | undefined, key: string, stack: string[], owner?: Owner): Promise<SceneNode[]> {
    const nodes = new Map<string, SceneNode>();
    const childIds = new Map<string, string[]>();
    const seen = new Map<string, number>();
    const jobs: Promise<void>[] = [];
    for (const kind of ['instances', 'embedded_instances', 'collection_instances'] as const) {
      all(msg, kind).forEach((f, i) => {
        const m = f.msg;
        if (!m) return;
        const id = str(m, 'id');
        const n = (seen.get(id) ?? 0) + 1;
        seen.set(id, n);
        const own = path && [...path, kind, i];
        const isCollection = kind === 'collection_instances';
        const at: Owner | undefined = own ? { path: own, has: overriddenBy(m) } : owner && n === 1 ? { path: owner.path, has: owner.has, instance: owner.instance === undefined ? id : `${owner.instance}/${id}` } : undefined;
        const resource = kind === 'instances' ? str(m, 'prototype') : isCollection ? str(m, 'collection') : undefined;
        const node: SceneNode = {
          key: `${key}/${id}${n > 1 ? '#' + n : ''}`,
          id,
          kind: isCollection ? 'collection' : 'go',
          type: resource === undefined ? 'embedded' : 'file',
          t: transformOf(m),
          path: own,
          ...(at && !own && !isCollection && { inside: { path: at.path, instance: at.instance }, ...(at.has.has(at.instance!) && { overridden: true }) }),
          ...(own && { sig: signature(m, ['children', 'data']) }),
          resource,
          children: [],
        };
        if (n > 1) node.error = `Duplicate id "${id}"`;
        nodes.set(n > 1 ? `${id}#${n}` : id, node);
        if (!isCollection && n === 1) childIds.set(id, all(m, 'children').map(c => scalarOf(m, c)));
        jobs.push(
          (async () => {
            try {
              if (resource === undefined) {
                const data = get(m, 'data');
                const inner = parse(data ? scalarOf(m, data) : '');
                node.children = await this.components(inner, own && [...own, 'data', 0, '@'], node.key, at);
              } else if (stack.includes(resource)) throw new Error(`Circular reference: ${resource}`);
              else {
                const inner = await this.res.message(resource);
                node.children = isCollection
                  ? await this.collection(inner, undefined, node.key, [...stack, resource], at)
                  : await this.components(inner, undefined, node.key, at);
              }
            } catch (e) {
              node.error = message(e);
            }
          })(),
        );
      });
    }
    await Promise.all(jobs);
    const parentOf = new Map<string, string>();
    for (const [id, children] of childIds)
      for (const c of children) {
        if (!nodes.has(c)) nodes.get(id)!.error ??= `Missing child "${c}"`;
        else if (!parentOf.has(c)) parentOf.set(c, id);
      }
    const roots: SceneNode[] = [];
    for (const [id, node] of nodes) {
      let up = parentOf.get(id);
      for (let hops = 0; up && up !== id && hops < nodes.size; hops++) up = parentOf.get(up);
      const parent = up === id ? undefined : parentOf.get(id);
      if (up === id) node.error ??= 'Parent loop';
      (parent ? nodes.get(parent)!.children : roots).push(node);
    }
    return roots;
  }

  async components(msg: Message, path: Path | undefined, key: string, owner?: Owner): Promise<SceneNode[]> {
    const jobs: Promise<SceneNode>[] = [];
    const seen = new Map<string, number>();
    for (const kind of ['components', 'embedded_components'] as const)
      all(msg, kind).forEach((f, i) => {
        const m = f.msg;
        if (!m) return;
        const id = str(m, 'id');
        const n = (seen.get(id) ?? 0) + 1;
        seen.set(id, n);
        const resource = kind === 'components' ? str(m, 'component') : undefined;
        const type = resource === undefined ? str(m, 'type') : extOf(resource);
        const node: SceneNode = {
          key: `${key}/${id}${n > 1 ? '#' + n : ''}`,
          id, kind: 'component', type, t: transformOf(m), resource, children: [],
          path: path && [...path, kind, i],
          ...(path && { sig: signature(m, []) }),
          ...(!path && owner && n === 1 && type === 'script' && resource && {
            inside: { path: owner.path, ...(owner.instance !== undefined && { instance: owner.instance }), component: id },
            ...(owner.has.has(`${owner.instance ?? ''}:${id}`) && { overridden: true }),
          }),
          visual: { kind: 'icon' },
        };
        if (n > 1) node.error = `Duplicate id "${id}"`;
        jobs.push(
          (async () => {
            try {
              if (resource === undefined) {
                const data = get(m, 'data');
                node.visual = await this.visual(type, parse(data ? decodeString(rawOf(m, data)) : ''));
              } else if (LIGHT_EXT.test(type)) node.visual = { kind: 'light', light: readLight(type, await this.res.message(resource)) };
              else if (type === 'particlefx') {
                const { info, problems } = await readParticles(this.res, await this.res.message(resource), resource);
                node.visual = { kind: 'particles', particles: info };
                const at = problems.findIndex(p => p);
                if (at >= 0) node.error ??= `${info.emitters[at].key.slice(1)}: ${problems[at]}`;
              } else if (type === 'gui') node.visual = (await guiScene(this.res, resource, node.key)) ?? { kind: 'icon' };
              else if (ROOT_TYPES[type]) node.visual = await this.visual(type, await this.res.message(resource));
              else if ((await this.res.source.readText(resource)) === undefined) throw new Error(`File not found: ${resource}`);
            } catch (e) {
              node.error ??= message(e);
            }
            return node;
          })(),
        );
      });
    return Promise.all(jobs);
  }

  /** A material that cannot be read is no reason to show nothing. */
  private async look(material: string, m: Message): Promise<Look | undefined> {
    const look = await lookOf(this.res, material).catch(() => undefined);
    const values = look?.custom || look?.waits ? attributeValues(m) : undefined;
    return values ? { ...look!, values } : look;
  }
  private async textures(list: { sampler: string; texture: string }[]): Promise<ModelMaterial['textures']> {
    return Promise.all(list.filter(t => t.texture).map(async t => {
      if (extOf(t.texture) !== 'cubemap') return t;
      const cube = await this.res.message(t.texture).catch(() => undefined);
      return { ...t, sides: CUBE_SIDES.map(s => str(cube, s)) };
    }));
  }
  async visual(type: string, m: Message): Promise<Visual> {
    switch (type) {
      case 'sprite': {
        const material = str(m, 'material', '/builtins/materials/sprite.material');
        const textures = all(m, 'textures').map(t => ({ sampler: str(t.msg, 'sampler'), path: str(t.msg, 'texture') })).filter(t => t.path);
        if (textures.length > 1) {
          // The order in the material counts, not the one in the file.
          const samplers = all(await this.res.message(material).catch(() => undefined), 'samplers').map(s => str(s.msg, 'name'));
          const place = (name: string) => (samplers.indexOf(name) + samplers.length + 1) % (samplers.length + 1);
          textures.sort((a, b) => place(a.sampler) - place(b.sampler));
        }
        const texture = textures[0]?.path || str(m, 'tile_set');
        const anim = str(m, 'default_animation');
        if (!texture) throw new Error('No image is set');
        const frames = await this.res.frames(texture);
        const frame = frames.get(anim);
        if (!frame) throw new Error(`No animation "${anim}" in ${texture}`);
        const manual = str(m, 'size_mode') === 'SIZE_MODE_MANUAL';
        const size = sub(m, 'size');
        const s9 = sub(m, 'slice9');
        const look = await this.look(material, m);
        // The others show the picture with the name of the current one. Images come before animations in the list.
        const own = textures.length > 1 ? nameOf(frames, frame) : '';
        const more = await Promise.all(textures.slice(1).map(async t => {
          const f = (await this.res.frames(t.path).catch(() => undefined))?.get(own);
          return { sampler: t.sampler, ...(f && { frame: f }) };
        }));
        const flip = await flipOf(this.res, texture, anim, { offset: num(m, 'offset'), rate: num(m, 'playback_rate', 1), others: textures.slice(1).map(t => t.path) });
        return {
          ...(more.length && { sampler: textures[0].sampler, more }),
          ...(look && { look }),
          kind: 'sprite',
          frame,
          ...(flip && { flip }),
          ...(manual && { size: [num(size, 'x'), num(size, 'y')] as [number, number] }),
          ...(s9 && { slice9: vec4(s9, 0, 0) }),
          ...(/ADD/.test(str(m, 'blend_mode')) && { additive: true }),
        };
      }
      case 'label': {
        const size = sub(m, 'size');
        const font = await fontInfo(this.res, str(m, 'font'));
        return {
          kind: 'label',
          text: str(m, 'text'),
          size: [num(size, 'x'), num(size, 'y')],
          color: vec4(sub(m, 'color'), 1, 1),
          outline: vec4(sub(m, 'outline'), 0, 1),
          pivot: str(m, 'pivot', 'PIVOT_CENTER'),
          lineBreak: bool(m, 'line_break'),
          shadow: vec4(sub(m, 'shadow'), 0, 1),
          material: str(m, 'material'),
          tracking: num(m, 'tracking'),
          fontSize: num(m, 'font_size', 16),
          ...arcOf(m),
          blend: str(m, 'blend_mode', 'BLEND_MODE_ALPHA').replace('BLEND_MODE_', ''),
          leading: num(m, 'leading', 1),
          font,
        };
      }
      case 'model': {
        if (/\.dae$/i.test(str(m, 'mesh'))) throw new Error(`Defold no longer builds Collada files. Export ${str(m, 'mesh')} as .glb or .gltf.`);
        const materials = await Promise.all(all(m, 'materials').map(async ({ msg }): Promise<ModelMaterial> => {
          const look = await this.look(str(msg, 'material'), msg!);
          return { name: str(msg, 'name'), ...(look && { look }), textures: await this.textures(all(msg, 'textures').map(t => ({ sampler: str(t.msg, 'sampler'), texture: str(t.msg, 'texture') }))) };
        }));
        // The way models were written before they could have several materials.
        if (!materials.length) {
          const look = str(m, 'material') ? await this.look(str(m, 'material'), parse('')) : undefined;
          materials.push({ name: '', ...(look && { look }), textures: await this.textures(all(m, 'textures').map(f => ({ sampler: '', texture: scalarOf(m, f) }))) });
        }
        // Without its animations a model still has a pose.
        const clips = str(m, 'animations') ? await this.res.clips(str(m, 'animations')).catch(() => undefined) : undefined;
        return { kind: 'model', mesh: str(m, 'mesh'), materials, ...(clips?.length && { clips }), animation: str(m, 'default_animation') };
      }
      case 'mesh': {
        const vertices = str(m, 'vertices');
        if (!vertices) throw new Error('No vertices are set');
        const look = str(m, 'material') ? await this.look(str(m, 'material'), parse('')) : undefined;
        const primitive = str(m, 'primitive_type', 'PRIMITIVE_TRIANGLES');
        return {
          kind: 'model', mesh: vertices, animation: '',
          materials: [{ name: '', ...(look && { look }), textures: await this.textures(all(m, 'textures').map(f => ({ sampler: '', texture: scalarOf(m, f) }))) }],
          buffer: { primitive: /LINES/.test(primitive) ? 'lines' : /STRIP/.test(primitive) ? 'strip' : 'triangles', position: str(m, 'position_stream') || 'position', normal: str(m, 'normal_stream') || 'normal' },
        };
      }
      case 'spinemodel': {
        const look = str(m, 'material') ? await this.look(str(m, 'material'), parse('')) : undefined;
        return { kind: 'spine', ...(look && { look }), spine: await this.res.spineInfo(str(m, 'spine_scene'), str(m, 'default_animation'), str(m, 'skin')), ...(/ADD/.test(str(m, 'blend_mode')) && { additive: true }) };
      }
      case 'collisionobject': {
        const shape = sub(m, 'embedded_collision_shape');
        const data = all(shape, 'data').map(f => parseFloat(rawOf(shape!, f)));
        const shapes = all(shape, 'shapes').flatMap((f, n): Shape[] => {
          const kind = str(f.msg, 'shape_type').replace('TYPE_', '').toLowerCase();
          if (kind !== 'sphere' && kind !== 'box' && kind !== 'capsule') return [];
          const at = num(f.msg, 'index');
          return [{ type: kind, data: data.slice(at, at + num(f.msg, 'count')), t: transformOf(f.msg!), n, at }];
        });
        return shapes.length ? { kind: 'shapes', shapes, trigger: /TRIGGER/.test(str(m, 'type')) } : { kind: 'icon' };
      }
      case 'camera': {
        const [w, hh] = await displaySize(this.res);
        const [near, far] = [num(m, 'near_z'), num(m, 'far_z')];
        if (num(m, 'orthographic_projection')) {
          // The other modes fit the zoom to the window. In one of the size of the project it is 1.
          const zoom = str(m, 'orthographic_mode', 'ORTHO_MODE_FIXED') === 'ORTHO_MODE_FIXED' ? num(m, 'orthographic_zoom', 1) : 1;
          if (!(zoom > 0)) return { kind: 'icon' };
          return { kind: 'camera', flat: true, near: [w / zoom / 2, hh / zoom / 2, near], far: [w / zoom / 2, hh / zoom / 2, far] };
        }
        const slope = Math.tan(num(m, 'fov') / 2);
        const aspect = num(m, 'auto_aspect_ratio') ? w / hh : num(m, 'aspect_ratio');
        if (!(slope > 0 && aspect > 0 && Number.isFinite(slope))) return { kind: 'icon' };
        const at = (z: number): [number, number, number] => [slope * z * aspect, slope * z, z];
        return { kind: 'camera', flat: false, near: at(near), far: at(far) };
      }
      case 'tilemap':
      case 'tilegrid': {
        const source = await this.res.message(str(m, 'tile_set'));
        const look = await this.look(str(m, 'material', '/builtins/materials/tile_map.material'), m);
        return {
          kind: 'tilemap',
          ...(look && { look }),
          image: str(source, 'image'),
          info: tileInfo(source),
          layers: all(m, 'layers')
            .filter(l => num(l.msg, 'is_visible', 1) !== 0)
            .map(l => ({
              z: num(l.msg, 'z'),
              cells: all(l.msg, 'cell').flatMap(c => [
                num(c.msg, 'x'), num(c.msg, 'y'), num(c.msg, 'tile'),
                (num(c.msg, 'h_flip') ? 1 : 0) | (num(c.msg, 'v_flip') ? 2 : 0) | (num(c.msg, 'rotate90') ? 4 : 0),
              ]),
            })),
        };
      }
      default:
        return { kind: 'icon' };
    }
  }
}

/** A file that is one component, on its own. */
export async function componentNode(res: Resources, type: string, root: Message): Promise<SceneNode> {
  const node: SceneNode = { key: '/' + type, id: type, kind: 'component', type, t: { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }, children: [] };
  try {
    node.visual = await new Builder(res).visual(type, root);
  } catch (e) {
    node.error = (e as Error).message;
  }
  node.sig = JSON.stringify([node.visual, node.error]);
  return node;
}
export async function buildScene(res: Resources, root: Message, ext: string, self: string): Promise<SceneNode[]> {
  const b = new Builder(res);
  return ext === 'collection' ? b.collection(root, [], '', [self]) : b.components(root, [], '');
}
