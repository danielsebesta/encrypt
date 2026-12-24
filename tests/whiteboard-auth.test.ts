import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSigningIdentity, signPayload } from '../src/lib/roomSignature';
import { hkdfKey } from '../src/lib/kdf';
import type { TrustTable } from '../src/lib/chatIdentity';
import {
  stampEnvelope, validEnvelope, sealEnvelope, openEnvelope, signBoardItem, verifyBoardItem,
  ConnectionKeys, BoardTrust, LatestFrames, LIVE_MAX_AGE_MS, FUTURE_SKEW_MS, nextEdition,
} from '../src/lib/whiteboardProtocol';
import { validBoardChatItem } from '../src/lib/whiteboardRecords';
import { DOC_PART_BYTES } from '../src/lib/whiteboardSync';
import { bytesToB64, b64ToBytes, boardMessageBase, sealBoardMessage } from '../src/lib/whiteboardCrypto';
import { lookalike } from '../src/lib/alias';
import { MAX_EXTRA_LABELS, MAX_LABELS_PER_KEY, MAX_TRUST_LABELS, loadTrustTable, saveTrustTable } from '../src/lib/chatIdentity';
import { roomPasswordOk } from '../src/lib/chatRoomSettings';

const ROOM = 'channel-a';
const boardKey = async () => boardMessageBase(await hkdfKey(crypto.getRandomValues(new Uint8Array(32))));
const alias = [1, 2, 3];

test('stamps bind room, kind, time and a unique id', () => {
  const now = 1_760_000_000_000;
  const a = stampEnvelope('cursor', { x: 1, y: 2, alias }, ROOM, now);
  const b = stampEnvelope('cursor', { x: 1, y: 2, alias }, ROOM, now);
  assert.equal(a._kind, 'cursor');
  assert.equal(a._room, ROOM);
  assert.equal(a._sentAt, now);
  assert.notEqual(a._id, b._id);
  assert.equal(validEnvelope(a, 'cursor', ROOM, now), true);
  assert.equal(validEnvelope(stampEnvelope('cursor', { x: 1, alias, _kind: 'doc', _room: 'x' }, ROOM, now), 'cursor', ROOM, now), true);
});

test('stamp validation rejects other rooms, kinds, stale, future and malformed payloads', () => {
  const now = 1_760_000_000_000;
  const ok = stampEnvelope('verify', { alias }, ROOM, now);
  assert.equal(validEnvelope(ok, 'verify', 'channel-b', now), false);
  assert.equal(validEnvelope(ok, 'verify-ack', ROOM, now), false);
  assert.equal(validEnvelope(ok, 'unknown', ROOM, now), false);
  assert.equal(validEnvelope(ok, 'verify', ROOM, now + LIVE_MAX_AGE_MS + 1), false);
  assert.equal(validEnvelope(ok, 'verify', ROOM, now + LIVE_MAX_AGE_MS), true);
  assert.equal(validEnvelope(ok, 'verify', ROOM, now - FUTURE_SKEW_MS - 1), false);
  assert.equal(validEnvelope(ok, 'verify', ROOM, now - FUTURE_SKEW_MS), true);
  for (const field of ['_kind', '_room', '_sentAt', '_id']) {
    const missing = { ...ok };
    delete missing[field];
    assert.equal(validEnvelope(missing, 'verify', ROOM, now), false, field);
  }
  assert.equal(validEnvelope({ ...ok, _id: 'x'.repeat(65) }, 'verify', ROOM, now), false);
  assert.equal(validEnvelope({ ...ok, _sentAt: Infinity }, 'verify', ROOM, now), false);
  assert.equal(validEnvelope({ ...ok, alias: [99, 2, 3] }, 'verify', ROOM, now), false);
  assert.equal(validEnvelope({ ...ok, nick: 'Dan_1' }, 'verify', ROOM, now), true);
  for (const nick of ['', 'a b', '<b>', 'x'.repeat(25), 7, null]) assert.equal(validEnvelope({ ...ok, nick }, 'verify', ROOM, now), false, String(nick));
  assert.equal(validEnvelope(stampEnvelope('doc', {}, ROOM, now), 'doc', ROOM, now), false);
  assert.equal(validEnvelope(stampEnvelope('doc-part', { data: 'AAAA', edition: '' }, ROOM, now), 'doc-part', ROOM, now), true);
  for (const edition of [undefined, 7, 'x', '0'.repeat(26)]) assert.equal(validEnvelope(stampEnvelope('doc', { data: 'AAAA', edition }, ROOM, now), 'doc', ROOM, now), false, String(edition));
  assert.equal(validEnvelope(stampEnvelope('chat', {}, ROOM, now), 'chat', ROOM, now), false);
  assert.equal(validEnvelope(null, 'verify', ROOM, now), false);
  assert.equal(validEnvelope([ok], 'verify', ROOM, now), false);
  assert.equal(validEnvelope(ok, 'verify', '', now), false);
});

