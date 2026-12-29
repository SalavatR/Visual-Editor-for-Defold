import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { readText } from '../src/core/material';

const until = async (what: string, ok: () => boolean, tries = 200) => {
  for (let i = 0; i < tries; i++) {
    if (ok()) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timed out: ${what}`);
};

interface Api {
  sent: { type: string; [k: string]: any }[];
  receive(m: unknown): Promise<void>;
  /** To the editor that shows this version of a file. */
  receiveAt(ref: string, m: unknown): Promise<void>;
  reloads: string[][];
  pages: string[];
  scripts: { dialog(): { tree: unknown; send(e: { handler: string; value?: string }): void } | undefined };
  translations: { setup(): { state: { busy: boolean; draft: { files: string[]; functions: string[]; texts: { file: string; fields: string[] }[] }; files: { pattern: string }[]; summary: { absent: number }; created?: unknown } } | undefined; report(): { rows: { key: string; missing: string[] }[]; absent: { key: string }[]; guiFonts: { path: string }[] } | undefined; receive(m: unknown): Promise<void> };
  references(): { path: string; places: { label: string; range: vscode.Range }[] }[];
}

/** The page with all texts: what is missing, errors in the code, opening files and following changes. */
async function translations(api: Api, project: string) {
  const at = (p: string) => vscode.Uri.file(join(project, p));
  const write = (p: string, text: string) => vscode.workspace.fs.writeFile(at(p), Buffer.from(text));
  const { TRANSLATIONS } = process.env;
  if (TRANSLATIONS) {
    // Pictures with the texts of a real project, from a copy.
    for (const p of process.env.TRANSLATIONS_COPY!.split(',')) await vscode.workspace.fs.copy(vscode.Uri.file(join(TRANSLATIONS, p)), at(p));
    if (process.env.FONTS) await vscode.workspace.getConfiguration('visualEditorForDefold.translations').update('fonts', JSON.parse(process.env.FONTS), vscode.ConfigurationTarget.Workspace);
  } else {
    await write('lang/en.json', '{\n  "play": "Play",\n  "day": "Day %d",\n  "ok": "OK"\n}\n');
    await write('lang/ru.json', '{\n  "play": "Играть",\n  "ok": "OK"\n}\n');
    await write('main/texts.lua', 'local lang = require("lang.lang")\nprint(lang.txt("play"), lang.txt("stop"), lang.txt("day"))\n');
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('visualEditorForDefold.translations');
  await until('the texts are read', () => !!api.translations.report());
  const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
  await pause(1000);
  if (TRANSLATIONS) {
    console.log('TEST shot translations');
    await pause(4000);
    for (const [name, selector, text] of [['missing', '.top button', 'Missing'], ['row', '.body .row', ''], ['language', '.languages button', 'ja'], ['letters', '.languages button', 'ja'], ['letters', '.top button', 'Not in font'], ['unknown', '.top button', "Can't check"], ['setup', '.top button', 'Set Up…']]) {
      console.log(`TEST press page ${selector} | ${text}`);
      await pause(1500);
      console.log(`TEST shot translations-${name}`);
      await pause(4000);
    }
    await until('the setup is ready', () => api.translations.setup()?.state.busy === false);
    for (const [name, selector] of [['data', ''], ['closed', '.steps summary']]) {
      if (selector) console.log(`TEST press page ${selector} | `);
      await pause(1500);
      console.log(`TEST shot setup-${name}`);
      await pause(4000);
    }
    return;
  }
  const missing = () => api.translations.report()!.rows.filter(r => r.missing.length).map(r => r.key);
  assert.deepEqual(missing(), ['day']);
  assert.deepEqual(api.translations.report()!.absent.map(a => a.key), ['stop']);
  const errors = () => vscode.languages.getDiagnostics(at('main/texts.lua')).filter(d => d.source === 'Defold translations');
  assert.deepEqual(errors().map(d => [d.message, d.range.start.line, d.range.start.character]), [['"stop" is in no translation file.', 1, 33]]);
  console.log('TEST press page .body .row | OK');
  await pause(1000);
  console.log('TEST press page .texts button.link | OK');
  await until('the file opens beside', () => !!vscode.window.activeTextEditor?.document.uri.path.endsWith('/lang/en.json'));
  assert.equal(vscode.window.activeTextEditor!.selection.active.line, 3);
  // Places in a data file, chosen and taken back.
  await write('main/data.json', '{ "quests": [{ "title": "play", "body": "none" }], "mail": { "body": "x" } }');
  await api.translations.receive({ type: 'data', choice: { file: '/main/data.json', fields: ['quests.*.body'] } });
  await until('the chosen texts are checked', () => !!api.translations.report()?.absent.some(a => a.key === 'none'));
  assert.ok(!api.translations.report()!.absent.some(a => a.key === 'x'), 'the same name elsewhere is left alone');
  await api.translations.receive({ type: 'data', choice: { file: 'main/data.json', fields: [] } });
  await until('they are left out again', () => !api.translations.report()?.absent.some(a => a.key === 'none'));
  // The file for the team: starts with what is there, then takes marks and choices.
  const config = async () => JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(at('translations.config.json'))).toString());
  const id = JSON.stringify(['/lang/{lang}.json', '', 'ok', 'ru', 'same', 'OK']);
  await api.translations.receive({ type: 'fine', id, on: true });
  await api.translations.receive({ type: 'share' });
  const mark = { file: '/lang/{lang}.json', key: 'ok', lang: 'ru', issue: 'same', text: 'OK' };
  assert.deepEqual(await config(), { fine: [mark] });
  await Promise.all([api.translations.receive({ type: 'fine', id: id.replace('"ok"', '"play"'), on: true }), api.translations.receive({ type: 'fine', id, on: false })]);
  assert.deepEqual((await config()).fine, [{ ...mark, key: 'play' }]);
  await api.translations.receive({ type: 'data', choice: { file: '/main/data.json', fields: ['mail.body'] } });
  assert.deepEqual((await config()).texts, [{ file: '/main/data.json', fields: ['mail.body'] }]);
  assert.ok(api.translations.report()!.absent.some(a => a.key === 'x'));
  // As after a pull with a conflict: nothing is written over it.
  await write('translations.config.json', '<<<<<<< HEAD');
  await api.translations.receive({ type: 'fine', id, on: true });
  assert.equal(Buffer.from(await vscode.workspace.fs.readFile(at('translations.config.json'))).toString(), '<<<<<<< HEAD');
  await write('translations.config.json', '{ "functions": ["loc"] }');
  await until('the file is read again', () => !api.translations.report()?.absent.some(a => a.key === 'x'));
  // A GUI in a collection without the font of a language, until the font is added.
  const fonts = (...names: string[]) => names.map(n => `fonts {\n  name: "${n}"\n  font: "/lang/${n}.font"\n}\n`).join('');
  await write('lang/window.gui', `script: ""\n${fonts('main')}`);
  await write('lang/window.collection', 'name: "window"\nembedded_instances {\n  id: "gui"\n  data: "components {\\n"\n  "  id: \\"window\\"\\n"\n  "  component: \\"/lang/window.gui\\"\\n"\n  "}\\n"\n  ""\n}\n');
  await write('translations.config.json', '{ "functions": ["loc"], "fonts": { "*": ["/lang/main.font"], "ru": ["/lang/russian.font"] } }');
  await until('the GUI without a font is listed', () => api.translations.report()?.guiFonts.map(g => g.path).join() === '/lang/window.gui');
  if (process.env.SHOTS) {
    for (const [selector, text] of [['.top button', 'GUI without font'], ['.body .row', '']]) {
      console.log(`TEST press page ${selector} | ${text}`);
      await pause(1500);
    }
    console.log('TEST shot translations-gui');
    await pause(4000);
  }
  await write('lang/window.gui', `script: ""\n${fonts('main', 'russian')}`);
  await until('the added font is seen', () => api.translations.report()?.guiFonts.length === 0);
  await write('lang/ru.json', '{ "play": "Играть", "ok": "OK", "day": "День %d", "stop": "Стоп" }');
  await write('lang/en.json', '{ "play": "Play", "ok": "OK", "day": "Day %d", "stop": "Stop" }');
  await until('changed files are read again', () => !missing().length && !errors().length);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await until('nothing is kept without the page', () => !api.translations.report());

  // The setup, with functions and data of the project itself. Cancel writes nothing.
  const there = (p: string) => vscode.workspace.fs.stat(at(p)).then(() => true, () => false);
  await vscode.workspace.fs.delete(at('translations.config.json'));
  await write('main/texts.lua', 'local loc = require("main.loc")\nprint(loc.get("play"), loc.get("ok"), loc.get("day"), loc.get("stop"), loc.get("lost"))\n');
  await write('main/data.json', '{ "quests": [{ "title": "play" }, { "title": "ok" }, { "title": "day" }], "ids": ["x"] }');
  await vscode.commands.executeCommand('visualEditorForDefold.translations');
  await until('the texts are read again', () => !!api.translations.report());
  assert.equal(api.translations.setup(), undefined);
  const ready = () => until('the setup is ready', () => api.translations.setup()?.state.busy === false);
  await api.translations.receive({ type: 'setup', do: { do: 'open' } });
  await ready();
  const { draft, summary } = api.translations.setup()!.state;
  assert.deepEqual([draft.functions, draft.texts, summary.absent], [['loc.get'], [{ file: '/main/data.json', fields: ['quests.*.title'] }], 1]);
  await pause(500);
  console.log('TEST shot setup-found');
  await pause(2500);
  console.log('TEST press page .result button | Cancel');
  await until('the setup is closed', () => !api.translations.setup());
  assert.equal(await there('translations.config.json'), false);
  await api.translations.receive({ type: 'setup', do: { do: 'open' } });
  await ready();
  await pause(500);
  console.log('TEST press page .result button | Save');
  await until('the settings are kept', () => !api.translations.setup() && !!api.translations.report()?.absent.some(a => a.key === 'lost'));
  assert.deepEqual(await config(), { functions: ['loc.get'], texts: [{ file: '/main/data.json', fields: ['quests.*.title'] }], fine: JSON.parse(JSON.stringify((await config()).fine)) });

  // From nothing: the setup comes by itself, and writes over no file.
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await until('the page is closed', () => !api.translations.report());
  for (const p of ['lang', 'main/texts.lua', 'main/data.json', 'translations.config.json']) await vscode.workspace.fs.delete(at(p), { recursive: true });
  await write('resources/lang/de.json', '{ "mine": 1 }');
  await vscode.commands.executeCommand('visualEditorForDefold.translations');
  await ready();
  await pause(500);
  console.log('TEST shot setup-new');
  await pause(2500);
  const create = { do: 'create', format: 'json', folder: '/resources/lang', source: 'en', languages: ['de'] };
  await api.translations.receive({ type: 'setup', do: create });
  assert.equal(await there('resources/lang/en.json'), false, 'all or nothing');
  await vscode.workspace.fs.delete(at('resources/lang/de.json'));
  await pause(700);
  await ready();
  console.log('TEST press page .steps button | Create Files');
  await until('the first files are there', () => !!api.translations.setup()?.state.created && !!api.translations.report()?.rows.length);
  await ready();
  assert.deepEqual(await config(), { files: ['/resources/lang/{lang}.json'], sourceLanguage: 'en', fine: (await config()).fine });
  assert.deepEqual(api.translations.report()!.rows.map(r => r.key), ['hello']);
  await pause(500);
  console.log('TEST shot setup-created');
  await pause(4000);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  for (const p of ['resources', 'translations.config.json', '.vscode']) await vscode.workspace.fs.delete(at(p), { recursive: true });
  console.log('TEST ok: translations');
}

/** Files inside the archives of Defold open like others, but cannot change. */
async function archives(api: Api) {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openArchived', '/builtins/render/default.render');
  await until('the form of a builtin file', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.fields.some((f: { name: string }) => f.name === 'script')));
  const init = api.sent.find(m => m.type === 'init')!;
  assert.deepEqual([init.readonly, init.archive], [true, true]);
  const tab = () => vscode.window.tabGroups.activeTabGroup.activeTab;
  assert.ok(tab()?.input instanceof vscode.TabInputCustom);
  assert.equal((tab()!.input as vscode.TabInputCustom).uri.scheme, 'defold-archive');
  await api.receive({ type: 'edit', ops: [{ op: 'set', path: [], names: ['script'], value: '/x.render_script' }] });
  await until('the edit is refused', () => api.sent.some(m => m.type === 'error' && /belongs to a library/.test(m.message)));
  assert.equal(vscode.workspace.textDocuments.filter(d => d.isDirty).length, 0);
  console.log('TEST shot archive');
  await new Promise(r => setTimeout(r, 3500));
  // Code opens in the text editor, from the same place.
  await api.receive({ type: 'open', resource: '/builtins/render/default.render_script' });
  await until('a builtin script as text', () => vscode.window.activeTextEditor?.document.uri.scheme === 'defold-archive');
  assert.match(vscode.window.activeTextEditor!.document.getText(), /function init/);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  console.log('TEST ok: files of archives open in the visual editor');
}

async function references(api: Api, uri: vscode.Uri, project: string) {
  // References: found, followed on a move while the scene is open, and undone together with it.
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const heroUri = vscode.Uri.file(join(project, 'main/hero.go'));
  await vscode.commands.executeCommand('visualEditorForDefold.findReferences', heroUri);
  assert.deepEqual(api.references().map(g => g.path), ['/main/main.collection']);
  console.log('TEST shot references');
  await new Promise(r => setTimeout(r, 3500));
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri);
  await until('the scene before the move', () => api.sent.some(m => m.type === 'scene'));
  const onDisk = async (path: string) => Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(join(project, path)))).toString();
  const [sceneBefore, projectBefore] = [await onDisk('main/main.collection'), await onDisk('game.project')];
  // Many files that name the moved one.
  for (let i = 0; i < Number(process.env.USERS ?? 1000); i++) await vscode.workspace.fs.writeFile(vscode.Uri.file(join(project, `many/${i}.go`)), Buffer.from('components {\n  id: "a"\n  component: "/main/hero.script"\n}\n'));
  await new Promise(r => setTimeout(r, 1000));
  const visual = (path: string) => vscode.window.tabGroups.all.some(g => g.tabs.some(t => t.input instanceof vscode.TabInputCustom && t.input.uri.path.endsWith(path)));
  const dirty = () => vscode.workspace.textDocuments.filter(d => d.isDirty).length;
  // The runner types the new name into the explorer.
  await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(join(project, 'main')));
  await new Promise(r => setTimeout(r, 800));
  void vscode.commands.executeCommand('renameFile');
  await new Promise(r => setTimeout(r, 500));
  let begin = Date.now();
  console.log('TEST press start');
  // 8 seconds on an idle computer, a minute on a busy one.
  await until('the moved scene is open', () => visual('/start/main.collection'), 1200);
  await until('the changed files are saved', () => dirty() === 0, 200);
  console.log('TEST moved with many users in', Date.now() - begin, 'ms');
  assert.equal(await onDisk('start/main.collection'), sceneBefore.replaceAll('/main/', '/start/'));
  assert.equal(await onDisk('game.project'), projectBefore.replaceAll('/main/', '/start/'));
  for (const f of ['start/hero.go', 'many/0.go', 'many/9.go']) assert.match(await onDisk(f), /"\/start\/hero\.script"/);
  const tabCount = () => vscode.window.tabGroups.all.flatMap(g => g.tabs).length;
  await until('no tabs are left open', () => tabCount() === 1 && visual('/start/main.collection'), 100);
  console.log('TEST tidy after', Date.now() - begin, 'ms');
  await vscode.commands.executeCommand('visualEditorForDefold.checkReferences');
  assert.deepEqual(api.references(), [], 'nothing is broken after the move');
  console.log('TEST shot moved');
  await new Promise(r => setTimeout(r, 3500));
  console.log('TEST ok: references are found and follow a move');
  await vscode.commands.executeCommand('workbench.files.action.focusFilesExplorer');
  await new Promise(r => setTimeout(r, 300));
  begin = Date.now();
  console.log('TEST press undomove');
  await until('undo of the move', () => visual('/main/main.collection'), 1200);
  await until('the files are saved after undo', () => dirty() === 0, 200);
  await until('undo leaves no tabs open', () => tabCount() === 1);
  console.log('TEST undone in', Date.now() - begin, 'ms');
  assert.equal(await onDisk('main/main.collection'), sceneBefore);
  assert.equal(await onDisk('game.project'), projectBefore);
  assert.match(await onDisk('many/9.go'), /"\/main\/hero\.script"/);
  console.log('TEST ok: a move is undone with its references');

  // An image with another name: the sprites that play it follow, and code is pointed out.
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const image = vscode.Uri.file(join(project, 'names/hero.png'));
  const text = (name: string, body: string) => vscode.workspace.fs.writeFile(vscode.Uri.file(join(project, 'names', name)), Buffer.from(body));
  await vscode.workspace.fs.copy(vscode.Uri.file(join(project, 'main/hero.png')), image);
  await text('a.atlas', 'images {\n  image: "/names/hero.png"\n}\n');
  await text('a.sprite', 'default_animation: "hero"\ntextures {\n  sampler: "texture_sampler"\n  texture: "/names/a.atlas"\n}\n');
  await text('a.lua', 'return "hero"\n');
  const rename = new vscode.WorkspaceEdit();
  rename.renameFile(image, vscode.Uri.file(join(project, 'names/knight.png')));
  assert.ok(await vscode.workspace.applyEdit(rename));
  await until('the sprite follows', () => dirty() === 0 && readFileSync(join(project, 'names/a.sprite'), 'utf8').startsWith('default_animation: "knight"\n'));
  assert.equal(await onDisk('names/a.atlas'), 'images {\n  image: "/names/knight.png"\n}\n');
  assert.equal(await onDisk('names/a.lua'), 'return "hero"\n');
  console.log('TEST ok: the name of an image is changed where it is played');

  // A file that an earlier move has changed and that is being edited now stays unsaved when something else moves.
  const sprite = await vscode.workspace.openTextDocument(vscode.Uri.file(join(project, 'names/a.sprite')));
  await vscode.window.showTextDocument(sprite);
  const typing = new vscode.WorkspaceEdit();
  typing.insert(sprite.uri, new vscode.Position(0, 0), '# unfinished\n');
  assert.ok(await vscode.workspace.applyEdit(typing));
  const other = new vscode.WorkspaceEdit();
  other.renameFile(vscode.Uri.file(join(project, 'names/a.lua')), vscode.Uri.file(join(project, 'names/b.lua')));
  assert.ok(await vscode.workspace.applyEdit(other));
  await new Promise(r => setTimeout(r, 2500));
  assert.ok(sprite.isDirty, 'unfinished changes are not saved by a move');
  await vscode.commands.executeCommand('workbench.action.files.revert');
  console.log('TEST ok: a move leaves unfinished changes alone');
}

/** A model with a skeleton, and the editor of the skeleton itself. */
async function spines(api: Api, project: string) {
  // The page has to read the skeleton before it can know which image to ask for.
  const write = (name: string, text: string) => vscode.workspace.fs.writeFile(vscode.Uri.file(join(project, 'spine', name)), Buffer.from(text));
  await write('s.spinejson', JSON.stringify({ skeleton: { spine: '4.2.36' }, bones: [{ name: 'root' }], slots: [{ name: 'a', bone: 'root', attachment: 'hero' }], skins: [{ name: 'default', attachments: { a: { hero: { width: 64, height: 64 } } } }], animations: { spin: { bones: { root: { rotate: [{}, { time: 1, value: 360 }] } } } } }));
  await write('s.spinescene', 'spine_json: "/spine/s.spinejson"\natlas: "/main/main.atlas"\n');
  await write('s.go', 'embedded_components {\n  id: "spine"\n  type: "spinemodel"\n  data: "spine_scene: \\"/spine/s.spinescene\\"\\n"\n  "default_animation: \\"spin\\"\\n"\n}\n');
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', vscode.Uri.file(join(project, 'spine/s.go')));
  await until('the skeleton and its image', () => ['/spine/s.spinejson', '/main/hero.png'].every(p => api.sent.some(m => m.type === 'bytes' && m.path === p)));
  await until('an answer about the Spine plugin', () => api.sent.some(m => m.type === 'spine'));
  const answer = api.sent.find(m => m.type === 'spine')!;
  if (process.env.SPINE_LIB) assert.ok(answer.data?.length > 100 && answer.data.constructor.name === 'Uint8Array', answer.error);
  else assert.match(answer.error, /no fetched dependency/);
  console.log('TEST ok: Spine plugin ' + (answer.data ? 'of the project' : 'missing, own calculation'));
  console.log('TEST shot spine');
  await new Promise(r => setTimeout(r, 3500));
  console.log('TEST ok: Spine model');

  // The scene itself: hidden and shown again, and a skeleton that is exported anew.
  const spineScene = vscode.Uri.file(join(project, 'spine/s.spinescene'));
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', spineScene);
  const animations = () => api.sent.filter(m => m.type === 'spineScene').at(-1)?.scene.animations.map((a: { name: string }) => a.name).join();
  await until('the animations', () => animations() === 'spin');
  await until('its image and properties', () => api.sent.some(m => m.type === 'bytes' && m.path === '/main/hero.png') && api.sent.some(m => m.type === 'properties' && m.sections.length));
  console.log('TEST shot spinescene');
  await new Promise(r => setTimeout(r, 3500));
  const json = vscode.Uri.file(join(project, 'spine/s.spinejson'));
  const exported = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(json)).toString());
  exported.events = { land: {} };
  exported.animations.jump = { events: [{ name: 'land', time: 0.4 }] };
  await vscode.workspace.fs.writeFile(json, Buffer.from(JSON.stringify(exported)));
  await until('the new animation', () => animations() === 'spin,jump');
  await api.receive({ type: 'edit', ops: [{ op: 'set', path: [], names: ['atlas'], value: '/none.atlas' }] });
  await until('the missing atlas is reported', () => api.sent.some(m => m.type === 'spineScene' && /none\.atlas/.test(m.scene.problems[0])));
  await vscode.commands.executeCommand('undo');
  await until('the atlas is back', () => !api.sent.filter(m => m.type === 'spineScene').at(-1)?.scene.problems.length);
  console.log('TEST ok: Spine scene editor');
  // Bones, skins put together and a second color come from the plugin of the project.
  if (process.env.SPINE_LIB) {
    const request = { json: '/spine/s.spinejson', names: ['hero'], animation: 'spin', fps: 30, frames: 2 };
    const ask = async (more: object) => {
      api.sent.length = 0;
      await api.receive({ type: 'spine', id: 9001, request: { ...request, ...more } });
      const m = api.sent.find(x => x.type === 'spine' && x.id === 9001)!;
      assert.ok(m.data, m.error);
      return m.data.length as number;
    };
    exported.skins.push({ name: 'red', attachments: {} }, { name: 'blue', attachments: {} });
    await vscode.workspace.fs.writeFile(json, Buffer.from(JSON.stringify(exported)));
    await until('the skins', () => api.sent.some(m => m.type === 'spineScene' && m.scene.skins.length === 3));
    const plain = await ask({ skin: '' });
    assert.equal(await ask({ skin: 'red\nblue' }), plain);
    assert.ok((await ask({ skin: 'red\nblue', marks: true, names: ['hero', '\u0001bone 0'] })) > plain);
    console.log('TEST ok: Spine skins together and bones');
  }
  if (process.env.SPINE_SAMPLE) {
    // A real skeleton: opens it twice, which has to give the same picture.
    for (const n of [1, 2]) {
      await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
      await vscode.commands.executeCommand('visualEditorForDefold.openVisual', vscode.Uri.file(join(project, process.env.SPINE_SAMPLE)));
      await new Promise(r => setTimeout(r, 2500));
      console.log(`TEST shot sample${n}`);
      await new Promise(r => setTimeout(r, 2500));
    }
  }
}

async function nested(api: Api) {
  // An object in a nested collection gets a property of its own, stored in the collection on screen.
  const main2 = join(process.env.FIXTURE!, 'main');
  await vscode.workspace.fs.writeFile(vscode.Uri.file(join(main2, 'inner.collection')), Buffer.from('name: "inner"\ninstances {\n  id: "hero"\n  prototype: "/main/hero.go"\n}\n'));
  const outer = vscode.Uri.file(join(main2, 'outer.collection'));
  await vscode.workspace.fs.writeFile(outer, Buffer.from('name: "outer"\ncollection_instances {\n  id: "in"\n  collection: "/main/inner.collection"\n}\n'));
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', outer);
  await until('the nested object', () => api.sent.some(m => m.type === 'scene' && m.nodes[0]?.id === 'in' && m.nodes[0].children[0]?.inside));
  await new Promise(r => setTimeout(r, 1500));
  // Twice in the same place: first the collection, then the object inside.
  console.log('TEST press drag nested1 0.4031 0.5317 0.4031 0.5317');
  await until('the collection is selected', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.path.join() === 'collection_instances,0'));
  await new Promise(r => setTimeout(r, 3500));
  console.log('TEST press drag nested2 0.4031 0.5317 0.4031 0.5317');
  await until('the script of the nested object', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.script?.instance === 'hero'));
  await api.receive({ type: 'scriptProperty', path: ['collection_instances', 0], componentId: 'script', instance: 'hero', prop: { id: 'speed', type: 'PROPERTY_TYPE_NUMBER' }, value: '25.0' });
  await until('the override', () => api.sent.filter(m => m.type === 'properties').at(-1)?.sections[0]?.script?.props[0].override === '25.0');
  const outerDoc = await vscode.workspace.openTextDocument(outer);
  assert.match(outerDoc.getText(), /instance_properties \{\n    id: "hero"\n    properties \{\n      id: "script"/);
  await new Promise(r => setTimeout(r, 1000));
  console.log('TEST shot nested');
  await new Promise(r => setTimeout(r, 3500));
  await vscode.commands.executeCommand('undo');
  await until('undo of the override', () => !/instance_properties/.test(outerDoc.getText()));
  await outerDoc.save();
  await vscode.workspace.fs.delete(outer);
  await vscode.workspace.fs.delete(vscode.Uri.file(join(main2, 'inner.collection')));
  console.log('TEST ok: properties inside a nested collection');
}

/** Old versions with the files of their time, and a merge with conflicts. */
async function merging(api: Api, project: string) {
  const { execFileSync } = await import('node:child_process');
  const git = (...args: string[]) => {
    try {
      return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: project, encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      return String((e as { stdout: string }).stdout);
    }
  };
  const file = (name: string) => vscode.Uri.file(join(project, 'main', name));
  const write = (name: string, text: string) => vscode.workspace.fs.writeFile(file(name), Buffer.from(text));
  const at = (x: number, y: number) => `  position {\n    x: ${x}.0\n    y: ${y}.0\n  }\n`;
  const box = (id: string, x: number, y: number, more = '') => `nodes {\n${at(x, y)}  size {\n    x: 120.0\n    y: 80.0\n  }\n  type: TYPE_BOX\n  id: "${id}"\n${more}}\n`;
  const panel = (nodes: string) => `textures {\n  name: "hero"\n  texture: "/main/hero.png"\n}\n${nodes}material: "/builtins/materials/gui.material"\n`;
  const hero = '  texture: "hero"\n';
  await write('panel.gui', panel(box('left', 100, 300, hero) + box('middle', 320, 300, hero) + box('right', 540, 300)));
  git('add', '-A'); git('commit', '-qm', 'Panel');
  const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();

  // The picture changes on disk, the committed version keeps its own.
  const before = await vscode.workspace.fs.readFile(file('hero.png'));
  const after = await vscode.workspace.fs.readFile(vscode.Uri.file(join(project, 'spare/other.png')));
  await vscode.workspace.fs.writeFile(file('hero.png'), after);
  await write('panel.gui', panel(box('left', 100, 200, hero) + box('middle', 320, 300, hero) + box('right', 540, 300)));
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.compare', file('panel.gui'));
  await until('the old picture', () => api.sent.some(m => m.type === 'bytes' && m.path === '/main/hero.png' && m.data)).catch(e => {
    console.log('TEST state', JSON.stringify(api.sent.map(m => [m.type, m.path, m.uri && 1, m.data && 1, m.message])), JSON.stringify(vscode.window.tabGroups.all.flatMap(g => g.tabs.map(t => [t.label, t.input?.constructor.name]))));
    throw e;
  });
  assert.ok(Buffer.from(api.sent.find(m => m.type === 'bytes' && m.path === '/main/hero.png' && m.data)!.data).equals(Buffer.from(before)));
  await until('the picture of now', () => api.sent.some(m => m.type === 'bytes' && m.path === '/main/hero.png' && m.uri));
  await until('marks', () => api.sent.some(m => m.type === 'compare' && m.changes?.['/left'] === 'changed'));
  await new Promise(r => setTimeout(r, 1500));
  console.log('TEST shot versions');
  await new Promise(r => setTimeout(r, 3000));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  console.log('TEST ok: older versions have their own pictures');

  git('checkout', '-q', '--', '.');
  git('checkout', '-qb', 'other');
  await write('panel.gui', panel(box('left', 100, 120, hero) + box('middle', 320, 300, hero + '  alpha: 0.5\n') + box('right', 540, 120) + box('theirs', 320, 60)));
  git('commit', '-qam', 'Other side');
  git('checkout', '-q', main);
  await write('panel.gui', panel(box('left', 100, 420, hero) + box('middle', 320, 350, hero) + box('ours', 320, 440)));
  git('commit', '-qam', 'Our side');
  assert.match(git('merge', 'other'), /CONFLICT/);
  api.sent.length = 0;
  // The file itself has conflict marks and offers to merge.
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', file('panel.gui'));
  await until('the offer', () => api.sent.some(m => m.type === 'broken' && m.conflict));
  void vscode.commands.executeCommand('visualEditorForDefold.merge', file('panel.gui'));
  const states = () => api.sent.filter(m => m.type === 'merge').map(m => m.merge);
  await until('both sides', () => ['ours', 'theirs'].every(s => states().some(m => m.side === s && (m.key || s === 'ours'))));
  assert.deepEqual(states()[0].conflicts.map((c: { title: string }) => c.title), ['left', 'right']);
  assert.match(states().find(m => m.side === 'theirs')!.label, /Incoming: \w+ Other side/);
  await new Promise(r => setTimeout(r, 2000));
  console.log('TEST shot merge');
  await new Promise(r => setTimeout(r, 3000));
  await api.receiveAt(':3', { type: 'choose', id: states()[0].conflicts[0].id, side: 'theirs' });
  await until('the next conflict', () => states().at(-1)!.at === states()[0].conflicts[1].id);
  await new Promise(r => setTimeout(r, 1200));
  console.log('TEST shot merge2');
  await new Promise(r => setTimeout(r, 3000));
  await api.receiveAt(':2', { type: 'choose', side: 'ours' });
  await api.receiveAt(':2', { type: 'finishMerge' });
  const doc = await vscode.workspace.openTextDocument(file('panel.gui'));
  await until('the result', () => !/<{7}/.test(doc.getText()) && /id: "theirs"/.test(doc.getText()));
  assert.equal(doc.getText(), panel(box('left', 100, 120, hero) + box('middle', 320, 350, hero + '  alpha: 0.5\n') + box('ours', 320, 440) + box('theirs', 320, 60)));
  await until('the merged file on screen', () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputCustom);
  await until('the comparison is closed', () => !vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.input instanceof vscode.TabInputTextDiff));
  await new Promise(r => setTimeout(r, 1000));
  await vscode.commands.executeCommand('undo');
  await until('undo of the merge', () => /<{7}/.test(doc.getText()));
  await vscode.commands.executeCommand('workbench.action.files.revert');
  console.log('TEST ok: merging object by object');

  // A tile map, in the resource editor: patches of tiles are the choices.
  git('merge', '--abort');
  const map = (...cells: [number, number, number][]) => `tile_set: "/main/m.tilesource"\nlayers {\n  id: "ground"\n  z: 0.0\n${cells.map(([x, y, tile]) => `  cell {\n    x: ${x}\n    y: ${y}\n    tile: ${tile}\n  }\n`).join('')}}\n`;
  await write('m.tilesource', 'image: "/main/hero.png"\ntile_width: 16\ntile_height: 16\n');
  await write('m.tilemap', map([0, 0, 1], [1, 0, 1], [5, 3, 1]));
  git('add', '-A'); git('commit', '-qm', 'Map');
  git('checkout', '-qb', 'tiles');
  await write('m.tilemap', map([0, 0, 5], [1, 0, 5], [3, 3, 6], [5, 3, 6]));
  git('commit', '-qam', 'Their tiles');
  git('checkout', '-q', main);
  await write('m.tilemap', map([0, 0, 9], [1, 0, 9], [2, 2, 10], [5, 3, 10]));
  git('commit', '-qam', 'Our tiles');
  assert.match(git('merge', 'tiles'), /CONFLICT/);
  api.sent.length = 0;
  void vscode.commands.executeCommand('visualEditorForDefold.merge', file('m.tilemap'));
  await until('both maps', () => ['ours', 'theirs'].every(s => states().some(m => m.side === s && m.key === 'c:ground/0,0')) && api.sent.filter(m => m.type === 'tiles' && m.tiles.sheet).length >= 2);
  assert.deepEqual(states()[0].conflicts.map((c: { title: string }) => c.title), ['ground / tiles at 0, 0', 'ground / tiles at 5, 3']);
  await new Promise(r => setTimeout(r, 1500));
  console.log('TEST shot merge-tiles');
  await new Promise(r => setTimeout(r, 3500));
  await api.receiveAt(':3', { type: 'choose', id: states()[0].conflicts[0].id, side: 'theirs' });
  await api.receiveAt(':2', { type: 'choose', side: 'ours' });
  await api.receiveAt(':2', { type: 'finishMerge' });
  const mapDoc = await vscode.workspace.openTextDocument(file('m.tilemap'));
  await until('the merged map', () => mapDoc.getText() === map([0, 0, 5], [1, 0, 5], [2, 2, 10], [3, 3, 6], [5, 3, 10]));
  await until('the map editor', () => (vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputCustom)?.viewType === 'visualEditorForDefold.form');
  await vscode.commands.executeCommand('workbench.action.files.revert');
  console.log('TEST ok: merging tile maps');

  // game.project and a material, in their forms.
  git('merge', '--abort');
  const root = vscode.Uri.file(join(project, 'game.project'));
  const settings = Buffer.from(await vscode.workspace.fs.readFile(root)).toString();
  const material = (x: number, y: number) => `name: "m"\nvertex_program: "/builtins/materials/sprite.vp"\nfragment_program: "/builtins/materials/sprite.fp"\nfragment_constants {\n  name: "tint"\n  type: CONSTANT_TYPE_USER\n  value {\n    x: ${x}.0\n  }\n}\nfragment_constants {\n  name: "glow"\n  type: CONSTANT_TYPE_USER\n  value {\n    x: ${y}.0\n  }\n}\n`;
  const put = async (text: string, x: number, y: number) => {
    await vscode.workspace.fs.writeFile(root, Buffer.from(text));
    await write('merged.material', material(x, y));
  };
  await put(settings, 1, 1);
  git('add', '-A'); git('commit', '-qm', 'Forms');
  git('checkout', '-qb', 'forms');
  await put(settings.replace('width = 640', 'width = 700').replace('height = 480', 'height = 500'), 2, 1);
  git('commit', '-qam', 'Their forms');
  git('checkout', '-q', main);
  await put(settings.replace('width = 640', 'width = 800').replace('title = Fixture', 'title = Ours'), 3, 4);
  git('commit', '-qam', 'Our forms');
  assert.match(git('merge', 'forms'), /CONFLICT/);
  for (const [uri, title, result] of [
    [root, 'display / width', settings.replace('width = 640', 'width = 700').replace('height = 480', 'height = 500').replace('title = Fixture', 'title = Ours')],
    [file('merged.material'), 'File', material(2, 4)],
  ] as const) {
    api.sent.length = 0;
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri);
    await until('the offer in the form', () => api.sent.some(m => m.type === 'broken' && m.conflict));
    void vscode.commands.executeCommand('visualEditorForDefold.merge', uri);
    await until('both forms', () => ['ours', 'theirs'].every(s => states().some(m => m.side === s)) && api.sent.filter(m => m.type === (uri === root ? 'settings' : 'properties')).length >= 2);
    assert.deepEqual(states()[0].conflicts.map((c: { title: string }) => c.title), [title]);
    await new Promise(r => setTimeout(r, 1500));
    console.log(`TEST shot merge-${uri === root ? 'settings' : 'material'}`);
    await new Promise(r => setTimeout(r, 3000));
    await api.receiveAt(':3', { type: 'choose', side: 'theirs' });
    await api.receiveAt(':3', { type: 'finishMerge' });
    const merged = await vscode.workspace.openTextDocument(uri);
    await until('the merged form', () => merged.getText() === result).catch(e => { console.log('TEST state', merged.getText()); throw e; });
    await until('the form again', () => (vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputCustom)?.viewType === 'visualEditorForDefold.form');
    await vscode.commands.executeCommand('workbench.action.files.revert');
  }
  console.log('TEST ok: merging settings and forms');
}

/** game.project as a form, fetching a library, and new files. */
async function projectFiles(api: Api, project: string) {
  const manifest = vscode.Uri.file(join(project, 'test.appmanifest'));
  await vscode.workspace.fs.writeFile(manifest, Buffer.from('# Ours\nplatforms:\n'));
  const app = await vscode.workspace.openTextDocument(manifest);
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', manifest);
  const field = (id: string) => api.sent.filter(m => m.type === 'properties').at(-1)?.sections.flatMap((x: any) => x.fields).find((f: any) => f.name === id);
  await until('the app manifest', () => field('exclude-record')?.value === false);
  assert.match(api.sent.filter(m => m.type === 'busy').at(-1)!.text, /comments/);
  await api.receive({ type: 'edit', ops: [{ op: 'set', path: [], names: ['exclude-record'], value: true }] });
  await until('the changed app manifest', () => field('exclude-record').value === true && /excludeLibs/.test(app.getText()));
  console.log('TEST shot appmanifest');
  await new Promise(r => setTimeout(r, 6000));
  await vscode.commands.executeCommand('undo');
  await until('the app manifest as before', () => app.getText().startsWith('# Ours') && field('exclude-record').value === false);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  console.log('TEST ok: app manifest form');

  const uri = vscode.Uri.file(join(project, 'game.project'));
  const doc = await vscode.workspace.openTextDocument(uri);
  const original = doc.getText();
  const setting = (id: string) => api.sent.filter(m => m.type === 'settings').at(-1)?.form.groups.flatMap((g: any) => g.categories).flatMap((c: any) => c.settings).find((s: any) => `${s.category}.${s.key}` === id);
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri);
  await until('the settings', () => setting('display.width')?.def === '960');
  await api.receive({ type: 'setting', category: 'display', key: 'width', value: '801' });
  await until('the new width', () => setting('display.width').value === '801' && /width = 801/.test(doc.getText()));
  await vscode.commands.executeCommand('undo');
  await until('undone', () => doc.getText() === original);
  console.log('TEST ok: game.project form');

  // A small library from a server on this machine, fetched by Defold itself.
  const server = createServer((q, r) => void r.end(readFileSync(process.env.LIBRARY_ZIP!))).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/lib.zip`;
  const before = setting('project.dependencies')?.value ?? [];
  await api.receive({ type: 'setting', category: 'project', key: 'dependencies', value: [url] });
  const fetched = () => api.sent.filter(m => m.type === 'settings').at(-1)?.form.fetched[url];
  await until('the library is asked for', () => fetched() === false);
  console.log('TEST shot settings');
  await new Promise(r => setTimeout(r, 2500));
  await api.receive({ type: 'fetchLibraries' });
  await until('the library is there', () => fetched() === true);
  await until('its settings are there', () => setting('lib.speed')?.def === '2');
  server.close();
  await api.receive({ type: 'setting', category: 'project', key: 'dependencies', value: before.length ? before : null });
  await doc.save();
  console.log('TEST ok: fetching libraries');

  const { serveRepository } = await import('./repository');
  const remote = await serveRepository('o/r', ['1.0', '1.1', '2.0']);
  const small = await serveRepository('o/s', ['3.0', '3.1']);
  const plain = [`${remote.origin}/o/r/archive/refs/tags/2.0.zip`, `${remote.origin}/o/r/archive/refs/tags/1.0.zip`, `${small.origin}/o/s/archive/refs/tags/3.0.zip`, `${small.origin}/o/none/archive/refs/tags/3.0.zip`];
  await api.receive({ type: 'setting', category: 'project', key: 'dependencies', value: plain });
  assert.equal(remote.seen.length, 0, 'nothing is asked before the user wants it');
  void api.receive({ type: 'checkLibraries' });
  const versions = () => api.sent.filter(m => m.type === 'settings').at(-1)?.form.versions ?? {};
  await until('versions of the libraries', () => versions()[plain[2]]?.latest === '3.1');
  assert.deepEqual(plain.map(u => [versions()[u].latest, !!versions()[u].major, versions()[u].error]), [['2.0', false, undefined], ['2.0', true, undefined], ['3.1', false, undefined], [undefined, false, 'No such repository']]);
  await new Promise(r => setTimeout(r, 800));
  console.log('TEST shot libraries');
  await new Promise(r => setTimeout(r, 2500));
  await api.receive({ type: 'setting', category: 'project', key: 'dependencies', value: plain.map((u, i) => (i === 2 ? versions()[u].next : u)) });
  await until('the new address', () => /o\/s\/archive\/refs\/tags\/3\.1\.zip/.test(doc.getText()));
  remote.close();
  small.close();
  await api.receive({ type: 'setting', category: 'project', key: 'dependencies', value: before.length ? before : null });
  await doc.save();
  console.log('TEST ok: newer versions of libraries');

  await api.receive({ type: 'setting', category: 'display', key: 'width', value: '802' });
  await doc.save();
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.compare', uri);
  await until('the changed setting is marked', () => api.sent.some(m => m.type === 'compare' && m.changes?.['display.width']));
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  console.log('TEST ok: settings compared with git');

  // A form next to its committed version.
  const form = vscode.Uri.file(join(project, 'main/look.material'));
  const look = await vscode.workspace.openTextDocument(form);
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', form);
  await until('the material form', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.fields.some((f: any) => f.name === 'vertex_program')));
  await api.receive({ type: 'edit', ops: [{ op: 'set', path: ['fragment_constants', 0, 'value', 0], names: ['x'], value: 0.25 }, { op: 'add', path: [], name: 'tags', value: 'extra' }] });
  await look.save();
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.compare', form);
  await until('the changed fields are marked', () => api.sent.some(m => m.type === 'compare' && m.changes?.['/tags'] === 'changed' && Object.keys(m.changes).some(k => k.startsWith('/fragment_constants/"tint"/value'))));
  console.log('TEST shot form-compare');
  await new Promise(r => setTimeout(r, 3500));
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  console.log('TEST ok: a form is compared with git');

  await vscode.commands.executeCommand('visualEditorForDefold.newFile', vscode.Uri.file(join(project, 'main')), { type: 'collection', name: 'level one' });
  await until('the new collection opens', () => (vscode.window.tabGroups.activeTabGroup.activeTab?.input as { uri?: vscode.Uri })?.uri?.path.endsWith('/main/level one.collection') === true);
  assert.match(readFileSync(join(project, 'main/level one.collection'), 'utf8'), /name: "level one"/);
  await vscode.commands.executeCommand('visualEditorForDefold.newFile', vscode.Uri.file(join(project, 'main/hero.go')), { type: 'script', name: 'enemy.script' });
  await until('the new script opens as text', () => vscode.window.activeTextEditor?.document.uri.path.endsWith('/main/enemy.script') === true);
  console.log('TEST ok: new files from templates');
}

