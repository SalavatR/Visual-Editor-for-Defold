import * as vscode from 'vscode';
import { join, sep } from 'node:path';
import { findProjectRoot, ProjectSource } from './host/project';

/** Files inside the archives of libraries and of Defold itself, as documents that can only be read. */
export const ARCHIVE = 'defold-archive';
export const archiveUri = (root: string, path: string) => vscode.Uri.file(join(root, path)).with({ scheme: ARCHIVE });

export class ArchiveFiles implements vscode.FileSystemProvider {
  private emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;
  /** Stands in for the time of a change: the archives have none for a single file. */
  private version = 1;

  constructor(private source: (root: string) => ProjectSource) {}

  /** Other libraries, or another Defold: what is open may look different now. */
  changed(root: string) {
    this.version++;
    const open = vscode.workspace.textDocuments.filter(d => d.uri.scheme === ARCHIVE && d.uri.fsPath.startsWith(root + sep));
    if (open.length) this.emitter.fire(open.map(d => ({ type: vscode.FileChangeType.Changed, uri: d.uri })));
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const root = findProjectRoot(uri.fsPath);
    const source = root && this.source(root);
    const data = source && (await source.readBytes(source.toResource(uri.fsPath)));
    if (!data) throw vscode.FileSystemError.FileNotFound(uri);
    return data;
  }
  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    return { type: vscode.FileType.File, ctime: 0, mtime: this.version, size: (await this.readFile(uri)).length, permissions: vscode.FilePermission.Readonly };
  }
  watch() {
    return new vscode.Disposable(() => {});
  }
  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  private deny(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }
  createDirectory(uri: vscode.Uri) {
    this.deny(uri);
  }
  writeFile(uri: vscode.Uri) {
    this.deny(uri);
  }
  delete(uri: vscode.Uri) {
    this.deny(uri);
  }
  rename(uri: vscode.Uri) {
    this.deny(uri);
  }
}

/** Lets the user choose one of the files that the Explorer cannot show. */
export async function pickArchived(source: ProjectSource): Promise<string | undefined> {
  const items = (async () => {
    const own = new Set(await source.own());
    return (await source.list([])).filter(p => !own.has(p)).map(p => ({ label: p.replace(/^.*\//, ''), description: p.replace(/[^/]*$/, ''), path: p }));
  })();
  return (await vscode.window.showQuickPick(items, { matchOnDescription: true, placeHolder: 'Choose a file of a library or of Defold' }))?.path;
}
