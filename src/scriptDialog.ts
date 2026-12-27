// Dialogs of editor scripts, in a panel.
import * as vscode from 'vscode';
import type { DialogEvent } from './core/protocol';

export class ScriptDialog {
  private panel?: vscode.WebviewPanel;
  private next?: (e: DialogEvent) => void;
  private early: DialogEvent[] = [];
  /** What is shown, for a page that loads later. */
  tree: unknown;

  constructor(private extension: vscode.Uri, private title: string) {}

  private take(e: DialogEvent) {
    if (this.next) {
      const { next } = this;
      this.next = undefined;
      next(e);
    } else this.early.push(e);
  }
  /** Shows this state and waits until something happens in it. */
  show(tree: { title?: string }, image: (path: string) => Promise<string | undefined>): Promise<DialogEvent> {
    this.tree = tree;
    if (!this.panel) {
      const dist = vscode.Uri.joinPath(this.extension, 'dist');
      const panel = (this.panel = vscode.window.createWebviewPanel('visualEditorForDefold.script', tree.title || this.title, vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [dist], retainContextWhenHidden: true }));
      const src = (name: string) => panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, name));
      panel.webview.html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src ${panel.webview.cspSource}"><link rel="stylesheet" href="${src('scriptDialog.css')}"></head><body><script src="${src('scriptDialog.js')}"></script></body></html>`;
      panel.webview.onDidReceiveMessage(async (m: DialogEvent | { ready: true } | { image: string }) => {
        if ('ready' in m) void panel.webview.postMessage({ tree: this.tree });
        else if ('image' in m) void panel.webview.postMessage({ image: m.image, data: await image(m.image) });
        else this.take(m);
      });
      panel.onDidDispose(() => {
        this.panel = undefined;
        this.take({ closed: true });
      });
    }
    this.panel.title = tree.title || this.title;
    void this.panel.webview.postMessage({ tree });
    const early = this.early.shift();
    return early ? Promise.resolve(early) : new Promise(done => (this.next = done));
  }
  close() {
    this.next = undefined;
    this.panel?.dispose();
  }
  /** For tests: what a click or typed text does. */
  send(e: DialogEvent) {
    this.take(e);
  }
}
