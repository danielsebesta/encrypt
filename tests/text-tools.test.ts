import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { calendarEntry, clockParts, clockShort, waitingMood } from '../src/components/tools/capsuleClock';
import { coverBubbles } from '../src/components/tools/coverBubbles';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the countdown keeps its four columns to the last second', () => {
  assert.deepEqual(clockParts(86_400 + 4 * 3600 + 13 * 60 + 7, 'en').map((part) => `${part.digits} ${part.word}`), ['1 day', '04 hours', '13 minutes', '07 seconds']);
  assert.deepEqual(clockParts(9, 'cs').map((part) => part.digits), ['0', '00', '00', '09']);
  assert.deepEqual(clockParts(-5, 'cs').map((part) => part.digits), ['0', '00', '00', '00']);
  assert.equal(clockParts(2 * 86_400, 'cs')[0].word, 'dny');
  for (const locale of ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl']) for (const part of clockParts(123_456, locale)) assert.match(part.word, /^\p{L}+$/u, `${locale} ${part.unit}`);
});

test('the tab shows two units, and seconds only in the last minute', () => {
  assert.equal(clockShort(86_400 + 4 * 3600 + 59, 'en'), '1d 4h');
  assert.equal(clockShort(3 * 3600 + 5 * 60, 'en'), '3h 5m');
  assert.equal(clockShort(5 * 60 + 30, 'en'), '5m');
  assert.equal(clockShort(42, 'en'), '42s');
  assert.equal(clockShort(0, 'en'), '0s');
});

test('the line above the digits follows the distance', () => {
  assert.deepEqual([365 * 86_400, 7 * 86_400, 7 * 86_400 - 1, 8 * 3600, 8 * 3600 - 1, 40 * 60, 40 * 60 - 1, 31, 30, 0].map(waitingMood),
    ['week', 'week', 'night', 'night', 'walk', 'walk', 'kettle', 'kettle', 'soon', 'soon']);
});

test('a calendar entry says when, and nothing about the link', () => {
  const entry = calendarEntry(Date.UTC(2026, 11, 26, 7, 0, 5), 'Opens; now, really', Date.UTC(2026, 11, 25), 'id-1');
  assert.match(entry, /\r\nDTSTART:20261226T070005Z\r\n/);
  assert.match(entry, /\r\nSUMMARY:Opens\\; now\\, really\r\n/);
  assert.ok(entry.endsWith('END:VCALENDAR\r\n'));
  assert.doesNotMatch(entry, /https?:|#c=|&k=/);
  const tool = read('src/components/tools/TimeCapsule.svelte');
  assert.match(tool, /calendarEntry\(at, t\(dict, 'tools\.timeCapsule\.calendar\.event'\)\)/, 'only the time and a fixed title go in');
});

test('a cover text is shown as messages of a few sentences, with every word in its place', () => {
  const cover = 'hey. kids finally asleep. finally. watching a show. gn. bet. works. bye. for real, been ages, alright you... movie night? milk and bread! ok\nheading out.';
  const bubbles = coverBubbles(cover);
  assert.equal(bubbles.join(' '), cover.replace('\n', ' '));
  for (const bubble of bubbles) assert.ok((bubble.match(/[.!?]+(?:\s|$)/g) ?? []).length <= 3, bubble);
  assert.ok(bubbles.length > 3);
  const rambling = `${'tak poslouchej co máš v tašce, '.repeat(6)}${'slovo '.repeat(30)}${'x'.repeat(90)} konec.`;
  assert.equal(coverBubbles(rambling).join(' '), rambling);
  assert.ok(coverBubbles(rambling).every((bubble) => bubble.length <= 60 || !bubble.slice(0, 60).includes(' ')), 'no message is a wall of text');
  assert.deepEqual(coverBubbles(''), []);
  const tool = read('src/components/tools/ChatCipher.svelte');
  assert.match(tool, /<TwoStepCopy \{dict\} shown=\{passwordRevealed\} link=\{chat\}/, 'what is copied is the cover itself, and a covered password stays covered');
});

test('whoever opens a capsule link never sees the page of a sender first', () => {
  assert.match(read('src/pages/tools/time-capsule.astro'), /location\.hash\.startsWith\('#c='\)\) document\.documentElement\.classList\.add\('capsule-arriving'\)/);
  assert.match(read('src/styles/global.css'), /\.capsule-arriving \.capsule:not\(\.capsule--arrived\) \{\s*visibility: hidden;/);
  assert.ok((read('src/components/tools/TimeCapsule.svelte').match(/classList\.remove\('capsule-arriving'\)/g) ?? []).length >= 3, 'every way back to the sender brings the page back');
});