test('sealed envelopes open only with the right key, kind and room and a valid signature', async () => {
  const key = await boardKey();
  const other = await boardKey();
  const me = await generateSigningIdentity();
  const sealed = await sealEnvelope(key, me, 'cursor', { x: 4, y: 5, alias }, ROOM);

  const opened = await openEnvelope(key, sealed, 'cursor', ROOM);
  assert.equal(opened?.signer, me.publicKey);
  assert.equal(opened?.body.x, 4);
  assert.equal(await openEnvelope(other, sealed, 'cursor', ROOM), null);
  assert.equal(await openEnvelope(key, sealed, 'verify', ROOM), null);
  assert.equal(await openEnvelope(key, sealed, 'cursor', 'channel-b'), null);
  assert.equal(await openEnvelope(key, sealed, 'cursor', ROOM, Date.now() + LIVE_MAX_AGE_MS + 1000), null);
  assert.equal(await openEnvelope(key, 'not-a-payload', 'cursor', ROOM), null);

  const unsigned = await sealBoardMessage(key, JSON.stringify(stampEnvelope('cursor', { x: 1, y: 1, alias }, ROOM)));
  assert.equal(await openEnvelope(key, unsigned, 'cursor', ROOM), null);

  const signed = JSON.parse(await signPayload(me, JSON.stringify(stampEnvelope('cursor', { x: 1, y: 1, alias }, ROOM))));
  const tampered = await sealBoardMessage(key, JSON.stringify({ ...signed, alias: [4, 5, 6] }));
  assert.equal(await openEnvelope(key, tampered, 'cursor', ROOM), null);
});

test('board chat items carry their author signature bound to the room', async () => {
  const me = await generateSigningIdentity();
  const item = await signBoardItem(me, { id: 'abc123', text: 'hello', alias: [1, 2, 3] as [number, number, number], at: 1_760_000_000_000 }, ROOM);
  assert.equal(validBoardChatItem(item), true);
  assert.equal('_room' in item, false);
  assert.equal(await verifyBoardItem(item, ROOM), me.publicKey);
  assert.equal(await verifyBoardItem(item, 'channel-b'), null);
  assert.equal(await verifyBoardItem({ ...item, text: 'changed' }, ROOM), null);
  const mallory = await generateSigningIdentity();
  assert.equal(await verifyBoardItem({ ...item, _pk: mallory.publicKey }, ROOM), null);
  assert.equal(await verifyBoardItem(null, ROOM), null);
});

test('a relay connection id stays bound to the first key that signs from it', () => {
  const keys = new ConnectionKeys();
  assert.equal(keys.bind('conn-1', 'key-a'), true);
  assert.equal(keys.bind('conn-1', 'key-a'), true);
  assert.equal(keys.bind('conn-1', 'key-b'), false);
  assert.equal(keys.bind('conn-2', 'key-b'), true);
  assert.equal(keys.get('conn-1'), 'key-a');
  assert.equal(keys.bind('', 'key-a'), false);
  assert.equal(keys.bind(undefined, 'key-a'), false);
});

