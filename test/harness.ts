import { checkLibraries } from '../src/host/libraries';
// Runs the editor in a plain browser, on a copy of the file held in memory.
//   npm run harness -- <file inside a Defold project> [port]
import { existsSync, readFileSync } from 'node:fs';
import { createServer, ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import { Resources } from '../src/core/resources';
import { extOf } from '../src/core/schema';
import { findDefold } from '../src/host/defold';
import { findProjectRoot, ProjectSource } from '../src/host/project';
import { tmpdir } from 'node:os';
import { ParticleRuntime } from '../src/host/particleRuntime';
import { PackRuntime } from '../src/host/packRuntime';
import { PreviewRuntime } from '../src/host/previewRuntime';
import { SpineRuntime } from '../src/host/spineRuntime';
import { EditorSession } from '../src/host/session';

const dist = join(__dirname, '..');
const port = Number(process.argv[3] ?? 4173);
let current: { session: EditorSession; text: string; undo: string[]; project: ProjectSource } | undefined;
const particles = new ParticleRuntime(findDefold(process.env.DEFOLD), tmpdir(), join(dist, 'java'));
const preview = new PreviewRuntime(findDefold(process.env.DEFOLD), tmpdir(), join(dist, 'java'));
let client: ServerResponse | undefined;
/** Bytes take their own way to the page: in VS Code they cost next to nothing, unlike in JSON. */
const blobs = new Map<string, Uint8Array>();
let blobCount = 0;
const keep = (data: Uint8Array) => (blobs.set(String(++blobCount), data), String(blobCount));

function openFile(file: string, text?: string) {
  const root = findProjectRoot(file);
  if (!root) throw new Error(`No game.project above ${file}`);
  const project = new ProjectSource(root, findDefold(process.env.DEFOLD)?.jar);
  const runtime = process.env.NO_SPINE ? new SpineRuntime(project, undefined, tmpdir(), '') : new SpineRuntime(project, findDefold(process.env.DEFOLD), tmpdir(), join(dist, 'java'));
  const packer = new PackRuntime(project, findDefold(process.env.DEFOLD), tmpdir(), join(dist, 'java'));
  const state = { text: text ?? readFileSync(file, 'utf8'), undo: [] as string[] } as NonNullable<typeof current>;
  state.session = new EditorSession(
    {
      getText: () => state.text,
      setText: async t => {
        state.undo.push(state.text);
        state.text = t;
        void state.session.refresh();
      },
      post: m => client?.write(`data: ${JSON.stringify('data' in m && m.data ? { ...m, data: undefined, blob: keep(m.data) } : m)}\n\n`),
      pickResource: async exts => (await project.list(exts))[0],
      resourceUri: p => (project.toFile(p) && existsSync(project.toFile(p)!) ? '/file?path=' + encodeURIComponent(p) : undefined),
      pickResources: async (exts, except) => (await project.list(exts)).filter(p => !except.includes(p)).slice(0, 3),
      openResource: p => console.log('open', p),
      settings: { meta: () => project.settingsMeta(), fetched: u => project.fetched(u), fetch: async () => console.log('fetch'), versions: async (u: string[]) => checkLibraries(u), openPage: () => {} },
      spine: r => runtime.pose(r),
      preview,
      pack: j => packer.pack(j),
      compress: j => packer.compress(j),
      particles: r => particles.simulate(r),
    },
    new Resources(project), project.toResource(file), extOf(file),
  );
  state.project = project;
  current = state;
}
openFile(resolve(process.argv[2]));

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><title>Harness</title><link rel="stylesheet" href="/webview.css"><div id="app"></div><script>
let queue = Promise.resolve();
const events = new EventSource('/events');
const ready = new Promise(r => events.onopen = r);
events.onmessage = async e => { const m = JSON.parse(e.data); if (m.blob) m.data = new Uint8Array(await (await fetch('/blob?id=' + m.blob)).arrayBuffer()); dispatchEvent(new MessageEvent('message', { data: m })); };
window.acquireVsCodeApi = () => ({ getState() {}, setState() {}, postMessage(m) { queue = queue.then(() => ready).then(() => fetch('/post', { method: 'POST', body: JSON.stringify(m) })); } });
</script><script src="/webview.js"></script>`;

createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://localhost');
  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
    client = res;
  } else if (url.pathname === '/post') {
    let body = '';
    for await (const c of req) body += c;
    res.end();
    await current!.session.handle(JSON.parse(body));
  } else if (url.pathname === '/blob') {
    const id = url.searchParams.get('id')!;
    res.end(blobs.get(id));
    blobs.delete(id);
  } else if (url.pathname === '/file') res.end(readFileSync(current!.project.toFile(url.searchParams.get('path')!)!));
  else if (url.pathname === '/text') res.end(current!.text);
  else if (url.pathname === '/webview.js' || url.pathname === '/webview.css') {
    res.setHeader('content-type', url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
    res.end(readFileSync(join(dist, url.pathname)));
  } else if (url.pathname === '/') {
    const file = url.searchParams.get('file');
    // ?file=<any file of the project>&spine=<path of a .spinescene>&anim=<name> shows just that skeleton.
    const spine = url.searchParams.get('spine');
    if (file) openFile(resolve(file), spine ? `embedded_components {\n  id: "spine"\n  type: "spinemodel"\n  data: "spine_scene: \\"${spine}\\"\\ndefault_animation: \\"${url.searchParams.get('anim') ?? ''}\\"\\nskin: \\"${url.searchParams.get('skin') ?? ''}\\"\\n"\n}\n` : undefined);
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
  } else res.writeHead(404).end();
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
