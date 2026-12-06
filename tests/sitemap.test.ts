import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SITEMAP_PATHS, buildSitemapXml } from '../src/lib/sitemap';

test('sitemap lists each public page once, without language prefixes', () => {
  const xml = buildSitemapXml('https://encrypt.click', '2026-12-06T00:00:00.000Z');
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);

  for (const path of SITEMAP_PATHS) {
    assert.match(xml, new RegExp(`<loc>https://encrypt\.click${path === '/' ? '/' : path.replaceAll('/', '\/')}</loc>`));
  }

  assert.match(xml, /<lastmod>2026-12-06T00:00:00\.000Z<\/lastmod>/);
  assert.doesNotMatch(xml, /hreflang/);
  assert.doesNotMatch(xml, /\/(cs|de|es|fr|sk|pl)\//);
  assert.doesNotMatch(xml, /\/privacy/);
  assert.doesNotMatch(xml, /\/preview/);
  assert.equal((xml.match(/<url>/g) ?? []).length, SITEMAP_PATHS.length);
});