test('trust is first come per label, flags changed keys and lookalike names, and can be accepted', () => {
  const table: TrustTable = {};
  let saves = 0;
  let changes = 0;
  const trust = new BoardTrust(table, { pk: 'me', key: '0-0-0', name: 'Calm Owl' }, () => { saves++; }, () => { changes++; });
  assert.deepEqual(table['0-0-0'], ['me']);
  assert.equal(trust.note('me', '0-0-0', 'Calm Owl'), true);

  assert.equal(trust.note('alice', '1-2-3', 'Swift Fox'), true);
  assert.deepEqual(table['1-2-3'], ['alice']);
  assert.equal(trust.note('mallory', '1-2-3', 'Swift Fox'), false);
  assert.equal(trust.note('mallory2', '1-2-200', 'Swift  fox'), false);
  assert.equal(table['1-2-200'], undefined);
  assert.equal(trust.note('mallory3', '0-0-90', 'Calm 0wl'), false);
  assert.equal(trust.note('bob', '4-5-6', 'Bold Bear'), true);
  assert.equal(trust.members.get('mallory')?.trusted, false);

  assert.equal(trust.accept('mallory'), true);
  assert.equal(trust.note('mallory', '1-2-3', 'Swift Fox'), true);
  assert.deepEqual(table['1-2-3'], ['alice', 'mallory']);
  assert.equal(trust.accept('nobody'), false);
  assert.ok(saves >= 4);
  assert.ok(changes >= 5);

  const again = new BoardTrust(table, { pk: 'me', key: '0-0-0', name: 'Calm Owl' });
  assert.equal(again.note('alice', '1-2-3', 'Swift Fox'), true);
  assert.equal(again.note('eve', '1-2-3', 'Swift Fox'), false);
});

test('a typed name on a board is guarded like a random one', () => {
  const trust = new BoardTrust({}, { pk: 'me', key: 'nick:dan', name: 'Dan' });
  assert.equal(trust.note('alice', 'nick:alice', 'Alice', { a: 1, n: 2, h: 3 }), true);
  assert.deepEqual(trust.members.get('alice')?.alias, { a: 1, n: 2, h: 3 });
  assert.equal(trust.note('mallory', 'nick:alice', 'ALICE'), false);
  assert.equal(trust.note('mallory2', 'nick:a1ice', 'A1ice'), false);
  assert.equal(trust.note('mallory3', 'nick:d-a-n', 'D-a-n'), false);
});

test('lookalike folds case, accents, spacing and common character swaps', () => {
  assert.equal(lookalike('Rychlá Liška'), lookalike('rychla  liska'));
  assert.equal(lookalike('Calm Owl'), lookalike('ca1m 0wl'));
  assert.equal(lookalike('Modern'), lookalike('Modem'));
  assert.equal(lookalike('Calm Owl'), lookalike('Calm-Ovvl'));
  assert.equal(lookalike('vwx'), lookalike('wvx'), 'three strokes read the same however they are split');
  assert.notEqual(lookalike('Swift Fox'), lookalike('Bold Bear'));
  for (const [a, b] of [['Clara', 'Dara'], ['Anna', 'Ama'], ['Eva', 'Ewa'], ['Maria', 'Mana'], ['Team6', 'TeamG']]) assert.notEqual(lookalike(a), lookalike(b), `${a} and ${b} are different names`);
  const trust = new BoardTrust({}, { pk: 'me', key: '0-0-0', name: 'Calm Owl' });
  assert.equal(trust.note('alice', '4-15-90', 'Ciepły Sokół'), true);
  assert.equal(trust.note('mallory', 'nick:cieply-sokol', 'Cieply-Sokol'), false);
  assert.equal(trust.note('mallory', 'nick:calm-ovvl', 'Calm-Ovvl'), false);
});

