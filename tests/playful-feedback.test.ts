import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('scripted motion asks for reduced motion first and stays under 330 ms', () => {
  const motion = read('src/lib/motion.ts');
  for (const [, ms] of motion.matchAll(/duration: (\d+)/g)) assert.ok(Number(ms) <= 330, ms);
  assert.match(motion, /if \(el && !prefersReducedMotion\(\)\) el\.animate/);
  assert.match(motion, /export function pixelReveal[^}]*?prefersReducedMotion\(\)\) return/);
  for (const file of ['Reel', 'Odometer']) assert.match(read(`src/components/ui/${file}.svelte`), /prefersReducedMotion\(\)/, file);
  assert.match(read('src/styles/global.css'), /--duration-spring: 260ms/);
});