/** Previews of materials and fonts, with the shader compiler and the text layout of Defold. */
async function previews(api: Api, project: string) {
  const write = (name: string, text: string) => vscode.workspace.fs.writeFile(vscode.Uri.file(join(project, 'look', name)), Buffer.from(text));
  await write('wave.glsl', 'vec4 wave(vec4 c, float t) { return c * (0.6 + 0.4 * sin(t * 4.0)); }\n');
  await write('wave.vp', '#version 140\nin vec4 position;\nin vec2 texcoord0;\nout vec2 uv;\nuniform vs_uniforms { mat4 view_proj; };\nvoid main() {\n  uv = texcoord0;\n  gl_Position = view_proj * vec4(position.xyz, 1.0);\n}\n');
  const fragment = '#version 140\n#include "wave.glsl"\nin vec2 uv;\nout vec4 color;\nuniform sampler2D image;\nuniform fs_uniforms { vec4 tint; vec4 wave_time; };\nvoid main() {\n  color = wave(texture(image, uv), wave_time.x + uv.x * 3.0) * tint;\n}\n';
  await write('wave.fp', fragment);
  await write('wave.material', 'name: "wave"\nvertex_program: "/look/wave.vp"\nfragment_program: "/look/wave.fp"\nvertex_constants {\n  name: "view_proj"\n  type: CONSTANT_TYPE_VIEWPROJ\n}\nfragment_constants {\n  name: "tint"\n  type: CONSTANT_TYPE_USER\n  value {\n    x: 1.0\n    y: 0.7\n    z: 0.7\n    w: 1.0\n  }\n}\nfragment_constants {\n  name: "wave_time"\n  type: CONSTANT_TYPE_USER\n  value {\n  }\n}\n');
  await write('title.font', 'font: "/builtins/fonts/vera_mo_bd.ttf"\nmaterial: "/builtins/fonts/font-df.material"\nsize: 40\noutline_alpha: 1.0\noutline_width: 2.0\nshadow_alpha: 1.0\nshadow_blur: 2\nshadow_x: 3.0\nshadow_y: -3.0\noutput_format: TYPE_DISTANCE_FIELD\nrender_mode: MODE_MULTI_LAYER\ncharacters: " !0123456789.ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"\n');
  await write('vector.font', 'font: "/builtins/fonts/vera_mo_bd.ttf"\nmaterial: "/builtins/fonts/font-vector.material"\nsize: 40\ncharacters: "Vector 0123"\nvector_font_mode: VECTOR_FONT_MODE_VECTOR\nruntime: true\n');
  const material = () => api.sent.filter(m => m.type === 'material').at(-1)?.material;
  const open = async (path: string) => {
    api.sent.length = 0;
    await vscode.commands.executeCommand('visualEditorForDefold.openVisual', vscode.Uri.file(isAbsolute(path) ? path : join(project, path)));
    await until('the shaders of ' + path, () => !!material() || api.sent.some(m => m.type === 'atlas' || m.type === 'scene'));
  };
  await open('look/wave.material');
  assert.match(material().fragment.code, /wave/);
  assert.equal(material().fragment.error, undefined);
  console.log('TEST shot material');
  await new Promise(r => setTimeout(r, 4500));
  console.log('TEST press trial');
  await new Promise(r => setTimeout(r, 4500));
  assert.doesNotMatch(readFileSync(join(project, 'look/wave.material'), 'utf8'), /x: 0/);
  // A mistake in a shader shows up while typing, at the right line.
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(join(project, 'look/wave.fp')));
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(7, 0, 7, 0), '  oops\n');
  await vscode.workspace.applyEdit(edit);
  await until('the mistake', () => /^\/look\/wave\.fp:8: /.test(material()?.fragment.error ?? ''));
  await doc.save();
  await write('wave.fp', fragment);
  await until('the shader works again', () => !material().fragment.error);
  console.log('TEST ok: material preview');
  await open('look/title.font');
  await until('the text', () => api.sent.some(m => m.type === 'text' && m.data?.length > 5000));
  console.log('TEST shot font');
  await new Promise(r => setTimeout(r, 4500));
  // A style of the font.
  await write('rich.font', 'font: "/builtins/fonts/vera_mo_bd.ttf"\nmaterial: "/builtins/fonts/font-df.material"\nsize: 40\noutput_format: TYPE_DISTANCE_FIELD\nstyles {\n  name: "title"\n  markup: "<gradient top=#ffdd00 bottom=#ff2200><outline color=#000000 size=2>"\n}\nstyles {\n  name: "note"\n  markup: "<ul>"\n}\ncharacters: " !0123456789.ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"\n');
  await open('look/rich.font');
  await until('the text with styles', () => api.sent.some(m => m.type === 'text' && m.data?.length > 5000));
  const last = () => readText(api.sent.filter(m => m.type === 'text' && m.data).at(-1)!.data);
  assert.equal(last().problem, '');
  console.log('TEST press style');
  await until('the style', () => last().problem !== '');
  const rich = last();
  assert.ok(rich.styles.includes('title') && rich.styles.includes('note'), rich.styles.join());
  assert.ok(rich.effects.pixels.length > 0);
  assert.match(rich.problem, /^<outline> is not drawn/);
  console.log('TEST ok: font preview');
  // The same shaders and fonts in a scene and in a GUI.
  const v = (name: string, x: number, y: number, z = 0) => `  ${name} {\n    x: ${x}\n    y: ${y}\n    z: ${z}\n  }\n`;
  const node = (id: string, x: number, y: number, more: string) => `nodes {\n${v('position', x, y)}  id: "${id}"\n${more}}\n`;
  await write('all.gui', 'fonts {\n  name: "title"\n  font: "/look/title.font"\n}\nfonts {\n  name: "vector"\n  font: "/look/vector.font"\n}\ntextures {\n  name: "hero"\n  texture: "/main/hero.png"\n}\nmaterials {\n  name: "wave"\n  material: "/look/wave.material"\n}\n'
    + node('bar', 320, 420, `${v('size', 640, 40)}${v('color', 0.2, 0.3, 0.5)}  type: TYPE_BOX\n  adjust_mode: ADJUST_MODE_STRETCH\n`)
    + node('title', 320, 300, `${v('size', 400, 100)}  type: TYPE_TEXT\n  text: "Shadow and outline 123"\n  font: "title"\n  line_break: true\n${v('outline', 0.6, 0, 0)}${v('shadow', 0, 0.7, 1)}`)
    + node('corner', 10, 10, `${v('size', 300, 50)}  type: TYPE_TEXT\n  text: "Vector 0123"\n  font: "vector"\n  xanchor: XANCHOR_LEFT\n  yanchor: YANCHOR_BOTTOM\n  pivot: PIVOT_SW\n`)
    + node('waves', 560, 120, `${v('size', 128, 128)}  type: TYPE_BOX\n  texture: "hero"\n  material: "wave"\n  xanchor: XANCHOR_RIGHT\n  yanchor: YANCHOR_BOTTOM\n`)
    + node('mask', 320, 150, `${v('size', 160, 40)}  type: TYPE_BOX\n  clipping_mode: CLIPPING_MODE_STENCIL\n`)
    + node('cut', 0, 0, `${v('size', 400, 60)}  type: TYPE_TEXT\n  text: "Cut on both sides"\n  font: "title"\n  parent: "mask"\n`)
    + 'material: "/builtins/materials/gui.material"\nadjust_reference: ADJUST_REFERENCE_PARENT\n');
  const embedded = (id: string, type: string, y: number, data: string) => `embedded_components {\n  id: "${id}"\n  type: "${type}"\n  data: ${JSON.stringify(data)}\n${v('position', 0, y)}}\n`;
  await write('all.go', embedded('sprite', 'sprite', 60, 'tile_set: "/main/main.atlas"\ndefault_animation: "hero"\nmaterial: "/look/wave.material"\n')
    + embedded('label', 'label', -60, 'size {\n  x: 300.0\n  y: 60.0\n}\ntext: "Label 7"\nfont: "/look/title.font"\nmaterial: "/builtins/fonts/label-df.material"\noutline {\n  x: 0.8\n}\n')
    + embedded('model', 'model', 160, 'mesh: "/builtins/assets/gltf/cube.gltf"\nmaterials {\n  name: "default"\n  material: "/look/wave.material"\n  textures {\n    sampler: "image"\n    texture: "/main/hero.png"\n  }\n}\n').replace(/\}\n$/, `${v('scale', 60, 60, 60)}}\n`));
  for (const name of ['all.go', 'all.gui']) {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await open('look/' + name);
    await until('texts of ' + name, () => api.sent.some(m => m.type === 'texts' && m.data) && api.sent.filter(m => m.type === 'program' && m.data).length > 1);
    assert.deepEqual(api.sent.filter(m => m.error), []);
    await new Promise(r => setTimeout(r, 1000));
    console.log('TEST shot', name);
    await new Promise(r => setTimeout(r, 4500));
    if (name === 'all.gui') continue;
    console.log('TEST press try');
    await new Promise(r => setTimeout(r, 3000));
    console.log('TEST shot tried');
    await new Promise(r => setTimeout(r, 3500));
    assert.equal((await vscode.workspace.openTextDocument(vscode.Uri.file(join(project, 'look/all.go')))).isDirty, false, 'trying writes nothing');
  }
  console.log('TEST press screen 2560x1080');
  await new Promise(r => setTimeout(r, 2000));
  console.log('TEST shot wide');
  await new Promise(r => setTimeout(r, 4500));
  console.log('TEST ok: shaders and text in scenes');
  for (const path of process.env.SAMPLES?.split(',') ?? []) {
    await open(path);
    if (process.env.PRESS) {
      await new Promise(r => setTimeout(r, 1500));
      console.log('TEST press', process.env.PRESS);
      await new Promise(r => setTimeout(r, 3500));
    }
    console.log('TEST shot', path.replace(/^.*\//, ''));
    await new Promise(r => setTimeout(r, 4500));
  }
  if (process.env.MATERIALS) {
    console.log('TEST press link');
    await new Promise(r => setTimeout(r, 8000));
  }
}

/** A post of two bones that bends to the side. */
function bendingPost(): string {
  const [position, joints, weights, uv, index] = [[], [], [], [], []] as number[][];
  for (let row = 0; row <= 8; row++) for (const x of [-10, 10]) {
    position.push(x, row * 15, 0);
    joints.push(0, 1, 0, 0);
    weights.push(1 - row / 8, row / 8, 0, 0);
    uv.push(x > 0 ? 1 : 0, row / 8);
  }
  for (let i = 0; i < 16; i += 2) index.push(i, i + 1, i + 2, i + 1, i + 3, i + 2);
  const pose = (y: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -y, 0, 1];
  const half = Math.SQRT1_2;
  const parts: [Float32Array | Uint16Array, string, object?][] = [
    [new Float32Array(position), 'VEC3', { min: [-10, 0, 0], max: [10, 120, 0] }], [new Uint16Array(joints), 'VEC4'], [new Float32Array(weights), 'VEC4'], [new Float32Array(uv), 'VEC2'], [new Uint16Array(index), 'SCALAR'],
    [new Float32Array([...pose(0), ...pose(60)]), 'MAT4'], [new Float32Array([0.5, 1.5, 2.5]), 'SCALAR', { min: [0.5], max: [2.5] }], [new Float32Array([0, 0, 0, 1, 0, 0, half, half, 0, 0, 0, 1]), 'VEC4'],
  ];
  let at = 0;
  const bufferViews = parts.map(([data]) => {
    const view = { buffer: 0, byteOffset: at, byteLength: data.byteLength };
    at += Math.ceil(data.byteLength / 4) * 4;
    return view;
  });
  const all = Buffer.alloc(at);
  parts.forEach(([data], i) => Buffer.from(data.buffer).copy(all, bufferViews[i].byteOffset));
  const size = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as Record<string, number>;
  return JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }], bufferViews, buffers: [{ byteLength: at, uri: 'data:application/octet-stream;base64,' + all.toString('base64') }],
    nodes: [{ name: 'post', mesh: 0, skin: 0 }, { name: 'low', children: [2] }, { name: 'high', translation: [0, 60, 0] }],
    accessors: parts.map(([data, type, more], bufferView) => ({ bufferView, type, componentType: data instanceof Float32Array ? 5126 : 5123, count: data.length / size[type], ...more })),
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2, TEXCOORD_0: 3 }, indices: 4 }] }],
    skins: [{ joints: [1, 2], inverseBindMatrices: 5 }],
    animations: [{ name: 'bend', samplers: [{ input: 6, output: 7 }], channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }] }],
  });
}

