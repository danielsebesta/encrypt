import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { languages } from '../src/lib/languages';
import { tools } from '../src/lib/tools';

for (const locale of Object.keys(languages)) {
  const dict = JSON.parse(readFileSync(new URL(`../src/locales/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;

  test(`every tool has its line on the home page and in the menu (${locale})`, () => {
    for (const { slug } of tools) assert.ok(dict[`home.tools.tasks.${slug}`], slug);
  });

  test(`the word the steganography tile shows really is hidden in its line (${locale})`, () => {
    const line = dict['home.tools.tasks.steganography'].toLowerCase();
    const word = dict['home.tools.trick.steganography'];
    assert.ok(word.length > 2);
    let at = 0;
    for (const char of word) {
      at = line.indexOf(char, at) + 1;
      assert.ok(at > 0, `"${word}" is not in "${line}"`);
    }
  });
}
