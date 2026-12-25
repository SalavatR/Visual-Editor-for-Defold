import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Changed } from '../src/core/paths';
import type { ToWebview } from '../src/core/protocol';
import { Resources } from '../src/core/resources';
import { EditorSession } from '../src/host/session';

const files: Record<string, string> = {
  '/main/a.go': 'components {\n  id: "s"\n  component: "/main/a.script"\n}\nembedded_components {\n  id: "sprite"\n  type: "sprite"\n  data: "default_animation: \\"hero\\"\\ntextures {\\n  sampler: \\"t\\"\\n  texture: \\"/main/a.atlas\\"\\n}\\n"\n}\n',
  '/main/a.script': 'go.property("speed", 1)',
  '/main/a.atlas': 'images {\n  image: "/main/hero.png"\n}\n',
};
function open() {
  const now = { ...files };
  const source = { readText: async (p: string) => now[p], readBytes: async (p: string) => (now[p] === undefined ? undefined : new TextEncoder().encode(now[p])) };
  const res = new Resources(source);
  const sent: ToWebview[] = [];
  const session = new EditorSession({ getText: () => now['/main/a.go'], setText: async () => {}, post: m => void sent.push(m), pickResource: async () => undefined, pickResources: async () => [], openResource: () => {}, resourceUri: p => p }, res, '/main/a.go', 'go');
  const scenes = () => sent.splice(0).filter(m => m.type === 'scene').length;
  return { now, res, session, scenes, sent };
}

test('only files that were asked for count as used', async () => {
  const { res, session } = open();
  await session.refresh();
  for (const p of ['/main/a.script', '/main/a.atlas', '/main/A.atlas', '/main']) assert.ok(res.uses(p), p);
  assert.deepEqual(['/main', '/Main', '/main/a.atlas', '/mai'].map(p => res.holds(p)), [true, true, false, false]);
  for (const p of ['/main/b.lua', '/main/hero.png', '/mai', '/other']) assert.ok(!res.uses(p), p);
  // The page loads images by itself.
  await session.handle({ type: 'bytes', path: '/main/hero.png' });
  assert.ok(res.uses('/main/hero.png'));
});

test('a missing file is used, too: it may appear later', async () => {
  const { now, res, session, scenes } = open();
  delete now['/main/a.atlas'];
  await session.refresh();
  assert.ok(res.uses('/main/a.atlas'));
  now['/main/a.atlas'] = files['/main/a.atlas'];
  res.invalidate('/main/a.atlas');
  await session.refresh(true);
  assert.equal(scenes(), 2);
  assert.ok(!session.nodes.some(n => n.error));
});

test('a deleted folder takes its files along', async () => {
  const { now, res, session } = open();
  await session.refresh();
  delete now['/main/a.atlas'];
  res.invalidate('/main');
  await session.refresh(true);
  assert.match(session.nodes[1].error!, /File not found/);
});

test('the same scene is not sent again, unless the page needs it', async () => {
  const { now, res, session, scenes } = open();
  await session.refresh();
  assert.equal(scenes(), 1);
  now['/main/a.script'] += '\n-- more';
  res.invalidate('/main/a.script');
  await session.refresh(true);
  assert.equal(scenes(), 0);
  session.forget();
  await session.refresh(true);
  assert.equal(scenes(), 1);
  // A page that starts over is not left empty by a change that overtakes its request.
  await Promise.all([session.refresh(), session.refresh(true)]);
  assert.equal(scenes(), 1);
  now['/main/a.atlas'] = files['/main/a.atlas'].replace('hero.png', 'other.png');
  res.invalidate('/main/a.atlas');
  await session.refresh(true);
  assert.equal(scenes(), 1);
});

test('the page learns which files changed', async () => {
  const { session, sent } = open();
  session.forget(['/main/hero.png']);
  session.forget();
  assert.deepEqual(sent, [{ type: 'forget', paths: ['/main/hero.png'] }, { type: 'forget' }]);
});

test('a changed file only makes its own copies out of date', () => {
  const one = new Changed(['/main/hero.png']);
  for (const k of ['/main/hero.png', '/main/hero.png#nearest#flip', '/main/hero.png|false||', '/main/Hero.png', 'main/hero.png', '/main/./hero.png']) assert.ok(one.has(k), k);
  for (const k of ['/main/hero.png2', '/main/hero.pn', '/main/other.png', '/main', '/x/main/hero.png', '']) assert.ok(!one.has(k), k);
  assert.ok(new Changed(['/main']).has('/main/hero.png#flip'));
  assert.ok(one.any('jpg', 'png') && !one.any('vp', 'fp'));
  const all = new Changed();
  assert.ok(all.has('/anything') && all.any('vp'));
  const none = new Changed([]);
  assert.ok(!none.has('/anything') && !none.any('png'));
});
