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
    for (const { id } of CHANGELOG) assert.ok(copy[`changelog.${id}.title`] && copy[`changelog.${id}.text`], `${locale} ${id}`);
  }
  assert.equal(formatChangeDate('2026-11-28', 'en'), 'November 28, 2026');
});
