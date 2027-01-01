import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { cipherSample, linkFault, looksSealed, openingFault, readPastedLink } from '../src/components/tools/receiveLink';
import { openPassword, sealPassword } from '../src/lib/passwordEnvelope';
import { encodeShareKey, formatShareFragment } from '../src/lib/shareLink';

const here = { origin: 'https://encrypt.click', protocol: 'https:', pathname: '/cs/u' };
const text = (value: string) => new TextEncoder().encode(value);
const sealed = await sealPassword(text('hello'), 'right horse');
const compact = await sealPassword(text('hello'), 'right horse', { compact: true });
const payload = Buffer.from(sealed).toString('base64url');
const listed = gzipSync(JSON.stringify({ v: 3, mode: 'recipients' })).toString('base64url');

test('a link is found however it was copied', () => {
  const fragment = formatShareFragment({ payload, key: encodeShareKey('right horse'), burn: true });
  const share = { kind: 'share', fragment };
  for (const pasted of [
    `https://encrypt.click/u#${fragment}`,
    `  https://encrypt.click/de/u/#${fragment}\n`,
    `This is for you, open it at home:\nhttps://encrypt.click/u/#${fragment}\nSee you!`,
    `This is for you:https://encrypt.click/u/#${fragment}`,
    `first https://example.com/x then https://encrypt.click/u#${fragment}`,
    `encrypt.click/u#${fragment}`,
    `#${fragment}`,
    fragment,
    `https://self.example/u#${fragment}`,
  ]) assert.deepEqual(readPastedLink(pasted, here), share, pasted.slice(0, 40));
  assert.deepEqual(readPastedLink(payload, here), { kind: 'share', fragment: payload });
  assert.deepEqual(readPastedLink(Buffer.from(compact).toString('base64url'), here).kind, 'share');
  assert.deepEqual(readPastedLink(`https://encrypt.click/u#v=3&m=r&p=${listed}`, here).kind, 'share');
});

test('what is not a whole link is told apart before anybody is asked for a password', () => {
  const kinds: [string, string][] = [
    ['', 'empty'], ['  \n', 'empty'], ['nope', 'notLink'], ['hello there', 'notLink'], ['A'.repeat(400), 'notLink'],
    ['https://encrypt.click/u', 'noEnd'], ['https://encrypt.click/u#', 'noEnd'],
    [`https://encrypt.click/u#${payload.slice(0, 60)}`, 'cut'], [payload.slice(0, 60), 'cut'], [`https://encrypt.click/u#v=2&k=abc`, 'cut'],
    ['https://example.com/menu', 'elsewhere'], ['https://encrypt.click/chat/abc', 'elsewhere'],
    ['https://encrypt.click/tools/time-capsule#c=abc&k=def', 'capsule'],
  ];
  for (const [pasted, kind] of kinds) assert.equal(readPastedLink(pasted, here).kind, kind, pasted.slice(0, 50));
});

test('a link that was opened is judged by its first bytes, never by its length', () => {
  assert.equal(linkFault(payload), null);
  assert.equal(linkFault(payload.slice(0, 40)), null, 'a short one is still tried');
  assert.equal(linkFault(`v=2&x=1999999999&b=1&p=${payload}`), null);
  assert.equal(linkFault(`v=3&m=r&p=${listed}`), null);
  assert.equal(linkFault('garbage'), 'damaged');
  assert.equal(linkFault('hello there'), 'damaged');
  assert.equal(linkFault('v=3&m=r&p=AAAA'), 'damaged');
  assert.equal(linkFault(`v=4&p=${payload}`), 'newer');
  assert.equal(linkFault(Buffer.concat([Buffer.from('ECP9'), Buffer.alloc(100)]).toString('base64url')), 'newer');
});

test('a password is blamed only when it is the reason', async () => {
  const why = (bytes: Uint8Array, password: string) => openPassword(bytes, password).then(() => null, (error) => openingFault(error, bytes));
  const flipped = (bytes: Uint8Array) => bytes.map((byte, i) => (i === bytes.length - 1 ? byte ^ 1 : byte));
  assert.equal(await why(sealed, 'right horse'), null);
  assert.equal(await why(sealed, 'wrong horse'), 'password');
  assert.equal(await why(sealed.slice(0, -4), 'right horse'), 'damaged');
  assert.equal(await why(flipped(sealed), 'right horse'), 'damaged');
  assert.equal(await why(sealed.slice(0, 80), 'right horse'), 'damaged');
  assert.equal(await why(compact, 'wrong horse'), 'password');
  assert.equal(openingFault(new RangeError('Out of memory'), sealed), 'failed');
});

