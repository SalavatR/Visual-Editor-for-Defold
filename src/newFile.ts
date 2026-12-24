// New resources from the templates that Defold and extensions bring along.
import * as vscode from 'vscode';
import type { ProjectSource } from './host/project';
import { fileFromTemplate, templates } from './host/templates';

interface Context {
  source(root: string): ProjectSource;
  rootOf(file: string): string | undefined;
  projectRoot(): Promise<string | undefined>;
  activeUri(): vscode.Uri | undefined;
  open(uri: vscode.Uri): Thenable<unknown>;
}

export function registerNewFile(context: Context): vscode.Disposable {
  return vscode.commands.registerCommand('visualEditorForDefold.newFile', async (target?: vscode.Uri, choice?: { type: string; name: string }) => {
    let folder = target ?? vscode.Uri.joinPath(context.activeUri()?.scheme === 'file' ? context.activeUri()! : vscode.Uri.file((await context.projectRoot()) ?? '/'), context.activeUri()?.scheme === 'file' ? '..' : '.');
    const type = await vscode.workspace.fs.stat(folder).then(s => s.type, () => undefined);
    if (type !== undefined && !(type & vscode.FileType.Directory)) folder = vscode.Uri.joinPath(folder, '..');
    // The folder may be the root itself.
    const root = context.rootOf(vscode.Uri.joinPath(folder, 'x').fsPath);
    if (!root) return void vscode.window.showErrorMessage('Choose a folder inside a Defold project.');
    const source = context.source(root);
    const list = await templates(source);
    if (!list.length) return void vscode.window.showErrorMessage('The templates come with Defold, which was not found.', 'Open Setup').then(pick => pick && vscode.commands.executeCommand('visualEditorForDefold.setup'));
    const picked = choice ? list.find(t => t.ext === choice.type) : (await vscode.window.showQuickPick(list.map(t => ({ label: t.label, description: '.' + t.ext, t })), { placeHolder: 'What to create', matchOnDescription: true }))?.t;
    if (!picked) return;
    const where = source.toResource(folder.fsPath).replace(/\/?$/, '/');
    const exists = (name: string) => vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, name)).then(() => true, () => false);
    const complete = (name: string) => (name.trim().endsWith('.' + picked.ext) ? name.trim() : `${name.trim()}.${picked.ext}`);
    const name = choice?.name ?? (await vscode.window.showInputBox({
      prompt: `New ${picked.label} in ${where}`, value: `untitled.${picked.ext}`, valueSelection: [0, 8],
      validateInput: async v => (!v.trim() || v.trim() === '.' + picked.ext ? 'Enter a name' : /[\\:*?"<>|]|^\/|\.\./.test(v) ? 'This name has characters that cannot be used' : (await exists(complete(v))) ? `${complete(v)} already exists` : undefined),
    }));
    if (!name) return;
    const file = vscode.Uri.joinPath(folder, complete(name));
    if (await exists(complete(name))) return void vscode.window.showErrorMessage(`${complete(name)} already exists`);
    await vscode.workspace.fs.writeFile(file, Buffer.from(fileFromTemplate(picked, complete(name))));
    await context.open(file);
  });
}
