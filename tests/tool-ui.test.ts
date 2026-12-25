import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const read = (name: string) => readFileSync(join(root, 'src/components/tools', name), 'utf8');

const SHARE_AND_TOOLS = [
  'ShareForm.svelte', 'DecryptForm.svelte', 'ChatCipher.svelte', 'CoverStream.svelte', 'PhotoCipher.svelte',
  'ImageInSound.svelte', 'Steganography.svelte', 'PictureGuide.svelte', 'PictureCompare.svelte', 'PicturePick.svelte', 'TimeCapsule.svelte', 'PasskeyExplain.svelte',
  '../share/ShareSettings.svelte', '../share/ShareResult.svelte', '../share/OpenedShare.svelte',
];

test('every file dropzone of the image and audio tools accepts dropped files', () => {
  for (const name of ['PicturePick.svelte', 'ImageInSound.svelte']) {
    const text = read(name);
    const zones = text.match(/<div class="dropzone[^"]*"/g) ?? [];
    assert.ok(zones.length > 0, `${name} has no dropzone`);
    for (const zone of text.matchAll(/<div class="dropzone[^>]*>/g)) assert.match(zone[0], /use:dropFiles/, `${name}: ${zone[0]}`);
  }
});

test('a decrypted file is shown once, not also as a decrypted message', () => {
  assert.match(read('DecryptForm.svelte'), /text=\{openedText\}\s*file=\{openedFileName \? \{ name: openedFileName, url: openedFileUrl, size: openedFileSize \} : null\}/);
  const opened = read('../share/OpenedShare.svelte');
  assert.match(opened, /const message = \$derived\(file \? '' : text\);/);
  assert.match(opened, /\{#if text && !file\}\s*<div class="output output--prose opened__message"[\s\S]*?\{:else if file\}/);
});

test('the time capsule countdown is a timer, not a live region that speaks every second', () => {
  const clock = read('CapsuleClock.svelte');
  assert.match(clock, /role="timer"/);
  assert.match(clock, /<Odometer text=\{part\.digits\}/);
  assert.doesNotMatch(clock, /role="status"|aria-live/);
});

test('share and tool components format dates in the page language and keep to the type scale', () => {
  for (const name of SHARE_AND_TOOLS) {
    const text = read(name);
    assert.doesNotMatch(text.replace(/catch \{[^}]*\}/g, ''), /toLocaleString\(\)/,`${name} formats a date in the browser language instead of the page language`);
    assert.doesNotMatch(text, /\bfont-bold\b/, `${name} uses font-bold; headings and titles are font-semibold`);
    assert.doesNotMatch(text, /font-size:\s*0\.8125rem/, `${name} sets 13 px text; use text-sm`);
  }
});
