// The setup page: which Defold a project uses, what is missing, and how its files open.
import * as vscode from 'vscode';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { settingsFiles } from './builds';
import { addSet, BUILDS, filePath, Layer, parseBuilds, resolveSet, setsFromMakefile } from './core/builds';
import { DefoldInstall, findDefold, listDefolds, readInstall } from './host/defold';
import { downloadDefold, latestDefold } from './host/download';
import type { ProjectSource } from './host/project';

interface Context {
  extension: vscode.ExtensionContext;
  source(root: string): ProjectSource;
  projectRoot(): Promise<string | undefined>;
  activeRoot(): string | undefined;
  /** Called with the project whose Defold changed, or without one when it may be any. */
  changed(root?: string): void;
  fetch(root: string): Promise<void>;
}
export interface SetupState {
  project: string;
  root: string;
  defolds: { dir: string; version: string; channel: string; used: boolean }[];
  /** The path in the settings has no Defold. */
  wrongPath?: string;
  /** Settings files on top of game.project, in the order they are applied, and which are gone. */
  layers: { path: string; gone: boolean }[];
  recent: string[][];
  /** Names of the sets in game.builds, if there is one, and which is used. */
  sets?: string[];
  set?: string;
  /** What is wrong with that set. */
  problem?: string;
  /** A Makefile with settings files that can become sets. */
  make: boolean;
  libraries: { total: number; missing: number };
  spine: 'none' | 'ready' | 'missing';
  visual: boolean;
  /** Defold Kit is installed and enabled. */
  kit: boolean;
  busy?: string;
}
type Message = { type: 'use'; dir: string } | { type: 'visual'; on: boolean } | { type: 'layers'; list: string[] } | { type: 'set'; name: string } | { type: 'addLayers' | 'saveSet' | 'editSets' | 'importSets' | 'copyBob' | 'ready' | 'browse' | 'download' | 'fetch' | 'page' | 'kit' | 'showKit' };

const CHOICES = 'defoldOf';
const FOUND = 'defoldFolders';
const LAYERS = 'buildSettings';
const SEEN = 'setupSeen';
/** Completion, debugging and profiling are left to this extension. */
const KIT = 'astronachos.defold';
const KIT_OFFERED = 'defoldKitOffered';
/** Settings that are written in a set become a file for Bob. */
const WRITTEN = '/build/defold-studio-settings/';
type Store = { now: string[]; recent: string[][]; set?: string };
const name = (path: string) => path.replace(/^\/(?:game\.project\.)?/, '');
const MB = (n: number) => `${Math.round(n / 1e6)} MB`;

