// "New Project": template, title, place.
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { createProject, folderName, ProjectTemplate, projectTemplates } from './host/projectTemplates';

const LAST = 'newProject.folder';

export function registerNewProject(extension: vscode.ExtensionContext, jar: () => string | undefined): vscode.Disposable {
  return vscode.commands.registerCommand('visualEditorForDefold.newProject', async (choice?: { template: string; title: string; parent: string }): Promise<string | undefined> => {
    const list = await projectTemplates(jar());
    const template = choice ? list.find(t => t.name === choice.template) : await pickTemplate(list, !!jar());
    if (!template) return;
    const title = choice?.title ?? (await vscode.window.showInputBox({
      title: `New Project: ${template.name}`, prompt: 'Title of the game', value: 'My Project',
      validateInput: v => (!v.trim() ? 'Enter a title' : undefined),
    }))?.trim();
    if (!title) return;
    const last = extension.globalState.get<string>(LAST);
    const parent = choice?.parent ?? (await vscode.window.showOpenDialog({
      title: `Where to put the folder “${folderName(title)}”`, openLabel: 'Create Here', canSelectFolders: true, canSelectFiles: false,
      defaultUri: vscode.Uri.file(last && existsSync(last) ? last : homedir()),
    }))?.[0].fsPath;
    if (!parent) return;
    const folder = join(parent, folderName(title));
    try {
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Creating “${title}”`, cancellable: true }, async (progress, token) => {
        const stop = new AbortController();
        token.onCancellationRequested(() => stop.abort());
        await createProject({ template, folder, title, jar: jar(), signal: stop.signal, progress: n => progress.report({ message: `${(n / 2 ** 20).toFixed(1)} MB downloaded` }) });
      });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') void vscode.window.showErrorMessage((e as Error).message);
      return;
    }
    if (choice) return folder;
    await extension.globalState.update(LAST, parent);
    // What is open here stays open.
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(folder), { forceNewWindow: !!vscode.workspace.workspaceFolders?.length });
    return folder;
  });
}

async function pickTemplate(list: ProjectTemplate[], defold: boolean): Promise<ProjectTemplate | undefined> {
  type Item = vscode.QuickPickItem & { t?: ProjectTemplate };
  const items = list.flatMap((t, i): Item[] => [
    ...(t.group !== list[i - 1]?.group ? [{ label: t.group, kind: vscode.QuickPickItemKind.Separator }] : []),
    { label: t.name, description: t.url ? `downloaded from ${t.url.split('/').slice(2, 5).join('/')}` : '', detail: t.description, t },
  ]);
  return (await vscode.window.showQuickPick(items, { title: 'New Defold Project', placeHolder: defold ? 'What to start from' : 'More templates are here once Defold is installed', matchOnDetail: true }))?.t;
}