/** Animations of models, on their own and in a scene. */
async function models(api: Api, project: string) {
  const uri = (p: string) => vscode.Uri.file(join(project, p));
  const write = (p: string, text: string) => vscode.workspace.fs.writeFile(uri(p), Buffer.from(text));
  await write('chars/post.gltf', bendingPost());
  const post = 'mesh: "/chars/post.gltf"\nskeleton: "/chars/post.gltf"\nanimations: "/chars/post.gltf"\nmaterials {\n  name: "default"\n  material: "/builtins/materials/model_skinned.material"\n  textures {\n    sampler: "tex0"\n    texture: "/main/hero.png"\n  }\n}\n';
  await write('chars/post.model', post);
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri('chars/post.model'));
  const scene = () => api.sent.filter(m => m.type === 'spineScene').at(-1)?.scene;
  await until('the animation of the model', () => scene()?.animations[0]?.name === 'bend' && scene().animations[0].duration === 2);
  await until('its image and properties', () => api.sent.some(m => m.type === 'bytes' && m.path === '/main/hero.png') && api.sent.some(m => m.type === 'properties' && m.sections.length));
  await until('its shaders', () => api.sent.some(m => m.type === 'program' && m.data));
  console.log('TEST press seek 1');
  await new Promise(r => setTimeout(r, 2500));
  console.log('TEST shot post');
  await new Promise(r => setTimeout(r, 3500));
  await api.receive({ type: 'edit', ops: [{ op: 'set', path: [], names: ['default_animation'], value: 'fly' }] });
  await until('the unknown animation is reported', () => /no "fly"/.test(scene()?.problems[0] ?? ''));
  await vscode.commands.executeCommand('undo');
  await until('nothing is wrong any more', () => !scene()?.problems.length);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');

  await write('chars/post.go', `components {\n  id: "post"\n  component: "/chars/post.model"\n}\nembedded_components {\n  id: "playing"\n  type: "model"\n  data: ${JSON.stringify(post + 'default_animation: "bend"\n')}\n  position {\n    x: 100.0\n  }\n}\n`);
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri('chars/post.go'));
  await until('the scene and its models', () => api.sent.some(m => m.type === 'scene') && api.sent.some(m => m.type === 'bytes' && m.path === '/chars/post.gltf'));
  await new Promise(r => setTimeout(r, 1500));
  console.log('TEST press pose');
  await new Promise(r => setTimeout(r, 3000));
  console.log('TEST shot poses');
  await new Promise(r => setTimeout(r, 3500));
  assert.equal((await vscode.workspace.openTextDocument(uri('chars/post.go'))).isDirty, false, 'choosing writes nothing');
  console.log('TEST ok: animations of models');
  if (!process.env.CHARACTER) return;
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri(process.env.CHARACTER));
  await new Promise(r => setTimeout(r, 5000));
  for (const what of ['still', 'playing', 'stopped']) {
    if (what !== 'still') console.log('TEST press clip');
    await new Promise(r => setTimeout(r, 2000));
    console.log('TEST measure', what);
    await new Promise(r => setTimeout(r, 9500));
  }
}