test('one key cannot fill the trust table by changing names', () => {
  const table: TrustTable = {};
  let largest = 0;
  const trust = new BoardTrust(table, { pk: 'me', key: 'nick:dan', name: 'Dan' }, (saved) => { largest = Math.max(largest, JSON.stringify(saved).length); });
  trust.note('alice', 'nick:alice', 'Alice');
  for (let i = 0; i < 400; i++) assert.equal(trust.note('mallory', `nick:m-${i}x`, `m-${i}x`), i < MAX_LABELS_PER_KEY);
  assert.equal(Object.values(table).filter((keys) => keys.includes('mallory')).length, MAX_LABELS_PER_KEY);
  assert.ok(largest < 1000, String(largest));
  assert.deepEqual([table['nick:alice'], table['nick:dan']], [['alice'], ['me']]);
  assert.equal(trust.note('mallory', 'nick:m-0x', 'm-0x'), true, 'a name it already holds keeps working');
});

test('a name a member left stays theirs, however many names came after it', () => {
  const table: TrustTable = {};
  const trust = new BoardTrust(table, { pk: 'me', key: 'nick:dan', name: 'Dan' }, () => {}, () => {}, (key) => key.replace('nick:', ''));
  const names = ['Alice', ...Array.from({ length: 7 }, (_, i) => `try-${i}x`), 'Alice', 'Zoe', ...Array.from({ length: 12 }, (_, i) => `more-${i}x`)];
  for (const name of names) {
    assert.equal(trust.note('alice', `nick:${name.toLowerCase()}`, name), true, name);
    assert.deepEqual(table['nick:alice'], ['alice']);
  }
  assert.equal(trust.note('mallory', 'nick:alice', 'Alice'), false);
  assert.equal(trust.note('mallory', 'nick:a1ice', 'A1ice'), false);
  assert.equal(trust.note('alice', 'nick:alice', 'Alice'), true);
});

test('members who change names often share an allowance and leave room for newcomers', () => {
  const table: TrustTable = {};
  const trust = new BoardTrust(table, { pk: 'me', key: 'nick:dan', name: 'Dan' });
  for (let k = 0; k < 20; k++) for (let i = 0; i < MAX_LABELS_PER_KEY; i++) trust.note(`key-${k}`, `nick:n-${k}-${i}x`, `n-${k}-${i}x`);
  assert.equal(Object.keys(table).length, 1 + 20 * 8 + MAX_EXTRA_LABELS);
  assert.equal(trust.note('carol', 'nick:carol', 'Carol'), true);
});

test('many keys fill the trust table only to its limit, and then nobody new is trusted', () => {
  const table: TrustTable = {};
  const trust = new BoardTrust(table, { pk: 'me', key: 'nick:dan', name: 'Dan' });
  trust.note('alice', 'nick:alice', 'Alice');
  for (let i = 0; i < MAX_TRUST_LABELS + 20; i++) trust.note(`key-${i}`, `nick:n-${i}x`, `n-${i}x`);
  assert.equal(Object.keys(table).length, MAX_TRUST_LABELS);
  assert.equal(trust.note('alice', 'nick:alice', 'Alice'), true, 'known names keep working');
  assert.equal(trust.note('mallory', 'nick:alice', 'Alice'), false);
  assert.equal(trust.note('carol', 'nick:carol', 'Carol'), false);
  assert.equal(trust.accept('carol'), true, 'the user can still decide');
  assert.equal(trust.note('carol', 'nick:carol', 'Carol'), true);
});

