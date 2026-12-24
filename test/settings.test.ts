import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../src/core/compare';
import { describeSettings, setSetting, settingNodes, splitList } from '../src/core/settings';
import { hideSecrets } from '../src/host/build';

const META = `[]
group-order = Main,Runtime
[project]
help = general
group = Main
title.type = string
title.default = unnamed
dependencies.type = string_array
[display]
group = Runtime
width.type = integer
width.default = 960
width.minimum = 1
high_dpi.type = bool
high_dpi.default = 0
profiles.type = resource
profiles.filter = display_profiles
profiles.default = /builtins/a.display_profilesc
icon.type = resource
icon.preserve-extension = 1
level.type = string
level.default = 1
level.options = 0:DEBUG = 0,1:INFO
old.type = bool
old.deprecated = 1
`;
const FILE = `[project]
title = Game
dependencies#0 = https://a/x.zip
dependencies#1 = https://b/y.zip

[display]
width = 1136
profiles = /r.display_profilesc

[mine]
flag = 1

`;
const find = (text: string, id: string) => describeSettings(text, [META]).groups.flatMap(g => g.categories).flatMap(c => c.settings).find(s => `${s.category}.${s.key}` === id)!;

test('settings are described by Defold and by extensions', () => {
  const form = describeSettings(FILE, [META, '[druid]\ngroup = Runtime\ninput.default = text\n']);
  assert.deepEqual(form.groups.map(g => [g.title, g.categories.map(c => c.name)]), [['Main', ['project']], ['Runtime', ['display', 'druid']], ['Other', ['mine']]]);
  assert.deepEqual([find(FILE, 'display.width').value, find(FILE, 'display.width').def], ['1136', '960']);
  assert.deepEqual(find(FILE, 'project.dependencies').value, ['https://a/x.zip', 'https://b/y.zip']);
  assert.deepEqual([find(FILE, 'display.profiles').value, find(FILE, 'display.profiles').def], ['/r.display_profiles', '/builtins/a.display_profiles']);
  assert.deepEqual(find(FILE, 'display.level').options, [['0', 'DEBUG = 0'], ['1', 'INFO']]);
  assert.equal(find(FILE, 'display.old'), undefined);
  assert.ok(find(FILE, 'mine.flag').unknown);
  assert.match(find(FILE.replace('1136', '0'), 'display.width').problem!, /lowest/);
  assert.match(find(FILE.replace('1136', 'wide'), 'display.width').problem!, /whole number/);
  assert.deepEqual(describeSettings('x\n[a]\nb = 1\nrubbish\n', []).problems, ['Line 1 cannot be read.', 'Line 4 cannot be read.']);
});

test('a setting changes only its own line', () => {
  const set = (c: string, k: string, v: string | string[] | null, text = FILE) => setSetting(text, c, k, v, [META]);
  assert.equal(set('display', 'width', '800'), FILE.replace('1136', '800'));
  assert.equal(set('display', 'high_dpi', '1'), FILE.replace('profilesc\n', 'profilesc\nhigh_dpi = 1\n'));
  assert.equal(set('display', 'profiles', '/q.display_profiles'), FILE.replace('/r.', '/q.'));
  assert.equal(set('display', 'icon', '/i.png'), FILE.replace('profilesc\n', 'profilesc\nicon = /i.png\n'));
  // The default is stored by leaving the line out, and an empty category goes too.
  assert.equal(set('display', 'width', '960'), FILE.replace('width = 1136\n', ''));
  assert.equal(set('mine', 'flag', null), FILE.replace('\n[mine]\nflag = 1\n\n', ''));
  assert.equal(set('project', 'title', null, '[project]\ntitle = a\n\n[b]\nc = 1\n'), '[b]\nc = 1\n');
  assert.equal(set('new', 'a.b', 'x'), FILE.trimEnd() + '\n\n[new]\na.b = x\n');
  assert.equal(set('new', 'a', 'x', ''), '[new]\na = x\n');
  assert.equal(set('display', 'width', '5', FILE.replaceAll('\n', '\r\n')), FILE.replace('1136', '5').replaceAll('\n', '\r\n'));
  assert.throws(() => set('project', 'title', 'a\n[b]'), /one line/);
});

test('lists keep the way they are written', () => {
  const set = (v: string[], text = FILE) => setSetting(text, 'project', 'dependencies', v, [META]);
  const [a, b, c] = ['https://a/x.zip', 'https://b/y.zip', 'https://c/z,1.zip'];
  assert.equal(set([a, b, c]), FILE.replace('y.zip\n', `y.zip\ndependencies#2 = ${c}\n`));
  assert.equal(set([b]), FILE.replace(`dependencies#0 = ${a}\ndependencies#1 = ${b}`, `dependencies#0 = ${b}`));
  assert.equal(set([]), FILE.replace(/dependencies.*\n/g, ''));
  const one = `[project]\ndependencies = ${a},${b}\n`;
  assert.equal(set([a, c], one), `[project]\ndependencies = ${a},"${c}"\n`);
  assert.deepEqual(find(set([a, c], one), 'project.dependencies').value, [a, c]);
  assert.deepEqual(splitList('a, "b,\\"c", ,d,'), ['a', 'b,"c', 'd']);
});

test('two versions of the settings are compared by setting', () => {
  const nodes = (t: string) => settingNodes(describeSettings(t, [META]));
  assert.deepEqual(compare(nodes(FILE), nodes(setSetting(FILE.replace('1136', '1'), 'display', 'high_dpi', '1', [META]))).after, { 'display.width': 'changed', 'display.high_dpi': 'added' });
});

test('secrets of private libraries are not shown', () => {
  assert.equal(hideSecrets("HTTP 401 https://u:pw@git.x/a.zip?private_token=abc-1&x=2 'q'"), "HTTP 401 https://…@git.x/a.zip?private_token=…&x=2 'q'");
});
