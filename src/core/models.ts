import type { Resources } from './resources';
import type { SceneNode } from './scene';
import type { SpineScene } from './spineScene';
import { all, Message, str } from './textproto';

/** One animation of a model: where it is stored, and its number in that file. */
export interface Clip {
  name: string;
  duration: number;
  /** Defold leaves out what comes before the first key. */
  start: number;
  file: string;
  at: number;
}
interface Gltf {
  animations?: { name?: string; samplers: { input: number }[] }[];
  accessors?: { min?: number[]; max?: number[] }[];
  meshes?: { primitives: { attributes: { POSITION: number }; indices?: number }[] }[];
  skins?: { joints: number[] }[];
}

/** The description inside a `.glb` or `.gltf`, without its data. */
export function readGltf(data: Uint8Array): Gltf {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const binary = data.length > 20 && view.getUint32(0, true) === 0x46546c67;
  const json = binary ? data.subarray(20, 20 + view.getUint32(12, true)) : data;
  return JSON.parse(new TextDecoder().decode(json)) as Gltf;
}

export function clipsOf(gltf: Gltf, file: string): Clip[] {
  return (gltf.animations ?? []).map((a, at) => {
    const times = a.samplers.map(s => gltf.accessors?.[s.input]);
    const start = times.length ? Math.min(...times.map(t => t?.min?.[0] ?? 0)) : 0;
    return { name: a.name ?? '', file, at, start, duration: Math.max(start, ...times.map(t => t?.max?.[0] ?? 0)) - start };
  });
}

/** What the editor of a `.model` shows; it plays like a Spine skeleton. */
export async function buildModel(res: Resources, root: Message, nodes: SceneNode[]): Promise<SpineScene> {
  const [node] = nodes;
  const scene: SpineScene = { json: '', frames: {}, animations: [], skins: [], skin: '', bones: 0, slots: 0, version: '', missing: [], problems: [], node };
  const mesh = str(root, 'mesh');
  if (!mesh) scene.problems.push('No mesh is set');
  else {
    try {
      const { bones } = await res.modelFile(mesh);
      scene.bones = bones;
    } catch (e) {
      scene.problems.push(`Mesh: ${(e as Error).message}`);
    }
  }
  const from = str(root, 'animations');
  if (from) {
    try {
      scene.animations = (await res.clips(from)).map(({ name, duration }) => ({ name, duration, events: [] }));
      const first = str(root, 'default_animation');
      if (first && !scene.animations.some(a => a.name === first)) scene.problems.push(`Default animation: no "${first}" in ${from}`);
    } catch (e) {
      scene.problems.push(`Animations: ${(e as Error).message}`);
    }
  }
  for (const { msg } of all(root, 'materials')) for (const t of all(msg, 'textures')) {
    const path = str(t.msg, 'texture');
    if (path && !(await res.source.readHead?.(path, 1) ?? (await res.source.readBytes(path)))) scene.problems.push(`File not found: ${path}`);
  }
  return scene;
}
