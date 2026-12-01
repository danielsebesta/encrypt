import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateSigningIdentity, signPayload, verifyPayload, encryptMessage, decryptMessage,
  roomMessageKey, sealLocal, openLocal, importRoomKey, arrayToB64url,
} from '../src/lib/chatCrypto';
import {
  MAX_AUTO_PREVIEW_BYTES, MAX_OVERRIDE_TTL_SECONDS, autoPreviewAllowed, liveExpiry, messageTime, messageTtl, previewableImage,
  validPayload, stampPayload,
} from '../src/lib/chatProtocol';
import { buildChatHistoryExport } from '../src/lib/chatHistoryExport';
import { MAX_SINGLE_UPLOAD_BYTES } from '../src/lib/httpLimits';
import { ReplayWindow } from '../src/lib/roomAccess';
import { hkdfKey } from '../src/lib/kdf';

const roomKey = () => importRoomKey(arrayToB64url(crypto.getRandomValues(new Uint8Array(32))));

function flipChar(value: string, index: number): string {
  const chars = value.split('');
  chars[index] = chars[index] === 'A' ? 'B' : 'A';
  return chars.join('');
}

test('AES-GCM: a single flipped bit anywhere in the wire payload refuses to open', async () => {
  const key = await roomKey();
  const payload = await encryptMessage(key, JSON.stringify({ type: 'chat-message', text: 'tajná zpráva' }));
  const mutations = [
    flipChar(payload, 0),
    flipChar(payload, 16),
    flipChar(payload, payload.length - 3),
    payload.slice(0, -6),
    payload + 'AA',
  ];
  for (const bad of mutations) {
    await assert.rejects(decryptMessage(key, bad));
  }
  await assert.rejects(decryptMessage(await roomKey(), payload));
});

test('a valid payload decrypts atomically to the exact plaintext', async () => {
  const key = await roomKey();
  const text = 'emoji 🔐 and diacritics ěščřžýáíé';
  assert.equal(await decryptMessage(key, await encryptMessage(key, text)), text);
});

test('Ed25519: forged or mismatched signatures are dropped', async () => {
  const me = await generateSigningIdentity();
  const mallory = await generateSigningIdentity();
  const signed = JSON.parse(await signPayload(me, stampPayload(JSON.stringify({ type: 'chat-message', text: 'hi' }), 'room-a')));

  assert.equal(await verifyPayload(signed), me.publicKey);

  const forgedSig = { ...signed, _sig: flipChar(signed._sig, 10) };
  assert.equal(await verifyPayload(forgedSig), null);
  const alteredText = { ...signed, text: 'changed' };
  assert.equal(await verifyPayload(alteredText), null);
  const swappedPk = { ...signed, _pk: mallory.publicKey };
  assert.equal(await verifyPayload(swappedPk), null);
  const swappedRoom = { ...signed, _room: 'room-b' };
  assert.equal(await verifyPayload(swappedRoom), null);
  const missingSig = { ...signed };
  delete missingSig._sig;
  assert.equal(await verifyPayload(missingSig), null);
  assert.equal(await verifyPayload({ ...signed, _sig: 'not-base64!' }), null);
});

test('cross-room isolation: replayed traffic from room A dies at every layer in room B', async () => {
  const me = await generateSigningIdentity();
  const keyA = await roomKey();
  const keyB = await roomKey();

  const wire = await encryptMessage(keyA, await signPayload(me, stampPayload(JSON.stringify({ type: 'chat-message', text: 'secret' }), 'room-a')));
  await assert.rejects(decryptMessage(keyB, wire));

  const inner = JSON.parse(await signPayload(me, stampPayload(JSON.stringify({ type: 'chat-message', text: 'secret' }), 'room-a')));
  assert.equal(validPayload(inner, 'room-b'), false);
});

test('replay window: duplicates rejected, eviction keeps the window bounded', () => {
  const replay = new ReplayWindow(4);
  assert.equal(replay.accept('m1'), true);
  assert.equal(replay.accept('m1'), false);
  assert.equal(replay.accept('m2'), true);
  for (const id of ['m3', 'm4', 'm5']) replay.accept(id);
  assert.equal(replay.accept('m1'), true);
  assert.equal(replay.accept('m3'), false);
});

