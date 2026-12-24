import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { STRENGTH_LEVELS, ignoreRules, rulesIgnored, strengthLevel } from '../src/lib/passwordStrength';
import { roomPasswordOk } from '../src/lib/chatRoomSettings';
import { genRoomPassphrase } from '../src/lib/roomPassphrase';

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
const useStorage = (value: unknown) => Object.defineProperty(globalThis, 'localStorage', { value, configurable: true });
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'localStorage', original);
  else Reflect.deleteProperty(globalThis, 'localStorage');
});

test('longer and more varied passwords climb the levels', () => {
  const levels = ['1234', 'Modrá žába 42', 'Tr0ub4dor&3xyz', 'k9$Lm2!vQx7#pZ', 'Lantern-Orchard-Granite47-Meadow-Harbor-Violet-Timber-Canyon'].map((p) => strengthLevel(p, false));
  assert.deepEqual(levels, [...levels].sort((a, b) => a - b));
  assert.equal(levels[0], 1);
  assert.equal(levels.at(-1), STRENGTH_LEVELS);
});

test('the meter never praises a password the form refuses', () => {
  for (const password of ['1234', 'k9$Lm2!vQx7#pZ', genRoomPassphrase()]) assert.ok(strengthLevel(password, true) <= 3, password);
  const passphrase = genRoomPassphrase();
  assert.ok(roomPasswordOk(passphrase, 'chat-7f3a'));
  assert.ok(strengthLevel(passphrase, false) >= 4);
});

test('every level has a label', () => {
  const en = JSON.parse(readFileSync('src/locales/en.json', 'utf8'));
  for (let level = 1; level <= STRENGTH_LEVELS; level++) assert.ok(en[`common.strength.${level}`]);
});

test('ignoring the rules is off by default, remembered, and can be undone', () => {
  const data = new Map<string, string>();
  useStorage({ getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } });
  assert.equal(rulesIgnored(), false);
  ignoreRules(true);
  assert.equal(rulesIgnored(), true);
  ignoreRules(false);
  assert.equal(rulesIgnored(), false);
  assert.equal(data.size, 0);
});

test('blocked storage keeps the rules on', () => {
  const blocked = () => { throw new Error('blocked'); };
  useStorage({ getItem: blocked, setItem: blocked, removeItem: blocked });
  assert.doesNotThrow(() => ignoreRules(true));
  assert.equal(rulesIgnored(), false);
});
