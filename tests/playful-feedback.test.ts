import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { playSound, setSounds, soundsOn } from '../src/lib/sounds';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('sounds stay off until someone turns them on', () => {
  const store = new Map<string, string>();
  let contexts = 0;
  Object.assign(globalThis, {
    localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) },
    AudioContext: class { constructor() { contexts++; throw new Error('no audio here'); } },
  });
  assert.equal(soundsOn(), false);
  playSound('lock');
  assert.equal(contexts, 0);
  setSounds(true);
  assert.equal(soundsOn(), true);
  assert.doesNotThrow(() => playSound('lock'));
  assert.equal(contexts, 1);
  setSounds(false);
  assert.equal(soundsOn(), false);
});

test('scripted motion asks for reduced motion first and stays under 330 ms', () => {
  const motion = read('src/lib/motion.ts');
  for (const [, ms] of motion.matchAll(/duration: (\d+)/g)) assert.ok(Number(ms) <= 330, ms);
  assert.match(motion, /if \(el && !prefersReducedMotion\(\)\) el\.animate/);
  assert.match(motion, /export function pixelReveal[^}]*?prefersReducedMotion\(\)\) return/);
  for (const file of ['Reel', 'Odometer']) assert.match(read(`src/components/ui/${file}.svelte`), /prefersReducedMotion\(\)/, file);
  assert.match(read('src/styles/global.css'), /--duration-spring: 260ms/);
});
