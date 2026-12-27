import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hull, inFrame, Rect, surrounds, touches } from '../src/core/frame';

const box = (x: number, y: number, w: number, h: number) => hull([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const frame: Rect = [0, 0, 10, 10];

test('a frame takes what it touches', () => {
  assert.ok(touches(box(8, 8, 5, 5), frame));
  assert.ok(!touches(box(11, 0, 5, 5), frame));
  // The corner of a turned square is close, its bounds even overlap.
  const turned = hull([[16, 6], [26, 16], [16, 26], [6, 16]]);
  assert.ok(!touches(turned, frame));
  assert.ok(touches(hull([[14, 4], [24, 14], [14, 24], [4, 14]]), frame));
});
test('points and lines count, too', () => {
  assert.ok(touches(hull([[5, 5]]), frame));
  assert.ok(touches(hull([[-5, 5], [15, 6]]), frame));
  assert.ok(!touches(hull([[-5, 4], [4, 15]]), [0, 0, 1, 1]));
});
test('a background is around the frame, not in it', () => {
  assert.ok(surrounds(box(-5, -5, 50, 50), frame));
  assert.ok(!surrounds(box(5, 5, 50, 50), frame));
  assert.ok(inFrame(box(1, 1, 2, 2), frame));
  assert.ok(!inFrame(box(1, 1, 20, 2), frame));
});
test('an outline has no inner points', () => assert.equal(hull([[0, 0], [4, 0], [4, 4], [0, 4], [2, 2], [2, 0]]).length, 4));
