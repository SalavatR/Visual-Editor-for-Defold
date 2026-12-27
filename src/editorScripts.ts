// Editor scripts: the commands, dialogs and hooks that a project or its libraries add with `.editor_script` files.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import * as vscode from 'vscode';
import type { Path } from './core/edit';
import { extOf } from './core/schema';
import * as nodes from './core/scriptNodes';
import type { DefoldInstall } from './host/defold';
import type { ProjectSource } from './host/project';
import { hideSecrets } from './host/build';
import { ScriptProgram } from './host/scripts';
import { fileFromTemplate, templates } from './host/templates';
import { ScriptDialog } from './scriptDialog';

interface Context {
  extension: vscode.ExtensionContext;
  source(root: string): ProjectSource;
  projectRoot(): Promise<string | undefined>;
  rootOf(file: string): string | undefined;
  install(root: string): DefoldInstall | undefined;
  activeUri(): vscode.Uri | undefined;
  /** What is selected in the visual editor in front. */
  selected(): { path: string; paths: Path[] } | undefined;
  open(root: string, path: string): Promise<void>;
  fetch(root: string): Promise<void>;
  print(text: string): void;
  showOutput(): void;
}
interface Command {
  label: string;
  path: string;
  locations?: string[];
}
type NodeId = { $node: string };
type Step = { op: nodes.Step['op']; node: string | NodeId; name: string; value?: nodes.Lua; child?: string | NodeId; children?: (string | NodeId)[] };

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
const HOOKS = '/hooks.editor_script';

/** The scripts of one project, loaded. */
class Scripts {
  private program: ScriptProgram;
  /** Texts that were loaded: when one changes, all start again. */
  private loaded = new Map<string, string>();
  /** Nodes that scripts hold. */
  private held = new Map<string, { file: string; path: Path }>();
  private ids = 0;
  private dialogs = new Map<string, ScriptDialog>();
  private children = new Set<ReturnType<typeof spawn>>();
  private ready?: Promise<unknown>;

  constructor(private c: Context, private root: string, readonly defold: DefoldInstall) {
    const dist = (name: string) => join(c.extension.extensionPath, 'dist', name);
    this.program = new ScriptProgram(defold, root, { classes: dist('java'), lua: dist('lua/editor.lua') }, (name, args) => this.answer(name, args), text => c.print(hideSecrets(text)));
  }

  get running() {
    return this.program.running;
  }
  get dialog(): ScriptDialog | undefined {
    return [...this.dialogs.values()].pop();
  }
  private get source() {
    return this.c.source(this.root);
  }
  async load(paths: string[]) {
    await (this.ready ??= this.program.call('load', paths));
  }
  async outdated(paths: string[]): Promise<boolean> {
    const scripts = [...this.loaded.keys()].filter(p => p.endsWith('.editor_script'));
    if (scripts.length !== paths.length) return true;
    for (const [path, text] of this.loaded) if ((await this.source.readText(path)) !== text) return true;
    return false;
  }
  async commands(selections: Record<string, unknown>): Promise<Command[]> {
    this.held.clear();
    const marked = Object.fromEntries(Object.entries(selections).map(([k, v]) => [k, Array.isArray(v) ? v.map(n => this.hand(n)) : v]));
    const list = await this.program.call('commands', marked);
    return Array.isArray(list) ? (list as Command[]) : [];
  }
  run(index: number) {
    return this.program.call('run', index + 1);
  }
  hook(name: string, options: object) {
    return this.program.call('hook', name, options);
  }
  stop() {
    for (const child of this.children) child.kill();
    for (const d of this.dialogs.values()) d.close();
    this.program.stop();
  }

  private hand(n: { file: string; path: Path } | string): string | NodeId {
    if (typeof n === 'string') return n;
    if (!n.path.length) return n.file;
    for (const [id, h] of this.held) if (h.file === n.file && nodes.same(h.path, n.path)) return { $node: id };
    const id = String(++this.ids);
    this.held.set(id, n);
    return { $node: id };
  }
  private place(n: string | NodeId): { file: string; path: Path } {
    if (typeof n === 'string') return { file: n, path: [] };
    const h = this.held.get(n.$node);
    if (!h) throw new Error('This node is not there any more');
    return h;
  }