/** A folder that goes away or comes back is reported without its files. */
async function folders(api: Api, project: string) {
  const at = (path: string) => vscode.Uri.file(join(project, path));
  await vscode.workspace.fs.createDirectory(at('art.v2'));
  await vscode.workspace.fs.copy(at('main/hero.png'), at('art.v2/hero.png'));
  await vscode.workspace.fs.writeFile(at('art.gui'), Buffer.from('textures {\n  name: "hero"\n  texture: "/art.v2/hero.png"\n}\nnodes {\n  type: TYPE_BOX\n  id: "a"\n  texture: "hero"\n  size {\n    x: 64.0\n    y: 64.0\n  }\n}\nmaterial: "/builtins/materials/gui.material"\n'));
  await new Promise(r => setTimeout(r, 1000));
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', at('art.gui'));
  const image = (there: boolean) => api.sent.some(m => m.type === 'bytes' && m.path === '/art.v2/hero.png' && !!(m.uri || m.data) === there);
  await until('the image', () => image(true));
  await new Promise(r => setTimeout(r, 1000));
  api.sent.length = 0;
  await vscode.workspace.fs.rename(at('art.v2'), at('gone'));
  await until('the image is gone with its folder', () => image(false));
  api.sent.length = 0;
  await vscode.workspace.fs.rename(at('gone'), at('art.v2'));
  await until('the image is back with its folder', () => image(true));
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  for (const f of ['art.v2', 'art.gui']) await vscode.workspace.fs.delete(at(f), { recursive: true });
  console.log('TEST ok: images in a folder that is removed and put back');
}

