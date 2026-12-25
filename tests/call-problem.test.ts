import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mediaProblem } from '../src/lib/callProblem';

const dict = JSON.parse(readFileSync(new URL('../src/locales/en.json', import.meta.url), 'utf8')) as Record<string, string>;
const problem = (name: string, source: 'microphone' | 'camera' | 'screen', message = '') => mediaProblem(Object.assign(new Error(message), { name }), source);

test('every way a device refuses has words of its own', () => {
  for (const source of ['microphone', 'camera'] as const) {
    const keys = ['NotAllowedError', 'NotFoundError', 'NotReadableError'].map((name) => problem(name, source));
    assert.equal(new Set(keys).size, 3);
    for (const key of keys) assert.ok(dict[key], key);
  }
  assert.ok(dict[problem('NotReadableError', 'screen')]);
  assert.ok(dict[mediaProblem(undefined, 'camera')]);
});

test('closing the window that asks which screen to share is not an error', () => {
  assert.equal(problem('NotAllowedError', 'screen', 'Permission denied by user'), '');
  assert.equal(problem('NotAllowedError', 'screen'), '');
  assert.equal(problem('NotAllowedError', 'screen', 'Permission denied by system'), 'chat.callScreenPermissionDenied');
});
