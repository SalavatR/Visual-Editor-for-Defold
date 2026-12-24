// New projects from the templates, tutorials and samples that Defold offers on its welcome screen.
import { mkdir, mkdtemp, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { setSetting } from '../core/settings';
import { Zip } from './zip';

export interface ProjectTemplate {
  name: string;
  description: string;
  group: string;
  /** Not part of Defold: has to be downloaded from here. */
  url?: string;
  /** Archive inside Defold. */
  entry?: string;
}
/** Enough to start with when there is no Defold. */
const EMPTY: Record<string, string> = {
  'game.project': '[bootstrap]\nmain_collection = /main/main.collectionc\n\n[script]\nshared_state = 1\n\n[display]\nwidth = 960\nheight = 640\nhigh_dpi = 1\n',
  'main/main.collection': 'name: "main"\nscale_along_z: 0\n',
  'input/game.input_binding': 'mouse_trigger {\n  input: MOUSE_BUTTON_1\n  action: "touch"\n}\n',
  '.gitignore': '/.internal\n/build\n/.editor_settings\n.DS_Store\nThumbs.db\n',
};
const BASIC: ProjectTemplate = { name: 'Empty Project', description: 'A blank project with one empty collection.', group: 'Templates' };
const MAX = 2 ** 30;

/** What the given Defold offers, or only an empty project without one. */
export async function projectTemplates(jar?: string): Promise<ProjectTemplate[]> {
  const zip = jar ? await Zip.open(jar).catch(() => undefined) : undefined;
  const text = async (name: string) => Buffer.from((await zip?.read(name)) ?? []).toString('utf8');
  const names = new Map((await text('localization/en.editor_localization')).split(/\r?\n/).flatMap(l => {
    const m = /^(welcome\.[\w.-]+)\s*=\s*(.*)$/.exec(l);
    return m ? [[m[1], m[2]] as const] : [];
  }));
  // Older versions of Defold have the texts themselves in place of the keys.
  const said = (key: string) => names.get(key) ?? key;
  const out: ProjectTemplate[] = [];
  let group = '';
  let now: Record<string, string> = {};
  const close = () => {
    const url = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/archive\/[\w./-]+\.zip$/.test(now['zip-url'] ?? '') ? now['zip-url'] : undefined;
    const entry = now.name ? `template-projects/${now.name}.zip` : '';
    const own = zip?.entries.has(entry);
    if (now.name && (own || url)) out.push({ name: said(now.name), description: said(now.description ?? ''), group, ...(own ? { entry } : { url }) });
    now = {};
  };
  for (const [, key, value] of (await text('welcome/welcome.edn')).replace(/^\s*;.*$/gm, '').matchAll(/:(label|name|description|zip-url)\s+"((?:[^"\\]|\\.)*)"/g)) {
    if (key === 'label' || key === 'name') close();
    if (key === 'label') group = said(value).toLowerCase().replace(/^./, c => c.toUpperCase());
    else now[key] = value.replace(/\\(.)/g, '$1');
  }
  close();
  return out.length ? out : [BASIC];
}

/** Name of the folder for a project. */
export const folderName = (title: string) => title.trim().toLowerCase().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '') || 'my-project';

/** Makes the project in `folder`, which must not exist or be empty. Leaves nothing behind when it fails. */
export async function createProject(o: { template: ProjectTemplate; folder: string; title: string; jar?: string; signal?: AbortSignal; fetch?: typeof fetch; progress?(done: number): void }): Promise<void> {
  const there = await readdir(o.folder).catch(e => (e.code === 'ENOENT' ? undefined : Promise.reject(e)));
  if (there?.length) throw new Error(`${o.folder} already exists and is not empty`);
  const parent = dirname(o.folder);
  await mkdir(parent, { recursive: true });
  const temp = await mkdtemp(join(parent, `.${basename(o.folder)}-`));
  try {
    const out = join(temp, 'project');
    const { url, entry } = o.template;
    if (url || entry) {
      const file = join(temp, 'template.zip');
      const data = entry ? await (await Zip.open(o.jar!)).read(entry) : await download(url!, o);
      if (!data) throw new Error('This template is no longer in Defold');
      await writeFile(file, data);
      await unzipProject(await Zip.open(file), out, o.signal);
    } else for (const [name, text] of Object.entries(EMPTY)) await write(out, name, Buffer.from(text));
    const settings = join(out, 'game.project');
    await writeFile(settings, setSetting(await readFile(settings, 'utf8'), 'project', 'title', o.title));
    o.signal?.throwIfAborted();
    if (there) await rmdir(o.folder);
    await rename(out, o.folder);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function download(url: string, o: { signal?: AbortSignal; fetch?: typeof fetch; progress?(done: number): void }): Promise<Buffer> {
  const answer = await (o.fetch ?? fetch)(url, { headers: { 'user-agent': 'defold-setup' }, signal: o.signal }).catch(e => {
    throw o.signal?.aborted ? e : new Error('The template cannot be downloaded. Is there an internet connection?');
  });
  if (!answer.ok || !answer.body) throw new Error(`The template cannot be downloaded: the server answered with status ${answer.status}`);
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of answer.body as unknown as AsyncIterable<Uint8Array>) {
    parts.push(part);
    if ((size += part.length) > MAX) throw new Error('The template is too large');
    o.progress?.(size);
  }
  return Buffer.concat(parts);
}
async function write(root: string, name: string, data: Uint8Array) {
  const file = join(root, ...name.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
}
/** Archives of GitHub have everything in one folder. The project is where the topmost game.project is. */
async function unzipProject(zip: Zip, to: string, signal?: AbortSignal) {
  const files = [...zip.entries.keys()].filter(n => !n.endsWith('/'));
  const project = files.filter(n => /(^|\/)game\.project$/.test(n)).sort((a, b) => a.split('/').length - b.split('/').length)[0];
  if (!project) throw new Error('The template has no game.project');
  const root = project.slice(0, -'game.project'.length);
  for (const name of files) {
    signal?.throwIfAborted();
    if (!name.startsWith(root)) continue;
    const path = name.slice(root.length);
    if (/(^|\/)\.\.?(\/|$)|^\/|[\\:\0]/.test(path)) throw new Error(`The template has a file with a forbidden name: ${path}`);
    await write(to, path, (await zip.read(name))!);
  }
}