test('timestamps: future and stale payloads are refused', () => {
  const live = JSON.parse(stampPayload(JSON.stringify({ type: 'typing', nick: 'a', alias: [0, 0, 0] }), 'room'));
  assert.equal(validPayload(live, 'room'), true);
  assert.equal(validPayload({ ...live, _sentAt: Date.now() - 61_000 }, 'room'), false);
  assert.equal(validPayload({ ...live, _sentAt: Date.now() + 31_000 }, 'room'), false);

  const content = JSON.parse(stampPayload(JSON.stringify({ type: 'chat-message', text: 'x' }), 'room'));
  assert.equal(validPayload({ ...content, _sentAt: Date.now() - 24 * 60 * 60 * 1000 - 1 }, 'room'), false);
  assert.equal(validPayload({ ...content, _id: undefined }, 'room'), false);
  assert.equal(validPayload({ ...content, _room: 42 }, 'room'), false);
});

test('local history: sealed plaintext opens only under its own key and context id', async () => {
  const key = await roomKey();
  const sealed = await sealLocal(key, 'msg-1', 'stored text');
  assert.equal(await openLocal(key, 'msg-1', sealed), 'stored text');
  assert.equal(await openLocal(key, 'msg-2', sealed), null);
  assert.equal(await openLocal(await roomKey(), 'msg-1', sealed), null);
  assert.equal(await openLocal(key, 'msg-1', flipChar(sealed, 20)), null);
  assert.equal(await openLocal(key, 'msg-1', 'garbage'), null);
});

test('message keys bind the room mode: a downgraded mode derives a key that opens nothing', async () => {
  const base = await hkdfKey(crypto.getRandomValues(new Uint8Array(32)));
  const live = await roomMessageKey(base, 'live');
  const ttl = await roomMessageKey(base, 'ttl-3600');
  const payload = await encryptMessage(live, 'mode-bound');
  assert.equal(await decryptMessage(live, payload), 'mode-bound');
  await assert.rejects(decryptMessage(ttl, payload));
});

const stamped = (value: Record<string, unknown>) => JSON.parse(stampPayload(JSON.stringify(value), 'room'));

test('message ids and creation times are bounded', () => {
  const content = stamped({ type: 'chat-message', id: 'abc', text: 'x', createdAt: Date.now() });
  assert.equal(validPayload(content, 'room'), true);
  for (const createdAt of [Date.now() + 31_000, Number.MAX_SAFE_INTEGER, -1, '1', null, Infinity]) {
    assert.equal(validPayload({ ...content, createdAt }, 'room'), false, String(createdAt));
    assert.equal(validPayload({ ...content, createdAt }, 'room', true), false, String(createdAt));
  }
  for (const id of ['', 'a b', 'a\nb', 'x'.repeat(65), 7]) assert.equal(validPayload({ ...content, id }, 'room'), false, String(id));

  const now = 1_000_000;
  assert.equal(messageTime(now - 5, now), now - 5);
  assert.equal(messageTime(now + 20_000, now), now, 'expiry never counts from the future');
  for (const bad of [now + 40_000, NaN, Infinity, 0, undefined, 'soon']) assert.equal(messageTime(bad, now), now);
});

test('a sender cannot switch off the room lifetime for one message', () => {
  assert.equal(messageTtl(undefined, 300), 300);
  assert.equal(messageTtl(0, 300), 300);
  assert.equal(messageTtl(-5, 300), 300);
  assert.equal(messageTtl(86400, 300), 300);
  assert.equal(messageTtl(30, 86400), 30);
  assert.equal(messageTtl(86400, 86400), 86400);
  assert.equal(messageTtl(MAX_OVERRIDE_TTL_SECONDS, 60), MAX_OVERRIDE_TTL_SECONDS);
  assert.equal(messageTtl(undefined, 0), 0);
  assert.equal(messageTtl(10, 0), 10);
  assert.equal(messageTtl(86400, 0), MAX_OVERRIDE_TTL_SECONDS);
  assert.equal(messageTtl(NaN, 0), 0);
});