/** Runs the real game and changes a file from the visual editor. */
async function hotReload(api: Api, uri: vscode.Uri, project: string) {
  const script = vscode.Uri.file(join(project, 'main/hero.script'));
  const at = (path: string) => vscode.Uri.file(join(project, path));
  // Earlier checks have put more into the atlas.
  const full = await vscode.workspace.fs.readFile(at('main/main.atlas'));
  const atlas = 'images {\n  image: "/main/hero.png"\n}\n';
  await vscode.workspace.fs.writeFile(at('main/main.atlas'), Buffer.from(atlas));
  // The game writes down the width of the picture it holds. The engine only calls what was there from the start.
  await vscode.workspace.fs.writeFile(script, Buffer.concat([await vscode.workspace.fs.readFile(script), Buffer.from('function update(self)\n  local f = io.open("build/seen.txt", "w")\n  f:write(resource.get_atlas(go.get("#sprite", "image")).geometries[1].width)\n  f:close()\nend\n')]));
  await vscode.commands.executeCommand('visualEditorForDefold.run');
  const doc = await vscode.workspace.openTextDocument(script);
  const change = async (text: string) => {
    const e = new vscode.WorkspaceEdit();
    e.replace(script, new vscode.Range(0, 0, 9999, 0), text);
    await vscode.workspace.applyEdit(e);
    // VS Code closes documents that no editor shows, so an object kept from before may be dead.
    assert.ok(await (await vscode.workspace.openTextDocument(script)).save());
  };
  const original = doc.getText();
  await new Promise(r => setTimeout(r, 1500));
  let begin = Date.now();
  await change(original + '-- changed\nfunction on_reload(self) print("again") end\n');
  await until('the script is reloaded on save', () => api.reloads.some(r => r.includes('/main/hero.scriptc')));
  console.log('TEST reload after save in', Date.now() - begin, 'ms');
  await change(original + 'function broken(\n');
  await until('the mistake is in the Problems panel', () => vscode.languages.getDiagnostics(script).length === 1);
  await change(original);
  await until('the mistake is gone', () => vscode.languages.getDiagnostics(script).length === 0);
  // Images. The game itself tells the size of the picture that it holds.
  const seen = () => (existsSync(join(project, 'build/seen.txt')) ? readFileSync(join(project, 'build/seen.txt'), 'utf8') : '');
  const [hero, other] = await Promise.all(['main/hero.png', 'spare/other.png'].map(async f => vscode.workspace.fs.readFile(at(f))));
  await until('the game shows the first picture', () => seen() === '64').catch(e => { throw new Error(`${e.message}, but "${seen()}"`); });
  const picture = async (what: string, path: string, data: Uint8Array | string, width: string) => {
    begin = Date.now();
    await vscode.workspace.fs.writeFile(at(path), Buffer.from(data));
    await until(what, () => seen() === width);
    console.log('TEST', what, 'after', Date.now() - begin, 'ms');
  };
  await picture('the game shows a changed image', 'main/hero.png', other, '48');
  await picture('and the next change', 'main/hero.png', hero, '64');
  // What the atlas names is remembered; it has to be read again once it changes.
  await vscode.workspace.fs.writeFile(at('spare/hero.png'), other);
  await picture('the atlas takes another image', 'main/main.atlas', atlas.replace('/main/hero.png', '/spare/hero.png'), '48');
  await picture('a change of that image', 'spare/hero.png', hero, '64');
  await picture('the old image does not matter any more, the new one does', 'spare/hero.png', other, '48');
  await picture('the atlas is as before', 'main/main.atlas', atlas, '64');
  await vscode.workspace.fs.delete(at('spare/hero.png'));
  await vscode.workspace.fs.writeFile(at('main/main.atlas'), full);
  console.log('TEST ok: changed images reach the running game');
  // Saved from the visual editor, like any other file.
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri);
  await until('the scene', () => api.sent.some(m => m.type === 'scene'));
  api.reloads.length = 0;
  await api.receive({ type: 'edit', ops: [{ op: 'set', path: ['instances', 0], names: ['position', 'x'], value: 60 }] });
  await (await vscode.workspace.openTextDocument(uri)).save();
  await until('the scene is reloaded', () => api.reloads.some(r => r.includes('/main/main.collectionc')));
  console.log('TEST shot reload');
  await new Promise(r => setTimeout(r, 3500));
  await vscode.commands.executeCommand('visualEditorForDefold.stop');
  api.reloads.length = 0;
  await change(original + '-- not running\n');
  await new Promise(r => setTimeout(r, 1500));
  assert.deepEqual(api.reloads, []);
  console.log('TEST ok: hot reload on save, from text and from the scene');

  // The same for a game that runs elsewhere: an engine of its own, reached by its address.
  const { spawn } = await import('node:child_process');
  const { Builder, OUTPUT } = await import('../src/host/build');
  const { findDefold } = await import('../src/host/defold');
  const builder = new Builder(findDefold()!, join(project, '../engine'), '', () => {});
  const phone = spawn(await builder.engine(project), [join(project, OUTPUT, 'game.projectc')], { env: { ...process.env, DM_SERVICE_PORT: '18190' }, stdio: 'ignore' });
  try {
    await new Promise(r => setTimeout(r, 2500));
    await vscode.commands.executeCommand('visualEditorForDefold.runOnDevice', '127.0.0.1:18190');
    await new Promise(r => setTimeout(r, 1500));
    await change(original + '-- on the device\nfunction on_reload(self) print("device") end\n');
    await until('the script is reloaded on the device', () => api.reloads.some(r => r.includes('/main/hero.scriptc')));
    await vscode.commands.executeCommand('visualEditorForDefold.stop');
    assert.equal(phone.exitCode, null);
  } finally {
    phone.kill();
    builder.dispose();
  }
  console.log('TEST ok: hot reload on another device');
}

