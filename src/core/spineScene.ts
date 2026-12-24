import type { Frame, Resources } from './resources';
import type { SceneNode } from './scene';
import { AnimationInfo, BoneInfo, matchRegions } from './spine';
import { Message, str } from './textproto';

/** What the editor of a `.spinescene` shows. */
export interface SpineScene {
  json: string;
  frames: Record<string, Frame>;
  animations: AnimationInfo[];
  skins: string[];
  /** The skin to start with. */
  skin: string;
  bones: number;
  slots: number;
  tree?: BoneInfo[];
  /** A skin without images, to put others into. */
  empty?: string;
  version: string;
  /** Images the skeleton names that are not in the atlas. */
  missing: string[];
  problems: string[];
  /** A model instead of a skeleton. */
  node?: SceneNode;
}

export async function buildSpineScene(res: Resources, root: Message): Promise<{ scene: SpineScene; nodes: SceneNode[] }> {
  const [json, atlas] = [str(root, 'spine_json'), str(root, 'atlas')];
  const scene: SpineScene = { json, frames: {}, animations: [], skins: [], skin: '', bones: 0, slots: 0, version: '', missing: [], problems: [] };
  // One of the two files can be shown, or listed, without the other.
  const attempt = async <T>(path: string, what: string, load: () => Promise<T>) => {
    try {
      if (path) return await load();
      scene.problems.push(`No ${what} is set`);
    } catch (e) {
      scene.problems.push(`${what[0].toUpperCase()}${what.slice(1)}: ${(e as Error).message}`);
    }
    return undefined;
  };
  const skeleton = await attempt(json, 'skeleton', () => res.skeleton(json));
  const images = await attempt(atlas, 'atlas', () => res.frames(atlas));
  if (skeleton) {
    const { regions, animations, ...rest } = skeleton;
    Object.assign(scene, rest, { animations: skeleton.list }, images && matchRegions(regions, images));
    delete (scene as { list?: unknown }).list;
  }
  const t: SceneNode['t'] = { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };
  return { scene, nodes: [{ key: '/spine', id: 'spine', kind: 'component', type: 'spinemodel', t, sig: JSON.stringify([json, atlas]), children: [] }] };
}
