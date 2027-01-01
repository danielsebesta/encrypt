import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('every way to send it begins with the same words, and the first one is the headline of the page', () => {
  for (const locale of ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl']) {
    const dict = JSON.parse(read(`src/locales/${locale}.json`)) as Record<string, string>;
    const ways = dict['home.hero.ways'].split('|');
    assert.ok(ways.length >= 3, locale);
    assert.equal(ways[0], dict['home.hero.title'], locale);
    assert.equal(new Set(ways.map((way) => way.split(' ')[0])).size, 1, `${locale}: only the end is exchanged`);
    for (const way of ways) assert.ok(way.length <= 30 && way.endsWith('.'), `${locale}: ${way}`);
  }
});

test('the balloons leave the real headline in the page and hang still for whoever asked for less motion', () => {
  const balloons = read('src/lib/balloons.ts');
  assert.match(balloons, /const still = prefersReducedMotion\(\);/);
  assert.match(balloons, /if \(still\) draw\(/);
  assert.match(balloons, /swiftshader\|llvmpipe[^\n]*return null;/, 'never drawn by the processor');
  assert.match(balloons, /if \(last && !keepsUp\(now - last\)\) return stop\(\);/, 'gives way when the page would stutter');
  assert.match(balloons, /setAttribute\('aria-hidden', 'true'\)/);
  assert.match(balloons, /'webglcontextlost', \(\) => stop\(\)/);
  assert.match(read('src/pages/index.astro'), /<h1 id="home-hero-title"[^>]*data-ways=\{[^}]*\}>\{headline\.map/);
  assert.match(read('src/styles/global.css'), /\.home-hero__title\[data-balloons\] > span \{\s*opacity: 0;/, 'the words vanish only once the balloons are there');
});