/** Commands, dialogs and hooks of editor scripts, a clean build, and a build for the browser. */
async function editorScripts(api: Api, project: string) {
  const at = (path: string) => vscode.Uri.file(join(project, path));
  const write = (path: string, text: string) => vscode.workspace.fs.writeFile(at(path), Buffer.from(text));
  const text = (path: string) => (existsSync(join(project, path)) ? readFileSync(join(project, path), 'utf8') : '');
  const run = (label: string, path?: string) => vscode.commands.executeCommand('visualEditorForDefold.scriptCommands', path && at(path), undefined, label);
  await write('tools/own.collection', 'name: "own"\nscale_along_z: 0\n');
  await write('tools/own.editor_script', `
local M = {}
function M.get_commands()
  return {
    { label = "Add Object", query = { selection = { type = "resource", cardinality = "one" } }, active = function(o) return editor.can_add(o.selection, "children") end,
      run = function(o)
        editor.transact({ editor.tx.add(o.selection, "children", { type = "go", id = "made", position = { 1, 2, 0 }, components = { { type = "sprite" } } }) })
        local made = editor.get(o.selection, "children")[1]
        editor.transact({ editor.tx.set(editor.get(made, "components")[1], "id", "body") })
        assert(editor.get(editor.get("/tools/own.collection", "children")[1], "position")[2] == 2)
        editor.save()
        editor.create_resources({ "/tools/new.script", { "/tools/note.txt", "hi" } })
        assert(editor.resource_attributes("/tools").is_directory and editor.resource_attributes("/builtins/materials/sprite.material").is_file)
        assert(editor.execute(editor.platform:find("win32") and "cmd" or "echo", editor.platform:find("win32") and "/c echo out" or "out", { out = "capture" }) == "out")
      end },
    { label = "Ask", run = function()
        local name = editor.ui.show_dialog(editor.ui.component(function()
          local v, set = editor.ui.use_state("a")
          return editor.ui.dialog({ title = "Name", content = editor.ui.string_field({ value = v, on_value_changed = set }), buttons = { editor.ui.dialog_button({ text = "OK", default = true, result = v }) } })
        end)({}))
        editor.create_resources({ { "/tools/answer.txt", name } })
      end } }
end
return M`);
  await write('hooks.editor_script', 'local function note(s) local f = io.open("tools/hooks.txt", "a") f:write(s .. "\\n") f:close() end\nreturn { on_build_started = function(o) note("started " .. o.platform) end, on_build_finished = function(o) note("finished " .. tostring(o.success)) end, on_target_launched = function(o) note("launched " .. o.url:sub(1, 7)) end, on_target_terminated = function() note("ended") end }');
  await new Promise(r => setTimeout(r, 500));
  await run('Add Object', 'tools/own.collection');
  assert.match(text('tools/own.collection'), /id: "made"[\s\S]*id: \\"body\\"/);
  assert.match(text('tools/new.script'), /function init/);
  assert.equal(text('tools/note.txt'), 'hi');
  const asking = run('Ask');
  await until('the dialog', () => !!api.scripts.dialog()?.tree);
  await new Promise(r => setTimeout(r, 1500));
  console.log('TEST shot dialog');
  await new Promise(r => setTimeout(r, 1500));
  api.scripts.dialog()!.send({ handler: '/f/c', value: 'typed' });
  await new Promise(r => setTimeout(r, 300));
  api.scripts.dialog()!.send({ handler: '/f/b1' });
  await asking;
  assert.equal(text('tools/answer.txt'), 'typed');
  console.log('TEST ok: commands and dialogs of editor scripts');

  await write('build/defold-studio/old.txt', 'old');
  await vscode.commands.executeCommand('visualEditorForDefold.cleanRun');
  assert.equal(text('build/defold-studio/old.txt'), '');
  await until('the game was started', () => /launched http:/.test(text('tools/hooks.txt')));
  await vscode.commands.executeCommand('visualEditorForDefold.stop');
  await until('the game has ended', () => /ended/.test(text('tools/hooks.txt')));
  await vscode.commands.executeCommand('visualEditorForDefold.runInBrowser');
  assert.equal(api.pages.length, 1);
  const page = await fetch(api.pages[0]);
  assert.match(await page.text(), /<canvas/);
  assert.equal((await fetch(api.pages[0] + '../game.project')).status, 404);
  assert.equal(text('tools/hooks.txt').match(/finished true/g)?.length, 2);
  // A hook that fails stops the build.
  const outputs = api.pages.length;
  await write('hooks.editor_script', 'return { on_build_started = function() error("not now") end }');
  void vscode.commands.executeCommand('visualEditorForDefold.runInBrowser');
  await new Promise(r => setTimeout(r, 4000));
  assert.equal(api.pages.length, outputs);
  console.log('TEST ok: a clean build, a build for the browser, and hooks');

  // Scripts of libraries, from a folder that is given: `druid` and `monarch` in it.
  if (process.env.SCRIPTS) {
    for (const lib of ['druid', 'monarch']) await vscode.workspace.fs.copy(vscode.Uri.file(join(process.env.SCRIPTS, lib)), at(lib));
    await write('menu/menu.gui', 'fonts {\n  name: "big"\n  font: "/builtins/fonts/default.font"\n}\nnodes {\n  type: TYPE_TEXT\n  id: "title"\n  text: "x"\n  font: "big"\n}\nmaterial: "/builtins/materials/gui.material"\n');
    await new Promise(r => setTimeout(r, 800));
    await run('[Druid] Assign Layers', 'menu/menu.gui');
    assert.match(text('menu/menu.gui'), /layer: "big"/);
    await run('[Druid] Create Druid Widget', 'menu/menu.gui');
    assert.match(text('menu/menu.lua'), /Menu/);
    const settings = run('[Druid] Settings');
    await until('the settings of Druid', () => !!api.scripts.dialog()?.tree);
    await new Promise(r => setTimeout(r, 2000));
    console.log('TEST shot druid');
    await new Promise(r => setTimeout(r, 4000));
    api.scripts.dialog()!.send({ handler: '/f/b1' });
    await settings;
    await write('scene/scene.gui_script', '-- mine');
    await run('Create Monarch Scene From...', 'scene/scene.gui_script');
    assert.match(text('scene/scene.collection'), /id: "monarch"[\s\S]*scene\.gui/);
    assert.match(text('scene/scene.gui'), /script: "\/scene\/scene\.gui_script"/);
    console.log('TEST ok: the scripts of Druid and Monarch');
  }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  for (const f of ['tools', 'hooks.editor_script']) await vscode.workspace.fs.delete(at(f), { recursive: true });
}

