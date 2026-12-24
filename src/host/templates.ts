import type { ProjectSource } from './project';

export interface Template {
  ext: string;
  label: string;
  text: string;
}
const LABELS: Record<string, string> = {
  go: 'Game Object', gui: 'GUI', gui_script: 'GUI Script', lua: 'Lua Module', particlefx: 'Particle FX', vp: 'Vertex Program', fp: 'Fragment Program', cp: 'Compute Program', glsl: 'Shader Include',
  tilesource: 'Tile Source', tilemap: 'Tile Map', collisionobject: 'Collision Object', collectionproxy: 'Collection Proxy', collectionfactory: 'Collection Factory', animationset: 'Animation Set', appmanifest: 'App Manifest',
  spinescene: 'Spine Scene', spinemodel: 'Spine Model', rivescene: 'Rive Scene', rivemodel: 'Rive Model',
};
const FIRST = ['collection', 'go', 'script', 'gui', 'gui_script', 'lua', 'atlas', 'particlefx', 'font', 'material'];
/** These belong to the Defold editor itself. */
const SKIP = /^(editor_script|editor_localization|emitter)$/;

export async function templates(source: ProjectSource): Promise<Template[]> {
  const found = new Map<string, Template>();
  const add = (path: string, data: Uint8Array | undefined) => {
    const ext = /template\.(\w+)$/.exec(path)?.[1];
    if (!ext || !data || SKIP.test(ext) || found.has(ext)) return;
    found.set(ext, { ext, label: LABELS[ext] ?? ext.split('_').map(w => w[0].toUpperCase() + w.slice(1)).join(' '), text: Buffer.from(data).toString('utf8') });
  };
  for (const [path, data] of await source.fromEditor(/^templates\/template\.\w+$/)) add(path, data);
  for (const path of (await source.list([])).filter(p => /\/templates\/template\.\w+$/.test(p))) add(path, await source.readBytes(path));
  const rank = (t: Template) => (FIRST.includes(t.ext) ? FIRST.indexOf(t.ext) : FIRST.length);
  return [...found.values()].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}
export const fileFromTemplate = (t: Template, file: string) => t.text.replaceAll('{{NAME}}', () => file.replace(/^.*\//, '').replace(/\.[^.]*$/, ''));
