import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { broken, moved, Move, retarget, scan } from '../src/core/refs';
import { affected, findBroken, findOldNames, findReferences, lineIndex, planMoves, References, RefSource } from '../src/host/references';
import { ProjectSource } from '../src/host/project';

const memory = (files: Record<string, string>): RefSource => ({ own: async () => Object.keys(files), list: async () => Object.keys(files), readText: async p => files[p], readBytes: async () => undefined });
const targets = (file: string, text: string) => scan(file, text).map(r => [r.target, r.kind]);
const after = (file: string, text: string, ...moves: Move[]) => {
  for (const r of scan(file, text).reverse()) {
    const to = retarget(file, text, r, moves);
    if (to !== undefined) text = text.slice(0, r.start) + to + text.slice(r.end);
  }
  return text;
};
const NESTED = 'embedded_instances {\n  data: "embedded_components {\\n"\n  "  data: \\"tile_set: \\\\\\"/a/x.atlas\\\\\\"\\\\n\\"\\n"\n  "}\\n"\n}\n';

test('paths are found at every level of nested data', () => {
  assert.deepEqual(targets('/m.collection', NESTED), [['/a/x.atlas', 'path']]);
  assert.equal(after('/m.collection', NESTED, { from: '/a', to: '/b c' }), NESTED.replace('/a/', '/b c/'));
});

test('names with other letters are read from their octal codes', () => {
  const text = 'component: "/\\320\\264\\320\\260.script"\nx { data: "y: \\"/\\\\320\\\\264\\\\320\\\\260.script\\"" }\n';
  assert.deepEqual(targets('/m.go', text), [['/да.script', 'path'], ['/да.script', 'path']]);
});

test('Lua: require in all its forms, resources, and names that are no files', () => {
  const lua = `local a = require "a.b.c"\nlocal b = require('a/b/c')\npcall(require, "a.b.c")\ngo.property("t", resource.atlas("/a/x.atlas"))\nsys.load_resource("/a/x.bufferc")\nlocal s = "a.b.c"\nmsg.post("main:/hero#script")\n`;
  assert.deepEqual(targets('/m.lua', lua), [['/a/b/c.lua', 'module'], ['/a/b/c.lua', 'module'], ['/a/b/c.lua', 'module'], ['/a/x.atlas', 'path'], ['/a/x.buffer', 'compiled']]);
  assert.equal(after('/m.lua', lua, { from: '/a', to: '/z/y' }), lua.replaceAll('"a.b.c")\ngo', '"z.y.b.c")\ngo').replace('"a.b.c"\nlocal b', '"z.y.b.c"\nlocal b').replace("'a/b/c'", "'z/y/b/c'").replaceAll('/a/x', '/z/y/x'));
});

test('game.project names compiled files and folders without quotes', () => {
  const text = '[bootstrap]\r\nmain_collection = /main/main.collectionc\r\nrender = /r/x.renderc\r\n[project]\r\ncustom_resources = /assets/data, hg/data\r\ndependencies#0 = https://example.com/main/main.zip\r\n';
  assert.deepEqual(targets('/game.project', text), [['/main/main.collection', 'compiled'], ['/r/x.render', 'compiled'], ['/assets/data', 'path'], ['/hg/data', 'bare']]);
  assert.equal(after('/game.project', text, { from: '/main', to: '/start' }, { from: '/hg', to: '/lib/hg' }), text.replace('= /main/', '= /start/').replace('hg/data', 'lib/hg/data'));
});

test('shader includes next to the file follow both sides of a move', () => {
  const text = '#include "util/noise.glsl"\n#include "/shared/a.glsl"\n';
  assert.deepEqual(targets('/m/x.fp', text), [['/m/util/noise.glsl', 'relative'], ['/shared/a.glsl', 'path']]);
  assert.equal(after('/m/x.fp', text, { from: '/m', to: '/n' }), text);
  assert.equal(after('/m/x.fp', text, { from: '/m/x.fp', to: '/q/x.fp' }), text.replace('util/', '/m/util/'));
  assert.equal(after('/m/x.fp', text, { from: '/m/util/noise.glsl', to: '/m/noise.glsl' }), text.replace('util/', ''));
});

