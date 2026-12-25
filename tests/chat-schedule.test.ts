import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEDULE_PRESETS,
  formatScheduleAt,
  parseScheduledDrafts,
  readSealedDrafts,
  scheduleAt,
  scheduleStorageKey,
  validSendAt,
  writeScheduledDrafts,
  writeSealedDrafts,
  readScheduledDrafts,
} from '../src/lib/chatSchedule';
import { PANIC_FLAG, beginWipeEpoch, endWipeEpoch, getWipeEpoch, wipeRoomStorage } from '../src/lib/appWipe';

test('schedule presets stay within the allowed window', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  for (const preset of SCHEDULE_PRESETS) {
    const at = scheduleAt(preset.offsetMs, now);
    assert.equal(validSendAt(at, now), true, preset.id);
  }
  assert.equal(validSendAt(now + 1_000, now), false);
  assert.equal(validSendAt(now + 8 * 24 * 60 * 60_000, now), false);
});

test('a scheduled message says the time it leaves, and the date only when it is further away', () => {
  const now = new Date(2026, 0, 1, 12, 0).getTime();
  assert.equal(formatScheduleAt(now + 3_600_000, 'cs', now), '13:00');
  assert.match(formatScheduleAt(now + 3_600_000, 'en', now), /^1:00\sPM$/);
  assert.match(formatScheduleAt(now + 2 * 24 * 3_600_000, 'cs', now), /2026/);
});

test('scheduled drafts round-trip through session storage helpers', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  } as Storage;
  const drafts = [
    { id: 'a', text: 'later', sendAt: now + 60_000, once: true, replyTo: 'm1' },
    { id: 'b', text: 'soon', sendAt: now + 30_000, once: false },
  ];
  writeScheduledDrafts(storage, 'room', 'channel', drafts);
  assert.equal(store.has(scheduleStorageKey('room', 'channel')), true);
  const restored = readScheduledDrafts(storage, 'room', 'channel', now);
  assert.deepEqual(restored.map((d) => d.id), ['b', 'a']);
  assert.equal(parseScheduledDrafts(JSON.stringify([{ id: 1 }]), now).length, 0);
  writeScheduledDrafts(storage, 'room', 'channel', []);
  assert.equal(store.has(scheduleStorageKey('room', 'channel')), false);
});

test('sealed drafts round-trip through the room key and never store plaintext', async () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  } as Storage;
  const drafts = [{ id: 'a', text: 'secret later', sendAt: now + 60_000, once: false }];
  const seal = async (text: string) => `sealed:${Buffer.from(text).toString('base64')}`;
  const open = async (sealed: string) => sealed.startsWith('sealed:') ? Buffer.from(sealed.slice(7), 'base64').toString('utf8') : null;
  await writeSealedDrafts(storage, 'room', 'channel', drafts, seal);
  const raw = store.get(scheduleStorageKey('room', 'channel'))!;
  assert.equal(raw.includes('secret later'), false);
  assert.deepEqual((await readSealedDrafts(storage, 'room', 'channel', open, now)).map((d) => d.id), ['a']);
  assert.deepEqual(await readSealedDrafts(storage, 'room', 'channel', async () => null, now), []);
  await writeSealedDrafts(storage, 'room', 'channel', [], seal);
  assert.equal(store.has(scheduleStorageKey('room', 'channel')), false);
});

test('legacy plaintext drafts still read and are resealed on the next write', async () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0);
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  } as Storage;
  writeScheduledDrafts(storage, 'room', 'channel', [{ id: 'a', text: 'old', sendAt: now + 60_000, once: false }]);
  const restored = await readSealedDrafts(storage, 'room', 'channel', async () => null, now);
  assert.deepEqual(restored.map((d) => d.id), ['a']);
  await writeSealedDrafts(storage, 'room', 'channel', restored, async (text) => `s:${text.length}`);
  assert.equal(JSON.parse(store.get(scheduleStorageKey('room', 'channel'))!).v, 2);
});

test('sealed drafts are never written across a panic wipe', async () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  } as Storage;
  const drafts = [{ id: 'a', text: 'secret later', sendAt: Date.now() + 60_000, once: false }];
  const key = scheduleStorageKey('room', 'channel');

  for (const wipe of [() => wipeRoomStorage(storage, storage), () => { beginWipeEpoch(); }, () => storage.setItem(PANIC_FLAG, String(Date.now()))]) {
    const gate = Promise.withResolvers<string>();
    const pending = writeSealedDrafts(storage, 'room', 'channel', drafts, () => gate.promise);
    wipe();
    gate.resolve('late');
    await pending;
    assert.equal(store.has(key), false);
    storage.removeItem(PANIC_FLAG);
    endWipeEpoch();
  }

  let sealed = 0;
  const seal = async () => { sealed++; return 'x'; };
  beginWipeEpoch();
  await writeSealedDrafts(storage, 'room', 'channel', drafts, seal);
  const captured = getWipeEpoch();
  endWipeEpoch();
  await writeSealedDrafts(storage, 'room', 'channel', drafts, seal, captured);
  assert.equal(sealed, 0);
  assert.equal(store.has(key), false);
  await writeSealedDrafts(storage, 'room', 'channel', drafts, seal);
  assert.equal(store.has(key), true);
});