export class Setup implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private root?: string;
  private busy?: string;
  private item = vscode.window.createStatusBarItem('visualEditorForDefold.version', vscode.StatusBarAlignment.Right, 50);
  private all: vscode.Disposable;
  private chosen = new vscode.EventEmitter<void>();
  /** Another set of settings files is used. */
  readonly onDidChoose = this.chosen.event;
  /** What the page shows, for the integration test. */
  state?: SetupState;

  constructor(private c: Context) {
    this.item.name = 'Defold Version';
    this.item.command = 'visualEditorForDefold.setup';
    const watch = vscode.workspace.createFileSystemWatcher('**/game.builds');
    const edited = (uri: vscode.Uri) => {
      const root = vscode.Uri.joinPath(uri, '..').fsPath;
      if (this.stores[root]?.set) this.c.changed(root);
      this.chosen.fire();
      void this.refresh();
    };
    this.all = vscode.Disposable.from(
      this.item,
      this.chosen,
      watch,
      watch.onDidChange(edited),
      watch.onDidCreate(edited),
      watch.onDidDelete(edited),
      vscode.commands.registerCommand('visualEditorForDefold.useBuild', (root: string, set: string) => this.useSet(root, set)),
      vscode.commands.registerCommand('visualEditorForDefold.setup', () => this.open()),
      vscode.commands.registerCommand('visualEditorForDefold.buildSettings', async () => {
        const root = await this.c.projectRoot();
        if (root) await this.pickLayers(root);
      }),
      vscode.extensions.onDidChange(() => void this.refresh()),
      vscode.window.tabGroups.onDidChangeTabs(() => void this.status()),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('visualEditorForDefold.editorPath')) this.c.changed();
        if (e.affectsConfiguration('visualEditorForDefold.editorPath') || e.affectsConfiguration('workbench.editorAssociations')) void this.refresh();
      }),
    );
  }
  dispose() {
    this.panel?.dispose();
    this.all.dispose();
  }

  // ---- which Defold

  private get downloads() {
    return join(this.c.extension.globalStorageUri.fsPath, 'defold');
  }
  private get configured() {
    return vscode.workspace.getConfiguration('visualEditorForDefold').get<string>('editorPath') || undefined;
  }
  private list() {
    return listDefolds({ configured: this.configured, downloads: this.downloads, more: this.c.extension.globalState.get<string[]>(FOUND, []) });
  }
  /** The Defold for a project: the one chosen for it, or else the first that is found. */
  install(root?: string): DefoldInstall | undefined {
    const dir = root && this.c.extension.globalState.get<Record<string, string>>(CHOICES, {})[root];
    return (dir && readInstall(dir)) || this.list()[0];
  }
  private async use(root: string, dir: string) {
    const { globalState } = this.c.extension;
    if (!readInstall(dir)) throw new Error('There is no Defold in this folder any more');
    await globalState.update(CHOICES, { ...globalState.get<Record<string, string>>(CHOICES, {}), [root]: dir });
    this.c.changed(root);
  }

  // ---- settings files

  private get stores() {
    return this.c.extension.globalState.get<Record<string, Store>>(LAYERS, {});
  }
  /** Settings files that a build applies after game.project, like `--settings` of Bob. */
  layers(root: string): string[] {
    return this.resolve(root).layers.map(l => {
      if ('path' in l) return l.path;
      const path = `${WRITTEN}${l.set.replace(/[^\w.-]+/g, '-')}-${[...l.set].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0).toString(36)}.project`;
      const file = join(root, path);
      if (!existsSync(file) || readFileSync(file, 'utf8') !== l.text) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, l.text);
      }
      return path;
    });
  }
  /** The same for a build, which does not start with only a part of them. */
  buildLayers(root: string): string[] {
    const { problem } = this.resolve(root);
    if (problem) throw new Error(`game.builds: ${problem}`);
    return this.layers(root);
  }
  /** The set of game.builds that builds use. */
  current(root: string): string | undefined {
    return this.stores[root]?.set;
  }
  /** What builds use besides game.project, in words. */
  label(root: string): string {
    return this.current(root) ?? this.resolve(root).layers.map(l => ('path' in l ? name(l.path) : l.set)).join(' + ');
  }
  private builds(root: string): string | undefined {
    const file = join(root, BUILDS);
    return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  }
  private resolve(root: string): { layers: Layer[]; problem?: string } {
    const store = this.stores[root];
    if (!store?.set) return { layers: (store?.now ?? []).map(path => ({ path })) };
    const { layers, problems } = resolveSet(this.builds(root) ?? '', store.set, p => existsSync(join(root, p)), process.env);
    return { layers, problem: problems[0]?.message };
  }
  private async useSet(root: string, set: string) {
    const { stores } = this;
    await this.c.extension.globalState.update(LAYERS, { ...stores, [root]: { ...(stores[root] ?? { now: [], recent: [] }), set } });
    this.c.changed(root);
    this.chosen.fire();
    await this.refresh();
  }
  private async writeBuilds(root: string, text: string) {
    const uri = vscode.Uri.file(join(root, BUILDS));
    const doc = existsSync(uri.fsPath) ? await vscode.workspace.openTextDocument(uri) : undefined;
    if (doc) {
      // Goes through the open document, so that nothing typed there is lost.
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), text);
      if (!(await vscode.workspace.applyEdit(edit)) || !(await doc.save())) throw new Error('game.builds could not be saved');
    } else await vscode.workspace.fs.writeFile(uri, Buffer.from(text));
  }
  private async editSets(root: string) {
    const uri = vscode.Uri.file(join(root, BUILDS));
    const open = vscode.window.visibleTextEditors.find(e => e.document.uri.fsPath === uri.fsPath);
    await vscode.window.showTextDocument(uri, { viewColumn: open?.viewColumn ?? vscode.ViewColumn.Beside });
  }
  /** Keeps the chosen files under a name, in a file for the whole team. */
  async saveSet(root: string, given?: string) {
    const files = this.stores[root]?.now ?? [];
    const title = given ?? (await vscode.window.showInputBox({ title: 'Name of the set', prompt: `game.project + ${files.map(name).join(' + ')}, saved in game.builds`, placeHolder: 'web debug' }));
    if (!title?.trim()) return;
    const open = vscode.workspace.textDocuments.find(d => d.uri.fsPath === join(root, BUILDS));
    await this.writeBuilds(root, addSet(open?.getText() ?? this.builds(root) ?? '', title, files));
    await this.useSet(root, title.trim());
  }
  private makefile(root: string): string {
    const file = ['Makefile', 'makefile', 'GNUmakefile'].map(f => join(root, f)).find(existsSync);
    return file ? readFileSync(file, 'utf8') : '';
  }
  private async importSets(root: string) {
    if (this.builds(root) !== undefined) throw new Error('There is already a game.builds');
    const { text, count } = setsFromMakefile(this.makefile(root), p => existsSync(join(root, p)));
    if (!count) throw new Error('No --settings with files of this project were found in the Makefile');
    await this.writeBuilds(root, text);
    await this.editSets(root);
  }
  /** The same settings for a build in a terminal or on a server. */
  bobArguments(root: string): string {
    const quote = (s: string) => (/[^\w./-]/.test(s) ? `'${s.replace(/'/g, `'\\''`)}'` : s);
    return ['/game.project', ...this.buildLayers(root)].map(f => `--settings ${quote(f.slice(1))}`).join(' ');
  }
  private async setLayers(root: string, now: string[]) {
    const { stores } = this;
    const was = stores[root] ?? { now: [], recent: [] };
    if (!was.set && now.join('\n') === was.now.join('\n')) return;
    const same = (a: string[]) => (b: string[]) => a.join('\n') !== b.join('\n');
    const recent = [was.now, ...was.recent].filter(l => l.length).filter((l, i, all) => all.findIndex(o => !same(l)(o)) === i).filter(same(now)).slice(0, 6);
    await this.c.extension.globalState.update(LAYERS, { ...stores, [root]: { now, recent } });
    this.c.changed(root);
    this.chosen.fire();
    await this.refresh();
  }
  /** Asks for one file after the other, because the order counts. */
  private async addLayers(root: string) {
    const files = await settingsFiles(this.c.source(root));
    if (!files.length) return void vscode.window.showInformationMessage('This project has no other settings files. They are named like game.project.release or test.project.');
    for (let list = this.stores[root]?.now ?? []; ; ) {
      const rest = files.filter(f => !list.includes(f));
      const pick = rest.length ? await vscode.window.showQuickPick(rest.map(f => ({ label: f.slice(1) })), { title: ['game.project', ...list.map(name)].join(' + '), placeHolder: 'Choose the next file. Later ones win. Press Esc when done.' }) : undefined;
      if (!pick) return;
      await this.setLayers(root, (list = [...list, '/' + pick.label]));
    }
  }
  /** Changes between sets of files without the page. */
  private async pickLayers(root: string) {
    const { now = [], recent = [], set } = this.stores[root] ?? {};
    const current = (yes: boolean) => (yes ? 'current' : '');
    const sets = parseBuilds(this.builds(root) ?? '').sets;
    const items: (vscode.QuickPickItem & { list?: string[]; set?: string })[] = [
      ...(sets.length ? [{ label: 'game.builds', kind: vscode.QuickPickItemKind.Separator }] : []),
      ...sets.map(s => ({ label: s.name, description: current(s.name === set), detail: s.use.map(u => name(filePath(u.text))).join(' + '), set: s.name })),
      { label: 'Your own', kind: vscode.QuickPickItemKind.Separator },
      ...[...(now.length ? [now] : []), [], ...recent].map(list => ({ label: list.length ? list.map(name).join(' + ') : 'Only game.project', description: current(!set && list.join() === now.join()), list })),
    ];
    const pick = await vscode.window.showQuickPick([...items, { label: '$(add) Choose Files…' }], { placeHolder: 'Settings files on top of game.project', matchOnDetail: true });
    if (!pick) return;
    if (pick.set) return this.useSet(root, pick.set);
    if (pick.list) return this.setLayers(root, pick.list);
    await this.setLayers(root, []);
    await this.addLayers(root);
  }

  // ---- how files open

  /** Associations for this project only: `.go` means something else in other folders. */
  private associations(root: string): Record<string, string> {
    const path = vscode.Uri.file(root).path.replace(/[[\]{}*?]/g, '?');
    const editors = this.c.extension.extension.packageJSON.contributes.customEditors as { viewType: string; selector: { filenamePattern: string }[] }[];
    return Object.fromEntries(editors.flatMap(e => {
      const names = e.selector.map(s => s.filenamePattern);
      const exts = names.flatMap(n => (/^\*\.\{?([^}]+)\}?$/.exec(n)?.[1] ?? '').split(',')).filter(Boolean);
      return [[`**${path}/**/*.{${exts.join(',')}}`, e.viewType], ...names.filter(n => !n.startsWith('*')).map(n => [`**${path}/${n}`, e.viewType])];
    }));
  }
  private stored() {
    return vscode.workspace.getConfiguration('workbench').inspect<Record<string, string>>('editorAssociations')?.globalValue ?? {};
  }
  private isVisual(root: string) {
    const now = this.stored();
    return Object.entries(this.associations(root)).every(([k, v]) => now[k] === v);
  }
  private async setVisual(root: string, on: boolean) {
    const own = this.associations(root);
    const rest = Object.fromEntries(Object.entries(this.stored()).filter(([k]) => !(k in own)));
    const next = on ? { ...rest, ...own } : rest;
    await vscode.workspace.getConfiguration('workbench').update('editorAssociations', Object.keys(next).length ? next : undefined, vscode.ConfigurationTarget.Global);
  }

  // ---- the page

  /** Shows the version in the status bar, and the page and the offer of Defold Kit to those who have not seen them. */
  async start() {
    await this.status();
    const { extensionMode, globalState } = this.c.extension;
    if (extensionMode === vscode.ExtensionMode.Test || !this.item.text) return;
    if (!globalState.get(SEEN)) await this.open();
    await this.offerKit();
  }
  /** Asks once, whatever the answer is. The setup page keeps the offer. */
  private async offerKit() {
    const { globalState } = this.c.extension;
    if (this.hasKit() || globalState.get(KIT_OFFERED)) return;
    await globalState.update(KIT_OFFERED, true);
    const answer = await vscode.window.showInformationMessage('Install the extension Defold Kit too? It sets up code completion and debugging, which Visual Editor for Defold does not have.', 'Install', 'Show Extension');
    if (answer) await this.openKit(answer === 'Install');
  }
  private hasKit() {
    return !!vscode.extensions.getExtension(KIT);
  }
  private async openKit(install: boolean) {
    try {
      await vscode.commands.executeCommand(install ? 'workbench.extensions.installExtension' : 'extension.open', KIT);
    } catch (e) {
      void vscode.window.showErrorMessage(`Defold Kit: ${(e as Error).message}`);
    }
  }
  async status() {
    const root = this.c.activeRoot() ?? this.root ?? (this.root = await this.onlyRoot());
    if (!root) return this.item.hide();
    const defold = this.install(root);
    const set = this.current(root);
    const label = this.label(root);
    const count = this.stores[root]?.now.length ?? 0;
    this.item.text = defold ? `Defold ${defold.version}${set ? ` · ${set}` : count ? ` +${count}` : ''}` : '$(warning) Defold not found';
    this.item.tooltip = `${defold?.dir ?? 'Much of the extension needs an installed Defold.'}${label ? `\nBuilt with game.project + ${label}` : ''}\nClick for the setup of this project.`;
    this.item.backgroundColor = defold ? undefined : new vscode.ThemeColor('statusBarItem.warningBackground');
    this.item.show();
  }
  private async onlyRoot() {
    const [first] = await vscode.workspace.findFiles('**/game.project', '**/{build,node_modules,.*}/**', 1);
    return first && vscode.Uri.joinPath(first, '..').fsPath;
  }

  async open() {
    const root = await this.c.projectRoot();
    if (!root) return void vscode.window.showErrorMessage('No game.project found in this workspace.');
    this.root = root;
    void this.c.extension.globalState.update(SEEN, true);
    if (this.panel) this.panel.reveal();
    else {
      const panel = (this.panel = vscode.window.createWebviewPanel('visualEditorForDefold.setup', 'Defold Setup', vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [] }));
      panel.onDidDispose(() => (this.panel = undefined));
      // Something may have been installed in the meantime.
      panel.onDidChangeViewState(() => panel.visible && void this.refresh());
      panel.webview.onDidReceiveMessage((m: Message) => void this.receive(m));
      panel.webview.html = page();
    }
    await this.refresh();
  }

  async refresh() {
    void this.status();
    const { root } = this;
    if (!root || !this.panel) return;
    const source = this.c.source(root);
    const urls = await source.dependencies();
    const fetched = await source.fetched(urls);
    const used = this.install(root);
    const missing = urls.filter(u => !fetched[u]).length;
    const plugin = await source.origin('/defold-spine/plugins/share/pluginSpineExt.jar');
    const { configured } = this;
    const resolved = this.resolve(root);
    const builds = this.builds(root);
    this.state = {
      project: root.replace(/^.*[\\/]/, ''), root,
      defolds: this.list().map(d => ({ dir: d.dir, version: d.version, channel: d.channel, used: d.jar === used?.jar })),
      ...(configured && !findDefold(configured) && { wrongPath: configured }),
      layers: resolved.layers.map(l => ('path' in l ? { path: l.path, gone: !existsSync(join(root, l.path)) } : { path: `/settings written in [${l.set}]`, gone: false })),
      recent: this.stores[root]?.recent ?? [],
      ...(builds !== undefined && { sets: parseBuilds(builds).sets.map(s => s.name) }),
      ...(this.current(root) && { set: this.current(root) }),
      ...(resolved.problem && { problem: resolved.problem }),
      make: builds === undefined && /--settings/.test(this.makefile(root)),
      libraries: { total: urls.length, missing },
      spine: plugin ? 'ready' : urls.some(u => /spine/i.test(u)) ? 'missing' : 'none',
      visual: this.isVisual(root),
      kit: this.hasKit(),
      ...(this.busy && { busy: this.busy }),
    };
    void this.panel?.webview.postMessage(this.state);
  }

  async receive(m: Message) {
    const { root } = this;
    if (!root) return;
    try {
      if (m.type === 'use') await this.use(root, m.dir);
      else if (m.type === 'layers') await this.setLayers(root, m.list);
      else if (m.type === 'addLayers') await this.addLayers(root);
      else if (m.type === 'set') await (m.name ? this.useSet(root, m.name) : this.setLayers(root, this.stores[root]?.now ?? []));
      else if (m.type === 'saveSet') await this.saveSet(root);
      else if (m.type === 'editSets') await this.editSets(root);
      else if (m.type === 'importSets') await this.importSets(root);
      else if (m.type === 'copyBob') {
        await vscode.env.clipboard.writeText(this.bobArguments(root));
        void vscode.window.setStatusBarMessage('Copied the settings for Bob', 3000);
      }
      else if (m.type === 'visual') await this.setVisual(root, m.on);
      else if (m.type === 'fetch') await this.c.fetch(root);
      else if (m.type === 'page') await vscode.env.openExternal(vscode.Uri.parse('https://defold.com/download/'));
      else if (m.type === 'kit' || m.type === 'showKit') await this.openKit(m.type === 'kit');
      else if (m.type === 'browse') await this.browse(root);
      else if (m.type === 'download') await this.download(root);
    } catch (e) {
      void vscode.window.showErrorMessage((e as Error).message);
    }
    await this.refresh();
  }

  private async browse(root: string) {
    const mac = process.platform === 'darwin';
    const [picked] = (await vscode.window.showOpenDialog({ canSelectFiles: mac, canSelectFolders: !mac, ...(mac && { filters: { Defold: ['app'] } }), openLabel: 'Use This Defold', title: mac ? 'Choose Defold.app' : 'Choose the Defold folder' })) ?? [];
    if (!picked) return;
    const found = readInstall(picked.fsPath);
    if (!found) throw new Error(`There is no Defold in ${picked.fsPath}`);
    const { globalState } = this.c.extension;
    await globalState.update(FOUND, [...new Set([...globalState.get<string[]>(FOUND, []), found.dir])].filter(existsSync));
    await this.use(root, found.dir);
  }

  private async download(root: string) {
    if (this.busy) return;
    const work = async <T>(text: string, job: () => Promise<T>) => {
      this.busy = text;
      void this.refresh();
      try {
        return await job();
      } finally {
        this.busy = undefined;
      }
    };
    const offer = await work('Asking for the latest version…', () => latestDefold());
    // Nothing is loaded before the user has seen what and how much.
    const yes = await vscode.window.showInformationMessage(`Download Defold ${offer.version}?`, {
      modal: true, detail: `${MB(offer.size)} from ${new URL(offer.url).host}, the official release. It takes about 350 MB after unpacking and goes to the storage of this extension:\n${this.downloads}`,
    }, 'Download');
    if (!yes) return;
    const found = await work(`Downloading Defold ${offer.version}…`, async () => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Defold ${offer.version}`, cancellable: true }, async (bar, token) => {
      const stop = new AbortController();
      token.onCancellationRequested(() => stop.abort());
      let shown = 0;
      return downloadDefold(offer, this.downloads, {
        signal: stop.signal,
        progress: (done, what) => {
          const percent = Math.floor((done / offer.size) * 100);
          if (what === 'unpack') bar.report({ message: 'unpacking' });
          else if (percent > shown) {
            bar.report({ message: `${MB(done)} of ${MB(offer.size)}`, increment: percent - shown });
            shown = percent;
          }
        },
      });
    })).catch((e: Error) => {
      if (e.message !== 'Cancelled') throw e;
      return undefined;
    });
    if (found) await this.use(root, found.dir);
  }
}

