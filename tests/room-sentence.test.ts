import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RETENTION_CHOICES } from '../src/lib/chatRoomSettings';

const LOCALES = ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'] as const;
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const TEXTS = [['chat.start.text', ['name', 'room', 'keep', 'access']], ['whiteboard.start.text', ['name', 'room', 'place', 'access']]] as const;

test('the start sentence has one value on each of its four lines, in every language', () => {
  for (const locale of LOCALES) {
    const dict = JSON.parse(read(`src/locales/${locale}.json`)) as Record<string, string>;
    for (const [key, ids] of TEXTS) {
      const lines = dict[key].split('\n');
      assert.deepEqual(lines.map((line) => [...line.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).join()), [...ids], `${locale} ${key}`);
      for (const line of lines.slice(0, 2)) assert.match(line, /\{(?:name|room)\}\.?$/, `${locale} ${key}: nothing stands after a name that can grow`);
    }
    for (const seconds of RETENTION_CHOICES) assert.ok(dict[`chat.start.gone.${seconds}`], `${locale}: ${seconds} s`);
  }
});

test('one click opens the room the sentence showed', () => {
  for (const [name, open] of [['ChatCreate', 'startChat'], ['WhiteboardCreate', 'openBoard']] as const) {
    const text = read(`src/components/tools/${name}.svelte`);
    const start = text.slice(text.indexOf(`function ${open}(`));
    assert.match(start, /saveAlias\(roomId, alias\);\s+saveNickname\(roomId, nick \|\| null\);\s+handOffPassword\(/, name);
    assert.match(text, /room=\{room(?:Id|Name)\}/, name);
  }
});

test('the start screen says that a password exists and never gets to know it', () => {
  const text = read('src/components/tools/RoomSentence.svelte');
  assert.doesNotMatch(text, /\bpassword\b(?!Ok|Note)[^.]*\$props|\{password\}/);
  assert.match(text, /passwordNote/);
});