/** The webview reports what it shows through a hook that exists only in test mode. */
/** The setup page: choosing a Defold for the project, and how its files open. */
async function setup(api: Api, project: string) {
  const made = await vscode.commands.executeCommand<string>('visualEditorForDefold.newProject', { template: 'Empty Project', title: 'My "First" Game', parent: join(project, '../games') });
  assert.equal(made, join(project, '../games/my-first-game'));
  const settings = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(join(made, 'game.project')))).toString();
  assert.match(settings, /^title = My "First" Game$/m);
  assert.match(settings, /^main_collection = \/main\/main\.collectionc$/m);
  console.log('TEST ok: new project');

  const page = (api as unknown as { setup: { state?: any; install(root: string): { dir: string } | undefined; receive(m: any): Promise<void>; refresh(): Promise<void>; saveSet(root: string, name: string): Promise<void>; buildLayers(root: string): string[]; bobArguments(root: string): string } }).setup;
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('visualEditorForDefold.setup');
  await until('the page', () => page.state?.defolds.length > 0);
  assert.equal(page.state.defolds.filter((d: any) => d.used).length, 1);
  assert.equal(page.state.visual, false);
  assert.equal(page.state.kit, false);
  console.log('TEST shot setup');
  await new Promise(r => setTimeout(r, 3500));

  // Without Defold, and after it was installed by hand: open editors get it without a choice.
  const inner = page as any;
  const { changed } = inner.c;
  let told = 0;
  inner.c.changed = (root?: string) => (told++, changed(root));
  inner.list = () => [];
  await page.refresh();
  assert.deepEqual([page.state.defolds, page.install(project), told], [[], undefined, 0]);
  console.log('TEST shot setup-none');
  await new Promise(r => setTimeout(r, 3500));
  delete inner.list;
  await page.refresh();
  await page.refresh();
  assert.ok(page.state.defolds.length > 0);
  assert.equal(told, 1);
  inner.c.changed = changed;
  console.log('TEST ok: Defold installed in the meantime');

  // Another one, only for this project.
  const other = join(project, '../other');
  const from = page.state.defolds[0].dir;
  await vscode.workspace.fs.createDirectory(vscode.Uri.file(other));
  symlinkSync(join(from, existsSync(join(from, 'Contents')) ? 'Contents' : '.'), join(other, 'Contents'));
  const go = vscode.Uri.file(join(project, 'main/hero.go'));
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', go);
  await until('the scene', () => api.sent.some(m => m.type === 'scene'));
  api.sent.length = 0;
  await page.receive({ type: 'use', dir: other });
  assert.equal(page.install(project)?.dir, other);
  assert.equal(page.install('/elsewhere')?.dir, from);
  await until('open editors follow', () => api.sent.some(m => m.type === 'scene'));
  await page.receive({ type: 'use', dir: from });
  // For a moment after two quick changes VS Code gives back the stored values from before the second one.
  const stored = () => new Promise(r => setTimeout(r, 500));
  await stored();
  console.log('TEST ok: a Defold for each project');

  // The form has the fields of the version in use. Others stay in the file and are marked.
  const label = vscode.Uri.file(join(project, 'main/arc.label'));
  await vscode.workspace.fs.writeFile(label, Buffer.from('size {\n  x: 10.0\n  y: 10.0\n}\ntext: "a"\nfont: "/builtins/fonts/default.font"\nmaterial: "/builtins/fonts/label-df.material"\narc_angle: 90.0\n'));
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', label);
  const versions = new Map<string, string>(page.state.defolds.map((d: any) => [d.version, d.dir]));
  for (const [version, dir] of versions) {
    api.sent.length = 0;
    await page.receive({ type: 'use', dir });
    const wanted = version.localeCompare('1.14.3', 'en', { numeric: true }) < 0 ? 'unknown' : 'number';
    await until(`the fields of Defold ${version}`, () => {
      const field = api.sent.filter(m => m.type === 'properties').at(-1)?.sections[0]?.fields.find((f: any) => f.name === 'arc_angle');
      return field?.kind === wanted && (wanted === 'number' || field.help.includes(version));
    });
  }
  console.log('TEST shot fields');
  await new Promise(r => setTimeout(r, 2500));
  await page.receive({ type: 'use', dir: from });
  console.log(`TEST ok: fields of ${[...versions.keys()].join(', ')}`);

  // Settings files on top of game.project, as with Bob.
  const write = (name: string, text: string) => vscode.workspace.fs.writeFile(vscode.Uri.file(join(project, name)), Buffer.from(text));
  await write('game.project.web', '[project]\ntitle = web\ndependencies#0 = https://example.com/web.zip\n');
  await write('game.project.release', '[project]\ntitle = release\n');
  await vscode.commands.executeCommand('visualEditorForDefold.setup');
  await page.receive({ type: 'layers', list: ['/game.project.web', '/game.project.release', '/gone.project'] });
  assert.deepEqual(page.state.layers.map((l: any) => l.gone), [false, false, true]);
  // Its library replaces those of game.project and is not there.
  assert.deepEqual(page.state.libraries, { total: 1, missing: 1 });
  await page.receive({ type: 'layers', list: ['/game.project.web', '/game.project.release'] });
  console.log('TEST shot layers');
  await new Promise(r => setTimeout(r, 3500));
  await page.receive({ type: 'layers', list: [] });
  assert.equal(page.state.recent[0].join(), '/game.project.web,/game.project.release');
  assert.equal(page.state.libraries.missing, 0);
  console.log('TEST ok: settings files on top of game.project');

  // Named sets, in a file for the team.
  await write('Makefile', 'web:\n\tbob --settings game.project --settings game.project.web --settings game.project.tmp build\nrelease:\n\tbob --settings game.project.web --settings game.project.release build\n');
  await page.refresh();
  assert.equal(page.state.make, true);
  await page.receive({ type: 'importSets' });
  assert.deepEqual([page.state.sets, page.state.set, page.state.make], [['web', 'release'], undefined, false]);
  await page.receive({ type: 'layers', list: ['/game.project.release'] });
  await stored();
  await page.saveSet(project, 'mine');
  assert.deepEqual([page.state.sets, page.state.set], [['web', 'release', 'mine'], 'mine']);
  const buildsUri = vscode.Uri.file(join(project, 'game.builds'));
  const builds = await vscode.workspace.openTextDocument(buildsUri);
  assert.equal(builds.languageId, 'ini');
  const edit = new vscode.WorkspaceEdit();
  edit.insert(buildsUri, new vscode.Position(builds.lineCount, 0), '\n[dev]\nuse = release, gone.project\nproject.revision = ${NO_SUCH_VARIABLE:-dev}\n');
  await vscode.workspace.applyEdit(edit);
  await until('a mistake in game.builds', () => vscode.languages.getDiagnostics(buildsUri).some(d => d.message.includes('gone.project')));
  const bad = builds.lineAt(builds.lineCount - 3);
  const items = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', buildsUri, new vscode.Position(bad.lineNumber, bad.text.indexOf('gone')));
  const labels = items.items.map(i => i.label);
  for (const l of ['web', 'mine', 'game.project.web']) assert.ok(labels.includes(l), l);
  assert.ok(!labels.includes('dev'));
  await builds.save();
  await vscode.commands.executeCommand('visualEditorForDefold.useBuild', project, 'dev');
  assert.match(page.state.problem, /gone\.project/);
  assert.throws(() => page.buildLayers(project), /gone\.project/);
  const fix = new vscode.WorkspaceEdit();
  fix.replace(buildsUri, bad.range, 'use = release');
  await vscode.workspace.applyEdit(fix);
  await builds.save();
  await until('the mended set', () => page.state.problem === undefined);
  const [first, second, written] = page.buildLayers(project) as string[];
  assert.deepEqual([first, second], ['/game.project.web', '/game.project.release']);
  assert.equal(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(join(project, written)))).toString(), '[project]\nrevision = dev\n');
  assert.match(page.bobArguments(project), /^--settings game\.project --settings game\.project\.web --settings game\.project\.release --settings build\//);
  const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', buildsUri);
  assert.equal(lenses.filter(l => l.command?.title.includes('Builds use this set')).length, 1);
  await vscode.window.showTextDocument(builds, vscode.ViewColumn.Beside);
  console.log('TEST shot sets');
  await new Promise(r => setTimeout(r, 3500));
  await page.receive({ type: 'layers', list: [] });
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  console.log('TEST ok: named sets of settings files');

  const editorOf = async (uri: vscode.Uri) => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('vscode.open', uri);
    await until('a tab', () => !!vscode.window.tabGroups.activeTabGroup.activeTab);
    const { input } = vscode.window.tabGroups.activeTabGroup.activeTab!;
    return input instanceof vscode.TabInputCustom ? input.viewType : 'text';
  };
  // Go sources of other projects have nothing to do with it.
  const elsewhere = vscode.Uri.file(join(project, '../main.go'));
  await vscode.workspace.fs.writeFile(elsewhere, Buffer.from('package main\n'));
  const files = ['main/hero.go', 'main/main.collection', 'main/look.material', 'game.project', 'main/hero.script'].map(f => vscode.Uri.file(join(project, f)));
  const kinds = async () => {
    const out: string[] = [];
    for (const f of [...files, elsewhere]) out.push(await editorOf(f));
    return out;
  };
  const associations = () => vscode.workspace.getConfiguration('workbench').inspect<Record<string, string>>('editorAssociations')?.globalValue;
  await vscode.workspace.getConfiguration('workbench').update('editorAssociations', { '*.md': 'default' }, vscode.ConfigurationTarget.Global);
  assert.ok((await kinds()).every(k => k === 'text'));
  await page.receive({ type: 'visual', on: true });
  assert.deepEqual(await kinds(), ['visualEditorForDefold.scene', 'visualEditorForDefold.scene', 'visualEditorForDefold.form', 'visualEditorForDefold.form', 'text', 'text']);
  // The source stays within reach.
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', go);
  await vscode.commands.executeCommand('visualEditorForDefold.openText', go);
  await until('the text', () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputText);
  await page.receive({ type: 'visual', on: false });
  assert.deepEqual(associations(), { '*.md': 'default' });
  assert.ok((await kinds()).every(k => k === 'text'));
  console.log('TEST ok: files open in the visual editors');
}

