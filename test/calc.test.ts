import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculation } from '../src/core/calc';

test('numbers and calculations', () => {
  for (const [text, value] of [['10', 10], ['1,5', 1.5], ['-3', -3], ['.5', 0.5], ['1e3', 1000], ['10*2', 20], ['2 + 3 * 4', 14], ['(2+3)*4', 20], ['10/4', 2.5], ['10-2-3', 5], ['-(1+2)', -3], ['2*-3', -6], ['0.1+0.2', 0.3]] as const) {
    const c = calculation(text);
    assert.deepEqual([text, c?.relative, c?.of(99)], [text, false, value]);
  }
});
test('changes start from the present value', () => {
  for (const [text, value] of [['+=10', 15], ['-=2', 3], ['*=2', 10], ['/=2', 2.5], [' += 2*3', 11], ['+=-1', 4]] as const) {
    const c = calculation(text);
    assert.deepEqual([text, c?.relative, c?.of(5)], [text, true, value]);
  }
});
test('anything else is no number', () => {
  for (const text of ['', ' ', 'abc', '10*', '(1', '1)', '1 2', '1/0', '/=0', '+=', '1..2', 'alert(1)']) assert.equal(calculation(text), undefined, text);
});