test('a folder does not take along what only starts with the same name', () => {
  const moves = [{ from: '/a', to: '/b' }, { from: '/a/deep', to: '/c' }];
  assert.deepEqual(['/a/x.go', '/a/deep/x.go', '/ab/x.go', '/a'].map(p => moved(p, moves)), ['/b/x.go', '/c/x.go', '/ab/x.go', '/b']);
});

test('broken references leave out patterns, comments, engine modules and generated names', () => {
  const lua = 'require "socket.http"\nrequire "gone.mod"\n-- require "old.mod"\nload("/x/%s.json")\nresource.create_texture("/gen.texturec")\nload("/data/gone.json")\n';
  assert.deepEqual(broken('/m.script', lua, () => false).map(r => r.target), ['/gone/mod.lua', '/data/gone.json']);
  assert.deepEqual(broken('/p.texture_profiles', 'path: "/**/*.atlas"', () => false), []);
});

test('searching and moving over a project', async () => {
  const files: Record<string, string> = {
    '/game.project': 'main_collection = /m.collectionc\n',
    '/m.collection': NESTED,
    '/a/x.atlas': 'images {\n  image: "/a/hero.png"\n}\n',
    '/a/hero.png': '',
    '/s.lua': 'return "/a/x.atlas"',
  };
  const source = memory(files);
  assert.deepEqual((await findReferences(source, '/a/x.atlas')).map(f => f.path), ['/m.collection', '/s.lua']);
  assert.deepEqual((await findReferences(source, '/a')).map(f => f.path), ['/m.collection', '/a/x.atlas', '/s.lua']);
  // The file inside the moved folder is changed under its former name.
  assert.deepEqual((await planMoves(source, [{ from: '/a', to: '/b' }])).map(f => [f.path, f.edits.map(e => e.text)]), [['/m.collection', ['/b/x.atlas']], ['/a/x.atlas', ['/b/hero.png']], ['/s.lua', ['/b/x.atlas']]]);
});

test('missing files and animations are reported where they are written', async () => {
  const files: Record<string, string> = {
    '/x.atlas': 'images {\n  image: "/hero.png"\n}\n',
    '/hero.png': '',
    '/a.go': 'embedded_components {\n  id: "sprite"\n  type: "sprite"\n  data: "default_animation: \\"run\\"\\ntextures {\\n  texture: \\"/x.atlas\\"\\n}\\n"\n}\n',
    '/b.go': 'components {\n  component: "/gone.script"\n}\n',
    '/u.gui': 'textures {\n  name: "t"\n  texture: "/x.atlas"\n}\nnodes {\n  texture: "t/hero"\n}\nnodes {\n  texture: "t/nope"\n}\nnodes {\n  texture: "other/x"\n  template_node_child: true\n}\n',
    '/c.go': 'components {',
  };
  const found = await findBroken(memory(files));
  assert.deepEqual(found.map(f => [f.path, f.problems.map(p => [lineIndex(f.text)(p.start)[0] + 1, p.message])]), [
    ['/a.go', [[4, 'No animation "run" in /x.atlas']]],
    ['/b.go', [[2, 'File not found: /gone.script']]],
    ['/u.gui', [[9, 'No animation "nope" in /x.atlas']]],
    ['/c.go', [[1, found[3].problems[0].message]]],
  ]);
});

test('positions count line ends as VS Code does', () => {
  const at = lineIndex('a\r\nb\nc\rd');
  assert.deepEqual([0, 3, 5, 7].map(at), [[0, 0], [1, 0], [2, 0], [3, 0]]);
});

test('ignored folders are left out of the project', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refs-'));
  for (const [p, s] of Object.entries({ 'game.project': '', '.defignore': '/old\n', 'old/a.go': '', 'new/old/b.go': '', 'build/c.go': '' })) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), s);
  }
  assert.deepEqual((await new ProjectSource(root).own()).sort(), ['/game.project', '/new/old/b.go']);
});

