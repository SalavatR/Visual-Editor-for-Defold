// Build, run, and hot reload into the running game.
import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Builder, BuildResult, Game, hostPlatform, OUTPUT } from './host/build';
import { DeviceGame, parseAddress, Running } from './host/device';
import { pickDevice } from './pickDevice';
import { WebServer } from './host/web';
import type { DefoldInstall } from './host/defold';
import type { ProjectSource } from './host/project';
import { affected, References } from './host/references';
import { places, uncut } from './core/log';
import { dependenciesOf } from './core/settings';

export interface Context {
  source(root: string): ProjectSource;
  projectRoot(): Promise<string | undefined>;
  install(root: string): DefoldInstall | undefined;
  /** Settings files on top of game.project. */
  layers(root: string): string[];
  /** What to call them. */
  label(root: string): string;
  /** Runs a hook of an editor script. */
  hook(root: string, name: string, options: object): Promise<void>;
  storage: string;
  classes: string;
  /** Whether pages may open; not in a test. */
  browse: boolean;
  /** Remembers the device that was used last. */
  memory: vscode.Memento;
}

const seconds = (from: number) => `${((Date.now() - from) / 1000).toFixed(1)} s`;
/** These only take effect in a new engine. */
const NATIVE = /\.(c|cc|cpp|h|hpp|m|mm|java|kt|a|so|dylib|dll|manifest|appmanifest)$|^\/game\.project$/;
/** More at once means that something like a branch switch happened. */
const MANY = 300;
/** Lines at the end of the output that get links. */
const LINKED = 5000;

