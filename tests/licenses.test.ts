import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const LOCALES = ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'] as const;

const LICENSES_KEYS = [
  'licenses.meta.title',
  'licenses.meta.description',
  'licenses.h1',
  'licenses.lead',
  'licenses.icons.title',
  'licenses.icons.body',
  'licenses.icons.note',
  'licenses.fonts.title',
  'licenses.fonts.body',
  'licenses.fonts.note',
  'licenses.deps.title',
  'licenses.deps.body',
  'licenses.deps.note',
  'licenses.link.license',
  'licenses.link.source',
  'licenses.link.fontsSans',
  'licenses.link.fontsMono',
  'licenses.link.oflSans',
  'licenses.link.oflMono',
  'licenses.link.fontsApp',
  'licenses.link.oflApp',
  'licenses.link.repo',
] as const;

const dict = (locale: string) => JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;

test('en locale has the licenses keys', () => {
  const en = dict('en');
  assert.deepEqual(
    Object.keys(en).filter((key) => key.startsWith('licenses.')).sort(),
    [...LICENSES_KEYS].sort(),
  );
  for (const key of LICENSES_KEYS) assert.ok(en[key].trim().length > 0, key);
});

test('licenses page source has no illustration call and no svg', () => {
  const source = readFileSync(new URL('../src/pages/licenses.astro', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /illustration\(/);
  assert.doesNotMatch(source, /<svg/);
});

test('the icon credit names Paweł Kuna and links the license in every locale', () => {
  for (const locale of LOCALES) {
    const credits = dict(locale)['licenses.icons.body'];
    assert.match(credits, /Paweł Kuna|Pawła Kun[yu]/, locale);
    assert.match(credits, /\{license\}/, locale);
    assert.equal(dict(locale)['licenses.link.license'], 'MIT', locale);
  }
});

test('every font on the page has its own row with the license file that ships', () => {
  const page = readFileSync(new URL('../src/pages/licenses.astro', import.meta.url), 'utf8');
  for (const [name, holder, file] of [['Allo', 'Josh Puckett', 'OFL-allo.txt'], ['Commit Mono', 'Commit Mono authors', 'OFL-commit-mono.txt'], ['Roboto Flex', 'The Roboto Flex Project Authors', 'OFL-roboto-flex.txt']]) {
    assert.match(page, new RegExp(`name: '${name}', by: '[^']*${holder}[^']*'[^}]*'/fonts/${file}'`));
    assert.ok(readFileSync(new URL(`../public/fonts/${file}`, import.meta.url), 'utf8').includes('SIL OPEN FONT LICENSE'), file);
  }
  assert.match(page, /Paweł Kuna/);
});