function page(): string {
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'">
<style nonce="${nonce}">
body { max-width: 640px; margin: 0 auto; padding: 24px 24px 48px; line-height: 1.5; }
h1 { font-size: 1.6em; font-weight: 600; margin: 0; }
h2 { font-size: 1.1em; font-weight: 600; margin: 32px 0 8px; }
p { margin: 4px 0 8px; }
.dim, small { color: var(--vscode-descriptionForeground); }
small { display: block; overflow-wrap: anywhere; }
label { display: flex; gap: 10px; align-items: baseline; padding: 6px 0; cursor: pointer; }
button { font: inherit; border: 1px solid var(--vscode-button-border, transparent); border-radius: 3px; padding: 5px 12px; margin: 6px 8px 0 0; cursor: pointer; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
button:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
button.primary:hover { background: var(--vscode-button-hoverBackground); }
.files li { grid-template-columns: 1fr auto; align-items: center; }
.files button { margin: 0 0 0 4px; padding: 1px 8px; }
select { font: inherit; padding: 4px 6px; color: var(--vscode-dropdown-foreground); background: var(--vscode-dropdown-background); border: 1px solid var(--vscode-dropdown-border, transparent); }
button:disabled { opacity: .5; cursor: default; }
:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
ul { list-style: none; margin: 0; padding: 0; }
li { display: grid; grid-template-columns: 20px 1fr; padding: 3px 0; }
.ok { color: var(--vscode-testing-iconPassed, #4caf50); }
.no { color: var(--vscode-editorWarning-foreground, #d9a13b); }
</style></head>
<body><main id="main"></main>
<script nonce="${nonce}">(${client.toString()})()</script></body></html>`;
}

/** Runs inside the page. */
function client() {
  type E = HTMLElement;
  const api = (globalThis as unknown as { acquireVsCodeApi(): { postMessage(m: unknown): void } }).acquireVsCodeApi();
  const h = (tag: string, props: Record<string, unknown> = {}, ...children: (E | string | null)[]): E => {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...children.filter(c => c !== null));
    return e;
  };
  const button = (text: string, m: unknown, primary = false, disabled = false) => h('button', { className: primary ? 'primary' : '', disabled, onclick: () => api.postMessage(m) }, text);
  addEventListener('message', ({ data: s }: MessageEvent<SetupState>) => {
    const focus = (document.activeElement as HTMLElement | null)?.id;
    const defold = s.defolds.find(d => d.used);
    const row = (ok: boolean, text: string, why = '') => h('li', {}, h('span', { className: ok ? 'ok' : 'no', ariaLabel: ok ? 'Ready' : 'Missing' }, ok ? '✓' : '!'), h('span', {}, text, why ? h('small', {}, why) : null));
    const need = defold ? '' : 'Needs Defold';
    document.getElementById('main')!.replaceChildren(
      h('h1', {}, 'Defold Setup'), h('p', { className: 'dim' }, s.project),
      h('h2', {}, 'Defold for this project'),
      ...(s.wrongPath ? [h('p', { className: 'no' }, `There is no Defold at the path in the setting visualEditorForDefold.editorPath: ${s.wrongPath}`)] : []),
      ...(s.defolds.length
        ? s.defolds.map((d, i) => h('label', {}, h('input', { type: 'radio', name: 'defold', id: `defold${i}`, checked: d.used, onchange: () => api.postMessage({ type: 'use', dir: d.dir }) }), h('span', {}, `Defold ${d.version}${d.channel && d.channel !== 'stable' ? ` (${d.channel})` : ''}`, h('small', {}, d.dir))))
        : [h('p', {}, 'No Defold was found on this computer. You can edit scenes and GUI without it, but not build, or see everything as in the game.')]),
      h('div', {}, button(s.busy ?? 'Download Latest…', { type: 'download' }, !s.defolds.length, !!s.busy), button('Choose Another…', { type: 'browse' }), s.defolds.length ? null : button('Open defold.com', { type: 'page' })),
      h('h2', {}, 'Build settings'),
      ...(s.sets ? [h('label', { htmlFor: 'set' }, 'Set ', Object.assign(h('select', { id: 'set', onchange: (e: Event) => api.postMessage({ type: 'set', name: (e.target as HTMLSelectElement).value }) },
        h('option', { value: '', selected: !s.set }, 'Your own choice'), ...[...s.sets, ...(s.set && !s.sets.includes(s.set) ? [s.set] : [])].map(n => h('option', { value: n, selected: n === s.set }, n)))))] : []),
      ...(s.problem ? [h('p', { className: 'no' }, s.problem)] : []),
      h('p', { className: 'dim' }, s.layers.length ? 'Applied on top of game.project from top to bottom. Later files win, like with --settings of Bob.' : 'Builds use game.project alone. Add files such as game.project.release to apply them on top, like with --settings of Bob.'),
      h('ul', { className: 'files' }, ...s.layers.map(({ path, gone }, i) => {
        const list = s.layers.map(l => l.path);
        const move = (by: number) => {
          const next = [...list];
          next.splice(i, 1);
          next.splice(i + by, 0, path);
          return { type: 'layers', list: next };
        };
        const small = (text: string, label: string, m: unknown, disabled = false) => Object.assign(button(text, m, false, disabled), { ariaLabel: `${label} ${path.slice(1)}`, title: label });
        if (s.set) return h('li', {}, path.slice(1));
        return h('li', {}, h('span', { className: gone ? 'no' : '' }, path.slice(1) + (gone ? ' (does not exist)' : '')), h('span', {}, small('↑', 'Earlier', move(-1), !i), small('↓', 'Later', move(1), i === list.length - 1), small('×', 'Remove', { type: 'layers', list: list.filter((_, n) => n !== i) })));
      })),
      h('div', {},
        s.set ? null : button('Add Files…', { type: 'addLayers' }),
        s.set || s.layers.length ? button('Only game.project', { type: 'layers', list: [] }) : null,
        !s.set && s.layers.length ? button('Save as Set…', { type: 'saveSet' }) : null,
        s.sets ? button('Edit game.builds', { type: 'editSets' }) : null,
        s.make ? button('Create Sets from the Makefile', { type: 'importSets' }) : null,
        s.layers.length && !s.problem ? button('Copy for Bob', { type: 'copyBob' }) : null),
      ...(!s.set && s.recent.length ? [h('p', { className: 'dim' }, 'Used before:'), h('ul', {}, ...s.recent.map(list => h('div', {}, button(list.map(p => p.replace(/^\/(?:game\.project\.)?/, '')).join(' + '), { type: 'layers', list }))))] : []),
      ...(s.libraries.total ? [
        h('h2', {}, 'Libraries'),
        h('p', {}, s.libraries.missing ? `${s.libraries.missing} of ${s.libraries.total} libraries are not fetched yet.` : `All ${s.libraries.total} libraries are fetched.`),
        ...(s.libraries.missing ? [button('Fetch Libraries', { type: 'fetch' }, true, !defold)] : []),
      ] : []),
      h('h2', {}, 'Opening files'),
      h('label', {}, h('input', { type: 'checkbox', id: 'visual', checked: s.visual, onchange: (e: Event) => api.postMessage({ type: 'visual', on: (e.target as HTMLInputElement).checked }) }), h('span', {}, 'Open the files of this project in the visual editors', h('small', {}, 'Stored in your own VS Code settings, not in the project. The button Open as Text in the title of the editor shows the source.'))),
      h('h2', {}, 'Code and debugging'),
      h('p', {}, s.kit ? 'Defold Kit is installed. It sets up code completion and debugging.' : 'For code completion and debugging, the extension Defold Kit by astronachos is recommended. Everything on this page works without it.'),
      h('div', {}, s.kit ? null : button('Install Defold Kit', { type: 'kit' }), button('Show Extension', { type: 'showKit' })),
      h('h2', {}, 'What works'),
      h('ul', {},
        row(true, 'Editing scenes, GUI, atlases and other files, comparing, merging, references'),
        row(!!defold, 'Building, running and hot reload', need),
        row(!!defold, 'Particles, packed atlases, previews of fonts and materials', need),
        row(!!defold, 'Texts as in the game', defold ? '' : 'Shown approximately without Defold'),
        row(!!defold, 'Built-in resources, templates for new files, descriptions of settings', need),
        ...(s.spine === 'none' ? [] : [row(!!defold && s.spine === 'ready', 'Spine as in the game', !defold ? 'Shown approximately without Defold' : s.spine === 'missing' ? 'Shown approximately until the libraries are fetched' : '')]),
      ),
    );
    if (focus) document.getElementById(focus)?.focus();
  });
  api.postMessage({ type: 'ready' });
}
