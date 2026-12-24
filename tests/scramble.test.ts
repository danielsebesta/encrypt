import { test } from 'node:test';
import assert from 'node:assert/strict';
import { burnFrame, scrambleTail, sealFrame } from '../src/lib/scramble';

test('a sealing frame starts as the plain text and ends as the target', () => {
  const plain = 'Party at 8 🎉';
  const link = 'https://encrypt.click/u#abcdef';
  assert.equal(sealFrame(plain, link, -0.5), plain);
  assert.equal(sealFrame(plain, link, 0), plain);
  assert.equal(sealFrame(plain, link, 1), link);
  assert.equal(sealFrame('a much longer plain text than the target', 'short', 1), 'short');
});

test('halfway through, the target has arrived on the left only', () => {
  const plain = 'a'.repeat(40);
  const frame = sealFrame(plain, 'B'.repeat(40), 0.5);
  assert.equal(frame.length, 40);
  assert.match(frame, /^B+[^aB]{8}a+$/);
});

test('burning starts whole, shrinks and ends empty', () => {
  const text = 'a'.repeat(30);
  assert.equal(burnFrame(text, 0), text);
  assert.match(burnFrame(text, 0.5), /^a{11}[^a]{8}$/);
  assert.equal(burnFrame(text, 1), '');
});

test('scrambling keeps the resolved part and the line breaks', () => {
  const out = scrambleTail('ab\ncd', 1, 5);
  assert.equal(out.length, 5);
  assert.equal(out[0], 'a');
  assert.equal(out[2], '\n');
});
