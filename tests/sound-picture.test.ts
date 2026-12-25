import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { FRAME, LINES, RATE, SIDE, fitBox, openWav, pictureBox, readPicture, soundPicture, wavBlob, type Sound } from '../src/lib/soundPicture.ts';

const file = readFileSync('public/encrypt-carrier.wav');
const music = openWav(new Uint8Array(file).buffer);
const reopen = async (samples: Float32Array) => openWav(await wavBlob(samples).arrayBuffer());

/** A sun over hills, so there are soft tones, hard edges and pure black in it. */
function scene(box = { x: 0, y: 0, width: SIDE, height: SIDE }): Uint8Array {
  const grey = new Uint8Array(SIDE * SIDE);
  for (let y = box.y; y < box.y + box.height; y++) for (let x = box.x; x < box.x + box.width; x++) {
    const hill = 300 + 60 * Math.sin(x / 40);
    grey[y * SIDE + x] = Math.hypot(x - 330, y - 150) < 40 ? 255 : y > hill ? 60 : 90 + Math.floor(y / 4);
  }
  return grey;
}

/** The way this tool has written files from the start: every tone on its own, then the mix, brought down to full scale. */
function firstVersion(grey: Uint8Array, strength: number): Float32Array {
  const tones = new Float64Array(FRAME);
  const picture = new Float32Array((SIDE + 1) * FRAME);
  const waves = Array.from(LINES, (bin) => Float64Array.from({ length: FRAME }, (_, i) => (2 * Math.cos((2 * Math.PI * bin * i) / FRAME)) / FRAME));
  let peak = 0;
  for (let x = 0; x < SIDE; x++) {
    tones.fill(0);
    for (let y = 0; y < SIDE; y++) {
      const value = grey[y * SIDE + x] / 255;
      if (value) for (let i = 0; i < FRAME; i++) tones[i] += value * waves[y][i];
    }
    for (let i = 0; i < FRAME; i++) {
      picture[x * FRAME + i] = tones[i];
      peak = Math.max(peak, Math.abs(tones[i]));
    }
  }
  const out = new Float32Array(Math.max(music.length, picture.length));
  let loudest = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = music.at(i) * (1 - strength * 0.7) + ((picture[i] ?? 0) / peak) * strength * 3;
    loudest = Math.max(loudest, Math.abs(out[i]));
  }
  if (loudest > 1) for (let i = 0; i < out.length; i++) out[i] /= loudest;
  return out;
}

function made(grey: Uint8Array) {
  const picture = soundPicture(grey, music);
  for (let x = 0; x < SIDE; x++) picture.make(x);
  return picture;
}

const worst = (a: Uint8Array, b: Uint8Array) => a.reduce((most, value, i) => Math.max(most, Math.abs(value - b[i])), 0);

test('files made by the first version of the tool still open, and the sound itself has not changed', async () => {
  const grey = scene();
  const old = firstVersion(grey, 1);
  const now = made(grey).mix(1);
  assert.equal(now.length, old.length);
  let apart = 0;
  for (let i = 0; i < old.length; i++) apart = Math.max(apart, Math.abs(old[i] - now[i]));
  assert.ok(apart < 1e-4, `the recording moved by ${apart}`);
  const found = await readPicture(await reopen(old), music);
  assert.equal(found.kind, 'picture');
  assert.ok(worst(found.grey, grey) <= 2);
});

test('a picture survives the way there and back at every strength', async () => {
  const box = fitBox(900, 1350);
  const grey = scene(box);
  const picture = made(grey);
  for (const strength of [0.1, 0.5, 1]) {
    const found = await readPicture(await reopen(picture.mix(strength)), music);
    assert.equal(found.kind, 'picture', String(strength));
    assert.ok(worst(found.grey, grey) <= 4, `${strength}: off by ${worst(found.grey, grey)}`);
    assert.deepEqual(pictureBox(found.grey), box);
  }
});

test('a sound without a picture is never passed off as one', async () => {
  assert.equal((await readPicture(music, music)).kind, 'nothing');
  assert.equal((await readPicture(await reopen(new Float32Array(RATE * 3)), music)).kind, 'nothing');
  let seed = 7;
  const noise = Float32Array.from({ length: RATE * 5 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.8);
  assert.equal((await readPicture(await reopen(noise), music)).kind, 'other');
  const hum = Float32Array.from({ length: RATE * 30 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / RATE));
  assert.equal((await readPicture(await reopen(hum), music)).kind, 'other');
});

test('only a WAV with plain samples is opened, in any usual depth', () => {
  const wav = (bits: number, format: number, write: (view: DataView, at: number) => void) => {
    const buffer = new ArrayBuffer(12 + 24 + 10 + 8 + bits / 8);
    const view = new DataView(buffer);
    const word = (at: number, text: string) => { for (let i = 0; i < 4; i++) view.setUint8(at + i, text.charCodeAt(i)); };
    word(0, 'RIFF'); word(8, 'WAVE'); word(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, format, true); view.setUint16(22, 1, true); view.setUint32(24, RATE, true); view.setUint16(34, bits, true);
    word(36, 'LIST'); view.setUint32(40, 1, true);
    word(46, 'data'); view.setUint32(50, bits / 8, true);
    write(view, 54);
    return buffer;
  };
  const near = (sound: Sound) => assert.ok(Math.abs(sound.at(0) + 0.5) < 1e-3 && sound.length === 1 && sound.at(1) === 0);
  near(openWav(wav(8, 1, (v, at) => v.setUint8(at, 64))));
  near(openWav(wav(16, 1, (v, at) => v.setInt16(at, -16384, true))));
  near(openWav(wav(24, 1, (v, at) => { v.setUint16(at, 0, true); v.setInt8(at + 2, -64); })));
  near(openWav(wav(32, 1, (v, at) => v.setInt32(at, -(2 ** 30), true))));
  near(openWav(wav(32, 3, (v, at) => v.setFloat32(at, -0.5, true))));
  assert.throws(() => openWav(wav(16, 85, () => {})));
  assert.throws(() => openWav(new ArrayBuffer(10)));
  assert.throws(() => openWav(new TextEncoder().encode('ID3'.padEnd(200, 'x')).buffer as ArrayBuffer));
});

test('only the bars a picture was given are taken off again', () => {
  const night = new Uint8Array(SIDE * SIDE);
  for (let y = 40; y < 90; y++) for (let x = 40; x < 90; x++) night[y * SIDE + x] = 255;
  assert.deepEqual(pictureBox(night), { x: 0, y: 0, width: SIDE, height: SIDE });
  for (const [w, h] of [[1600, 900], [3, 4000], [512, 512], [333, 334]]) {
    const box = fitBox(w, h);
    assert.ok(box.width >= 1 && box.height >= 1 && box.x + box.width <= SIDE && box.y + box.height <= SIDE);
    assert.deepEqual(pictureBox(scene(box).map((v, i) => (v || (i % SIDE >= box.x && i % SIDE < box.x + box.width && Math.floor(i / SIDE) >= box.y && Math.floor(i / SIDE) < box.y + box.height) ? Math.max(v, 60) : 0))), box);
  }
});

test('nothing is fetched and nothing plays before somebody asks for it', () => {
  const tool = readFileSync('src/components/tools/ImageInSound.svelte', 'utf8');
  const player = readFileSync('src/components/tools/SoundPlayer.svelte', 'utf8');
  assert.doesNotMatch(tool, /onMount/);
  assert.doesNotMatch(player, /autoplay|<audio[^>]*controls/);
  assert.match(player, /preload="auto"/);
});