test('a key accepted at the limit is still trusted after a reload', async (t) => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'localStorage'); });
  const [me, carol, erin] = await Promise.all([1, 2, 3].map(async () => (await generateSigningIdentity()).publicKey));
  const self = { pk: me, key: 'nick:dan', name: 'Dan' };
  const open = () => new BoardTrust(loadTrustTable('whiteboard:a'), self, (table) => saveTrustTable('whiteboard:a', table));
  const member = (i: number) => `${String(i).padEnd(43, 'A')}${carol.slice(43)}`;
  const first = open();
  for (let i = 0; i < MAX_TRUST_LABELS + 20; i++) first.note(member(i), `nick:n-${i}x`, `n-${i}x`);
  assert.equal(first.note(carol, 'nick:carol', 'Carol'), false);
  assert.equal(first.accept(carol), true);
  const before = loadTrustTable('whiteboard:a');
  assert.equal(Object.keys(before).length, MAX_TRUST_LABELS + 1);

  const again = open();
  assert.equal(again.note(carol, 'nick:carol', 'Carol'), true);
  assert.equal(again.note(member(0), 'nick:n-0x', 'n-0x'), true);
  assert.equal(again.note(erin, 'nick:n-0x', 'n-0x'), false);
  assert.equal(again.note(erin, 'nick:erin', 'Erin'), false);
  assert.deepEqual(loadTrustTable('whiteboard:a'), before);
  assert.deepEqual(loadTrustTable('whiteboard:b'), {});
});

test('a click right after a rename does not trust the new name', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_760_000_000_000 });
  const table: TrustTable = {};
  const trust = new BoardTrust(table, { pk: 'me', key: '0-0-0', name: 'Calm Owl' });
  trust.note('dan', 'nick:dan', 'Dan');
  trust.note('alice', 'nick:alice', 'Alice');
  trust.note('mallory', 'nick:dan', 'Dan');
  trust.note('mallory', 'nick:alice', 'Alice');
  assert.equal(trust.accept('mallory'), false);
  assert.deepEqual(table['nick:alice'], ['alice']);
  t.mock.timers.tick(1000);
  assert.equal(trust.accept('mallory'), true);
  assert.deepEqual(table['nick:alice'], ['alice', 'mallory']);
});

test('a full signed doc part still fits under the relay payload cap', async () => {
  const key = await boardKey();
  const me = await generateSigningIdentity();
  const part = new Uint8Array(DOC_PART_BYTES + 13).map((_, i) => (i * 7) % 256);
  const sealed = await sealEnvelope(key, me, 'doc-part', { data: bytesToB64(part), edition: nextEdition('') }, 'c'.repeat(64));
  assert.ok(sealed.length < 720000, String(sealed.length));
  const opened = await openEnvelope(key, sealed, 'doc-part', 'c'.repeat(64));
  assert.deepEqual(b64ToBytes(opened!.body.data as string), part);
});

test('boards opened from a chat invite get a password that may create them', () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const draw = () => {
    const bytes = crypto.getRandomValues(new Uint32Array(20));
    const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]);
    return [0, 5, 10, 15].map((i) => chars.slice(i, i + 5).join('')).join('-');
  };
  let firstTry = 0;
  for (let n = 0; n < 500; n++) {
    const room = `chat-${n.toString(16).padStart(32, '0')}`;
    let password = draw();
    if (roomPasswordOk(password, room)) firstTry++;
    for (let tries = 0; !roomPasswordOk(password, room) && tries < 20; tries++) password = draw();
    assert.equal(roomPasswordOk(password, room), true, password);
  }
  assert.ok(firstTry >= 490, `only ${firstTry} of 500 passed on the first draw`);
  assert.equal(roomPasswordOk('hunter2', 'board'), false);
});

test('queued cursor frames behind a newer one from the same peer are skipped', () => {
  const frames = new LatestFrames();
  const a1 = {}, a2 = {}, b1 = {};
  frames.queue('a', a1);
  frames.queue('b', b1);
  frames.queue('a', a2);
  assert.equal(frames.take('a', a1), false);
  assert.equal(frames.take('b', b1), true);
  assert.equal(frames.take('a', a2), true);
  assert.equal(frames.take('a', a2), false);
});
