// Find References, updating them on a move, and the check for broken ones.
import * as vscode from 'vscode';
import { moved } from './core/refs';
import { findProjectRoot, ProjectSource } from './host/project';
import { findBroken, findOldNames, findReferences, lineIndex, planMoves, Watch } from './host/references';

interface Place {
  uri: vscode.Uri;
  range: vscode.Range;
  label: string;
  detail: string;
}
interface Group {
  uri: vscode.Uri;
  path: string;
  places: Place[];
}
type Found = { path: string; text: string; spans: { start: number; end: number; message?: string }[] };

class Results implements vscode.TreeDataProvider<Group | Place> {
  private changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  groups: Group[] = [];
  set(groups: Group[]) {
    this.groups = groups;
    this.changed.fire();
  }
  getChildren(e?: Group | Place) {
    return e ? ('places' in e ? e.places : []) : this.groups;
  }
  getParent(e: Group | Place) {
    return 'places' in e ? undefined : this.groups.find(g => g.places.includes(e));
  }
  getTreeItem(e: Group | Place): vscode.TreeItem {
    if ('places' in e) {
      const item = new vscode.TreeItem(e.uri, this.groups.length > 20 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded);
      item.description = `${e.path.replace(/\/[^/]*$/, '') || '/'}  ${e.places.length}`;
      item.tooltip = e.path;
      item.contextValue = VISUAL.test(e.path) ? 'visual' : 'file';
      return item;
    }
    const item = new vscode.TreeItem(e.label);
    item.description = e.detail;
    item.tooltip = `${e.label}\n${e.detail}`;
    item.command = { command: 'vscode.openWith', title: 'Open', arguments: [e.uri, 'default', { selection: e.range, preview: true }] };
    return item;
  }
}
const VISUAL = /\.(collection|go|gui|atlas|particlefx|spinescene)$/;

export interface Context {
  source(root: string): ProjectSource;
  activeUri(): vscode.Uri | undefined;
  projectRoot(): Promise<string | undefined>;
}

