import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { merge, sameContent } from '../src/core/merge';
import { VersionSource } from '../src/host/git';

const node = (id: string, x: number, more = '') => `nodes {\n  position {\n    x: ${x}.0\n  }\n  type: TYPE_BOX\n  id: "${id}"\n${more}}\n`;
const go = (id: string, x: number, children: string[] = []) => `instances {\n  id: "${id}"\n  prototype: "/${id}.go"\n${children.map(c => `  children: "${c}"\n`).join('')}  position {\n    x: ${x}.0\n  }\n}\n`;
const titles = (m: { conflicts: { title: string }[] }) => m.conflicts.map(c => c.title);

test('only one side changed: its text is taken as it is', () => {
  const [base, other] = [node('a', 1) + node('b', 2), `${node('b', 2)}# note\n${node('a', 9)}`];
  assert.equal(merge('gui', base, other, base).text, other);
  assert.equal(merge('gui', base, base, other).text, other);
  assert.equal(merge('gui', base, other, other).text, other);
});

test('different fields of one object merge without a question', () => {
  const m = merge('gui', node('a', 1), node('a', 5), node('a', 1, '  alpha: 0.5\n'));
  assert.deepEqual(m.conflicts, []);
  assert.equal(m.text, node('a', 5, '  alpha: 0.5\n'));
});

test('writing a default value is not a change', () => {
  const m = merge('gui', node('a', 1), node('a', 1, '  alpha: 1.0\n'), node('a', 7));
  assert.deepEqual(m.conflicts, []);
  assert.match(m.text, /x: 7\.0/);
});

test('a choice decides only what is in conflict', () => {
  const args = ['gui', node('a', 1) + node('b', 1), node('a', 2, '  alpha: 0.5\n') + node('b', 2), node('a', 3, '  visible: false\n') + node('b', 3)] as const;
  const open = merge(...args);
  assert.deepEqual(titles(open), ['a', 'b']);
  assert.deepEqual(open.conflicts[0].details, [{ label: 'position', base: '1, 0, 0', ours: '2, 0, 0', theirs: '3, 0, 0' }]);
  const { text } = merge(...args, { [open.conflicts[0].id]: 'theirs', [open.conflicts[1].id]: 'ours' });
  assert.ok(sameContent('gui', text, node('a', 3, '  alpha: 0.5\n  visible: false\n') + node('b', 2)), text);
});

test('deleted here and changed there is a conflict, deleted and untouched is not', () => {
  const base = node('a', 1) + node('b', 1);
  const m = merge('gui', base, node('a', 1), node('a', 1) + node('b', 2));
  assert.deepEqual(titles(m), ['b']);
  assert.equal(m.text, node('a', 1));
  assert.match(merge('gui', base, node('a', 1), node('a', 1) + node('b', 2), { [m.conflicts[0].id]: 'theirs' }).text, /id: "b"/);
  assert.equal(merge('gui', base, node('a', 1), node('a', 2) + node('b', 1)).text, node('a', 2));
});

test('order: one side reordered, both added, both reordered', () => {
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => node(id, 1));
  assert.equal(merge('gui', a + b + c, b + a + c, a + b + c + d).text, b + a + c + d);
  assert.equal(merge('gui', a + b, a + c + b, a + d + b).text, a + c + d + b);
  const both = merge('gui', a + b + c, b + a + c, a + c + b);
  assert.deepEqual(titles(both), ['File']);
  assert.equal(both.text, b + a + c);
  assert.equal(merge('gui', a + b + c, b + a + c, a + c + b, { [both.conflicts[0].id]: 'theirs' }).text, a + c + b);
});

test('children: both sides add, and a deleted child leaves its parent', () => {
  const m = merge('collection', go('p', 1) + go('x', 1) + go('y', 1), go('p', 1, ['x']) + go('x', 1) + go('y', 1), go('p', 1, ['y']) + go('x', 1) + go('y', 1));
  assert.match(m.text, /children: "x"\n  children: "y"/);
  const gone = merge('collection', go('p', 1, ['x']) + go('x', 1), go('p', 1), go('p', 5, ['x']) + go('x', 1));
  assert.doesNotMatch(gone.text, /"x"/);
  assert.deepEqual(gone.problems, []);
});

