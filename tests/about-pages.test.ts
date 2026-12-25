import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { linkedParts } from '../src/lib/aboutLinks';
import { CHANGELOG, formatChangeDate } from '../src/lib/changelog';

const LOCALES = ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'] as const;
const dict = (locale: string) => JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;
const targets = (copy: string) => [...copy.matchAll(/\]\((\w+)\)/g)].map((match) => match[1]).sort();

test('every link named in the about copy exists and every locale carries the same ones', () => {
  const en = dict('en');
  for (const locale of LOCALES) {
    const copy = dict(locale);
    for (const key of Object.keys(en).filter((k) => k.startsWith('about.'))) {
      assert.deepEqual(targets(copy[key]), targets(en[key]), `${locale} ${key}`);
      const parts = linkedParts(copy[key]);
      assert.equal(parts.filter((part) => part.href).length, targets(copy[key]).length, `${locale} ${key}`);
      assert.doesNotMatch(parts.map((part) => part.text).join(''), /[[\]]|\(\w+\)$/, `${locale} ${key}`);
    }
  }
});

test('changes run from newest to oldest and are described in every locale', () => {
  const dates = CHANGELOG.map(({ date }) => date);
  assert.deepEqual(dates, [...dates].sort().reverse());
  for (const locale of LOCALES) {
    const copy = dict(locale);
    for (const { id, href } of CHANGELOG) {
      assert.ok(copy[`changelog.${id}.title`] && copy[`changelog.${id}.text`], `${locale} ${id}`);
      assert.equal(Boolean(copy[`changelog.${id}.link`]), Boolean(href), `${locale} ${id} link`);
    }
  }
  assert.equal(formatChangeDate('2026-11-28', 'en'), 'November 28, 2026');
});

test('code words, folders of the source and mail addresses in reading texts', () => {
  assert.deepEqual(linkedParts('Set `ec-lang` or mail security@encrypt.click.'), [
    { text: 'Set ' },
    { text: 'ec-lang', href: undefined, code: true },
    { text: ' or mail ' },
    { text: 'security@encrypt.click', href: 'mailto:security@encrypt.click' },
    { text: '.' },
  ]);
  assert.match(linkedParts('`workers/shortener`')[0].href ?? '', /^https:\/\/github\.com\/.+\/workers\/shortener$/);
  for (const locale of LOCALES) {
    for (const [key, text] of Object.entries(dict(locale))) {
      if (/^(security|licenses)\./.test(key)) assert.equal((text.match(/`/g) ?? []).length % 2, 0, `${locale} ${key}`);
    }
  }
});

test('every "How it works" opens with a short answer, in every locale', () => {
  const prefixes = Object.keys(dict('en')).filter((key) => key.endsWith('.about.1')).map((key) => key.slice(0, -2));
  assert.ok(prefixes.length >= 8);
  for (const locale of LOCALES) {
    const copy = dict(locale);
    for (const prefix of prefixes) {
      const short = Object.keys(copy).filter((key) => key.startsWith(`${prefix}.short.`));
      assert.ok(short.length >= 3 && short.length <= 4, `${locale} ${prefix}`);
      for (const key of short) assert.ok(copy[key].length <= 130, `${locale} ${key}: ${copy[key].length}`);
    }
  }
});

test('what the server sees and never gets stands on the security page as two lists of the same length', () => {
  for (const locale of LOCALES) {
    const copy = dict(locale);
    for (const side of ['sees', 'never']) for (const n of ['title', 1, 2, 3, 4]) assert.ok(copy[`security.${side}.${n}`], `${locale} ${side} ${n}`);
  }
});

test('the type of a reading page does not leak into its lead, its lists and its notes', () => {
  const css = readFileSync(new URL('../src/styles/global.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.article (?:p|ul|section)\b/);
});
