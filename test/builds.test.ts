import test from 'node:test';
import assert from 'node:assert/strict';
import { addSet, checkBuilds, parseBuilds, resolveSet, setsFromMakefile } from '../src/core/builds';

const files = ['/game.project.web', '/game.project.debug', '/game.project.release', '/stores/a.project'];
const exists = (p: string) => files.includes(p);
const text = `# comment
[web]
use = game.project.web
html5.title = Web

[web debug]
use = web, game.project.debug
use = /stores/a.project
project.revision = \${REVISION:-dev}
project.title = \${TITLE}

[release]
use = web debug, game.project.release, web
`;
const names = (r: ReturnType<typeof resolveSet>) => r.layers.map(l => ('path' in l ? l.path : `[${l.set}]`));

test('sets use files and other sets in order', () => {
  const r = resolveSet(text, 'web debug', exists, { TITLE: 'A\n[x]' });
  assert.deepEqual(names(r), ['/game.project.web', '[web]', '/game.project.debug', '/stores/a.project', '[web debug]']);
  assert.deepEqual(r.layers[4], { set: 'web debug', text: '[project]\nrevision = dev\ntitle = A [x]\n' });
  assert.deepEqual(r.problems, []);
  // What is used twice counts where it comes last.
  assert.deepEqual(names(resolveSet(text, 'release', exists, { TITLE: 'A' })), ['/game.project.debug', '/stores/a.project', '[web debug]', '/game.project.release', '/game.project.web', '[web]']);
  assert.match(resolveSet(text, 'web debug', exists).problems[0].message, /TITLE is not set/);
  assert.deepEqual(checkBuilds(text, exists), []);
});

test('mistakes in game.builds name their place', () => {
  const wrong = 'title = x\n[a]\nuse = b, gone.project\nnodot = 1\nnonsense\n[b]\nuse = a, ../x.project\n[a]\n';
  assert.deepEqual(checkBuilds(wrong, exists).map(p => `${p.line}: ${p.message}`), [
    '0: This belongs to no set. Start one with [name]',
    '2: There is no set and no file named gone.project',
    '2: b uses itself through a',
    '3: Unknown key nodot. Settings are written with their category, such as project.title',
    '4: Expected [name], use = …, or a setting such as project.title = …',
    '6: a uses itself through b',
    '6: ../x.project is outside of the project',
    '7: There are two sets named a',
  ]);
  const p = checkBuilds(wrong, exists).find(p => p.message.includes('gone'))!;
  assert.equal(wrong.split('\n')[2].slice(p.start, p.end), 'gone.project');
});

test('a list of files becomes a set', () => {
  const next = addSet(text, 'store', ['/stores/a.project', '/game.project.web']);
  assert.ok(next.startsWith(text.trimEnd()));
  assert.deepEqual(names(resolveSet(next, 'store', exists)), ['/stores/a.project', '/game.project.web']);
  assert.throws(() => addSet(text, 'web', []), /already/);
  assert.equal(addSet('', 'x', ['/a.project']), '[x]\nuse = a.project\n');
});

test('sets come out of a Makefile', () => {
  const make = `BOB := java -jar bob.jar
web: deps
\t@echo x > game.project.tmp
\t$(BOB) --settings game.project \\
\t  --settings game.project.web --settings "game.project.debug" \\
\t  --settings game.project.tmp build
webapk:
\tjava --settings=game.project --settings=game.project.web --settings=game.project.debug build
both:
\tbob --settings game.project.web build && bob --settings ./game.project.release build
other:
\tbob --settings $(X) build
`;
  const r = setsFromMakefile(make, exists);
  assert.deepEqual(r.absent, ['game.project.tmp']);
  assert.match(r.text, /^# Left out.*: game\.project\.tmp\./);
  assert.equal(r.text.slice(r.text.indexOf('# Also')), '# Also: webapk\n[web]\nuse = game.project.web, game.project.debug\n\n[both]\nuse = game.project.web\n\n[both 2]\nuse = game.project.release\n');
  assert.equal(parseBuilds(r.text).sets.length, r.count);
});