test('a parent that one side deleted is reported', () => {
  const m = merge('gui', node('p', 1), '', node('p', 1) + node('c', 1, '  parent: "p"\n'));
  assert.deepEqual(m.problems, ['“c” has a missing parent “p”']);
});

test('embedded components merge inside their text', () => {
  const file = (animation: string, more: string) => `embedded_components {\n  id: "sprite"\n  type: "sprite"\n  data: "default_animation: \\"${animation}\\"\\n"\n  "material: \\"/m.material\\"\\n"\n${more}  ""\n}\n`;
  const m = merge('go', file('idle', ''), file('run', ''), file('idle', '  "blend_mode: BLEND_MODE_ADD\\n"\n'));
  assert.deepEqual(m.conflicts, []);
  assert.ok(sameContent('go', m.text, file('run', '  "blend_mode: BLEND_MODE_ADD\\n"\n')), m.text);
  assert.deepEqual(titles(merge('go', file('idle', ''), file('run', ''), file('jump', ''))), ['sprite']);
});

test('Windows line ends and an empty base', () => {
  const m = merge('gui', '', node('a', 1).replace(/\n/g, '\r\n'), node('b', 1));
  assert.deepEqual(m.conflicts, []);
  assert.equal(m.text, node('a', 1) + node('b', 1));
});