test('attachment descriptions are checked before anything is fetched', () => {
  const url = 'https://encrypt.click/dl/00000000-0000-4000-8000-000000000000';
  const file = { name: 'a.png', size: 10, urls: [url], key: 'k'.repeat(43) };
  const content = stamped({ type: 'chat-message', id: 'f', file });
  assert.equal(validPayload(content, 'room'), true);
  const bad = [
    { name: 7 }, { name: 'x'.repeat(1025) }, { size: -1 }, { size: 1.5 }, { size: '10' }, { size: MAX_SINGLE_UPLOAD_BYTES + 1 },
    { urls: [url, url] }, { urls: Array.from({ length: 9 }, (_, i) => `${url}${i}`) },
  ];
  for (const change of bad) assert.equal(validPayload({ ...content, file: { ...file, ...change } }, 'room'), false, JSON.stringify(change).slice(0, 60));
  assert.equal(autoPreviewAllowed(MAX_AUTO_PREVIEW_BYTES), true);
  assert.equal(autoPreviewAllowed(MAX_AUTO_PREVIEW_BYTES + 1), false);
  assert.equal(autoPreviewAllowed(undefined), false);
});

function png(width: number, height: number, frames = 0): Uint8Array {
  const bytes = new Uint8Array(frames ? 53 : 33);
  const view = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  view.setUint32(8, 13);
  bytes.set(new TextEncoder().encode('IHDR'), 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  if (frames) {
    view.setUint32(33, 8);
    bytes.set(new TextEncoder().encode('acTL'), 37);
    view.setUint32(41, frames);
  }
  return bytes;
}

function gif(width: number, height: number, frames: number): Uint8Array {
  const size = [width & 255, width >> 8, height & 255, height >> 8];
  const header = [...new TextEncoder().encode('GIF89a'), ...size, 0, 0, 0];
  const frame = [0x2c, 0, 0, 0, 0, ...size, 0, 2, 1, 0, 0];
  return Uint8Array.from([...header, ...Array.from({ length: frames }, () => frame).flat(), 0x3b]);
}

test('an image is decoded unasked only when its own header says it is modest', () => {
  assert.equal(previewableImage(png(1920, 1080)), true);
  assert.equal(previewableImage(png(100_000, 100_000)), false);
  assert.equal(previewableImage(png(10_000, 10_000)), false);
  assert.equal(previewableImage(png(4000, 4000, 500)), false);
  assert.equal(previewableImage(gif(320, 200, 20)), true);
  assert.equal(previewableImage(gif(4000, 4000, 100)), false);
  assert.equal(previewableImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x01, 0x00, 0x01, 0x00, 3, 0, 0, 0])), true);
  assert.equal(previewableImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0xff, 0xff, 0xff, 0xff, 3, 0, 0, 0])), false);
  assert.equal(previewableImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), false);
  assert.equal(previewableImage(new Uint8Array(0)), false);
});

test('live control frames expire from replay memory instead of pushing messages out of it', () => {
  const typing = stamped({ type: 'typing' });
  assert.equal(liveExpiry(typing), typing._sentAt + 60_000);
  assert.equal(liveExpiry(stamped({ type: 'chat-message' })), null);
  const replay = new ReplayWindow(2);
  assert.equal(replay.accept('message'), true);
  for (let i = 0; i < 20; i++) assert.equal(replay.acceptControl(`control-${i}`, Date.now() + 60_000), true);
  assert.equal(replay.accept('message'), false);
  assert.equal(replay.acceptControl('control-0', Date.now() + 60_000), false);
});

test('an exported history leaves out disappearing, view-once and unsent messages', () => {
  const base = { time: 0, sender: 'Ada' };
  const doc = buildChatHistoryExport('r', [
    { ...base, id: 'kept', text: 'kept' },
    { ...base, id: 'once', text: 'once', once: true, ttl: 60 },
    { ...base, id: 'timed', text: 'timed', ttl: 30 },
    { ...base, id: 'pending', text: 'pending', pending: true },
    { ...base, id: 'failed', text: 'failed', failed: true },
    { ...base, id: 'zero', text: 'zero', ttl: 0, pending: false, failed: false },
  ], new Date(0));
  assert.deepEqual(doc.messages.map((message) => message.id), ['kept', 'zero']);
});