export async function run() {
  const uri = vscode.Uri.file(join(process.env.FIXTURE!, 'main/main.collection'));
  const doc = await vscode.workspace.openTextDocument(uri);
  const original = doc.getText();
  const ext = vscode.extensions.getExtension('SalavatR.visual-editor-for-defold')!;
  const api = (await ext.activate()) as Api;

  // PART=references, reload, spine, project or preview runs only that part, PART=editors all the others.
  if (process.env.PART === 'preview') return previews(api, process.env.FIXTURE!);
  if (process.env.PART === 'project') return projectFiles(api, process.env.FIXTURE!);
  if (process.env.PART === 'spine') return spines(api, process.env.FIXTURE!);
  if (process.env.PART === 'scripts') return editorScripts(api, process.env.FIXTURE!);
  if (process.env.PART === 'folders') return folders(api, process.env.FIXTURE!);
  if (process.env.PART === 'reload') return hotReload(api, uri, process.env.FIXTURE!);
  if (process.env.PART === 'setup') return setup(api, process.env.FIXTURE!);
  if (process.env.PART === 'merge') return merging(api, process.env.FIXTURE!);
  if (process.env.PART === 'models') return models(api, process.env.FIXTURE!);
  if (process.env.PART === 'nested') return nested(api);
  if (process.env.PART === 'translations') return translations(api, process.env.FIXTURE!);
  if (process.env.PART === 'references') return references(api, uri, process.env.FIXTURE!);
  if (process.env.PART === 'undo') {
    // Real key presses again and again, also right after the editor opens.
    let lost = 0;
    for (let i = 0; i < 12; i++) {
      if (i % 4 === 0) {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        api.sent.length = 0;
        await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri);
        await until('the scene', () => api.sent.some(m => m.type === 'scene'));
      }
      const was = doc.getText();
      await api.receive({ type: 'edit', ops: [{ op: 'set', path: ['instances', 0], names: ['position', 'x'], value: 1000 + i }] });
      const changed = doc.getText();
      console.log('TEST press undo');
      const done = await until('undo', () => doc.getText() !== changed, 40).then(() => doc.getText() === was, () => undefined);
      if (!done) {
        lost++;
        console.log(`TEST lost ${i}: ${done === undefined ? 'nothing happened' : 'something else was undone'}, tab ${vscode.window.tabGroups.activeTabGroup.activeTab?.label}`);
        if (done === undefined) await vscode.commands.executeCommand('undo');
        await new Promise(r => setTimeout(r, 1500));
        console.log('TEST after the command:', doc.getText() === was);
        if (lost === 1) { console.log('TEST shot lost'); await new Promise(r => setTimeout(r, 6000)); }
      }
    }
    return void console.log(`TEST ok: undo pressed, ${lost} of 12 lost`);
  }
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', uri);
  await until('the webview starts and asks for the sprite image', () => api.sent.some(m => m.type === 'bytes' && m.path === '/main/hero.png' && m.uri));
  const scene = api.sent.find(m => m.type === 'scene')!;
  assert.equal(scene.nodes[0].children[1].visual.kind, 'sprite');
  console.log('TEST ok: scene opens and the webview loads images');

  await api.receive({ type: 'edit', ops: [{ op: 'set', path: ['instances', 0], names: ['position', 'x'], value: 50 }] });
  assert.equal(doc.getText(), original.replace('320.0', '50.0'));
  assert.ok(doc.isDirty);
  // The runner answers these with a real click and real key presses.
  console.log('TEST press undo');
  await until('undo', () => doc.getText() === original);
  console.log('TEST press redo');
  await until('redo', () => doc.getText() !== original);
  assert.ok(await doc.save());
  console.log('TEST ok: edit, undo, redo, save');

  // An unsaved change in a referenced file reaches the open scene.
  const before = api.sent.length;
  const edit = new vscode.WorkspaceEdit();
  const hero = vscode.Uri.file(join(process.env.FIXTURE!, 'main/hero.go'));
  const text = (await vscode.workspace.openTextDocument(hero)).getText();
  edit.replace(hero, new vscode.Range(0, 0, 999, 0), text.replace('id: "sprite"', 'id: "body"'));
  await vscode.workspace.applyEdit(edit);
  await until('scene refresh', () => api.sent.slice(before).some(m => m.type === 'scene' && m.nodes[0].children[1].id === 'body'));
  console.log('TEST ok: referenced files refresh the scene');

  // Hidden tabs are unloaded, and come back with their selection.
  const project = process.env.FIXTURE!;
  const hud = vscode.Uri.file(join(project, 'main/hud.gui'));
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', hud);
  await until('GUI editor', () => api.sent.some(m => m.type === 'scene' && m.gui?.size[0] === 640 && m.nodes[0].id === 'panel'));
  const hudDoc = await vscode.workspace.openTextDocument(hud);
  await api.receive({ type: 'addNode', kind: 'text', at: [0, 0, 0] });
  await until('the new node is selected by the page', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.title === 'text'));
  await vscode.window.showTextDocument(vscode.Uri.file(join(project, 'main/hero.script')), { preview: false });
  // Answers to what the page asked for while it was visible may still come in.
  for (let seen = -1; seen !== api.sent.length; ) {
    seen = api.sent.length;
    await new Promise(r => setTimeout(r, 1500));
  }
  api.sent.length = 0;
  await vscode.workspace.applyEdit((() => { const e = new vscode.WorkspaceEdit(); e.insert(hud, new vscode.Position(0, 0), '# comment\n'); return e; })());
  await new Promise(r => setTimeout(r, 500));
  assert.deepEqual(api.sent.map(m => m.type), [], 'a hidden tab does no work');
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', hud);
  await until('the page starts again and restores the selection', () => api.sent.some(m => m.type === 'init') && api.sent.some(m => m.type === 'properties' && m.sections[0]?.title === 'text'));
  console.log('TEST ok: GUI editor, unloaded while hidden');

  // Old version from git on the left, the current one on the right.
  await api.receive({ type: 'edit', ops: [{ op: 'set', path: ['node', 'panel'], names: ['size', 'x'], value: 250 }] });
  await hudDoc.save();
  await vscode.extensions.getExtension('vscode.git')!.activate();
  const git = vscode.extensions.getExtension('vscode.git')!.exports.getAPI(1);
  await until('git', () => !!git.getRepository(hud));
  // A page that is still loading takes the focus back from the comparison when it is ready.
  await new Promise(r => setTimeout(r, 1500));
  const groups = vscode.window.tabGroups.all.length;
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.compare', hud);
  const sides = () => api.sent.filter(m => m.type === 'compare' && m.changes).map(m => JSON.stringify(m.changes));
  await until('both sides are marked', () => sides().includes('{"/panel":"changed"}') && sides().includes('{"/panel":"changed","/text":"added"}'));
  assert.ok(api.sent.some(m => m.type === 'init' && m.readonly) && api.sent.some(m => m.type === 'init' && !m.readonly));
  console.log('TEST shot compare');
  await new Promise(r => setTimeout(r, 2500));
  await until('the cameras follow each other', () => api.sent.some(m => m.type === 'peer' && m.view));
  await vscode.commands.executeCommand('visualEditorForDefold.openText');
  await until('text comparison', () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff).catch(e => {
    console.log('TEST state', JSON.stringify(vscode.window.tabGroups.all.map(g => [g.isActive, g.tabs.map(t => [t.label, t.isActive, t.input?.constructor.name])])));
    throw e;
  });
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.compare');
  await until('back from the text comparison', () => sides().length >= 2);
  assert.equal(vscode.window.tabGroups.all.length, groups, 'a comparison opens in the same group');
  console.log('TEST ok: visual comparison with git');

  if (process.env.PART !== 'editors') await spines(api, project);

  const material = vscode.Uri.file(join(project, 'main/a.material'));
  await vscode.workspace.fs.writeFile(material, Buffer.from('name: "a"\nvertex_program: ""\nfragment_program: ""\n'));
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', material);
  await until('form editor', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.title === 'File'));
  console.log('TEST ok: resource form opens');

  const atlas = vscode.Uri.file(join(project, 'main/main.atlas'));
  const atlasDoc = await vscode.workspace.openTextDocument(atlas);
  await vscode.workspace.fs.copy(vscode.Uri.file(join(project, 'main/hero.png')), vscode.Uri.file(join(project, 'main/hero_blink.png')));
  await new Promise(r => setTimeout(r, 800));
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', atlas);
  await until('atlas editor', () => api.sent.some(m => m.type === 'atlas' && m.atlas.images[0].size[0] === 64 && m.atlas.images[0].uri));
  // The real list of files: tick the first one and accept.
  const adding = api.receive({ type: 'addImages' });
  for (const command of ['workbench.action.quickOpenSelectNext', 'workbench.action.quickPickManyToggle', 'workbench.action.acceptSelectedQuickOpenItem']) {
    await new Promise(r => setTimeout(r, 700));
    await vscode.commands.executeCommand(command);
  }
  await adding;
  assert.match(atlasDoc.getText(), /^images \{\n  image: "\/main\/hero.png"\n}\nimages \{\n  image: "[^"]+"\n}\n$/);
  await until('the new image is selected by the page', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.path.join() === 'images,1'));
  await until('an image from an archive is asked for', () => api.sent.some(m => m.type === 'bytes' && m.path.startsWith('/builtins/') && m.data?.length > 1000 && m.data.constructor.name === 'Uint8Array'));
  console.log('TEST shot atlas');
  await new Promise(r => setTimeout(r, 3500));
  await api.receive({ type: 'addAnimation', from: [['images', 0], ['images', 1]] });
  await until('the new animation is selected by the page', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.path.join() === 'animations,0'));
  await atlasDoc.save();
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await vscode.commands.executeCommand('workbench.action.closeSidebar');
  await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', atlas);
  await until('the atlas alone', () => api.sent.some(m => m.type === 'atlas'));
  await new Promise(r => setTimeout(r, 800));
  assert.equal(api.sent.some(m => m.type === 'pack'), false, 'nothing is packed until it is asked for');
  console.log('TEST press packed');
  await until('the packed page', () => api.sent.some(m => m.type === 'pack'));
  const page = api.sent.find(m => m.type === 'pack')!;
  assert.ok(page.data?.constructor.name === 'Uint8Array' && page.data.length > 200, page.error);
  await new Promise(r => setTimeout(r, 1200));
  console.log('TEST shot packed');
  await new Promise(r => setTimeout(r, 3000));
  assert.equal(api.sent.some(m => m.type === 'compress' || m.type === 'profiles'), false, 'nothing is compressed until it is asked for');
  console.log('TEST press compression');
  await until('the compressed page', () => api.sent.some(m => m.type === 'compress'));
  const squeezed = api.sent.find(m => m.type === 'compress')!;
  assert.ok(squeezed.data?.length > 200, squeezed.error);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.compare', atlas);
  await until('both versions of the atlas', () => sides().includes('{}') && sides().some(c => (c.match(/"added"/g) ?? []).length === 2));
  console.log('TEST shot atlas-compare');
  await new Promise(r => setTimeout(r, 3500));
  console.log('TEST ok: atlas editor and comparison');

  // An atlas packed by TexturePacker, which is one page with two images here.
  const size = (name: string, w: number, h: number) => `    ${name} {\n      width: ${w}\n      height: ${h}\n    }\n`;
  const sprite = (name: string, x: number) => `  sprites {\n    name: "${name}"\n    trimmed: false\n    rotated: false\n    is_solid: true\n${size('untrimmed_size', 32, 64)}    corner_offset {\n      x: 0\n      y: 0\n    }\n    source_rect {\n      x: 0\n      y: 0\n      width: 32\n      height: 64\n    }\n    frame_rect {\n      x: ${x}\n      y: 0\n      width: 32\n      height: 64\n    }\n  }\n`;
  await vscode.workspace.fs.writeFile(vscode.Uri.file(join(project, 'main/page.tpinfo')), Buffer.from(`pages {\n  name: "hero.png"\n  size {\n    width: 64\n    height: 64\n  }\n${sprite('step_1', 0)}${sprite('step_2', 32)}}\n`));
  const packer = vscode.Uri.file(join(project, 'main/page.tpatlas'));
  await vscode.workspace.fs.writeFile(packer, Buffer.from('file: "/main/page.tpinfo"\n'));
  const packerDoc = await vscode.workspace.openTextDocument(packer);
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', packer);
  await until('the images of TexturePacker', () => api.sent.some(m => m.type === 'atlas' && m.atlas.images.length === 2 && !m.atlas.problem && m.atlas.packed[0].uri));
  await api.receive({ type: 'addAnimation', from: [['sprites', 1], ['sprites', 0]] });
  assert.equal(packerDoc.getText(), 'file: "/main/page.tpinfo"\nanimations {\n  id: "step"\n  images: "step_1"\n  images: "step_2"\n}\n');
  await until('the animation', () => api.sent.some(m => m.type === 'atlas' && m.atlas.animations[0]?.frames.length === 2 && !m.atlas.animations[0].error));
  await api.receive({ type: 'select', paths: [['animations', 0]] });
  console.log('TEST shot tpatlas');
  await new Promise(r => setTimeout(r, 1500));
  await packerDoc.save();
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  console.log('TEST ok: TexturePacker atlas');

  // Tiles: a source with a group, and a map that is painted, undone and compared.
  const sourceUri = vscode.Uri.file(join(project, 'main/t.tilesource'));
  const mapUri = vscode.Uri.file(join(project, 'main/t.tilemap'));
  await vscode.workspace.fs.writeFile(sourceUri, Buffer.from('image: "/main/hero.png"\ntile_width: 16\ntile_height: 16\ncollision: "/main/hero.png"\n'));
  await vscode.workspace.fs.writeFile(mapUri, Buffer.from('tile_set: "/main/t.tilesource"\nlayers {\n  id: "ground"\n  z: 0.0\n}\n'));
  const tilesNow = () => api.sent.filter(m => m.type === 'tiles').at(-1)?.tiles;
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', sourceUri);
  await until('the tiles', () => tilesNow()?.sheet?.columns === 4);
  await api.receive({ type: 'tileGroup', tiles: [0, 5], group: 'wall' });
  await api.receive({ type: 'tileAnimation', from: 2, to: 6 });
  await until('the group', () => tilesNow().tileGroups[5] === 'wall' && tilesNow().animations[0].to === 6);
  await until('the collision outlines', () => api.sent.filter(m => m.type === 'hulls').at(-1)?.hulls.some((o: number[]) => o.length >= 6));
  await new Promise(r => setTimeout(r, 700));
  console.log('TEST shot tilesource');
  await new Promise(r => setTimeout(r, 1500));
  await vscode.workspace.save(sourceUri);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  const mapDoc = await vscode.workspace.openTextDocument(mapUri);
  const empty = mapDoc.getText();
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', mapUri);
  await until('the map', () => tilesNow()?.sheet?.columns === 4);
  await api.receive({ type: 'paint', id: 1, layer: 0, cells: Array.from({ length: 60 }, (_, i) => [i % 10, Math.floor(i / 10), i % 16, i % 8]).flat() });
  await api.receive({ type: 'paint', id: 2, layer: 0, cells: [0, 0, -1, 0] });
  await until('the strokes', () => tilesNow().painted === 2 && tilesNow().layers[0].cells.length === 59 * 4);
  await new Promise(r => setTimeout(r, 700));
  console.log('TEST shot tilemap');
  await new Promise(r => setTimeout(r, 1500));
  await vscode.commands.executeCommand('undo');
  await until('one stroke is one step', () => tilesNow().layers[0].cells.length === 60 * 4);
  await vscode.commands.executeCommand('undo');
  await until('the empty map', () => mapDoc.getText() === empty);
  await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
  console.log('TEST ok: tile sources and tile maps');

  // The particle library of the installed Defold, played by a real key press.
  const fx = vscode.Uri.file(join(project, 'main/fx.particlefx'));
  await vscode.workspace.fs.writeFile(fx, Buffer.from(''));
  const fxDoc = await vscode.workspace.openTextDocument(fx);
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', fx);
  await until('particle editor', () => api.sent.some(m => m.type === 'scene' && m.particles));
  await api.receive({ type: 'addEmitter', shape: 'EMITTER_TYPE_CIRCLE' });
  await until('the new emitter is selected by the page', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.path.join() === 'emitters,0'));
  await api.receive({ type: 'addModifier', modifier: 'MODIFIER_TYPE_VORTEX', path: ['emitters', 0] });
  await new Promise(r => setTimeout(r, 800));
  assert.equal(api.sent.some(m => m.type === 'particles'), false, 'nothing is simulated until it is played');
  console.log('TEST press play');
  await until('simulated particles', () => api.sent.filter(m => m.type === 'particles' && m.data?.constructor.name === 'Uint8Array' && m.data.length > 5000).length > 2);
  assert.equal(api.sent.find(m => m.type === 'particles' && m.error), undefined);
  const played = api.sent.filter(m => m.type === 'particles').length;
  await api.receive({ type: 'curve', path: ['emitters', 0], list: 'properties', key: 'EMITTER_KEY_PARTICLE_SIZE', points: [[0, 40, 1, 0]], spread: 5 });
  assert.match(fxDoc.getText(), /y: 40\.0/);
  await until('playing goes on after a change', () => api.sent.filter(m => m.type === 'particles').length > played + 1);
  console.log('TEST shot particles');
  await new Promise(r => setTimeout(r, 3500));
  console.log('TEST press play');
  await new Promise(r => setTimeout(r, 1500));
  const stopped = api.sent.length;
  await new Promise(r => setTimeout(r, 1000));
  assert.equal(api.sent.length, stopped, 'a stopped effect asks for nothing');
  // A moment on the time line, then the circle of the emitter pulled wider.
  // Places are fractions of the window, as the page itself cannot be asked from here.
  api.sent.length = 0;
  console.log('TEST press drag scrub 0.28 0.128 0.33 0.128');
  await until('the chosen moment', () => api.sent.some(m => m.type === 'particles' && m.data?.length > 5000));
  await new Promise(r => setTimeout(r, 4500));
  const asked = api.sent.length;
  await new Promise(r => setTimeout(r, 800));
  assert.equal(api.sent.length, asked, 'a moment that stands still asks for nothing');
  console.log('TEST press size');
  await new Promise(r => setTimeout(r, 1200));
  console.log('TEST press drag picked 0.808 0.191 0.808 0.191');
  await until('the emitter is selected', () => api.sent.some(m => m.type === 'properties' && m.sections[0]?.path.join() === 'emitters,0'));
  await new Promise(r => setTimeout(r, 3500));
  const sizeBefore = fxDoc.getText();
  console.log('TEST press drag sized 0.478 0.654 0.54 0.75');
  await until('the emitter has a new size', () => fxDoc.getText() !== sizeBefore);
  assert.equal(fxDoc.getText().replace(/(KEY_SIZE_X\n +points \{\n +x: 0\.0\n +y: )[\d.]+/, '$1100.0'), sizeBefore, 'only the size has changed');
  await new Promise(r => setTimeout(r, 3500));
  await fxDoc.save();
  console.log('TEST ok: particle editor, playing and stopping');

  if (process.env.PART !== 'editors') await translations(api, project);
  if (process.env.PART !== 'editors') await references(api, uri, project);
  await folders(api, project);
  if (process.env.PART !== 'editors') await hotReload(api, uri, project);
  if (process.env.PART !== 'editors') await editorScripts(api, project);
  if (process.env.PART !== 'editors') await projectFiles(api, project);
  await archives(api);
  if (process.env.PART !== 'editors') await previews(api, project);
  if (process.env.PART !== 'editors') await models(api, project);
  if (process.env.PART !== 'editors') await setup(api, project);

  // Optional: MEASURE=<scene file> reports what an open scene costs while nothing happens.
  if (!process.env.MEASURE) return;
  const measure = async (what: string) => {
    await new Promise(r => setTimeout(r, 15000)); // let loading settle
    console.log('TEST measure ' + what);
    await new Promise(r => setTimeout(r, 9000));
  };
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  const script = vscode.Uri.file(join(process.env.FIXTURE!, 'main/hero.script'));
  await vscode.window.showTextDocument(script, { preview: false });
  await measure('only a text file');
  const heavy = vscode.Uri.file(process.env.MEASURE);
  api.sent.length = 0;
  await vscode.commands.executeCommand('visualEditorForDefold.openVisual', heavy);
  await until('heavy scene', () => api.sent.some(m => m.type === 'bytes'));
  await measure('scene open');
  await vscode.window.showTextDocument(script);
  await measure('the text file, with an unloaded scene in a hidden tab');
}