test('a stored version has the files of its time', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ds-version-'));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, stdio: 'pipe' });
  let source: VersionSource | undefined;
  try {
    git('init', '-q');
    writeFileSync(join(dir, 'game.project'), '[project]\ntitle = t\n');
    writeFileSync(join(dir, 'a.png'), 'old');
    git('add', '-A');
    git('commit', '-qm', 'one');
    writeFileSync(join(dir, 'a.png'), 'staged');
    writeFileSync(join(dir, 'later.png'), 'later');
    git('add', '-A');
    writeFileSync(join(dir, 'a.png'), 'now');
    writeFileSync(join(dir, 'unknown.png'), 'unknown');
    const read = async (s: VersionSource, path: string) => { const d = await s.readBytes(path); return d && Buffer.from(d).toString(); };
    source = new VersionSource(dir, undefined, ['HEAD']);
    await source.update();
    assert.equal(await read(source, '/a.png'), 'old');
    // Added later: this version did not have it. Never added to git: the one on disk is all there is.
    assert.equal(await read(source, '/later.png'), undefined);
    assert.equal(await read(source, '/unknown.png'), 'unknown');
    source.dispose();
    source = new VersionSource(dir, undefined, ['']);
    await source.update();
    assert.equal(await read(source, '/a.png'), 'staged');
  } finally {
    source?.dispose();
    // Windows keeps the folder of a program until it has ended, which takes a moment after it is stopped.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

const cell = (x: number, y: number, tile: number, more = '') => `  cell {\n    x: ${x}\n    y: ${y}\n    tile: ${tile}\n${more}  }\n`;
const map = (cells: string, id = 'ground') => `tile_set: "/a.tilesource"\nlayers {\n  id: "${id}"\n  z: 0.0\n${cells}}\n`;

test('tile maps: cells of both sides are kept, and neighbours in conflict are one choice', () => {
  const base = map(cell(0, 0, 1) + cell(1, 0, 1) + cell(9, 9, 1));
  const ours = map(cell(0, 0, 2) + cell(1, 0, 2) + cell(5, 5, 7) + cell(9, 9, 3));
  const theirs = map(cell(0, 0, 4) + cell(1, 0, 1, '    h_flip: 1\n') + cell(6, 5, 8));
  const open = merge('tilemap', base, ours, theirs);
  assert.deepEqual(titles(open), ['ground / tiles at 0, 0', 'ground / tiles at 9, 9']);
  assert.deepEqual(open.conflicts[0].tiles, ['c:ground/0,0', 'c:ground/1,0']);
  assert.deepEqual(open.conflicts[0].details[1], { label: '1, 0', base: 'tile 2', ours: 'tile 3', theirs: 'tile 2, flipped x' });
  const { text } = merge('tilemap', base, ours, theirs, { [open.conflicts[0].id]: 'theirs', [open.conflicts[1].id]: 'ours' });
  assert.ok(sameContent('tilemap', text, map(cell(0, 0, 4) + cell(1, 0, 1, '    h_flip: 1\n') + cell(5, 5, 7) + cell(6, 5, 8) + cell(9, 9, 3))), text);
});

const source = (groups: string[], hulls: string[], points = '') => `image: "/a.png"\ntile_width: 16\ntile_height: 16\n${hulls.map(g => `convex_hulls {\n  index: 0\n  count: 0\n  collision_group: "${g}"\n}\n`).join('')}${points}${groups.map(g => `collision_groups: "${g}"\n`).join('')}`;

test('tile sources: groups belong to tiles by their order', () => {
  const m = merge('tilesource', source(['a'], ['a', '', '']), source(['a', 'b'], ['a', 'b', '', '', 'b'], 'convex_hull_points: 1.0\n'), source(['a', 'c'], ['c', 'c', ''], 'convex_hull_points: 2.0\n'));
  assert.deepEqual(titles(m), ['tiles at 1']);
  assert.deepEqual(m.conflicts[0].tiles, ['g:1']);
  assert.ok(sameContent('tilesource', m.text, source(['a', 'b', 'c'], ['c', 'b', '', '', 'b'], 'convex_hull_points: 1.0\n')), m.text);
  assert.deepEqual(merge('tilesource', source([], ['a', 'a']), source([], ['a']), source([], ['a', 'b'])).conflicts.length, 1);
});

test('TexturePacker atlases: animations merge one by one', () => {
  const atlas = (...list: [string, string[], number][]) => `file: "/a.tpinfo"\n${list.map(([id, images, fps]) => `animations {\n  id: "${id}"\n${images.map(i => `  images: "${i}"\n`).join('')}  fps: ${fps}\n}\n`).join('')}`;
  const base = atlas(['run', ['1', '2'], 30]);
  const m = merge('tpatlas', base, atlas(['run', ['1', '2', '3'], 30], ['ours', ['1'], 30]), atlas(['run', ['1', '2'], 12], ['theirs', ['2'], 30]));
  assert.deepEqual(m.conflicts, []);
  assert.ok(sameContent('tpatlas', m.text, atlas(['run', ['1', '2', '3'], 12], ['ours', ['1'], 30], ['theirs', ['2'], 30])), m.text);
  assert.deepEqual(titles(merge('tpatlas', base, atlas(['run', ['2'], 30]), atlas(['run', ['1'], 30]))), ['run']);
});

const settings = (lines: string) => `[project]\ntitle = Game\n${lines}\n[display]\nwidth = 640\nheight = 480\n`;
const lib = (name: string, v: string, token = '') => `https://git.example.com/team/${name}/-/archive/${v}/${name}-${v}.zip${token}`;
const deps = (...list: string[]) => settings(list.map((l, i) => `dependencies#${i} = ${l}`).join('\n'));

test('game.project: settings of both sides come together, other lines stay', () => {
  const base = settings('version = 1');
  const m = merge('project', base, base.replace('width = 640', 'width  =  800'), base.replace('version = 1', 'version = 2') + 'fullscreen = 1\n\n[sound]\ngain = 0.5\n');
  assert.deepEqual(m.conflicts, []);
  assert.equal(m.text, settings('version = 2').replace('width = 640', 'width  =  800') + 'fullscreen = 1\n\n[sound]\ngain = 0.5\n');
});

test('game.project: a setting that both sides changed needs a choice', () => {
  const base = settings('version = 1');
  const args = ['project', base, base.replace('640', '800'), base.replace('640', '1024').replace('height = 480\n', '')] as const;
  const open = merge(...args);
  assert.deepEqual(open.conflicts.map(c => [c.title, c.details]), [['display / width', [{ label: '', base: '640', ours: '800', theirs: '1024' }]]]);
  assert.ok(!open.text.includes('height'));
  assert.match(merge(...args, { [open.conflicts[0].id]: 'theirs' }).text, /width = 1024/);
  assert.match(open.text, /width = 800/);
});

test('game.project: libraries are merged one by one, whatever their numbers', () => {
  const m = merge('project', deps(lib('a', '1.0'), lib('b', '1.0'), lib('c', '1.0')), deps(lib('a', '1.1'), lib('b', '1.0'), lib('c', '1.0'), lib('mine', '3')), deps(lib('a', '1.0'), lib('c', '2.0'), lib('theirs', '4')));
  assert.deepEqual(m.conflicts, []);
  assert.equal(m.text, deps(lib('a', '1.1'), lib('c', '2.0'), lib('mine', '3'), lib('theirs', '4')));
});

test('game.project: one library in two versions is one question, without the token', () => {
  const secret = '?private_token=verysecret';
  const args = ['project', deps(lib('a', '1.0', secret)), deps(lib('a', '1.1', secret)), deps(lib('a', '1.2', secret))] as const;
  const open = merge(...args);
  assert.deepEqual(open.conflicts.map(c => [c.title, c.details]), [['git.example.com/team/a', [{ label: 'version', base: '1.0', ours: '1.1', theirs: '1.2' }]]]);
  assert.ok(!JSON.stringify(open.conflicts).includes('verysecret'));
  assert.equal(merge(...args, { [open.conflicts[0].id]: 'theirs' }).text, deps(lib('a', '1.2', secret)));
});

test('game.project: empty values, Windows line ends and one line of libraries', () => {
  const base = settings('version = 1');
  assert.equal(merge('project', base, base.replace('640', '641'), base.replace('title = Game', 'title = ')).text, base.replace('640', '641').replace('title = Game', 'title = '));
  const crlf = (s: string) => s.replace(/\n/g, '\r\n');
  assert.equal(merge('project', crlf(base), crlf(base.replace('640', '641')), crlf(base.replace('480', '481'))).text, crlf(base.replace('640', '641').replace('480', '481')));
  const one = (...l: string[]) => settings(`dependencies = ${l.join(',')}`);
  const m = merge('project', one(lib('a', '1')), one(lib('a', '1'), lib('b', '1')), one(lib('a', '2')));
  assert.deepEqual(m.conflicts, []);
  assert.equal(m.text, one(lib('a', '2'), lib('b', '1')));
  assert.ok(sameContent('project', base, crlf(base).replace('width = 640', 'width=640')));
  assert.ok(!sameContent('project', base, base.replace('640', '641')));
});

test('materials merge constant by constant', () => {
  const constant = (name: string, x: number) => `fragment_constants {\n  name: "${name}"\n  type: CONSTANT_TYPE_USER\n  value {\n    x: ${x}.0\n  }\n}\n`;
  const file = (a: number, b: number, more = '') => `name: "m"\nvertex_program: "/a.vp"\nfragment_program: "/a.fp"\n${constant('a', a)}${constant('b', b)}${more}`;
  const m = merge('material', file(1, 1), file(2, 1), file(1, 3, constant('c', 5)));
  assert.deepEqual(m.conflicts, []);
  assert.equal(m.text, file(2, 3, constant('c', 5)));
  const open = merge('material', file(1, 1), file(2, 1), file(3, 1));
  assert.equal(open.conflicts.length, 1);
  assert.match(open.conflicts[0].details[0].label, /a/);
});

test('a node added on top stays on top when the other side moves nodes', () => {
  const file = (...ids: string[]) => ids.map(id => `nodes {\n  type: TYPE_BOX\n  id: "${id}"\n}\n`).join('');
  const base = file('plate', 'header', 'label', 'icon', 'arrow');
  const added = file('plate', 'header', 'label', 'icon', 'arrow', 'cross', 'cross/button');
  const moved = file('plate', 'icon', 'arrow', 'header', 'label');
  const wanted = file('plate', 'icon', 'arrow', 'header', 'label', 'cross', 'cross/button');
  for (const [l, r] of [[added, moved], [moved, added]]) {
    const m = merge('gui', base, l, r);
    assert.deepEqual(m.conflicts, []);
    assert.equal(m.text, wanted);
  }
  // In the middle it stays with its neighbour.
  assert.equal(merge('gui', base, file('plate', 'new', 'header', 'label', 'icon', 'arrow'), moved).text, file('plate', 'new', 'icon', 'arrow', 'header', 'label'));
});