test('only bytes that were sealed count as a sealed file, and the header all links share is not shown', () => {
  assert.equal(looksSealed(sealed.subarray(0, 24)), true);
  assert.equal(looksSealed(text('%PDF-1.4 hello')), false);
  assert.equal(cipherSample(`v=2&p=${payload}`), payload.slice(16, 176));
  assert.equal(cipherSample('hello there'), '');
});

test('while something is open, nothing else on the page asks for it again', () => {
  const page = readFileSync(new URL('../src/components/tools/DecryptForm.svelte', import.meta.url), 'utf8');
  const markup = page.slice(page.lastIndexOf('</script>'));
  const [opened] = markup.slice(markup.indexOf("{#if face === 'opened'}")).split("{:else if face === 'ended'");
  assert.doesNotMatch(opened, /<form|<ShareLinkFacts|<Button|<FileField/);
  assert.match(page, /toggleAttribute\('data-share-waiting', face !== 'entry'\)/);
  assert.match(page, /removeAttribute\('data-share-waiting'\)/);
});

const receivePage = () => readFileSync(new URL('../src/components/tools/DecryptForm.svelte', import.meta.url), 'utf8');
const locales = ['en', 'cs', 'de', 'es', 'fr', 'sk', 'pl'].map((code) => [code, JSON.parse(readFileSync(new URL(`../src/locales/${code}.json`, import.meta.url), 'utf8')) as Record<string, string>] as const);

test('a stranger reads plain words first, and the proof waits in the disclosure', () => {
  const page = receivePage();
  const form = page.slice(page.indexOf('<form class="sealed"'));
  const [first, proof] = form.split('<Disclosure');
  assert.doesNotMatch(first, /AES|formatBytes|sealed\.cipher|tools\.decryptForm\.how\./);
  assert.match(proof, /sealed__cipher[\s\S]*AES-256-GCM/);
  const technical = /AES|encrypt(?!\.click)|decrypt|cipher|server|šifr|chiffr|cifrad|descifr|verschlüssel|entschlüssel|szyfr/i;
  for (const [code, dict] of locales) {
    for (const key of ['title', 'text', 'file', 'now', 'notYet', 'once', 'until', 'overdue']) assert.doesNotMatch(dict[`tools.decryptForm.sealed.${key}`], technical, `${code} sealed.${key}`);
    for (const key of ['decryptPage.h1', 'decryptPage.subtitle', 'tools.decryptForm.passwordHint', 'tools.decryptForm.empty.fileHint', 'tools.decryptForm.ended.gone.text', 'tools.decryptForm.key.missingText']) assert.doesNotMatch(dict[key], technical, `${code} ${key}`);
  }
});

test('a share that opens once says so before the button that opens it', () => {
  const page = receivePage();
  const once = page.indexOf("'tools.decryptForm.sealed.once'");
  assert.ok(once > page.indexOf('<form class="sealed"') && once < page.indexOf("'tools.decryptForm.open'"));
});

test('an ended letter has neither flap nor lock, and every face has one heading of the page', () => {
  const letter = readFileSync(new URL('../src/components/share/Letter.svelte', import.meta.url), 'utf8');
  assert.doesNotMatch(letter.slice(letter.indexOf('{#if ended}'), letter.indexOf('{:else}')), /letter__flap|LockIcon/);
  const page = receivePage();
  const markup = page.slice(page.indexOf('<div class="sealed-view"'));
  const faces = markup.split(/\{:else if face === |\{:else\}\n\s+<div class="sealed__words">|\{#if face === 'entry'\}/);
  assert.equal(faces.length, 6);
  assert.deepEqual(faces.map((face) => face.match(/<h1/g)?.length ?? 0), [0, 1, 1, 1, 0, 1]);
  assert.match(faces[4], /role="heading" aria-level="1"/);
  assert.doesNotMatch(readFileSync(new URL('../src/pages/u.astro', import.meta.url), 'utf8'), /<h1/);
});

test('the other half of a double click on Open does not close what has just opened', () => {
  const opened = readFileSync(new URL('../src/components/share/OpenedShare.svelte', import.meta.url), 'utf8');
  assert.match(opened, /if \(meant\(\)\) onanother\(\)/);
  assert.match(opened, /href="\/share" onclick=\{\(e\) => \{ if \(!meant\(\)\) e\.preventDefault\(\); \}\}/);
});
