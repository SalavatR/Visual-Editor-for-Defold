// Defold: Translations — a page with all texts of the project in all languages.
import * as vscode from 'vscode';
import { chooseFields, Config, CONFIG, fieldsOf, parseConfig, readSettings, TranslationSettings, writeConfig } from './core/translationConfig';
import type { FromTranslations, SetupAction, ToTranslations } from './core/protocol';
import { ProjectSource } from './host/project';
import { TranslationSetup } from './host/translationSetup';
import { patternsOf, starter } from './core/translationSetup';
import { checkTranslations, findData, isSure, Report } from './host/translations';

const SECTION = 'visualEditorForDefold.translations';
const FINE = 'translations.fine';
const FILES = '**/*.{po,pot,json,lua,csv,tsv,script,gui_script,render_script,editor_script,font,fnt,ttf,otf,gui,go,collection}';

export interface Context {
  extension: vscode.ExtensionContext;
  source(root: string): ProjectSource;
  projectRoot(): Promise<string | undefined>;
}

export function registerTranslations(c: Context): vscode.Disposable & { report(): Report | undefined; setup(): TranslationSetup | undefined; receive(m: FromTranslations): Promise<void> } {
  const problems = vscode.languages.createDiagnosticCollection('defold-translations');
  let panel: vscode.WebviewPanel | undefined;
  let watching: vscode.Disposable | undefined;
  let root = '';
  let report: Report | undefined;
  let setup: TranslationSetup | undefined;
  /** The setup comes up once by itself where no translations are found. */
  let offered = false;
  let run = 0;
  let stale = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const post = (m: ToTranslations) => void panel?.webview.postMessage(m);
  const local = () => c.extension.workspaceState.get<string[]>(FINE, []);
  const FILE = CONFIG.slice(1);

  /** From the disk: an open document takes a moment to follow, and a change on top of the old text would lose the one before. */
  const readShared = async () => {
    try {
      return Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(c.source(root).toFile(CONFIG)!))).toString('utf8');
    } catch {
      return undefined;
    }
  };
  /** The file that the team shares: undefined without one, 'broken' when it cannot be read. */
  const shared = async (): Promise<Config | 'broken' | undefined> => {
    const text = await readShared();
    return text === undefined ? undefined : (parseConfig(text) ?? 'broken');
  };
  const inVsCode = () => {
    const s = vscode.workspace.getConfiguration(SECTION, vscode.Uri.file(root));
    return readSettings(Object.fromEntries(['files', 'sourceLanguage', 'functions', 'texts', 'fonts'].map(k => [k, s.get(k)])));
  };
  /** What VS Code knows, and above it what the shared file says. */
  const settings = async (): Promise<TranslationSettings> => {
    const own = inVsCode();
    const file = await shared();
    return { files: [], sourceLanguage: '', functions: [], texts: [], fonts: {}, ...own, ...(typeof file === 'object' && file.settings) };
  };
  const postFine = async () => {
    const file = await shared();
    post({ type: 'fine', ids: typeof file === 'object' ? file.fine : local(), shared: file !== undefined });
  };

  let written: string | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  /** Changes the shared file, one change after the other. False when there is none; throws when it must not be touched. */
  const change = (work: (now: Config) => { settings?: Partial<TranslationSettings>; fine?: string[] }): Promise<boolean> => {
    const next = queue.then(async () => {
      const now = await shared();
      if (!now) return false;
      if (now === 'broken') throw new Error(`${FILE} is not valid JSON. Correct it first.`);
      const uri = vscode.Uri.file(c.source(root).toFile(CONFIG)!);
      if (vscode.workspace.textDocuments.some(d => d.isDirty && d.uri.toString() === uri.toString())) throw new Error(`${FILE} has unsaved changes. Save it first.`);
      const to = work(now);
      written = writeConfig(now.raw, to.settings ?? {}, to.fine ?? now.fine);
      await vscode.workspace.fs.writeFile(uri, Buffer.from(written));
      return true;
    });
    queue = next.catch(() => undefined);
    return next;
  };
  /** Puts all settings into the shared file, and starts it with what is marked here if there is none. */
  const keep = async (all: TranslationSettings) => {
    const own = inVsCode();
    const filled = (v: unknown) => (typeof v === 'object' && v ? Object.keys(v).length > 0 : !!v);
    // What is empty is left out, unless VS Code would fill it in again.
    const next = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, filled(v) || filled(own[k as keyof TranslationSettings]) ? v : undefined]));
    if (await change(() => ({ settings: next }))) return;
    written = writeConfig({}, next, local());
    await vscode.workspace.fs.writeFile(vscode.Uri.file(c.source(root).toFile(CONFIG)!), Buffer.from(written));
    c.source(root).filesChanged();
    await postFine();
  };
  /** Starts the shared file with what is set and marked here. */
  const share = async () => {
    const uri = vscode.Uri.file(c.source(root).toFile(CONFIG)!);
    if (!(await shared())) await keep(await settings());
    await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.Beside, preview: false });
  };
  const openSettings = async () => {
    if (await shared()) return share();
    const [team, own] = [
      { label: 'Share with the Team', detail: `Creates ${FILE} next to game.project with the present settings and marks. Commit it, and all have the same.` },
      { label: 'Only for Me', detail: 'Opens the settings of VS Code.' },
    ];
    const picked = await vscode.window.showQuickPick([team, own], { title: 'Settings of Translations', placeHolder: 'Where are the settings kept?' });
    if (picked === team) await share();
    else if (picked === own) await vscode.commands.executeCommand('workbench.action.openSettings', SECTION);
  };

  const mark = (r: Report) => {
    problems.clear();
    const by = new Map<string, vscode.Diagnostic[]>();
    for (const a of r.absent)
      for (const p of a.places) {
        const d = new vscode.Diagnostic(new vscode.Range(p.line, p.column, p.endLine, p.endColumn), a.start ? `No translation begins with "${a.key}".` : `"${a.key}" is in no translation file.`, a.start ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
        d.source = 'Defold translations';
        by.set(p.path, [...(by.get(p.path) ?? []), d]);
      }
    for (const [path, list] of by) problems.set(vscode.Uri.file(c.source(root).toFile(path)!), list);
  };

  const refresh = async () => {
    clearTimeout(timer);
    const now = ++run;
    stale = false;
    post({ type: 'busy' });
    try {
      const next = await checkTranslations(c.source(root), await settings());
      if (now !== run || !panel) return;
      if ((await shared()) === 'broken') next.unreadable.unshift(CONFIG);
      report = next;
      await postFine();
      mark(next);
      post({ type: 'report', report: next });
      if (!next.rows.length && !setup && !offered && (await shared()) !== 'broken') void openSetup();
    } catch (e) {
      if (now === run) void vscode.window.showErrorMessage(`Could not read the translations: ${e instanceof Error ? e.message : e}`);
    }
  };
  const later = () => {
    // A hidden page costs nothing: it reads the files once it is seen again.
    if (!panel?.visible) return void (stale = true);
    clearTimeout(timer);
    timer = setTimeout(() => {
      void refresh();
      void setup?.scan().catch(failed);
    }, 400);
  };
  const failed = (e: unknown) => void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));

  const openSetup = async () => {
    offered = true;
    const now = await shared();
    if (now === 'broken') throw new Error(`${FILE} is not valid JSON. Correct it first.`);
    setup?.close();
    setup = new TranslationSetup(c.source(root), await settings(), !!now, state => post({ type: 'setup', state }));
    await setup.scan();
  };
  const closeSetup = () => {
    setup?.close();
    setup = undefined;
    post({ type: 'setup' });
  };
  /** One translation file tells where those of the other languages are. */
  const addFiles = async (now: TranslationSetup) => {
    const picked = await vscode.window.showOpenDialog({ title: 'A Translation File', openLabel: 'Use This File', defaultUri: vscode.Uri.file(root), filters: { Translations: ['po', 'json', 'lua', 'csv', 'tsv'] } });
    if (!picked?.length) return;
    const path = c.source(root).toResource(picked[0].fsPath);
    if (!(await c.source(root).own()).includes(path)) throw new Error('This file is not in the project, or .defignore leaves it out.');
    const found = patternsOf(path);
    if (found[0]?.sure ? await now.addFiles(found[0].pattern) : await now.addFiles(path)) return;
    const pattern = found[0]?.sure ? undefined : await vscode.window.showQuickPick(found.map(f => ({ label: f.lang, description: f.pattern })), { title: 'Which part of the path names the language?', placeHolder: path });
    if (found.length && !found[0].sure && !pattern) return;
    if (!pattern || !(await now.addFiles(pattern.description))) throw new Error(`No texts could be read from ${path.slice(1)}.`);
  };
  const doSetup = async (m: SetupAction) => {
    if (m.do === 'open') return openSetup();
    const now = setup;
    if (!now) return;
    if (m.do === 'close') closeSetup();
    else if (m.do === 'set') await now.set(m.settings);
    else if (m.do === 'data') await now.setData(m.file, m.fields);
    else if (m.do === 'addFiles') await addFiles(now);
    else if (m.do === 'save') {
      await keep(now.state.draft);
      closeSetup();
      await refresh();
    } else if (m.do === 'create') {
      const made = starter(m);
      const source = c.source(root);
      const uris = Object.entries(made.files).map(([p, text]) => [p, vscode.Uri.file(source.toFile(p)!), text] as const);
      // All or nothing, and never over what is there.
      for (const [p, uri] of uris) if (await vscode.workspace.fs.stat(uri).then(() => true, () => false)) throw new Error(`${p.slice(1)} is there already. Choose another folder.`);
      for (const [, uri, text] of uris) await vscode.workspace.fs.writeFile(uri, Buffer.from(text));
      source.filesChanged();
      const draft = { ...now.state.draft, files: [made.pattern], sourceLanguage: m.source.trim() };
      await keep(draft);
      now.close();
      setup = new TranslationSetup(source, draft, true, state => post({ type: 'setup', state }));
      setup.state.created = made;
      await Promise.all([setup.scan(), refresh()]);
    }
  };

  /** Lets the user pick the places in a data file that hold texts, and keeps them in the settings. */
  const chooseData = async (choice?: { file: string; fields: string[] }) => {
    if (!report?.rows.length) return;
    const now = (await settings()).texts;
    if (!choice) {
      const known = report;
      const files = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Looking for texts in data files', cancellable: true }, async (_, token) => {
        const list = await findData(c.source(root), known, () => token.isCancellationRequested);
        return token.isCancellationRequested ? undefined : list;
      });
      if (!files) return;
      if (!files.length) return void vscode.window.showInformationMessage('No .json or .lua file of the project holds texts of the translations.');
      const file = await vscode.window.showQuickPick(files.map(f => ({ label: f.path.slice(1), description: `${f.texts} translated texts${fieldsOf(now, f.path).length ? ', chosen before' : ''}`, f })), { title: 'Data File with Texts', placeHolder: 'Which file?', matchOnDescription: true });
      if (!file) return;
      const chosen = fieldsOf(now, file.f.path);
      const before = chosen.length ? chosen : undefined;
      const quote = (t: string) => `"${t.replace(/\s+/g, ' ').slice(0, 50)}"`;
      const items = [
        // Paths written by hand stay.
        ...(before ?? []).filter(f => !file.f.paths.some(p => p.path === f)).map(f => ({ label: f, description: 'from the settings', detail: undefined as string | undefined, picked: true })),
        ...file.f.paths.map(p => ({ label: p.path, description: `${p.known} of ${p.texts} translated`, detail: quote(p.example) + (p.others.length ? `   not translated: ${p.others.map(quote).join(', ')}` : ''), picked: before ? before.includes(p.path) : isSure(p) })),
      ];
      const picked = await vscode.window.showQuickPick(items, { title: `Texts to Translate in ${file.label}`, placeHolder: 'Which places hold texts to translate?', canPickMany: true, matchOnDetail: true, ignoreFocusOut: true });
      if (!picked) return;
      choice = { file: file.f.path, fields: picked.map(p => p.label) };
    }
    const { file, fields } = choice;
    const next = chooseFields(now, file, fields);
    if (await change(() => ({ settings: { texts: next } }))) return refresh();
    const uri = vscode.Uri.file(root);
    const target = vscode.workspace.getWorkspaceFolder(uri) ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace;
    // The page reads the files again when the settings change.
    await vscode.workspace.getConfiguration(SECTION, uri).update('texts', next.length ? next : undefined, target);
  };

  const receive = async (m: FromTranslations) => {
    try {
      await handle(m);
    } catch (e) {
      failed(e);
    }
  };
  const handle = async (m: FromTranslations) => {
    if (m.type === 'ready') {
      await postFine();
      if (setup) post({ type: 'setup', state: setup.state });
      if (report && !stale) post({ type: 'report', report });
      else if (!report || stale) await refresh();
    } else if (m.type === 'refresh') {
      c.source(root).filesChanged();
      await refresh();
    } else if (m.type === 'settings') await openSettings();
    else if (m.type === 'share') await share();
    else if (m.type === 'setup') await doSetup(m.do);
    else if (m.type === 'data') await chooseData(m.choice);
    else if (m.type === 'fine') {
      const toggle = (ids: string[]) => (m.on ? [...ids, m.id] : ids.filter(i => i !== m.id));
      if (!(await change(now => ({ fine: toggle(now.fine) })))) await c.extension.workspaceState.update(FINE, toggle(local().filter(i => i !== m.id)));
      await postFine();
    } else {
      const file = c.source(root).toFile(m.path);
      if (!file) return;
      if (m.type === 'openFile') return void (await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file), vscode.ViewColumn.Beside));
      try {
        const document = await vscode.workspace.openTextDocument(file);
        const at = 'offset' in m ? document.positionAt(m.offset) : new vscode.Position(m.line, m.column);
        await vscode.window.showTextDocument(document, { selection: new vscode.Range(at, at), viewColumn: vscode.ViewColumn.Beside, preview: true });
      } catch {
        void vscode.window.showErrorMessage(`Could not open ${m.path}.`);
      }
    }
  };

  const open = async () => {
    const chosen = await c.projectRoot();
    if (!chosen) return void vscode.window.showErrorMessage('No game.project found in this workspace.');
    if (panel && chosen === root) return panel.reveal();
    panel?.dispose();
    root = chosen;
    report = undefined;
    offered = false;
    const dist = vscode.Uri.joinPath(c.extension.extensionUri, 'dist');
    const page = (panel = vscode.window.createWebviewPanel(SECTION, 'Translations', vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [dist], enableFindWidget: false }));
    const src = (name: string) => page.webview.asWebviewUri(vscode.Uri.joinPath(dist, name));
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(root), FILES));
    const changed = async (uri: vscode.Uri) => {
      const path = c.source(root).toResource(uri.fsPath);
      // Marks made on the page are shown already.
      if (path === CONFIG && written !== undefined && (await readShared()) === written) return;
      if (!/\/\.|\/node_modules\/|^\/build\//.test(path)) later();
    };
    const listed = (uri: vscode.Uri) => {
      c.source(root).filesChanged();
      void changed(uri);
    };
    watching = vscode.Disposable.from(
      watcher, watcher.onDidChange(changed), watcher.onDidCreate(listed), watcher.onDidDelete(listed),
      vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration(SECTION) && later()),
      page.webview.onDidReceiveMessage((m: FromTranslations) => void receive(m)),
    );
    page.onDidDispose(() => {
      clearTimeout(timer);
      run++;
      watching?.dispose();
      setup?.close();
      setup = undefined;
      panel = watching = report = undefined;
      problems.clear();
    });
    page.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${page.webview.cspSource} 'unsafe-inline'; script-src ${page.webview.cspSource}"><link rel="stylesheet" href="${src('translations.css')}"></head><body><script src="${src('translations.js')}"></script></body></html>`;
  };

  const command = vscode.commands.registerCommand('visualEditorForDefold.translations', open);
  return Object.assign(new vscode.Disposable(() => {
    command.dispose();
    panel?.dispose();
    problems.dispose();
  }), { report: () => report, setup: () => setup, receive });
}
