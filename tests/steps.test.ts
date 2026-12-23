import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isCapsuleFragment } from '../src/lib/shareLink';

const LOCALES = ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'] as const;
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const words = (text: string) => text.replace(/[?!.:;]/g, ' ').trim().split(/\s+/).filter(Boolean).length;
const STEP = /^(?:tools\.\w+\.step\.\d|(?:common|chat)\.setup\.\w+|home\.how\.\d)\.(title|sub)$/;

test('every step asks one short question in every language', () => {
  for (const locale of LOCALES) {
    const dict = JSON.parse(read(`src/locales/${locale}.json`)) as Record<string, string>;
    const keys = Object.keys(dict).filter((key) => STEP.test(key));
    assert.ok(keys.length >= 30, `${locale}: ${keys.length} step texts`);
    for (const key of keys) assert.ok(words(dict[key]) <= (key.endsWith('title') ? 6 : 10), `${locale} ${key}: ${dict[key]}`);
  }
});

test('no guide has more than three steps', () => {
  for (const path of ['tools/TimeCapsule', 'tools/ChatCipher', 'tools/Steganography', 'tools/ChatCreate', 'tools/WhiteboardCreate']) {
    const steps = read(`src/components/${path}.svelte`).match(/steps=\{\[([\s\S]*?)\]\}/)?.[1] ?? '';
    const count = steps.match(/\{ id: '/g)?.length ?? 0;
    assert.ok(count >= 2 && count <= 3, `${path}: ${count}`);
  }
});

test('a capsule link may carry its password, and nothing else', () => {
  assert.equal(isCapsuleFragment('c=abc'), true);
  assert.equal(isCapsuleFragment('c=abc&k=def'), true);
  assert.equal(isCapsuleFragment('c=abc&x=def'), false);
  assert.equal(isCapsuleFragment('k=def'), false);
});
