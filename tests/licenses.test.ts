import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FONT_CREDITS, ICON_CREDIT } from '../src/lib/credits';
import { renderMarkdownPage } from '../src/server/markdown';

const LICENSES_KEYS = [
  'licenses.meta.title',
  'licenses.meta.description',
  'licenses.h1',
  'licenses.lead',
  'licenses.icons.title',
  'licenses.icons.note',
  'licenses.fonts.title',
  'licenses.fonts.note',
  'licenses.deps.title',
  'licenses.deps.note',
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

test('the icon credit names Paweł Kuna and links the license', () => {
  assert.equal(ICON_CREDIT.by, 'Paweł Kuna');
  assert.equal(ICON_CREDIT.license, 'MIT');
  assert.match(ICON_CREDIT.licenseHref, /tabler-icons\/blob\/main\/LICENSE$/);
});

test('every font has its own row with the license file that ships', () => {
  assert.deepEqual(FONT_CREDITS.map(({ name }) => name), ['Allo', 'Commit Mono', 'Roboto Flex']);
  const markdown = renderMarkdownPage('/licenses', 'https://encrypt.click', 'en')!;
  for (const { name, by, license } of FONT_CREDITS) {
    assert.ok(readFileSync(new URL(`../public${license}`, import.meta.url), 'utf8').includes('SIL OPEN FONT LICENSE'), license);
    assert.ok(markdown.includes(`[${name}]`) && markdown.includes(by), name);
  }
});
