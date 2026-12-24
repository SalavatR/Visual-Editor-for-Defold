// Compares our order of ids with the one of Defold's own Clojure: node dist/test/order-check.js <its output>
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mapOrder } from '../src/core/gui';
for (const line of readFileSync(process.argv[2], 'utf8').trim().split('\n')) {
  const want = line.split(',');
  const all = ['transition_screen', 'preloading_screen', 'liveupdate_loading_view', '', ...Array.from({ length: 700 }, (_, i) => `obj_${i}${i % 2 ? 'é' : ''}`)].slice(0, want.length);
  assert.deepEqual([...mapOrder(all).keys()], want);
  console.log(want.length, 'ids: the same order');
}