test('a change is followed up to the files that have to be built', async () => {
  const source = memory({
    '/game.project': 'main_collection = /m.collectionc\n',
    '/m.collection': 'instances {\n  prototype: "/a.go"\n}\ncollection_instances {\n  collection: "/sub.collection"\n}\n',
    '/sub.collection': 'name: "sub"\n',
    '/a.go': 'components {\n  component: "/a.script"\n}\ncomponents {\n  component: "/u.gui"\n}\n',
    '/a.script': 'require "lib.x"',
    '/lib/x.lua': '',
    '/u.gui': 'textures {\n  texture: "/x.atlas"\n}\nnodes {\n  template: "/t.gui"\n}\n',
    '/t.gui': '',
    '/x.atlas': 'images {\n  image: "/i.png"\n}\n',
    '/i.png': '',
    '/noise.glsl': '',
    '/w.fp': '#include "noise.glsl"\n',
    '/w.material': 'fragment_program: "/w.fp"\n',
    '/cube.model': 'textures: "/raw.png"\nmaterial: "/w.material"\n',
  });
  const of = (...p: string[]) => affected(source, p);
  assert.deepEqual(await of('/a.script'), ['/a.script']);
  assert.deepEqual(await of('/lib/x.lua'), ['/lib/x.lua']);
  assert.deepEqual(await of('/i.png'), ['/x.atlas']);
  assert.deepEqual(await of('/raw.png'), ['/cube.model', '/raw.png']);
  assert.deepEqual(await of('/t.gui'), ['/t.gui', '/u.gui']);
  assert.deepEqual(await of('/sub.collection'), ['/m.collection', '/sub.collection']);
  assert.deepEqual(await of('/noise.glsl'), ['/w.material']);
  assert.deepEqual(await of('/readme.txt'), []);
});

test('a renamed image takes its name along into sprites, nodes and particles', async () => {
  const sprite = (name: string, atlas = '/x.atlas') => `embedded_components {\n  id: "s"\n  type: "sprite"\n  data: "default_animation: \\"${name}\\"\\n"\n  "textures {\\n"\n  "  texture: \\"${atlas}\\"\\n"\n  "}\\n"\n  ""\n}\n`;
  const files: Record<string, string> = {
    '/x.atlas': 'images {\n  image: "/i/hero.png"\n}\nanimations {\n  id: "run"\n  images {\n    image: "/i/hero.png"\n  }\n}\n',
    '/twice.atlas': 'images {\n  image: "/i/hero.png"\n}\nimages {\n  image: "/other/hero.png"\n}\n',
    '/taken.atlas': 'images {\n  image: "/i/hero.png"\n}\nanimations {\n  id: "hero"\n  images {\n    image: "/i/hero.png"\n  }\n}\n',
    '/patterns.atlas': 'images {\n  image: "/i/hero.png"\n}\nrename_patterns: "he=she"\n',
    '/a.go': sprite('hero') + sprite('hero', '/twice.atlas') + sprite('hero', '/taken.atlas') + sprite('shero', '/patterns.atlas') + sprite('run'),
    '/deep.collection': 'embedded_instances {\n  id: "g"\n  data: "embedded_components {\\n"\n  "  id: \\"s\\"\\n"\n  "  type: \\"sprite\\"\\n"\n  "  data: \\"default_animation: \\\\\\"hero\\\\\\"\\\\n"\n  "textures {\\\\n"\n  "  texture: \\\\\\"/x.atlas\\\\\\"\\\\n"\n  "}\\\\n"\n  "\\"\\n"\n  "}\\n"\n  ""\n}\n',
    '/u.gui': 'textures {\n  name: "t"\n  texture: "/x.atlas"\n}\ntextures {\n  name: "hero"\n  texture: "/i/hero.png"\n}\nnodes {\n  id: "n"\n  texture: "t/hero"\n}\nnodes {\n  id: "raw"\n  texture: "hero/hero"\n}\nlayouts {\n  name: "L"\n  nodes {\n    id: "n"\n    texture: "t/hero"\n  }\n}\n',
    '/user.gui': 'nodes {\n  id: "tpl"\n  template: "/u.gui"\n}\nnodes {\n  id: "tpl/n"\n  texture: "t/hero"\n  template_node_child: true\n}\n',
    '/p.particlefx': 'emitters {\n  tile_source: "/x.atlas"\n  animation: "hero"\n}\n',
    '/s.lua': 'play("hero")\nplay("hero_big")\n',
  };
  const move = [{ from: '/i/hero.png', to: '/i/knight.png' }];
  const next: Record<string, string> = { ...files };
  for (const f of await planMoves(memory(files), move)) next[f.path] = f.edits.reduceRight((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), f.text);
  assert.equal(next['/a.go'], sprite('knight') + sprite('hero', '/twice.atlas') + sprite('hero', '/taken.atlas') + sprite('knight', '/patterns.atlas') + sprite('run'));
  assert.equal(next['/deep.collection'], files['/deep.collection'].replace('hero', 'knight'));
  assert.equal(next['/u.gui'], files['/u.gui'].replaceAll('t/hero"', 't/knight"').replace('/i/hero.png', '/i/knight.png').replace('hero/hero', 'hero/knight'));
  assert.equal(next['/user.gui'], files['/user.gui'].replace('t/hero', 't/knight'));
  assert.equal(next['/p.particlefx'], files['/p.particlefx'].replace('"hero"', '"knight"'));
  assert.equal(next['/s.lua'], files['/s.lua']);
  assert.deepEqual((await findBroken(memory({ ...next, '/i/knight.png': '', '/other/hero.png': '' }))), []);
  assert.deepEqual((await findOldNames(memory(next), move)).map(f => [f.path, f.problems.map(p => f.text.slice(p.start, p.end))]), [['/s.lua', ['hero']]]);
  // The other way round, as well.
  for (const f of await planMoves(memory(next), [{ from: move[0].to, to: move[0].from }])) next[f.path] = f.edits.reduceRight((s, e) => s.slice(0, e.start) + e.text + s.slice(e.end), f.text);
  assert.equal(next['/deep.collection'], files['/deep.collection']);
  assert.equal(next['/u.gui'], files['/u.gui']);
});

