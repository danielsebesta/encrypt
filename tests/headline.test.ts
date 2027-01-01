import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sharedStart } from '../src/lib/headline';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('every way to send it begins with the same words, and the first one is the headline of the page', () => {
  for (const locale of ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl']) {
    const dict = JSON.parse(read(`src/locales/${locale}.json`)) as Record<string, string>;
    const ways = dict['home.hero.ways'].split('|');
    assert.ok(ways.length >= 3, locale);
    assert.equal(ways[0], dict['home.hero.title'], locale);
    assert.ok(sharedStart(ways), `${locale}: only the end is exchanged`);
    for (const way of ways) assert.ok(way.length <= 30 && way.endsWith('.'), `${locale}: ${way}`);
  }
});

test('the words that stay are the whole words all phrases share, and never a whole phrase', () => {
  assert.equal(sharedStart(['Send it privately.', 'Send it safely.']), 'Send it');
  assert.equal(sharedStart(['Send it now', 'Send it now']), 'Send it');
  assert.equal(sharedStart(['One', 'Two']), '');
});

test('the real headline stays in the page, and less motion means just that headline', () => {
  const headline = read('src/lib/headline.ts');
  assert.match(headline, /if \(![^\n]*prefersReducedMotion\(\)[^\n]*forced-colors[^\n]*return null;/);
  assert.match(headline, /setAttribute\('aria-hidden', 'true'\)/);
  assert.match(headline, /if \(now < awake\) frame = requestAnimationFrame\(tick\);/, 'nothing is drawn while nothing moves');
  assert.match(read('src/styles/global.css'), /\.home-hero__title\[data-live\] > span \{\s*opacity: 0;/, 'the words vanish only once they are drawn');
});
