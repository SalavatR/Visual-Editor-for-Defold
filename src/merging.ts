import { execFile } from 'node:child_process';
import { basename, dirname } from 'node:path';
import * as vscode from 'vscode';
import { Conflict, locate, merge, MergeResult, Side } from './core/merge';
import type { MergeView } from './core/protocol';
import type { SceneNode } from './core/scene';
import { extOf } from './core/schema';
import { GitFiles } from './host/git';

interface GitApi {
  git: { path: string };
  state: 'uninitialized' | 'initialized';
  onDidChangeState: vscode.Event<string>;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
  getRepository(uri: vscode.Uri): { show(ref: string, path: string): Promise<string>; add(paths: string[]): Promise<void> } | null;
}
/** VS Code's own Git extension. */
export async function gitApi(): Promise<GitApi | undefined> {
  const git = (await vscode.extensions.getExtension('vscode.git')?.activate()) as { getAPI(version: 1): GitApi } | undefined;
  const api = git?.getAPI(1);
  // Right after VS Code starts it is still looking for repositories.
  if (api && api.state !== 'initialized') {
    await new Promise<void>(done => {
      const stop = () => { clearTimeout(timer); listener.dispose(); done(); };
      const listener = api.onDidChangeState(state => state === 'initialized' && stop());
      const timer = setTimeout(stop, 10000);
    });
  }
  return api;
}
/** The version that a document of the Git extension shows. */
export function refOf(uri: vscode.Uri): string | undefined {
  try {
    return uri.scheme === 'git' ? (JSON.parse(uri.query) as { ref: string }).ref : undefined;
  } catch {
    return undefined;
  }
}
const SIDES: Record<string, Side> = { ':2': 'ours', ':3': 'theirs' };
/** What is merged into the current branch: whichever of these exists. */
export const INCOMING = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD'];
/** Where the other files of a stored version are found. */
export const refsFor = (ref: string): string[] => (ref === ':2' ? ['HEAD'] : ref === ':3' ? INCOMING : ref === '' || ref === '~' || ref.startsWith(':') ? [''] : [ref]);

/** Settings files are called game.project.something. */
const kindOf = (path: string) => (/\.project(\.[^/]*)?$/.test(path) ? 'project' : extOf(path));

interface State {
  uri: vscode.Uri;
  texts: Record<'base' | Side, string>;
  labels: Record<Side, string>;
  choices: Record<string, Side>;
  at?: string;
  result: MergeResult;
}
interface Page {
  uri: string;
  session: { nodes: SceneNode[]; post(m: { type: 'merge'; merge: MergeView } | { type: 'compare'; changes: Record<string, 'changed' | 'added' | 'removed'> }): void };
}

/** Merges of single files that are on screen, both versions side by side. */
export class Merges {
  private open = new Map<string, State>();
  constructor(private openDiff: (before: vscode.Uri, after: vscode.Uri, title: string) => Promise<void>, private openFile: (uri: vscode.Uri) => Thenable<unknown>) {}

  side(uri: string): { state: State; side: Side } | undefined {
    const parsed = vscode.Uri.parse(uri);
    const side = SIDES[refOf(parsed) ?? ''];
    const state = side && this.open.get(parsed.path);
    return state && { state, side };
  }

  async start(uri: vscode.Uri) {
    const api = await gitApi();
    const repository = api?.getRepository(uri);
    if (!api || !repository) return void vscode.window.showErrorMessage('This file is not in an open Git repository.');
    const name = basename(uri.fsPath);
    const files = new GitFiles(dirname(uri.fsPath), api.git.path);
    let texts: (string | undefined)[];
    try {
      texts = await Promise.all([1, 2, 3].map(async n => (await files.read(`:${n}:./${name}`))?.data.toString('utf8')));
    } finally {
      files.dispose();
    }
    const [base = '', ours, theirs] = texts;
    if (ours === undefined && theirs === undefined) return void vscode.window.showInformationMessage(`${name} has no merge conflict.`);
    if (ours === undefined || theirs === undefined) return void vscode.window.showInformationMessage(`One side deleted ${name}, so there is only one version to look at. Keep or delete the file in the Source Control view.`);
    const doc = await vscode.workspace.openTextDocument(uri);
    if (!/^<{7} /m.test(doc.getText()) && (await vscode.window.showWarningMessage(`${name} has no conflict marks any more. Merge it again from both versions?`, { modal: true, detail: 'What the file holds now is replaced when you finish the merge. You can undo that.' }, 'Merge Again')) !== 'Merge Again') return;
    let result: MergeResult;
    try {
      result = merge(kindOf(uri.path), base, ours, theirs);
    } catch (e) {
      return void vscode.window.showErrorMessage(`One of the versions of ${name} cannot be read, so it has to be merged as text. ${(e as Error).message}`);
    }
    const describe = (ref: string) => new Promise<string>(done => execFile(api.git.path, ['log', '-1', '--format=%h %s', ref], { cwd: dirname(uri.fsPath) }, (e, out) => done(e ? '' : out.trim())));
    const incoming = (await Promise.all(INCOMING.map(describe))).find(Boolean);
    const labels = { ours: `Current: ${await describe('HEAD')}`, theirs: incoming ? `Incoming: ${incoming}` : 'Incoming' };
    this.open.set(uri.path, { uri, texts: { base, ours, theirs }, labels, choices: {}, at: result.conflicts[0]?.id, result });
    await this.openDiff(api.toGitUri(uri, ':2'), api.toGitUri(uri, ':3'), `${name} (merge)`);
  }