export function registerRun(context: Context): vscode.Disposable & { print(text: string): void; showOutput(): void; reloads: string[][]; pages: string[]; fetch(root: string): Promise<void> } {
  const output = vscode.window.createOutputChannel('Defold', 'defold-log');
  const problems = vscode.languages.createDiagnosticCollection('defold');
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  status.command = 'visualEditorForDefold.reload';
  const reloads: string[][] = [];
  /** Addresses of HTML5 builds. */
  const pages: string[] = [];
  const log = (s: string) => output.append(s);
  let builder: { defold: DefoldInstall; run: Builder } | undefined;
  let game: { root: string; layers: string[]; run: Running; watcher: vscode.Disposable; references: References } | undefined;
  let web: WebServer | undefined;
  /** Files that changed after the last successful build. */
  let pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  /** Goes up with every start and stop: a build that is still going on must not start a game after that. */
  let turn = 0;
  let busy: Promise<unknown> = Promise.resolve();
  /** The project that the output is about. */
  let shown: string | undefined;

  /** Places in files of the project open with a click. */
  const links = vscode.languages.registerDocumentLinkProvider({ language: 'defold-log' }, {
    async provideDocumentLinks(document) {
      if (!shown) return [];
      const source = context.source(shown);
      const first = Math.max(0, document.lineCount - LINKED);
      const from = document.offsetAt(new vscode.Position(first, 0));
      const files = new Map<string, string | undefined>();
      const out: vscode.DocumentLink[] = [];
      for (const p of places(document.getText().slice(from))) {
        if (!files.has(p.path)) {
          const path = p.path.startsWith('...') ? uncut(p.path, await source.own()) : p.path;
          const file = path && source.toFile(path);
          files.set(p.path, file && existsSync(file) ? file : undefined);
        }
        const file = files.get(p.path);
        if (!file) continue;
        const link = new vscode.DocumentLink(new vscode.Range(document.positionAt(from + p.start), document.positionAt(from + p.end)), vscode.Uri.file(file).with({ fragment: `L${p.line}` }));
        link.tooltip = 'Open the file at this line';
        out.push(link);
      }
      return out;
    },
  });

  const getBuilder = async (root: string): Promise<Builder | undefined> => {
    const defold = context.install(root);
    if (!defold) {
      const pick = await vscode.window.showErrorMessage('Defold was not found. It is needed for building.', 'Open Setup');
      if (pick) await vscode.commands.executeCommand('visualEditorForDefold.setup');
      return undefined;
    }
    if (builder?.defold.jar !== defold.jar) {
      builder?.run.dispose();
      builder = { defold, run: new Builder(defold, context.storage, context.classes, log) };
    }
    return builder.run;
  };

  const report = (root: string, result: BuildResult) => {
    const source = context.source(root);
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const e of result.errors) {
      output.appendLine(`ERROR ${e.path}${e.line > 0 ? ':' + e.line : ''} ${e.message}`);
      const file = e.path && !e.path.startsWith('/build/') ? source.toFile(e.path) : undefined;
      if (!file) continue;
      const line = Math.max(0, e.line - 1);
      byFile.set(file, [...(byFile.get(file) ?? []), new vscode.Diagnostic(new vscode.Range(line, 0, line, 999), e.message)]);
    }
    problems.clear();
    for (const [file, list] of byFile) problems.set(vscode.Uri.file(file), list);
  };

  const show = (text: string, tooltip: string, error = false) => {
    status.text = text;
    status.tooltip = tooltip;
    status.backgroundColor = error ? new vscode.ThemeColor('statusBarItem.errorBackground') : undefined;
    status.show();
  };
  const idle = () => show('$(flame) Defold', 'The game is running. Saved files are loaded into it.\nClick to load all changes now.');

  const reload = async () => {
    clearTimeout(timer);
    const current = game;
    if (!current?.run.running || !pending.size) return;
    const files = [...pending];
    pending = new Set();
    const keep = () => files.forEach(f => pending.add(f));
    const start = Date.now();
    const name = files.length === 1 ? files[0].replace(/^.*\//, '') : `${files.length} files`;
    show(`$(sync~spin) ${name}`, 'Loading the changes into the game');
    try {
      const inputs = await affected(context.source(current.root), files, current.references);
      if (!inputs.length) return idle();
      const run = await getBuilder(current.root);
      const result = await run!.rebuild(current.root, inputs, current.layers);
      report(current.root, result);
      if (result.errors.length) {
        // The next change is built together with these.
        keep();
        return show(`$(error) ${name}`, result.errors.map(e => `${e.path}${e.line > 0 ? ':' + e.line : ''} ${e.message}`).join('\n'), true);
      }
      if (!current.run.running) return;
      const changed = result.changed.filter(p => /\.\w+c$/.test(p) && p !== '/game.projectc');
      await current.run.reload(changed);
      reloads.push(changed);
      output.appendLine(`Reloaded ${files.join(', ')} in ${seconds(start)}`);
      show(`$(flame) ${name} ${seconds(start)}`, changed.length ? `Loaded into the game:\n${changed.slice(0, 20).join('\n')}` : 'Nothing changed for the game.');
    } catch (e) {
      if (!current.run.running) return;
      keep();
      show(`$(error) ${name}`, (e as Error).message, true);
      output.appendLine(`Reload failed: ${(e as Error).message}`);
    }
  };
  /** One at a time: builds share their output folder. */
  const queue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = busy.then(work, work);
    busy = next.catch(() => {});
    return next;
  };

  const changed = (root: string, uri: vscode.Uri) => {
    const path = context.source(root).toResource(uri.fsPath);
    game?.references.drop(path);
    if (/^\/build\/|\/\./.test(path)) return;
    if (NATIVE.test(path) || game?.layers.includes(path) || path === '/game.builds') return show('$(debug-restart) Defold', `${path} takes effect after the game is started again.`);
    pending.add(path);
    if (!vscode.workspace.getConfiguration('visualEditorForDefold').get<boolean>('reloadOnSave', true)) return;
    clearTimeout(timer);
    if (pending.size > MANY) return show('$(debug-restart) Defold', 'Many files have changed. Run the game again, or click to load them anyway.');
    timer = setTimeout(() => void queue(reload), 100);
  };

  const stop = () => {
    turn++;
    clearTimeout(timer);
    game?.watcher.dispose();
    game?.run.stop();
    game = undefined;
    pending.clear();
    status.hide();
    void vscode.commands.executeCommand('setContext', 'visualEditorForDefold.running', false);
  };

  /** `device`: run there instead of on this computer. `browser`: build for HTML5 and open the page. `clean`: from nothing. */
  const build = async (start: boolean, { device, browser, clean }: { device?: { host: string; port: number }; browser?: boolean; clean?: boolean } = {}) => {
    const root = await context.projectRoot();
    if (!root) return void vscode.window.showErrorMessage('No game.project found in this workspace.');
    const run = await getBuilder(root);
    if (!run) return;
    await vscode.workspace.saveAll(false);
    let layers: string[];
    try {
      layers = context.layers(root);
    } catch (e) {
      return void vscode.window.showErrorMessage((e as Error).message);
    }
    output.clear();
    shown = root;
    output.show(true);
    if (start) stop();
    const mine = turn;
    const platform = browser ? 'wasm-web' : hostPlatform();
    /** What goes wrong after the build does not undo it. */
    const tell = (name: string, options: object) => context.hook(root, name, options).catch(e => output.appendLine(`ERROR:EDITOR: ${name}: ${(e as Error).message}`));
    const over = layers.length ? `, ${context.label(root)}` : '';
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Building ${browser ? 'for the browser ' : ''}with Defold ${builder!.defold.version}${over}`, cancellable: true }, (_, token) =>
      queue(async () => {
        const late = () => token.isCancellationRequested || (start && mine !== turn);
        if (late()) return;
        token.onCancellationRequested(() => run.dispose());
        try {
          const begin = Date.now();
          await context.hook(root, 'on_build_started', { platform });
          if (late()) return;
          if (clean) await run.clean(root);
          if (browser) {
            const page = await run.web(root, layers);
            if (token.isCancellationRequested) return;
            report(root, page);
            const built = !!page.folder;
            await tell('on_build_finished', { platform, success: built });
            if (!page.folder) throw new Error('The build failed. See the Problems panel and the Defold output for details.');
            output.appendLine(`Built in ${seconds(begin)}`);
            if (late()) return;
            web?.stop();
            web = new WebServer(page.folder);
            const address = await web.start();
            output.appendLine(`The game is at ${address} until VS Code is closed. What it prints is in the console of the browser.`);
            pages.push(address);
            if (context.browse) await vscode.env.openExternal(vscode.Uri.parse(address));
            return;
          }
          const result = device ? await run.content(root, layers) : await run.build(root, layers);
          if (token.isCancellationRequested) return;
          report(root, result);
          const built = !result.errors.length;
          await tell('on_build_finished', { platform, success: built });
          if (!built) throw new Error('The build failed. See the Problems panel and the Defold output for details.');
          output.appendLine(`Built in ${seconds(begin)}`);
          if (!start || late()) return;
          const running = device ? await DeviceGame.start(device, join(root, OUTPUT), builder!.defold.version, log) : new Game(await run.engine(root, layers), root, log);
          if (late()) return running.stop();
          // Watched only while the game runs; this also sees files saved by other programs.
          const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), '**/*'), false, false, true);
          watcher.onDidChange(u => changed(root, u));
          watcher.onDidCreate(u => changed(root, u));
          const references = new References(context.source(root));
          // Searches also see text that is not saved yet.
          const typed = (d: vscode.TextDocument) => d.uri.scheme === 'file' && references.drop(context.source(root).toResource(d.uri.fsPath));
          const watchers = vscode.Disposable.from(watcher, vscode.workspace.onDidChangeTextDocument(e => e.contentChanges.length && typed(e.document)), vscode.workspace.onDidCloseTextDocument(typed));
          game = { root, layers, run: running, watcher: watchers, references };
          void vscode.commands.executeCommand('setContext', 'visualEditorForDefold.running', true);
          idle();
          void running.address().then(async url => {
            await tell('on_target_launched', { url });
            await running.ended;
            await tell('on_target_terminated', { url });
          }, () => {});
          void running.ended.then(() => game?.run === running && stop());
        } catch (e) {
          if (!token.isCancellationRequested) void vscode.window.showErrorMessage((e as Error).message);
        }
      }));
  };

  const fetch = async (root: string) => {
    const run = await getBuilder(root);
    if (!run) return;
    // Defold reads the file from the disk.
    await vscode.workspace.textDocuments.find(d => d.uri.scheme === 'file' && d.uri.fsPath === context.source(root).toFile('/game.project'))?.save();
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Fetching libraries', cancellable: true }, (_, token) =>
      queue(async () => {
        token.onCancellationRequested(() => run.dispose());
        try {
          const layers = context.layers(root);
          await run.fetch(root, layers);
          // They may replace the list of game.project, which is worked on as well.
          const source = context.source(root);
          const own = dependenciesOf((await source.readText('/game.project')) ?? '');
          if (layers.length && Object.values(await source.fetched(own)).includes(false)) await run.fetch(root);
          vscode.window.setStatusBarMessage('$(check) Libraries are up to date', 5000);
        } catch (e) {
          const message = (e as Error).message.replace(/^\S*Exception:\s*/, '');
          output.appendLine(`Fetching libraries failed: ${message}`);
          if (!token.isCancellationRequested) void vscode.window.showErrorMessage(message);
        } finally {
          context.source(root).librariesChanged();
        }
      }));
  };

  const all = vscode.Disposable.from(
    output, links, problems, status, { dispose: stop }, { dispose: () => web?.stop() }, { dispose: () => builder?.run.dispose() },
    vscode.commands.registerCommand('visualEditorForDefold.build', () => build(false)),
    vscode.commands.registerCommand('visualEditorForDefold.run', () => build(true)),
    vscode.commands.registerCommand('visualEditorForDefold.cleanRun', () => build(true, { clean: true })),
    vscode.commands.registerCommand('visualEditorForDefold.runInBrowser', () => build(true, { browser: true })),
    vscode.commands.registerCommand('visualEditorForDefold.runOnDevice', async (address?: string) => {
      const text = address ?? (await pickDevice(context.memory.get<string>('device')));
      const device = text && parseAddress(text);
      if (!device) return;
      await context.memory.update('device', text.trim());
      await build(true, { device });
    }),
    vscode.commands.registerCommand('visualEditorForDefold.stop', stop),
    vscode.commands.registerCommand('visualEditorForDefold.fetchLibraries', async () => {
      const root = await context.projectRoot();
      if (root) await fetch(root);
    }),
    vscode.commands.registerCommand('visualEditorForDefold.reload', async () => {
      if (!game) return void vscode.window.showInformationMessage('Start the game first with "Defold: Build and Run".');
      await vscode.workspace.saveAll(false);
      // Give the watcher time to notice what was just saved.
      await new Promise(r => setTimeout(r, 300));
      await queue(reload);
    }),
  );
  return { print: log, showOutput: () => output.show(true), dispose: () => all.dispose(), reloads, pages, fetch };
}
