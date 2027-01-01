import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { plainFact } from '../src/lib/shareSentence';

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const LOCALES = ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'];
const dict = (locale: string) => JSON.parse(read(`locales/${locale}.json`)) as Record<string, string>;

test('every sentence under the button that makes a link is whole and marks the one value that can be changed', () => {
  for (const locale of LOCALES) {
    const says = Object.entries(dict(locale)).filter(([key]) => key.startsWith('tools.shareForm.says.'));
    assert.equal(says.length, 14, locale);
    for (const [key, text] of says) {
      assert.match(text, /^[^[\]]*\[[^[\]]+\][^[\]]*\.$/, `${locale} ${key}`);
      assert.match(plainFact(text), /^\p{Lu}.*\.$/u, `${locale} ${key} is a sentence`);
    }
  }
});

test('the words a sender reads first never speak of ciphers, keys, servers or bytes', () => {
  const FIRST = /^tools\.shareForm\.(?:says\.|encryptAndShare$|encrypt\.download$|progress(?!Locking)|result\.(?:readyTitle|send|first|anyone|both|names|storageNote)|confirm\.(?:title|downloading|failed|offline)|largeNotice|options\.(?:title|later$|burn$|inlineHint)|dropHere|attach|demo\.)|^common\.send\./;
  const TECH = /encrypt|decrypt|cipher|\bAES\b|\bserver|\bkey\b|šifr|klíč|kľúč|schlüssel|cifra|clave|chiffr|\bclé|szyfr|klucz|\d ?[kM]?B\b/i;
  for (const locale of LOCALES) {
    const found = Object.entries(dict(locale)).filter(([key, text]) => FIRST.test(key) && TECH.test(text.replace(/128 M[Bo]/, ''))).map(([key, text]) => `${locale} ${key}: ${text}`);
    assert.deepEqual(found, []);
  }
});

test('the sentence tells apart a link that is enough, one that opens once and one that waits for its password', () => {
  const settings = read('components/share/ShareSettings.svelte');
  assert.match(settings, /else if \(burn\) list\.push\(\{ id: 'who', text: say\(separate \? 'firstApart' : 'first'\) \}\);\s*else list\.push\(\{ id: 'who', text: say\(separate \? 'apart' : 'anyone'\) \}\);/);
  assert.match(settings, /say\(burn \? 'burned' : 'deleted'\)/);
  const result = read('components/share/ShareResult.svelte');
  assert.match(result, /if \(separate && password\) return \[say\('sendApart'\), say\(handed \? 'earlier' : 'both'\)\];/);
  assert.match(result, /recipients\.length \? say\('names'\)[^\n]* : say\(facts\.burn \? 'first' : 'anyone'\)/, 'the finished link says who can open it');
});

test('a password somebody typed never stays behind unseen and travels in the link', () => {
  const settings = read('components/share/ShareSettings.svelte');
  assert.match(settings, /if \(appMode \|\| forContacts \|\| separate \|\| mode === 'local' \|\| !password \|\| madePassword\(password\)\) return;\s*untrack\(\(\) => \{\s*password = generatePassphrase\(\);/);
  assert.match(settings, /\{#if !forContacts && \(separate \|\| mode === 'local' \|\| passwordReason\)\}[^\n]*secretField/, 'the field is there whenever somebody has to know the password');
});

test('the options of a share are the words of its sentences, answered in a menu under the word, and a small copy of the page plays what an answer does', () => {
  const settings = read('components/share/ShareSettings.svelte');
  assert.match(settings, /class="popover share-says__menu"/);
  assert.match(settings, /if \(byPointer && !special\) close\(\);/, 'a plain answer is done with the press, the arrows only look around');
  assert.match(settings, /class="btn-link sentence__value"[^\n]*aria-expanded=\{question === fact\.id\}/);
  assert.match(settings, /if \(!prefersReducedMotion\(\)\)[^\n]*play\(\)/, 'under reduced motion it plays only when asked');
});

test('a message that opens once is never offered as something that can just be closed', () => {
  const opened = readFileSync(new URL('../src/components/share/OpenedShare.svelte', import.meta.url), 'utf8');
  assert.match(opened, /notice \? 'tools\.decryptForm\.closeForGood'/);
});

test('once the link that opens by itself is out, the page no longer says that it needs the password', () => {
  const handOff = read('components/share/HandOff.svelte');
  assert.equal(handOff.match(/onhanded\?\.\(\)/g)?.length, 4, 'the button, the share sheet, the QR code and a copy by hand');
  assert.match(read('components/share/ShareResult.svelte'), /onhanded=\{\(\) => \{ handed = true; \}\}/);
});
