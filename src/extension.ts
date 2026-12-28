import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { extOf, useSchema } from './core/schema';
import { Resources } from './core/resources';
import { compare } from './core/compare';
import type { Path } from './core/edit';
import { all, parse, str } from './core/textproto';
import type { ToHost } from './core/protocol';
import type { DefoldInstall } from './host/defold';
import { ParticleRuntime } from './host/particleRuntime';
import { PackRuntime } from './host/packRuntime';
import { PreviewRuntime } from './host/previewRuntime';
import { ManifestRuntime } from './host/manifestRuntime';
import { installedSchema } from './host/schemas';
import { SpineRuntime } from './host/spineRuntime';
import { findProjectRoot, ProjectSource } from './host/project';
import { EditorSession } from './host/session';
import { VersionSource } from './host/git';
import { checkLibraries } from './host/libraries';
import { gitApi, Merges, refOf, refsFor } from './merging';
import { registerNewFile } from './newFile';
import { registerNewProject } from './newProject';
import { registerReferences } from './references';
import { registerTranslations } from './translations';
import { registerRun } from './run';
import { registerEditorScripts } from './editorScripts';
import { Setup } from './setup';
import { registerBuilds } from './builds';
import { ARCHIVE, ArchiveFiles, archiveUri, pickArchived } from './archive';

/** An open visual editor. */
interface Handle {
  path: string;
  uri: string;
  panel: vscode.WebviewPanel;
  session: EditorSession;
  /** Shows a stored version, which edits in the project do not change. */
  stored: boolean;
  refresh(): void;
  /** Without paths, everything. */
  forget(paths?: string[]): void;
}
interface Project {
  source: ProjectSource;
  resources: Resources;
  sessions: Set<Handle>;
  spine: SpineRuntime;
  particles: ParticleRuntime;
  preview: PreviewRuntime;
  packer: PackRuntime;
  manifest: ManifestRuntime;
}

class Projects implements vscode.Disposable {
  private projects = new Map<string, Project>();
  private disposables: vscode.Disposable[] = [];
  constructor(private context: vscode.ExtensionContext, readonly install: (root: string) => DefoldInstall | undefined, readonly layers: (root: string) => string[]) {}

  /** The fields of the project's own Defold are used from now on. With several projects open, those of the one in front. */
  async useFields(root: string) {
    const defold = this.install(root);
    const wanted = (this.front = defold?.jar ?? '');
    if (this.fields === wanted) return;
    const schema = await installedSchema(defold, this.context.globalStorageUri.fsPath, join(this.context.extensionPath, 'dist', 'java'));
    if (this.front !== wanted || this.fields === wanted) return;
    this.fields = wanted;
    useSchema(schema, defold?.version);
    for (const p of this.projects.values()) for (const s of p.sessions) s.refresh();
  }
  private front?: string;
  private fields?: string;

