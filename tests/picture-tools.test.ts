import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sealedLength } from '../src/lib/passwordEnvelope';
import { compareChanges, measure, outName, pixelRoom, pixelUsed, pngFile } from '../src/components/tools/pictureGuide';

const read = (path: string) => readFileSync(new URL(`../src/components/tools/${path}`, import.meta.url), 'utf8');

test('the room shown for a picture is exactly what the envelope leaves', () => {
  for (const [width, height] of [[400, 300], [1600, 1000], [37, 41], [20, 20], [4032, 3024]]) {
    const limit = Math.floor((width * height * 3) / 8) - 8;
    const room = pixelRoom(width, height);
    assert.ok(room > 0);
    assert.ok(sealedLength(room, limit) <= limit, `${width} × ${height}: a full message fits`);
    assert.ok(sealedLength(room + 1, limit) > limit, `${width} × ${height}: one more does not`);
    assert.ok(pixelUsed(room, width, height) <= 1 && pixelUsed(room + 1, width, height) > pixelUsed(room, width, height) - 1e-9);
  }
  assert.equal(pixelRoom(8, 8), 0);
  assert.equal(pixelUsed(0, 400, 300), 0);
});

test('a message is measured in bytes, and what is too much in characters', () => {
  assert.deepEqual(measure('abc', 3), { bytes: 3, extra: 0 });
  assert.deepEqual(measure('žluť', 4), { bytes: 6, extra: 1 });
  assert.deepEqual(measure('ab🐴🐴', 6), { bytes: 10, extra: 1 });
  const text = 'Příliš žluťoučký kůň 🐴 € \ud800';
  assert.equal(measure(text, 1000).bytes, new TextEncoder().encode(text).length);
});

test('what changed is counted from the pixels, and the corner keeps their places', () => {
  const after = new Uint8ClampedArray(64 * 40 * 4).fill(100);
  const before = after.slice(0, 70 * 4);
  after[0] = 101;
  after[64 * 4 + 2] = 99;
  after[69 * 4 + 1] = 101;
  const { count, total, corner } = compareChanges(before, after, 64, 40);
  assert.deepEqual([count, total, corner.columns, corner.rows], [3, 2560, 32, 20]);
  assert.deepEqual(corner.changed.flatMap((on, i) => (on ? [i] : [])), [0, 32, 37]);
  assert.equal(corner.colours.length, 32 * 20 * 4);
  assert.equal(corner.colours[32 * 4 + 2], 99);
});

test('a finished picture is a PNG file, and an empty canvas is an error', async () => {
  const file = pngFile(`data:image/png;base64,${btoa('\x89PNG')}`, 'a.png');
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
  assert.throws(() => pngFile('data:,', 'a.png'));
  const source = new File([], 'hills.at.dusk.jpg');
  assert.equal(outName(source, 'secret', 0, 1), 'hills.at.dusk-secret.png');
  assert.equal(outName(source, 'cipher', 1, 3), 'hills.at.dusk-cipher-2.png');
});

test('both picture tools are the same guide, and the password is on the last step', () => {
  for (const file of ['Steganography.svelte', 'PhotoCipher.svelte']) assert.match(read(file), /<PictureGuide \{dict\} prefix="tools\.\w+" \{codec\} \{otherHref\} \/>/, file);
  const guide = read('PictureGuide.svelte');
  assert.match(guide, /class="two-step"[\s\S]*passwordShown \? password : DOTS[\s\S]*onclick=\{copyPassword\}/);
  assert.match(guide, /Tabs [^\n]*bind:value=\{mode\}/, 'changing the tab only changes the tab');
  assert.doesNotMatch(guide, /<Tabs[^\n]*onchange/);
});