export function registerReferences(context: Context): vscode.Disposable & { results: () => Group[] } {
  const results = new Results();
  const view = vscode.window.createTreeView('visualEditorForDefold.references', { treeDataProvider: results, showCollapseAll: true });
  let again: (() => Promise<void>) | undefined;

  const position = (at: (o: number) => [number, number], start: number, end: number) => new vscode.Range(...at(start), ...at(end));
  const search = async (title: string, work: (w: Watch) => Promise<Found[]>, source: ProjectSource, none: string, summary: (places: number, files: number) => string) => {
    again = () => search(title, work, source, none, summary);
    const found = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (progress, token) => {
      let last = 0;
      const list = await work({
        cancelled: () => token.isCancellationRequested,
        progress: (done, all) => {
          progress.report({ increment: ((done - last) / all) * 100 });
          last = done;
        },
      });
      return token.isCancellationRequested ? undefined : list;
    });
    if (!found) return;
    const groups = found.map(({ path, text, spans }): Group => {
      const uri = vscode.Uri.file(source.toFile(path)!);
      const at = lineIndex(text);
      const lines = text.split(/\r\n|\r|\n/);
      return {
        uri, path,
        places: spans.map(s => {
          const range = position(at, s.start, s.end);
          const line = lines[range.start.line].trim().slice(0, 200);
          return { uri, range, label: s.message ?? line, detail: `line ${range.start.line + 1}${s.message ? ': ' + line : ''}` };
        }),
      };
    });
    results.set(groups);
    await vscode.commands.executeCommand('setContext', 'visualEditorForDefold.hasResults', groups.length > 0);
    if (!groups.length) return void vscode.window.showInformationMessage(none);
    view.message = summary(groups.reduce((n, g) => n + g.places.length, 0), groups.length);
    // The view exists only once there is something in it.
    await vscode.commands.executeCommand('visualEditorForDefold.references.focus');
  };
  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

  const references = async (uri = context.activeUri()) => {
    const root = uri?.scheme === 'file' ? findProjectRoot(uri.fsPath) : undefined;
    if (!uri || !root) return void vscode.window.showErrorMessage('Pick a file of a Defold project.');
    const source = context.source(root);
    const path = source.toResource(uri.fsPath);
    await search(`Searching for ${path}`, async w => (await findReferences(source, path, w)).map(f => ({ ...f, spans: f.refs })), source, `Nothing refers to ${path}.`, (places, files) => `${path}: ${count(places, 'reference')} in ${count(files, 'file')}`);
  };
  const check = async () => {
    const root = await context.projectRoot();
    if (!root) return void vscode.window.showErrorMessage('No game.project found in this workspace.');
    const source = context.source(root);
    await search('Checking references', async w => (await findBroken(source, w)).map(f => ({ ...f, spans: f.problems })), source, 'No broken references found.', (places, files) => `${count(places, 'broken reference')} in ${count(files, 'file')}`);
  };

  /** Files changed by moves: undoing a move changes them again. */
  const touched = new Set<string>();
  const openDocument = (file: string) => vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath === file);
  /** VS Code applies the result together with the move, asks first, and undoes both at once. */
  const follow = async (e: vscode.FileWillRenameEvent): Promise<vscode.WorkspaceEdit> => {
    const edit = new vscode.WorkspaceEdit();
    // An earlier move may have changed a file that someone is working on now.
    for (const d of vscode.workspace.textDocuments) if (d.isDirty) touched.delete(d.uri.fsPath);
    const byRoot = new Map<string, { from: string; to: string }[]>();
    for (const { oldUri, newUri } of e.files) {
      const root = oldUri.scheme === 'file' ? findProjectRoot(oldUri.fsPath) : undefined;
      // Outside the project there is no path to refer to.
      if (!root || findProjectRoot(newUri.fsPath) !== root) continue;
      const source = context.source(root);
      byRoot.set(root, [...(byRoot.get(root) ?? []), { from: source.toResource(oldUri.fsPath), to: source.toResource(newUri.fsPath) }]);
    }
    for (const [root, moves] of byRoot) {
      const source = context.source(root);
      for (const f of await planMoves(source, moves, { cancelled: () => e.token.isCancellationRequested })) {
        const at = lineIndex(f.text);
        const file = source.toFile(f.path)!;
        // What someone is in the middle of editing is theirs to save.
        if (!openDocument(file)?.isDirty) {
          touched.add(file);
          touched.add(source.toFile(moved(f.path, moves))!);
        }
        edit.set(vscode.Uri.file(file), f.edits.map(x => new vscode.TextEdit(position(at, x.start, x.end), x.text)));
      }
    }
    return edit;
  };
  /** Without this, a move would leave a tab with unsaved changes for every file that names the moved one. */
  const settle = async (files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]) => {
    const dirty = vscode.workspace.textDocuments.filter(d => d.isDirty && touched.has(d.uri.fsPath));
    for (let i = 0; i < dirty.length; i += 50) await Promise.all(dirty.slice(i, i + 50).map(d => d.save()));
    if (!dirty.length) return;
    // Tabs of unsaved files open on their own, with a delay. Those that were not there before go away again.
    const moves = files.map(f => ({ from: f.oldUri.path, to: f.newUri.path }));
    const before = new Set([...wasOpen].map(p => moved(p, moves)));
    await new Promise(r => setTimeout(r, 400));
    await vscode.window.tabGroups.close(
      vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.input instanceof vscode.TabInputText && !t.isDirty && touched.has(t.input.uri.fsPath) && !before.has(t.input.uri.path)), true);
  };
  let wasOpen = new Set<string>();
  const openTabs = () => new Set(vscode.window.tabGroups.all.flatMap(g => g.tabs).flatMap(t => (t.input instanceof vscode.TabInputText || t.input instanceof vscode.TabInputCustom ? [t.input.uri.path] : [])));
  /** What was open before a move. Kept up to date with a delay, because an undo is known only afterwards. */
  const visualTabs = () =>
    vscode.window.tabGroups.all.flatMap(g => g.tabs.flatMap(t => (t.input instanceof vscode.TabInputCustom && t.input.viewType.startsWith('visualEditorForDefold.') ? [{ uri: t.input.uri, viewType: t.input.viewType, column: g.viewColumn, active: t.isActive }] : [])));
  let tabs = visualTabs();
  let calm: NodeJS.Timeout | undefined;
  /** The move that VS Code asked about. It may be called off after that. */
  let announced = '';
  const nameOf = (files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]) => files.map(f => `${f.oldUri}\n${f.newUri}`).join('\n');
  const remember = () => {
    tabs = visualTabs();
    wasOpen = openTabs();
  };
  const textsChanged = () =>
    new Promise<void>(done => {
      let timer = setTimeout(finish, 1500);
      const listener = vscode.workspace.onDidChangeTextDocument(e => {
        if (!touched.has(e.document.uri.fsPath)) return;
        clearTimeout(timer);
        timer = setTimeout(finish, 300);
      });
      function finish() {
        listener.dispose();
        done();
      }
    });
  /** VS Code opens a moved file in its default editor, which is the text editor. */
  const restore = async (files: readonly { oldUri: vscode.Uri; newUri: vscode.Uri }[]) => {
    const moves = files.map(f => ({ from: f.oldUri.path, to: f.newUri.path }));
    const list = tabs.flatMap(t => {
      const to = moved(t.uri.path, moves);
      return to === t.uri.path ? [] : [{ ...t, uri: t.uri.with({ path: to }) }];
    }).sort((a, b) => Number(a.active) - Number(b.active));
    for (const t of list) await vscode.commands.executeCommand('vscode.openWith', t.uri, t.viewType, { viewColumn: t.column, preserveFocus: true });
    // The text tabs that VS Code made of them.
    const twins = vscode.window.tabGroups.all.flatMap(g => g.tabs.filter(t => t.input instanceof vscode.TabInputText && !t.isDirty && list.some(l => l.column === g.viewColumn && l.uri.path === (t.input as vscode.TabInputText).uri.path)));
    if (twins.length) await vscode.window.tabGroups.close(twins, true);
  };
  const stem = (u: vscode.Uri) => u.path.replace(/^.*\//, '').replace(/\.[^.]*$/, '');

  const all = vscode.Disposable.from(
    view,
    vscode.commands.registerCommand('visualEditorForDefold.findReferences', (uri?: vscode.Uri) => references(uri)),
    vscode.commands.registerCommand('visualEditorForDefold.checkReferences', check),
    vscode.commands.registerCommand('visualEditorForDefold.references.refresh', () => again?.()),
    vscode.commands.registerCommand('visualEditorForDefold.references.clear', () => {
      results.set([]);
      again = undefined;
      return vscode.commands.executeCommand('setContext', 'visualEditorForDefold.hasResults', false);
    }),
    vscode.commands.registerCommand('visualEditorForDefold.references.openVisual', (g: Group) => vscode.commands.executeCommand('vscode.openWith', g.uri, 'visualEditorForDefold.scene')),
    vscode.window.tabGroups.onDidChangeTabs(() => {
      clearTimeout(calm);
      calm = setTimeout(remember, 1000);
    }),
    { dispose: () => clearTimeout(calm) },
    vscode.workspace.onWillRenameFiles(e => {
      announced = nameOf(e.files);
      remember();
      e.waitUntil(follow(e));
    }),
    vscode.workspace.onDidRenameFiles(async e => {
      // Undo and redo are not announced, and change the texts only after the files have moved.
      if (announced !== nameOf(e.files)) await textsChanged();
      announced = '';
      await settle(e.files);
      await restore(e.files);
      const byRoot = new Map<string, { from: string; to: string }[]>();
      for (const f of e.files) {
        const root = f.newUri.scheme === 'file' && stem(f.oldUri) !== stem(f.newUri) ? findProjectRoot(f.newUri.fsPath) : undefined;
        if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), { from: context.source(root).toResource(f.oldUri.fsPath), to: context.source(root).toResource(f.newUri.fsPath) }]);
      }
      for (const [root, moves] of byRoot) {
        const source = context.source(root);
        const left = await findOldNames(source, moves);
        if (!left.length) continue;
        const names = moves.map(m => `"${m.from.replace(/^.*\//, '').replace(/\.[^.]*$/, '')}"`).join(', ');
        const places = left.reduce((n, f) => n + f.problems.length, 0);
        const pick = await vscode.window.showWarningMessage(`Sprites, GUI nodes and particles use the new name now. The old one, ${names}, is still in ${count(places, 'place')} in scripts or skeletons, which have to be changed by hand.`, 'Show Places');
        if (pick) await search('Searching for old names', async w => (await findOldNames(source, moves, w)).map(f => ({ ...f, spans: f.problems })), source, 'The old name is not used any more.', (n, files) => `The old name is in ${count(n, 'place')} in ${count(files, 'file')}`);
      }
    }),
  );
  return { dispose: () => all.dispose(), results: () => results.groups };
}