  /** Goes on with the Defold that is chosen now. Open editors stay as they are. */
  defoldChanged(only?: string) {
    for (const [root, p] of this.projects) {
      if (only !== undefined && root !== only) continue;
      const defold = this.install(root);
      p.source.layers = this.layers(root);
      p.source.librariesChanged();
      p.source.useEditor(defold?.jar);
      this.onArchives?.(root);
      for (const helper of [p.spine, p.particles, p.preview, p.packer, p.manifest]) helper.use(defold);
      p.resources.invalidate();
      for (const s of p.sessions) if (!s.stored) {
        s.forget();
        s.refresh();
      }
      if (p.sessions.size) void this.useFields(root);
    }
  }
  /** What was read for a project is dropped when no editor was open and nobody asked for anything during this time. */
  /** The libraries of a project, or its Defold, are others now. */
  onArchives?: (root: string) => void;
  private rests = new Map<string, NodeJS.Timeout>();
  rest(root: string) {
    clearTimeout(this.rests.get(root));
    this.rests.set(root, setTimeout(() => {
      this.rests.delete(root);
      const p = this.projects.get(root);
      if (!p || p.sessions.size) return;
      p.source.release();
      p.resources.release();
    }, 60000));
  }
  /** What is selected in the visual editor in front. Nodes of a GUI are known there by their id. */
  selected(): { path: string; paths: Path[] } | undefined {
    for (const p of this.projects.values()) for (const h of p.sessions) {
      if (!h.panel.active || h.stored || !h.uri.startsWith('file:')) continue;
      const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === h.uri);
      const gui = doc && h.path.endsWith('.gui') ? all(parse(doc.getText()), 'nodes').map(n => str(n.msg, 'id')) : undefined;
      const paths = h.session.selection.filter(s => s.length).map((s): Path => (gui && s[0] === 'node' ? ['nodes', gui.indexOf(String(s[1]))] : s));
      return { path: h.path, paths: paths.filter(s => !s.includes(-1)) };
    }
    return undefined;
  }
  get(root: string): Project {
    let p = this.projects.get(root);
    if (!p?.sessions.size) this.rest(root);
    if (p) return p;
    const defold = this.install(root);
    const source = new ProjectSource(root, defold?.jar, file => vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath === file)?.getText());
    source.layers = this.layers(root);
    const storage = this.context.globalStorageUri.fsPath;
    const classes = join(this.context.extensionPath, 'dist', 'java');
    const project: Project = (p = { source, resources: new Resources(source), sessions: new Set(), spine: new SpineRuntime(source, defold, storage, classes), particles: new ParticleRuntime(defold, storage, classes), preview: new PreviewRuntime(defold, storage, classes), packer: new PackRuntime(source, defold, storage, classes), manifest: new ManifestRuntime(defold, storage, classes) });
    this.projects.set(root, project);

    let timer: NodeJS.Timeout | undefined;
    /** Files that the pages keep. `everything`: libraries or settings changed, so any of them may differ. */
    let kept: string[] = [];
    let everything = false;
    let paths = new Set<string>();
    // Builds and branch switches touch many files at once: refresh a single time.
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const s of project.sessions) {
          if (s.stored) continue;
          if (everything || kept.length) s.forget(everything ? undefined : kept);
          // A session already follows its own document.
          if (paths.size > 1 || !paths.has(s.path)) s.refresh();
        }
        kept = [];
        everything = false;
        paths = new Set();
      }, 150);
    };
    const changed = (uri: vscode.Uri, listing: boolean) => {
      const path = source.toResource(uri.fsPath);
      if (path.startsWith('/build/') || path.startsWith('/.git/')) return;
      if (listing) source.filesChanged();
      if (path.startsWith('/.internal/lib/') || path === '/game.project') {
        source.librariesChanged();
        if (path !== '/game.project') this.onArchives?.(root);
        project.spine.reset();
        everything = true;
        project.resources.invalidate();
      } else if (path.startsWith('/.')) return;
      // Most files of a project have nothing to do with the open scenes. Descriptions of settings are read past the cache.
      else if (!project.resources.uses(path) && !path.endsWith('.properties')) return;
      // A folder came or went, which is reported without its files: images, shaders, or anything else.
      if (listing && project.resources.holds(path)) everything = true;
      project.resources.invalidate(path);
      paths.add(path);
      if (/\.(png|jpe?g|webp|glb|gltf|bin|spinejson|skel|ttf|otf|fnt|font|material|vp|fp|glsl)$/i.test(path) && !kept.includes(path)) kept.push(path);
      if (project.sessions.size) later();
    };
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**/*'));
    this.disposables.push(
      watcher,
      watcher.onDidChange(u => changed(u, false)),
      watcher.onDidCreate(u => changed(u, true)),
      watcher.onDidDelete(u => changed(u, true)),
      // Unsaved edits in one editor show up in the scenes that use the file.
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.contentChanges.length && e.document.uri.scheme === 'file' && e.document.uri.fsPath.startsWith(root + sep)) changed(e.document.uri, false);
      }),
    );
    return project;
  }
  dispose() {
    for (const t of this.rests.values()) clearTimeout(t);
    for (const p of this.projects.values()) {
      p.spine.dispose();
      p.particles.dispose();
      p.preview.dispose();
      p.packer.dispose();
      p.manifest.dispose();
    }
    this.disposables.forEach(d => d.dispose());
  }
}

class VisualEditor implements vscode.CustomTextEditorProvider {
  private compared = new Set<Handle>();
  constructor(private context: vscode.ExtensionContext, private projects: Projects, private fetch: (root: string) => Promise<void>, private merges: Merges) {}

  /** The comparison on screen, older version first. */
  get pair(): [vscode.Uri, vscode.Uri] | undefined {
    const [a, b] = [...this.compared].filter(h => h.panel.visible);
    if (!a || !b) return undefined;
    const uris = [vscode.Uri.parse(a.uri), vscode.Uri.parse(b.uri)] as [vscode.Uri, vscode.Uri];
    return uris[0].scheme === 'file' ? [uris[1], uris[0]] : uris;
  }

  private peer(project: Project, handle: Handle): Handle | undefined {
    return [...project.sessions].find(o => areSides(handle, o));
  }
  /** Marks the differences on both sides of every open comparison. */
  private compare(project: Project) {
    const done = new Set<Handle>();
    for (const first of project.sessions) {
      const second = this.peer(project, first);
      if (done.has(first) || !second || done.has(second)) continue;
      // The file on disk is always the newer side; of two stored versions the older one opens first.
      const [a, b] = first.uri.startsWith('file:') ? [second, first] : [first, second];
      done.add(a).add(b);
      if (this.merges.side(a.uri) && this.merges.side(b.uri)) {
        this.merges.show([a, b]);
        continue;
      }
      const { before, after } = compare(a.session.nodes, b.session.nodes);
      a.session.post({ type: 'compare', changes: before });
      b.session.post({ type: 'compare', changes: after });
    }
    for (const h of this.compared) if (!done.has(h) && project.sessions.has(h)) h.session.post({ type: 'compare', changes: null });
    this.compared = done;
  }

  async resolveCustomTextEditor(document: vscode.TextDocument, panel: vscode.WebviewPanel) {
    const { webview } = panel;
    const root = findProjectRoot(document.uri.fsPath);
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist');
    // Older versions, for example from git, are shown next to the file they belong to.
    const readonly = document.uri.scheme !== 'file';
    if (!root) {
      webview.html = '<p>This file is not inside a Defold project: no <code>game.project</code> was found in the folders above it.</p>';
      return;
    }
    webview.options = { enableScripts: true, localResourceRoots: [dist, vscode.Uri.file(root)] };
    const project = this.projects.get(root);
    void this.projects.useFields(root);
    // A stored version is shown with the images, templates and materials it had at that time.
    const ref = refOf(document.uri);
    const version = ref === undefined ? undefined : new VersionSource(root, this.projects.install(root)?.jar, refsFor(ref), (await gitApi())?.git.path);
    if (version) version.layers = this.projects.layers(root);
    let closed = false;
    const early = panel.onDidDispose(() => (closed = true));
    await version?.update();
    early.dispose();
    if (closed) return version?.dispose();
    const source = version ?? project.source;
    const resources = version ? new Resources(version) : project.resources;

    const session = new EditorSession(
      {
        getText: () => document.getText(),
        setText: async text => {
          // Replace only what differs, so that undo and other views of the file stay calm.
          const old = document.getText();
          let from = 0;
          while (from < old.length && from < text.length && old[from] === text[from]) from++;
          let tail = 0;
          while (tail < old.length - from && tail < text.length - from && old[old.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
          const edit = new vscode.WorkspaceEdit();
          edit.replace(document.uri, new vscode.Range(document.positionAt(from), document.positionAt(old.length - tail)), text.slice(from, text.length - tail));
          if (!(await vscode.workspace.applyEdit(edit))) throw new Error('VS Code rejected the change. Is the file read-only?');
        },
        post: m => {
          // VS Code passes on plain byte arrays only: a Buffer of Node arrives as useless JSON.
          if ('data' in m && m.data) m = { ...m, data: new Uint8Array(m.data) };
          if (this.context.extensionMode === vscode.ExtensionMode.Test) testHook.sent.push(m);
          void webview.postMessage(m);
        },
        pickResource: async exts => {
          const items = source.list(exts).then(list => list.map(p => ({ label: p.replace(/^.*\//, ''), description: p.replace(/[^/]*$/, ''), path: p })));
          return (await vscode.window.showQuickPick(items, { matchOnDescription: true, placeHolder: exts.length ? `Choose a file: ${exts.join(', ')}` : 'Choose a file' }))?.path;
        },
        pickResources: async (exts, except) => {
          const known = new Set(except);
          const items = source.list(exts).then(list => list.filter(p => !known.has(p)).map(p => ({ label: p.replace(/^.*\//, ''), description: p.replace(/[^/]*$/, ''), path: p })));
          return (await vscode.window.showQuickPick(items, { canPickMany: true, matchOnDescription: true, placeHolder: 'Type a name or folder, then tick the images to add' }))?.map(i => i.path) ?? [];
        },
        openResource: path => void openResource(source, path),
        snapping: { get: () => this.context.workspaceState.get(`snapping:${root}`), set: s => void this.context.workspaceState.update(`snapping:${root}`, s) },
        settings: { meta: () => source.settingsMeta(), fetched: urls => source.fetched(urls), fetch: () => this.fetch(root), versions: async urls => checkLibraries(urls, (await gitApi())?.git.path), openPage: page => void vscode.env.openExternal(vscode.Uri.parse(page)) },
        spine: request => project.spine.pose(request, source),
        preview: project.preview,
        pack: job => project.packer.pack(job, source),
        compress: job => project.packer.compress(job),
        manifest: (text, change) => project.manifest.form(text, change),
        particles: run => project.particles.simulate(run),
        resourceUri: path => {
          const file = source.onDisk(path);
          return file && existsSync(file) ? webview.asWebviewUri(vscode.Uri.file(file)).toString() : undefined;
        },
      },
      resources, source.toResource(document.uri.fsPath), /\.project(\.[^/\\]*)?$/.test(document.uri.fsPath) ? 'project' : extOf(document.uri.fsPath), document.uri.scheme === ARCHIVE ? 'archive' : readonly,
    );
    const handle: Handle = { path: source.toResource(document.uri.fsPath), uri: document.uri.toString(), panel, session, stored: version !== undefined, refresh: () => void session.refresh(true), forget: paths => session.forget(paths) };
    project.sessions.add(handle);
    testHook.receive = m => session.handle(m);
    session.onScene = () => this.compare(project);
    const receive = async (m: ToHost) => {
      try {
        if (m.type === 'peer') this.peer(project, handle)?.session.post(m);
        else if (m.type === 'mergeAt' || m.type === 'choose') {
          if (m.type === 'choose') this.merges.choose(handle.uri, m.side, m.id);
          else this.merges.goTo(handle.uri, m.id);
          this.compare(project);
        } else if (m.type === 'finishMerge') await this.merges.finish(handle.uri);
        else if (m.type === 'resolveConflict') await this.merges.start(document.uri);
        else await session.handle(m);
      } catch (e) {
        session.post({ type: 'error', message: (e as Error).message });
      }
    };
    if (ref !== undefined && this.context.extensionMode === vscode.ExtensionMode.Test) testHook.versions.set(ref, receive);
    const subscriptions = [
      webview.onDidReceiveMessage((m: ToHost) => void receive(m)),
      // Hidden tabs are unloaded; when shown again the page starts over and asks for its content.
      panel.onDidChangeViewState(() => {
        session.setVisible(panel.visible);
        if (panel.active) void this.projects.useFields(root);
        this.compare(project);
      }),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.document.uri.toString() !== document.uri.toString() || !e.contentChanges.length) return;
        if (!version) return void session.refresh();
        void version.update().then(differs => {
          if (differs) {
            resources.invalidate();
            handle.forget();
          }
          return session.refresh();
        });
      }),
    ];
    panel.onDidDispose(() => {
      project.sessions.delete(handle);
      if (!project.sessions.size) this.projects.rest(root);
      session.setVisible(false);
      version?.dispose();
      this.compare(project);
      subscriptions.forEach(s => s.dispose());
    });

    const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
    const uri = (f: string) => webview.asWebviewUri(vscode.Uri.joinPath(dist, f));
    webview.html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} blob: data:; connect-src ${webview.cspSource} blob: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'">
<link rel="stylesheet" href="${uri('webview.css')}"></head>
<body><div id="app"></div><script nonce="${nonce}" src="${uri('webview.js')}"></script></body></html>`;
  }
}

/** Two versions of one file that are on screen in the same place, as in a diff editor. */
const areSides = (a: Handle, b: Handle) =>
  a !== b && a.path === b.path && a.uri !== b.uri && a.panel.visible && b.panel.visible && a.panel.viewColumn === b.panel.viewColumn;

/** Lets the integration test watch and drive the last opened editor. */
const testHook = { sent: [] as unknown[], versions: new Map<string, (m: ToHost) => Promise<void>>(), receiveAt: async (ref: string, m: ToHost): Promise<void> => testHook.versions.get(ref)?.(m), receive: async (_: ToHost): Promise<void> => {} };

const VISUAL = /\.(collection|go|gui|atlas|tpatlas|particlefx|spinescene)$/;

/** Text resources with a form. */
const FORM = /\.(tilesource|tilemap|sprite|spinemodel|label|factory|collectionfactory|collectionproxy|collisionobject|sound|camera|model|mesh|cubemap|material|font|input_binding|render|render_target|display_profiles|texture_profiles|appmanifest|project)$|\/game\.project\.[^/]+$/;

async function openResource(source: ProjectSource, path: string) {
  const file = source.toFile(path);
  if (file && existsSync(file)) {
    const uri = vscode.Uri.file(file);
    // Scenes open next to the scene they were opened from; everything else in its default editor.
    await (VISUAL.test(path) ? vscode.commands.executeCommand('vscode.openWith', uri, 'visualEditorForDefold.scene') : vscode.commands.executeCommand('vscode.open', uri));
    return;
  }
  if (!file || !(await source.readBytes(path))) return void vscode.window.showErrorMessage(`File not found: ${path}`);
  // Library and builtin files live in archives.
  const uri = archiveUri(source.root, path);
  await (VISUAL.test(path) || FORM.test(path) ? vscode.commands.executeCommand('vscode.openWith', uri, viewTypeOf(uri)) : vscode.commands.executeCommand('vscode.open', uri));
}

function activeUri(): vscode.Uri | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom ? input.uri : undefined;
}

/** The two files of the comparison in front, if there is one. */
function activeDiff(): [vscode.Uri, vscode.Uri] | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputTextDiff ? [input.original, input.modified] : undefined;
}
async function openDiff(before: vscode.Uri, after: vscode.Uri, viewType: string, title = `${after.path.replace(/^.*\//, '')} (visual comparison)`) {
  const open = async () => {
    try {
      // The public command cannot pick the editor, the one behind it can. Without a column it would split the window.
      await vscode.commands.executeCommand('_workbench.diff', before, after, viewType === 'default' ? undefined : title, [vscode.ViewColumn.Active, { override: viewType }]);
    } catch {
      await vscode.commands.executeCommand('vscode.diff', before, after, title);
    }
  };
  const groups = vscode.window.tabGroups;
  const from = groups.activeTabGroup;
  const was = from.activeTab?.input instanceof vscode.TabInputCustom || from.activeTab?.input instanceof vscode.TabInputText ? from.activeTab : undefined;
  await open();
  // An editor that was opened just before takes the focus back once its page has loaded. The next command would go there.
  for (let i = 0; i < 4; i++) {
    if (groups.activeTabGroup.viewColumn === from.viewColumn && was && groups.activeTabGroup.activeTab?.label === was.label) await open();
    await new Promise(r => setTimeout(r, 75));
  }
}
const viewTypeOf = (uri: vscode.Uri) => (VISUAL.test(uri.path) ? 'visualEditorForDefold.scene' : 'visualEditorForDefold.form');

/** Shows the last committed version next to the current one. */
async function compareWithGit(uri = activeUri()) {
  const diff = activeDiff();
  if (diff && (!uri || uri.path === diff[1].path)) return openDiff(...diff, viewTypeOf(diff[1]));
  if (!uri) return;
  const api = await gitApi();
  const repository = api?.getRepository(uri);
  if (!api || !repository) return void vscode.window.showErrorMessage('This file is not in an open Git repository.');
  try {
    await repository.show('HEAD', uri.fsPath);
  } catch {
    return void vscode.window.showInformationMessage('There is no committed version of this file to compare with.');
  }
  await openDiff(api.toGitUri(uri, 'HEAD'), uri, viewTypeOf(uri));
}

async function projectRoot(): Promise<string | undefined> {
  const active = activeUri();
  const own = active?.scheme === 'file' || active?.scheme === ARCHIVE ? findProjectRoot(active.fsPath) : undefined;
  if (own) return own;
  const found = await vscode.workspace.findFiles('**/game.project', '**/{build,node_modules,.*}/**', 20);
  const roots = found.map(u => vscode.Uri.joinPath(u, '..').fsPath);
  return roots.length > 1 ? vscode.window.showQuickPick(roots, { placeHolder: 'Which project?' }) : roots[0];
}

const GO_IGNORED = 'goRecommendationIgnored';
/** VS Code offers the extension for the Go language for every .go file, also for game objects. Done once, so that it can be undone in the Extensions view. */
async function ignoreGo(memory: vscode.Memento) {
  if (memory.get(GO_IGNORED) || !(await vscode.workspace.findFiles('**/game.project', '**/node_modules/**', 1)).length) return;
  try {
    await vscode.commands.executeCommand('workbench.extensions.action.ignoreRecommendation', 'golang.go');
    await memory.update(GO_IGNORED, true);
  } catch {
    // An editor without this command: the offer stays.
  }
}

export function activate(context: vscode.ExtensionContext) {
  const setup: Setup = new Setup({
    extension: context, source: root => projects.get(root).source, projectRoot, fetch: root => run.fetch(root), changed: root => projects.defoldChanged(root),
    activeRoot: () => {
      const active = activeUri();
      return active?.scheme === 'file' ? findProjectRoot(active.fsPath) : undefined;
    },
  });
  const projects: Projects = new Projects(context, root => setup.install(root), root => setup.layers(root));
  const archives = new ArchiveFiles(root => projects.get(root).source);
  projects.onArchives = root => archives.changed(root);
  const merges = new Merges((before, after, title) => openDiff(before, after, viewTypeOf(after), title), uri => vscode.commands.executeCommand('vscode.openWith', uri, viewTypeOf(uri)));
  const editor = new VisualEditor(context, projects, root => run.fetch(root), merges);
  // Pages of hidden tabs are thrown away: their scenes and textures would only take memory.
  const options = { supportsMultipleEditorsPerDocument: true };
  const reopen = async (viewType: (uri: vscode.Uri) => string, uri = activeUri()) => {
    if (uri) await vscode.commands.executeCommand('vscode.openWith', uri, viewType(uri));
  };
  const references = registerReferences({ source: root => projects.get(root).source, activeUri, projectRoot });
  const translations = registerTranslations({ extension: context, source: root => projects.get(root).source, projectRoot });
  const scripts = registerEditorScripts({
    extension: context, source: root => projects.get(root).source, projectRoot, rootOf: findProjectRoot, install: root => setup.install(root), activeUri, selected: () => projects.selected(),
    open: (root, path) => openResource(projects.get(root).source, path), fetch: root => run.fetch(root), print: text => run.print(text), showOutput: () => run.showOutput(),
  });
  const run: ReturnType<typeof registerRun> = registerRun({
    hook: (root, name, options) => scripts.hook(root, name, options),  source: root => projects.get(root).source, projectRoot, install: root => setup.install(root), layers: root => setup.buildLayers(root), label: root => setup.label(root), storage: context.globalStorageUri.fsPath, classes: join(context.extensionPath, 'dist', 'java'), memory: context.globalState, browse: context.extensionMode !== vscode.ExtensionMode.Test });
  void vscode.commands.executeCommand('setContext', 'visualEditorForDefold.active', true);
  context.subscriptions.push(
    references, translations, scripts, run, projects, setup,
    registerBuilds({ source: root => projects.get(root).source, current: root => setup.current(root), chosen: setup.onDidChoose }),
    registerNewFile({ source: root => projects.get(root).source, rootOf: findProjectRoot, projectRoot, activeUri, open: uri => vscode.commands.executeCommand(FORM.test(uri.path) || VISUAL.test(uri.path) ? 'visualEditorForDefold.openVisual' : 'vscode.open', uri) }),
    vscode.workspace.registerFileSystemProvider(ARCHIVE, archives, { isReadonly: true, isCaseSensitive: true }),
    vscode.commands.registerCommand('visualEditorForDefold.openArchived', async (path?: string) => {
      const root = await projectRoot();
      if (!root) return void vscode.window.showErrorMessage('No game.project found in this workspace.');
      const { source } = projects.get(root);
      const chosen = path ?? (await pickArchived(source));
      if (chosen) await openResource(source, chosen);
    }),
    registerNewProject(context, () => setup.install()?.jar),
    vscode.window.registerCustomEditorProvider('visualEditorForDefold.scene', editor, options),
    vscode.window.registerCustomEditorProvider('visualEditorForDefold.form', editor, options),
    vscode.commands.registerCommand('visualEditorForDefold.openVisual', (uri?: vscode.Uri) => reopen(viewTypeOf, uri)),
    vscode.commands.registerCommand('visualEditorForDefold.compare', (uri?: vscode.Uri) => compareWithGit(uri)),
    // From the Source Control view the file comes wrapped.
    vscode.commands.registerCommand('visualEditorForDefold.merge', async (from?: vscode.Uri | { resourceUri: vscode.Uri }) => {
      const uri = (from && 'resourceUri' in from ? from.resourceUri : from) ?? activeUri();
      if (uri) await merges.start(uri);
    }),
    vscode.commands.registerCommand('visualEditorForDefold.openText', (uri?: vscode.Uri) => {
      const { pair } = editor;
      return pair && !(vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputCustom) ? openDiff(...pair, 'default') : reopen(() => 'default', uri);
    }),
  );
  void ignoreGo(context.globalState);
  void setup.start();
  return context.extensionMode === vscode.ExtensionMode.Test ? Object.assign(testHook, { setup, references: references.results, translations, reloads: run.reloads, pages: run.pages, scripts }) : undefined;
}
