import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callLayout, type Rect, type StageShape } from '../src/lib/callLayout';

const shape = (over: Partial<StageShape>): StageShape => ({ w: 740, h: 560, count: 2, main: null, max: 420, side: 160, over: false, ...over });
const inside = (r: Rect, w: number, h: number) => r.x >= -1 && r.y >= -1 && r.x + r.w <= w + 1 && r.y + r.h <= h + 1;
const apart = (a: Rect, b: Rect) => a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;

test('every tile stays on the stage and apart from the others, from one person to sixteen', () => {
  for (const [w, h] of [[740, 560], [360, 520], [288, 260], [1100, 700]]) {
    for (let count = 1; count <= 17; count++) {
      for (const main of [null, 0, count - 1]) {
        const rects = callLayout(shape({ w, h, count, main, side: w < 480 ? 96 : 160 }));
        assert.equal(rects.length, count);
        for (const [i, r] of rects.entries()) {
          assert.ok(r.w > 0 && r.h > 0 && inside(r, w, h), `${w}x${h} ${count} ${main} ${i} ${JSON.stringify(r)}`);
          for (const other of rects.slice(i + 1)) assert.ok(apart(r, other), `${w}x${h} ${count} ${main}`);
        }
      }
    }
  }
});

test('one other person fills the stage and I stand in the corner', () => {
  const [me, them] = callLayout(shape({ main: 1, over: true }));
  assert.deepEqual(them, { x: 0, y: 0, w: 740, h: 560 });
  assert.deepEqual(me, { x: 568, y: 448, w: 160, h: 100 });
});

test('a shared screen is not covered by the people beside it', () => {
  for (const [w, h] of [[740, 560], [1100, 500]]) {
    const rects = callLayout(shape({ w, h, count: 3, main: 1 }));
    assert.ok(apart(rects[1], rects[0]) && apart(rects[1], rects[2]));
    assert.ok(rects[1].w * rects[1].h > (w * h) / 2);
  }
});

test('the order of the tiles is the order of the people, whoever is large', () => {
  const large = (main: number) => callLayout(shape({ count: 4, main })).map((r) => r.w > 300);
  assert.deepEqual(large(0), [true, false, false, false]);
  assert.deepEqual(large(2), [false, false, true, false]);
});

test('a stage without a size draws nothing', () => {
  assert.deepEqual(callLayout(shape({ w: 0 })), []);
});