  /** Tells both sides what there is to decide. */
  show(pages: Page[]) {
    const views = pages.flatMap(page => {
      const own = this.side(page.uri);
      return own ? [{ page, ...own }] : [];
    });
    const current = (s: State) => s.result.conflicts.find(c => c.id === s.at);
    const keys = views.map(({ page, state }) => { const c = current(state); return c && (c.tiles?.[0] ?? locate(page.session.nodes, c.chain)); });
    const lead = views.findIndex((v, i) => v.side === 'ours' && keys[i]) >= 0 ? 'ours' : 'theirs';
    views.forEach(({ page, state, side }, i) => {
      const { choices, result, at } = state;
      const marks = result.conflicts.flatMap((c: Conflict) => {
        const key = locate(page.session.nodes, c.chain);
        return (c.tiles ?? (key ? [key] : [])).map(k => [k, !choices[c.id] ? 'changed' : choices[c.id] === side ? 'added' : 'removed'] as const);
      });
      page.session.post({ type: 'compare', changes: Object.fromEntries(marks) });
      page.session.post({ type: 'merge', merge: { side, label: state.labels[side], conflicts: result.conflicts, choices, at, key: keys[i], lead: side === lead } });
    });
  }

  goTo(uri: string, id: string) {
    const own = this.side(uri);
    if (own) own.state.at = id;
  }
  choose(uri: string, side: Side, id?: string) {
    const { state } = this.side(uri) ?? {};
    if (!state) return;
    const { conflicts } = state.result;
    for (const c of conflicts) if (id === undefined ? !state.choices[c.id] : c.id === id) state.choices[c.id] = side;
    // On to the next one that is open.
    const from = conflicts.findIndex(c => c.id === (id ?? state.at));
    state.at = [...conflicts.slice(from + 1), ...conflicts.slice(0, from)].find(c => !state.choices[c.id])?.id ?? state.at;
  }

  async finish(uri: string) {
    const { state } = this.side(uri) ?? {};
    if (!state) return;
    const { base, ours, theirs } = state.texts;
    const name = basename(state.uri.fsPath);
    const { text, conflicts, problems } = merge(kindOf(state.uri.path), base, ours, theirs, state.choices);
    if (conflicts.some(c => !state.choices[c.id])) throw new Error('Some conflicts are not decided yet');
    const doc = await vscode.workspace.openTextDocument(state.uri);
    const edit = new vscode.WorkspaceEdit();
    edit.replace(state.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
    if (!(await vscode.workspace.applyEdit(edit))) throw new Error('VS Code rejected the change. Is the file read-only?');
    this.open.delete(state.uri.path);
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.input instanceof vscode.TabInputTextDiff && t.input.modified.path === state.uri.path && refOf(t.input.modified) === ':3');
    // Last, so that the merged file has the focus and undo goes to it.
    await vscode.window.tabGroups.close(tabs);
    await this.openFile(state.uri);
    const say = problems.length ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
    const message = problems.length ? `${name} is merged, but needs a look: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? ` and ${problems.length - 3} more` : ''}.` : `${name} is merged. Check it, then save and stage it to settle the conflict.`;
    void say(message, 'Save and Stage').then(async answer => {
      if (answer !== 'Save and Stage') return;
      if (await doc.save()) await (await gitApi())?.getRepository(state.uri)?.add([state.uri.fsPath]);
    });
  }
}
