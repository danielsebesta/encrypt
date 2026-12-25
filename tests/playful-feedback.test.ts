import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strengthStep } from '../src/lib/passwordStrength';
import { plural } from '../src/lib/plural';
import { formatDistance, formatMoment } from '../src/lib/when';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('scripted motion asks for reduced motion first and stays under 330 ms', () => {
  const motion = read('src/lib/motion.ts');
  for (const [, ms] of motion.matchAll(/duration: (\d+)/g)) assert.ok(Number(ms) <= 330, ms);
  assert.match(motion, /if \(el && !prefersReducedMotion\(\)\) el\.animate/);
  assert.match(motion, /export function pixelReveal[^}]*?prefersReducedMotion\(\)\) return/);
  assert.match(motion, /export async function burnAway[^}]*?prefersReducedMotion\(\) \|\| document\.hidden\) return/);
  for (const name of ['pulse', 'refuse', 'arrive', 'ring']) assert.match(motion, new RegExp(`export function ${name}\\(`), name);
  for (const file of ['Settle', 'Fingerprint', 'Steps']) assert.match(read(`src/components/ui/${file}.svelte`), /prefersReducedMotion\(\)/, file);
  for (const [, ms] of `${read('src/components/ui/Settle.svelte')}${read('src/components/ui/Fingerprint.svelte')}`.matchAll(/_MS = (\d+)/g)) assert.ok(Number(ms) <= 330, ms);
  for (const file of ['Reel', 'Odometer']) assert.match(read(`src/components/ui/${file}.svelte`), /prefersReducedMotion\(\)/, file);
  assert.match(read('src/styles/global.css'), /--duration-spring: 260ms/);
});

test('plurals follow the language, and every counted text has all four forms', () => {
  const dict = (locale: string) => JSON.parse(read(`src/locales/${locale}.json`)) as Record<string, string>;
  const cs = dict('cs');
  assert.deepEqual([1, 3, 5].map((n) => plural(cs, 'cs', 'common.strength.chars', n)), ['ještě 1 znak', 'ještě 3 znaky', 'ještě 5 znaků']);
  assert.equal(plural(dict('pl'), 'pl', 'common.files', 5), '5 plików');
  assert.equal(plural({ 'x.other': '{n} left' }, 'en', 'x', 1200), '1,200 left');
  const en = Object.keys(dict('en'));
  for (const key of en.filter((k) => k.endsWith('.few'))) for (const form of ['one', 'many', 'other']) assert.ok(en.includes(key.replace(/few$/, form)), key);
});

test('a moment is written in words, with its distance in two units at most', () => {
  const now = new Date(2026, 11, 25, 4, 0).getTime();
  const at = new Date(2026, 11, 26, 8, 0).getTime();
  assert.equal(formatDistance(at, 'en', now), 'in 1 day 4 hours');
  assert.equal(formatDistance(at, 'cs', now), 'za 1 den 4 hodiny');
  assert.equal(formatDistance(now + 90_000, 'en', now), 'in 1 minute');
  assert.equal(formatDistance(now - 7_300_000, 'en', now), '2 hours ago');
  assert.match(formatMoment(at, 'cs', now), /^sobota 26\. prosince/);
  assert.match(formatMoment(new Date(2027, 0, 2, 8, 0).getTime(), 'en', now), /2027/);
});

test('the strength line names one next step and never repeats the password', () => {
  assert.deepEqual(strengthStep('hello'), { kind: 'chars', n: 11 });
  assert.deepEqual(strengthStep('jezekvokleciskace'), { kind: 'number' });
  assert.equal(strengthStep('Lantern-Orchard-Granite47-Meadow-Harbor-Violet-Timber-Canyon'), null);
});
