import assert from 'node:assert/strict';
import { test } from 'node:test';
import { places, uncut } from '../src/core/log';

const found = (text: string) => places(text).map(p => [text.slice(p.start, p.end), p.path, p.line]);

test('places in the log', () => {
  assert.deepEqual(found("ERROR:SCRIPT: main/hero.script:2: attempt to index field 'x' (a nil value)"), [['main/hero.script:2', 'main/hero.script', 2]]);
  assert.deepEqual(found('\tmain/hero.script:10: in function <main/util-2.lua:3>'), [['main/hero.script:10', 'main/hero.script', 10], ['main/util-2.lua:3', 'main/util-2.lua', 3]]);
  assert.deepEqual(found('ERROR /main/герой.gui_script:7 unexpected symbol'), [['/main/герой.gui_script:7', '/main/герой.gui_script', 7]]);
  assert.deepEqual(found('...els/forest/boss.script:12: x'), [['...els/forest/boss.script:12', '...els/forest/boss.script', 12]]);
  for (const none of ['http://phone.local:8001/a.lua:3', 'ws://127.0.0.1:17815/rmt', '192.168.1.2:8001', '[C]:-1: in function', 'main:/hero#script', 'main/hero.script', 'hero.script:0']) assert.deepEqual(found(none), [], none);
});

test('paths that Lua has cut', () => {
  const files = ['/levels/forest/boss.script', '/levels/cave/boss.script'];
  assert.equal(uncut('...els/forest/boss.script', files), '/levels/forest/boss.script');
  assert.equal(uncut('.../boss.script', files), undefined);
  assert.equal(uncut('forest/boss.script', files), undefined);
});
