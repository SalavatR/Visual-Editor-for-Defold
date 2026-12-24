// Help with editing game.builds: mistakes, completion, links to the files, and choosing a set above its name.
import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectSource } from './host/project';
import { checkBuilds, filePath, parseBuilds } from './core/builds';

interface Context {
  source(root: string): ProjectSource;
  current(root: string): string | undefined;
  /** Fires when another set is chosen. */
  chosen: vscode.Event<unknown>;
}

const SELECT: vscode.DocumentSelector = { pattern: '**/game.builds' };
const rootOf = (doc: vscode.TextDocument) => vscode.Uri.joinPath(doc.uri, '..').fsPath;
/** Settings files of a project, those next to game.project first. */
export async function settingsFiles(source: ProjectSource): Promise<string[]> {
  source.filesChanged();
  return (await source.own()).filter(p => /[^/]*\.project(\.[^/]*)?$/.test(p) && p !== '/game.project').sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
}

export function registerBuilds(c: Context): vscode.Disposable {
  const marks = vscode.languages.createDiagnosticCollection('defold-builds');
  const check = (doc: vscode.TextDocument) => {
    if (!vscode.languages.match(SELECT, doc) || doc.uri.scheme !== 'file') return;
    const root = rootOf(doc);
    marks.set(doc.uri, checkBuilds(doc.getText(), p => existsSync(join(root, p))).map(p => new vscode.Diagnostic(p.start === undefined ? doc.lineAt(p.line).range : new vscode.Range(p.line, p.start, p.line, p.end!), p.message)));
  };
  vscode.workspace.textDocuments.forEach(check);
  return vscode.Disposable.from(
    marks,
    vscode.workspace.onDidOpenTextDocument(check),
    vscode.workspace.onDidChangeTextDocument(e => check(e.document)),
    vscode.workspace.onDidCloseTextDocument(doc => marks.delete(doc.uri)),
    vscode.languages.registerCompletionItemProvider(SELECT, {
      async provideCompletionItems(doc, at) {
        const line = doc.lineAt(at.line).text.slice(0, at.character);
        const item = (label: string, kind: vscode.CompletionItemKind, range: vscode.Range) => Object.assign(new vscode.CompletionItem(label, kind), { range });
        const list = /^\s*use\s*=(?:.*,)?\s*([^,]*)$/.exec(line);
        if (!list) return /^\s*\w*$/.test(line) ? [item('use = ', vscode.CompletionItemKind.Keyword, new vscode.Range(at.line, line.search(/\S|$/), at.line, at.character))] : [];
        const range = new vscode.Range(at.line, at.character - list[1].length, at.line, at.character);
        const { sets } = parseBuilds(doc.getText());
        const own = [...sets].reverse().find(s => s.line < at.line)?.name;
        return [
          ...sets.filter(s => s.name !== own).map(s => item(s.name, vscode.CompletionItemKind.Module, range)),
          ...(await settingsFiles(c.source(rootOf(doc)))).map(f => item(f.slice(1), vscode.CompletionItemKind.File, range)),
        ];
      },
    }, '=', ',', ' '),
    vscode.languages.registerDefinitionProvider(SELECT, {
      provideDefinition(doc, at) {
        const { sets } = parseBuilds(doc.getText());
        const use = sets.flatMap(s => s.use).find(u => u.line === at.line && u.start <= at.character && at.character <= u.start + u.text.length);
        if (!use) return;
        const set = sets.find(s => s.name === use.text);
        if (set) return new vscode.Location(doc.uri, new vscode.Position(set.line, 0));
        const file = join(rootOf(doc), filePath(use.text));
        return existsSync(file) ? new vscode.Location(vscode.Uri.file(file), new vscode.Position(0, 0)) : undefined;
      },
    }),
    vscode.languages.registerCodeLensProvider(SELECT, {
      onDidChangeCodeLenses: c.chosen as vscode.Event<void>,
      provideCodeLenses(doc) {
        const root = rootOf(doc);
        const now = c.current(root);
        return parseBuilds(doc.getText()).sets.map(s => new vscode.CodeLens(new vscode.Range(s.line, 0, s.line, 0), s.name === now
          ? { title: '$(check) Builds use this set', command: '' }
          : { title: 'Use for builds', command: 'visualEditorForDefold.useBuild', arguments: [root, s.name] }));
      },
    }),
  );
}