test('remembered references are read again only where something changed', async () => {
  const files: Record<string, string> = { '/a/x.atlas': 'images {\n  image: "/a/x.png"\n}\n', '/b/y.atlas': 'images {\n  image: "/a/y.png"\n}\n', '/a/x.png': '' };
  let reads: string[] = [];
  let during: (() => void) | undefined;
  const refs = new References({ ...memory(files), readText: async p => { const text = files[p]; reads.push(p); during?.(); return text; } });
  assert.deepEqual(await refs.users('/a/x.png'), ['/a/x.atlas']);
  assert.deepEqual(await refs.users('/a'), ['/a/x.atlas', '/b/y.atlas']);
  assert.equal(reads.length, 2);
  // A change, also under another spelling, a new file, and one that is gone.
  files['/b/y.atlas'] = files['/a/x.atlas'];
  refs.drop('/B/y.atlas');
  files['/c.atlas'] = files['/a/x.atlas'];
  delete files['/a/x.atlas'];
  reads = [];
  assert.deepEqual(await refs.users('/a/x.png'), ['/b/y.atlas', '/c.atlas']);
  assert.deepEqual(reads.sort(), ['/b/y.atlas', '/c.atlas']);
  // What changes while it is read is read once more the next time.
  refs.drop('/b');
  during = () => { during = undefined; files['/b/y.atlas'] = ''; refs.drop('/b/y.atlas'); };
  await refs.users('/a/x.png');
  assert.deepEqual(await refs.users('/a/x.png'), ['/c.atlas']);
});

test('a project that gave back its memory reads everything again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'release-'));
  writeFileSync(join(root, 'game.project'), '');
  writeFileSync(join(root, 'a.lua'), 'return 1');
  const source = new ProjectSource(root);
  assert.deepEqual(await source.list([]), ['/a.lua', '/game.project']);
  source.release();
  writeFileSync(join(root, 'b.lua'), 'return 2');
  assert.deepEqual(await source.list(['lua']), ['/a.lua', '/b.lua']);
});