  private document(file: string) {
    const at = this.source.toFile(file);
    return vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath === at);
  }
  /** Scripts also write files themselves, which open documents only notice a moment later. */
  private async text(file: string): Promise<string | undefined> {
    const doc = this.document(file);
    if (doc?.isDirty) return doc.getText();
    const at = this.source.toFile(file);
    return (at && (await readFile(at, 'utf8').catch(() => undefined))) ?? (await this.source.readText(file));
  }
  private async need(file: string): Promise<string> {
    const text = await this.text(file);
    if (text === undefined) throw new Error(`There is no ${file}`);
    return text;
  }
  private inProject(path: unknown): string {
    const file = typeof path === 'string' && path.startsWith('/') ? this.source.toFile(path) : undefined;
    if (!file) throw new Error(`Not a path inside the project: ${String(path)}`);
    return file;
  }
  private kind(path: string): 'file' | 'folder' | undefined {
    const file = path === '/' ? this.root : this.source.toFile(path);
    const s = file ? statSync(file, { throwIfNoEntry: false }) : undefined;
    return s?.isDirectory() ? 'folder' : s ? 'file' : undefined;
  }
  private async childrenOf(path: string): Promise<string[]> {
    const prefix = path.replace(/\/*$/, '/');
    const names = new Set((await this.source.list([])).filter(p => p.startsWith(prefix)).map(p => prefix + p.slice(prefix.length).split('/')[0]));
    return [...names].sort();
  }
  private metas(file: string) {
    return extOf(file) === 'project' ? this.source.settingsMeta() : Promise.resolve([]);
  }

  private async get(n: string | NodeId, name: string): Promise<unknown> {
    const { file, path } = this.place(n);
    if (!path.length && name === 'children' && this.kind(file) === 'folder') return this.childrenOf(file);
    if (!path.length && name === 'path') return file;
    const text = await this.need(file);
    const got = nodes.read(text, file, path, name, await this.metas(file));
    if (!got) throw new Error(`"${name}" is not a property of ${file}. It has: ${nodes.names(text, file, path, []).join(', ')}`);
    return 'nodes' in got ? got.nodes.map(p => this.hand({ file, path: p })) : got.value;
  }

  private async transact(steps: Step[]) {
    const texts = new Map<string, string>();
    const held = [...this.held.entries()].map(([id, h]) => ({ id, ...h, path: h.path as Path | undefined }));
    const where = (n: string | NodeId): { file: string; path: Path } => {
      if (typeof n === 'string') return { file: n, path: [] };
      const h = held.find(o => o.id === n.$node);
      if (!h?.path) throw new Error('This node is not there any more');
      return { file: h.file, path: h.path };
    };
    for (const s of steps) {
      const { file, path } = where(s.node);
      if (!existsSync(this.inProject(file))) throw new Error(`${file} cannot be changed: it is not a file of the project`);
      const text = texts.get(file) ?? (await this.need(file));
      const step = { op: s.op, path, name: s.name, value: s.value, ...(s.child !== undefined && { child: where(s.child).path }), ...(s.children && { children: [s.children].flat().map(c => where(c).path) }) } as nodes.Step;
      const mine = held.filter(h => h.file === file && h.path);
      const out = nodes.apply(text, file, step, await this.metas(file), mine.map(h => h.path!));
      mine.forEach((h, i) => (h.path = out.follow[i]));
      texts.set(file, out.text);
    }
    const edit = new vscode.WorkspaceEdit();
    for (const [file, text] of texts) {
      if (text === (await this.text(file))) continue;
      const uri = vscode.Uri.file(this.inProject(file));
      const doc = await vscode.workspace.openTextDocument(uri);
      const now = await this.need(file);
      // What a script has just written has to arrive in the document first.
      for (let i = 0; i < 40 && doc.getText() !== now; i++) await new Promise(r => setTimeout(r, 50));
      edit.replace(uri, new vscode.Range(0, 0, doc.lineCount, 0), text);
    }
    if (edit.size && !(await vscode.workspace.applyEdit(edit))) throw new Error('VS Code did not accept the changes');
    for (const h of held) if (h.path) this.held.set(h.id, { file: h.file, path: h.path });
    else this.held.delete(h.id);
  }

  private async execute(command: string[], options: { out?: string; err?: string; reload_resources?: boolean }): Promise<string | null> {
    if (!command.length) throw new Error('There is no command to run');
    const out = await new Promise<string>((done, fail) => {
      const child = spawn(command[0], command.slice(1), { cwd: this.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      this.children.add(child);
      const parts: Buffer[] = [];
      const print = (b: Buffer) => this.c.print(hideSecrets(b.toString('utf8')));
      const take = (b: Buffer) => (options.out === 'capture' ? parts.push(b) : options.out !== 'discard' && print(b));
      child.stdout.on('data', take);
      child.stderr.on('data', (b: Buffer) => (options.err === 'stdout' ? take(b) : options.err !== 'discard' && print(b)));
      child.on('error', e => (this.children.delete(child), fail(e)));
      child.on('close', code => {
        this.children.delete(child);
        if (code === 0) done(Buffer.concat(parts).toString('utf8').replace(/[\r\n]+$/, ''));
        else fail(new Error(`Command "${command.join(' ')}" exited with code ${code}`));
      });
    });
    if (options.reload_resources !== false) this.source.filesChanged();
    return options.out === 'capture' ? out : null;
  }

  private key = (key: string, scope: string) => `editorScript:${scope === 'project' ? this.root + ':' : ''}${key}`;
  private absolute = (path: string) => resolve(this.root, path);

  private async answer(name: string, args: unknown[]): Promise<unknown> {
    const [a, b, c, d] = args as [never, never, never, never];
    const { source } = this;
    switch (name) {
      case 'source': {
        const text = await source.readText(a);
        if (text !== undefined) this.loaded.set(a, text);
        return text;
      }
      case 'texts': {
        const out: Record<string, string> = {};
        const take = (text: string) => text.split(/\r?\n/).forEach(l => {
          const m = /^\s*([^#=\s][^=]*?)\s*=\s*(.*)$/.exec(l);
          if (m) out[m[1]] = m[2].replace(/\\n/g, '\n');
        });
        for (const [, data] of await source.fromEditor(/^localization\/en\.editor_localization$/)) take(Buffer.from(data).toString('utf8'));
        for (const path of await source.list(['editor_localization'])) if (/(^|[/._-])en\.editor_localization$/.test(path)) take((await source.readText(path)) ?? '');
        return out;
      }
      case 'get': return this.get(a, b);
      case 'properties': {
        const { file, path } = this.place(a);
        if (!path.length && this.kind(file) === 'folder') return ['children', 'path'];
        return nodes.names(await this.need(file), file, path, await this.metas(file));
      }
      case 'can': {
        const { file, path } = this.place(b);
        if (!path.length && this.kind(file) === 'folder') return a === 'get' && /^(path|children)$/.test(c);
        const text = await this.text(file);
        if (text === undefined) return false;
        const metas = await this.metas(file);
        if (a === 'get') return nodes.read(text, file, path, c, metas) !== undefined;
        const own = existsSync(source.toFile(file) ?? '');
        if (a === 'add' || a === 'reorder') return own && nodes.canAdd(text, file, path, c);
        return own && nodes.canSet(text, file, path, c, metas) && (a !== 'reset' || c !== 'text');
      }
      case 'transact': return this.transact(a as Step[]);
      case 'save': {
        // Documents that a script has changed may have no tab yet, and saving all only looks at tabs.
        for (const d of vscode.workspace.textDocuments) if (d.isDirty && d.uri.scheme === 'file' && !(await d.save())) throw new Error(`${source.toResource(d.uri.fsPath)} could not be saved`);
        return;
      }
      case 'resource_attributes': {
        const path = String(a);
        const kind = this.kind(path) ?? ((await source.readBytes(path).catch(() => undefined)) ? 'file' : (await this.childrenOf(path)).length ? 'folder' : undefined);
        return { exists: !!kind, is_file: kind === 'file', is_directory: kind === 'folder' };
      }
      case 'resource_children': return this.childrenOf(a);
      case 'create_directory': {
        await mkdir(this.inProject(a), { recursive: true });
        return;
      }
      case 'delete_directory': {
        const folder = this.inProject(a);
        if (this.kind(a) !== 'folder') throw new Error(`There is no folder ${String(a)}`);
        // Unlike the Defold editor: it can be taken back from there.
        await vscode.workspace.fs.delete(vscode.Uri.file(folder), { recursive: true, useTrash: true }).then(undefined, () => rm(folder, { recursive: true }));
        source.filesChanged();
        return;
      }
      case 'create_resources': {
        const list = (a as (string | [string, string?])[]).map(r => [r].flat() as [string, string?]);
        for (const [path] of list) if (existsSync(this.inProject(path))) throw new Error(`${path} already exists`);
        const known = list.some(([, content]) => content === undefined) ? await templates(source) : [];
        for (const [path, content] of list) {
          const template = known.find(t => t.ext === extOf(path));
          await mkdir(resolve(this.inProject(path), '..'), { recursive: true });
          await writeFile(this.inProject(path), content ?? (template ? fileFromTemplate(template, path) : ''));
        }
        source.filesChanged();
        return;
      }
      case 'external_file_attributes': {
        const path = this.absolute(a);
        const s = statSync(path, { throwIfNoEntry: false });
        return { path, exists: !!s, is_file: !!s?.isFile(), is_directory: !!s?.isDirectory() };
      }
      case 'open_external_file': return void (await vscode.env.openExternal(vscode.Uri.file(this.absolute(a))));
      case 'browse': {
        const uri = vscode.Uri.parse(a, true);
        if (!/^(https?|file|mailto)$/.test(uri.scheme)) throw new Error(`Only pages can be opened, not ${String(a)}`);
        return void (await vscode.env.openExternal(uri));
      }
      case 'fetch_libraries': return this.c.fetch(this.root);
      case 'execute': return this.execute(a as string[], b);
      case 'bob': return void (await this.execute([this.defold.java, '-cp', this.defold.jar, 'com.dynamo.bob.Bob', ...[a as unknown as string[]].flat()], {}));
      case 'pref_get': {
        if (c) {
          const text = await this.c.extension.secrets.get(this.key(a, b));
          return text === undefined ? undefined : JSON.parse(text);
        }
        return (b === 'project' ? this.c.extension.workspaceState : this.c.extension.globalState).get(this.key(a, b));
      }
      case 'pref_set': {
        if (c) return void (await this.c.extension.secrets.store(this.key(a, b), JSON.stringify(d)));
        return void (await (b === 'project' ? this.c.extension.workspaceState : this.c.extension.globalState).update(this.key(a, b), d));
      }
      case 'dialog_open': {
        const id = String(++this.ids);
        this.dialogs.set(id, new ScriptDialog(this.c.extension.extensionUri, 'Editor Script'));
        return id;
      }
      case 'dialog_show':
        return this.dialogs.get(a)!.show(b, async path => {
          const data = await source.readBytes(path);
          return data && `data:${MIME[extOf(path)] ?? 'image/png'};base64,${Buffer.from(data).toString('base64')}`;
        });
      case 'dialog_close': {
        this.dialogs.get(a)?.close();
        this.dialogs.delete(a);
        return;
      }
      case 'choose_file': {
        const o = a as { path?: string; title?: string; filters?: { description?: string; extensions?: string[] }[] };
        const filters = Object.fromEntries((Array.isArray(o.filters) ? o.filters : []).map(f => [f.description ?? 'Files', (f.extensions ?? []).map(e => e.replace(/^\*?\./, ''))]));
        const chosen = await vscode.window.showOpenDialog({ title: o.title, defaultUri: vscode.Uri.file(this.absolute(o.path ?? '.')), canSelectFiles: !b, canSelectFolders: !!b, ...(!b && Object.keys(filters).length && { filters }) });
        return chosen?.[0].fsPath;
      }
      case 'choose_resource': {
        const o = a as { extensions?: string[]; selection?: string; title?: string };
        const items = source.list(Array.isArray(o.extensions) ? o.extensions : []).then(list => list.map(p => ({ label: p.replace(/^.*\//, ''), description: p.replace(/[^/]*$/, ''), path: p })));
        const placeHolder = o.title ?? 'Choose a file';
        if (o.selection === 'multiple') {
          const many = await vscode.window.showQuickPick(items, { canPickMany: true, matchOnDescription: true, placeHolder });
          return many?.length ? many.map(i => i.path) : undefined;
        }
        return (await vscode.window.showQuickPick(items, { matchOnDescription: true, placeHolder }))?.path;
      }
      case 'open_resource': {
        const line = Number((c as { cursor_range?: { from?: { row?: number } } } | null)?.cursor_range?.from?.row);
        if ((b === 'text' || b === 'code') && existsSync(source.toFile(a) ?? '')) {
          const at = new vscode.Position(Math.max(0, (line || 1) - 1), 0);
          return void (await vscode.window.showTextDocument(vscode.Uri.file(source.toFile(a)!), { selection: new vscode.Range(at, at) }));
        }
        return this.c.open(this.root, a);
      }
      case 'http': {
        const o = b as { method?: string; headers?: Record<string, string>; body?: string; path?: string };
        const answer = await fetch(a, { method: o.method ?? 'GET', headers: Array.isArray(o.headers) ? {} : o.headers ?? {}, ...(o.body && { body: Buffer.from(o.body, 'base64') }) }).catch(e => {
          throw new Error(((e as Error).cause as Error | undefined)?.message ?? (e as Error).message);
        });
        const body = Buffer.from(await answer.arrayBuffer());
        const headers: Record<string, string | string[]> = Object.fromEntries(answer.headers.entries());
        if (answer.headers.getSetCookie().length > 1) headers['set-cookie'] = answer.headers.getSetCookie();
        if (!o.path) return { status: answer.status, headers, body: body.toString('base64') };
        if (!answer.ok) return { status: answer.status, headers };
        const path = this.absolute(o.path);
        await mkdir(resolve(path, '..'), { recursive: true });
        await writeFile(path, body);
        return { status: answer.status, headers, path };
      }
      default: throw new Error(`Editor scripts cannot use ${name} here`);
    }
  }
}

export interface EditorScripts extends vscode.Disposable {
  /** Runs a hook of `/hooks.editor_script`. A mistake in it is thrown. */
  hook(root: string, name: string, options?: object): Promise<void>;
  /** For tests: the dialog on screen. */
  dialog(): ScriptDialog | undefined;
}

export function registerEditorScripts(c: Context): EditorScripts {
  let current: { root: string; scripts: Scripts } | undefined;

  const load = async (root: string): Promise<Scripts | undefined> => {
    const paths = await c.source(root).list(['editor_script']);
    if (!paths.length) return undefined;
    const defold = c.install(root);
    if (!defold) throw new Error('Defold was not found. It is needed for editor scripts. See "Defold: Setup".');
    if (current && (current.root !== root || !current.scripts.running || current.scripts.defold.jar !== defold.jar || (await current.scripts.outdated(paths)))) {
      current.scripts.stop();
      current = undefined;
    }
    current ??= { root, scripts: new Scripts(c, root, defold) };
    await current.scripts.load(paths);
    return current.scripts;
  };

  /** `label`: runs this one without asking, and throws what goes wrong. */
  const choose = async (target?: vscode.Uri, many?: vscode.Uri[], label?: string) => {
    // From the menu of an editor or the Explorer it comes with a file, from the Command Palette without one.
    const active = target ?? c.activeUri();
    const root = (target?.scheme === 'file' && c.rootOf(join(target.fsPath, 'x'))) || (await c.projectRoot());
    if (!root) return void vscode.window.showErrorMessage('No game.project found in this workspace.');
    const source = c.source(root);
    const own = (u: vscode.Uri | undefined) => (u?.scheme === 'file' && !source.toResource(u.fsPath).startsWith('/..') ? source.toResource(u.fsPath) : undefined);
    const files = (many?.length ? many : [active]).map(own).filter(f => f !== undefined);
    const visual = target ? undefined : c.selected();
    const picked = visual?.paths.map(path => ({ file: visual.path, path })) ?? [];
    const ext = files[0] ? extOf(files[0]) : '';
    const type = !visual ? 'code' : ext === 'project' ? 'form' : 'scene';
    const selections = { resource: files, outline: picked.length ? picked : visual ? [visual.path] : [], scene: picked, ...(files[0] && !target && { view: { type, node: files[0] } }) };
    let scripts: Scripts | undefined;
    let list: Command[] = [];
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Loading editor scripts' }, async () => {
        scripts = await load(root);
        list = (await scripts?.commands(selections)) ?? [];
      });
    } catch (e) {
      if (label !== undefined) throw e;
      return void vscode.window.showErrorMessage((e as Error).message);
    }
    if (!scripts) return void vscode.window.showInformationMessage('This project and its libraries have no editor scripts.');
    if (!list.length && label === undefined) return void vscode.window.showInformationMessage(files.length ? `No command of the editor scripts fits ${files[0]}.` : 'No command of the editor scripts fits here. Some need a selected file.');
    const items = list.map((command, index) => ({ label: command.label, description: command.path, index }));
    const item = label !== undefined ? items.find(i => i.label === label) : await vscode.window.showQuickPick(items, { placeHolder: files.length ? `Commands of editor scripts, for ${files.join(', ')}` : 'Commands of editor scripts', matchOnDescription: true });
    if (!item && label !== undefined) throw new Error(`No editor script has the command "${label}" here. There are: ${items.map(i => i.label).join(', ')}`);
    if (!item) return;
    const mine = scripts;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: item.label, cancellable: true }, async (_, token) => {
      token.onCancellationRequested(() => mine.stop());
      try {
        await mine.run(item.index);
      } catch (e) {
        if (token.isCancellationRequested) return;
        if (label !== undefined) throw e;
        c.print(`ERROR:EDITOR: ${item.label}: ${(e as Error).message}\n`);
        void vscode.window.showErrorMessage(`${item.label}: ${(e as Error).message}`, 'Show Output').then(pick => pick && c.showOutput());
      }
    });
  };

  const commands = vscode.commands.registerCommand('visualEditorForDefold.scriptCommands', choose);
  return {
    async hook(root, name, options = {}) {
      if (!existsSync(join(root, HOOKS))) return;
      const scripts = await load(root);
      await scripts?.hook(name, options);
    },
    dialog: () => current?.scripts.dialog,
    dispose() {
      commands.dispose();
      current?.scripts.stop();
    },
  };
}
