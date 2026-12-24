// Things that happen while something else is still going on.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Resources } from '../src/core/resources';
import { JavaHelper, Launch } from '../src/host/javaHelper';
import type { DefoldInstall } from '../src/host/defold';
import { EditorSession } from '../src/host/session';

test('a helper that is stopped while it starts does not start any more, and the next one does', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'helper-'));
  const steps: (() => void)[] = [];
  class Helper extends JavaHelper {
    protected prepare(): Promise<Launch> {
      return new Promise(done => steps.push(() => done({ main: 'M', args: [], options: [], classPath: [] })));
    }
    ask() {
      return this.request(['x']);
    }
  }
  // There is no such program, so a start that goes on is seen by its error.
  const helper = new Helper({ java: join(dir, 'missing'), jar: 'j' } as DefoldInstall, dir, 'c', 'The helper');
  try {
    const first = assert.rejects(helper.ask(), /^Error: stopped$/);
    helper.reset();
    const second = assert.rejects(helper.ask(), /The helper stopped unexpectedly/);
    steps.forEach(go => go());
    await Promise.all([first, second]);
  } finally {
    helper.dispose();
    await rm(dir, { recursive: true, force: true });
  }
  assert.ok(!existsSync(dir));
});

/** A session over one text, in which `meanwhile` types something as soon as other files are read. */
function typing(path: string, ext: string, before: string, host: object) {
  const now = { text: before };
  const res = new Resources({ readText: async () => undefined, readBytes: async () => undefined });
  const errors: string[] = [];
  const session = new EditorSession({
    getText: () => now.text, setText: async t => void (now.text = t), post: m => void (m.type === 'error' && errors.push(m.message)),
    pickResource: async () => undefined, pickResources: async () => [], openResource: () => {}, resourceUri: p => p, ...host,
  }, res, path, ext);
  return { now, session, errors };
}

test('text typed while a setting is worked on is kept', async () => {
  let typed = false;
  const s = typing('/game.project', 'project', '[project]\ntitle = a\n', {
    settings: {
      meta: async () => {
        if (!typed) s.now.text = s.now.text.replace('title = a', 'title = typed');
        typed = true;
        return [];
      },
      fetched: async () => ({}),
    },
  });
  await s.session.handle({ type: 'setting', category: 'display', key: 'width', value: '100' });
  assert.deepEqual(s.errors, []);
  assert.match(s.now.text, /title = typed/);
  assert.match(s.now.text, /width = 100/);
});

test('text typed while Defold changes an app manifest is kept', async () => {
  let asked = 0;
  const s = typing('/a.appmanifest', 'appmanifest', 'one\n', {
    manifest: async (text: string, change?: { value: string }) => {
      if (change && !asked++) s.now.text += 'typed\n';
      return { fields: [], text: change ? `${text}${change.value}\n` : text };
    },
  });
  await s.session.handle({ type: 'edit', ops: [{ op: 'set', path: [], names: ['x'], value: 'set' }] });
  assert.deepEqual(s.errors, []);
  assert.equal(s.now.text, 'one\ntyped\nset\n');
});
