import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as Y from 'yjs';
import { handOffPassword } from '../src/lib/roomVault';
import { generateSigningIdentity } from '../src/lib/roomSignature';
import { aliasName, parseAlias } from '../src/lib/alias';
import type { TrustTable } from '../src/lib/chatIdentity';
import { ReplayWindow } from '../src/lib/roomAccess';
import {
  BoardItemSigners, BoardTrust, PeerSession, freshEnvelope, signBoardItem, stampEnvelope, LIVE_MAX_AGE_MS,
} from '../src/lib/whiteboardProtocol';
import {
  BOARD_DOC_MAX_BYTES, BOARD_JOIN_MAX_BYTES, BOARD_SYNC_MAX_BYTES, BoardDocLimit, BoardRefetch, liveBoard, BoardSnapshot, BoardSyncQueue, admitBoardChat, boardImportBytes, encodeBoardBackup, guardBoardDoc, parseBoardBackup, splitDocUpdate, mergeBoardImport, readBoardImport, refusedAssets, takeBoardPassword,
} from '../src/lib/whiteboardSync';
import { BOARD_ASSET_BYTES, BOARD_CHAT_KEEP, assetBytes, type BoardChatItem } from '../src/lib/whiteboardRecords';
import { boardLocalKey, openLocalBoard, sealLocalBoard } from '../src/lib/whiteboardCrypto';
import { allowLocalBoards, forgetLocalBoards, loadLocalBoard, saveLocalBoard, suppressLocalBoards } from '../src/lib/whiteboardLocalStore';
import { PANIC_FLAG, beginWipeEpoch, endWipeEpoch } from '../src/lib/appWipe';
import { hkdfKey } from '../src/lib/kdf';
import { webpPicture } from './boardPictures';
import { installMemoryIdb } from './memoryIdb';

const ROOM = 'channel-a';
const ORIGINS = { local: 'local', prune: 'prune' };

beforeEach(() => {
  allowLocalBoards();
  installMemoryIdb();
});

const shape = (id: string, type = 'text', props: Record<string, unknown> = { text: 'hi', color: 'black', size: 'm' }) =>
  ({ id, typeName: 'shape', type, x: 0, y: 0, rot: 0, z: 1, props });
const image = (id: string, assetId: string) => shape(id, 'image', { w: 10, h: 10, assetId });
// 500 000 bytes of "picture", so 25 fit the 12 MiB budget and the 26th does not.
const PICTURE_DATA = webpPicture(100, 100, 500_001);
const picture = (width = 100) => ({ mime: 'image/webp', width, height: 100, data: width === 100 ? PICTURE_DATA : webpPicture(width, 100, 500_001) });
const FITTING = Math.floor(BOARD_ASSET_BYTES / assetBytes(PICTURE_DATA));
const alias = [1, 2, 3] as [number, number, number];

async function savedItem(identity: Awaited<ReturnType<typeof generateSigningIdentity>>, id: string, text = 'hello', room = ROOM) {
  return signBoardItem(identity, { id, text, alias, at: 1_760_000_000_000 }, room) as Promise<BoardChatItem>;
}

const fakeItem = (id: string): BoardChatItem =>
  ({ id, text: 'junk', alias, at: 1_760_000_000_000, _pk: `${'k'.repeat(42)}A.${'h'.repeat(42)}A`, _pq: `${'q'.repeat(1749)}A`, _sig: `${'s'.repeat(85)}A`, _pqsig: `${'p'.repeat(3226)}A` });

/** Applies what `write` does on another client to `target`, the way a relayed envelope arrives. */
function receive(target: Y.Doc, write: (doc: Y.Doc) => void) {
  const source = new Y.Doc();
  Y.applyUpdate(source, Y.encodeStateAsUpdate(target));
  write(source);
  Y.applyUpdate(target, Y.encodeStateAsUpdate(source, Y.encodeStateVector(target)), 'remote');
}

function guarded() {
  const doc = new Y.Doc();
  guardBoardDoc(doc, ORIGINS);
  return doc;
}

const total = (doc: Y.Doc) => [...doc.getMap<any>('assets').values()].reduce((sum, a) => sum + assetBytes(a.data), 0);
const verify = (signers: BoardItemSigners) => (item: BoardChatItem) => signers.of(item, ROOM);

test('a lookalike of a label trusted in an earlier session is flagged after a reload', () => {
  const dict: Record<string, string> = { 'chat.alias.adj.1': 'Swift', 'chat.alias.animal.2': 'Fox' };
  const labelName = (key: string) => {
    const parsed = parseAlias(key.split('-').map(Number));
    return parsed ? aliasName(dict, parsed) : key;
  };
  const table: TrustTable = { '1-2-3': ['alice'] };
  const saved: TrustTable[] = [];
  const reloaded = new BoardTrust(table, { pk: 'me', key: '0-0-0', name: 'Calm Owl' }, (t) => saved.push(structuredClone(t)), () => {}, labelName);
  assert.equal(reloaded.note('mallory', '1-2-200', labelName('1-2-200')), false);
  assert.equal(table['1-2-200'], undefined);
  assert.ok(saved.every((t) => !t['1-2-200']));
  assert.equal(reloaded.note('alice', '1-2-200', labelName('1-2-200')), true, 'the trusted key may change its colour');
  assert.equal(reloaded.note('bob', '4-5-6', 'Bold Bear'), true);
});

test('verify frames stay remembered through a flood that empties the sliding window', () => {
  const replay = new ReplayWindow(4);
  const now = 1_760_000_000_000;
  const control = stampEnvelope('verify', { alias }, ROOM, now);
  const ack = stampEnvelope('verify-ack', { alias }, ROOM, now);
  const cursor = stampEnvelope('cursor', { alias }, ROOM, now);
  assert.equal(freshEnvelope(replay, 'verify', control, now), true);
  assert.equal(freshEnvelope(replay, 'verify-ack', ack, now), true);
  assert.equal(freshEnvelope(replay, 'cursor', cursor, now), true);
  assert.equal(freshEnvelope(replay, 'cursor', cursor, now), false);
  for (let i = 0; i < 50; i++) freshEnvelope(replay, 'cursor', stampEnvelope('cursor', { alias }, ROOM, now), now);
  assert.equal(freshEnvelope(replay, 'verify', control, now + LIVE_MAX_AGE_MS), false);
  assert.equal(freshEnvelope(replay, 'verify-ack', ack, now + LIVE_MAX_AGE_MS), false);
});

test('a connection is greeted once and stays gone after it leaves', () => {
  const peers = new PeerSession();
  assert.equal(peers.greet('a'), true);
  assert.equal(peers.greet('a'), false);
  peers.leave('a');
  peers.leave('b');
  assert.equal(peers.left('a'), true);
  assert.equal(peers.greet('b'), false, 'a verify decrypted after the departure adds nothing');
  assert.equal(new PeerSession().greet('b'), true, 'a rejoin starts over');
});

test('a copied signature does not authenticate a changed saved message', async () => {
  const victim = await generateSigningIdentity();
  const item = await savedItem(victim, 'original');
  const signers = new BoardItemSigners();
  assert.equal(await signers.of(item, ROOM), victim.publicKey);
  for (const forged of [{ ...item, id: 'forged' }, { ...item, text: 'send money' }, { ...item, at: 1 }, { ...item, alias: [4, 5, 6] }]) {
    assert.equal(await signers.of(forged, ROOM), null);
  }
  assert.equal(await signers.of(item, 'channel-b'), null);

  const doc = new Y.Doc();
  doc.getArray('chat').push([item, { ...item, id: 'forged', text: 'send money' }]);
  const admitted = await admitBoardChat(doc.getArray('chat'), verify(signers), ORIGINS.prune);
  assert.deepEqual(admitted.map((m) => m.item.text), ['hello']);
  assert.equal(doc.getArray('chat').length, 1);
});

test('waiting full-board sends are coalesced, encoded at their turn and dropped when the peer leaves', async () => {
  let chain = Promise.resolve();
  const sent: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const queue = new BoardSyncQueue((task) => { chain = chain.then(task); }, async (to) => { sent.push(to); await gate; });
  assert.equal(queue.request('a'), true);
  assert.equal(queue.request('b'), true);
  for (let i = 0; i < 100; i++) assert.equal(queue.request('b'), false);
  assert.equal(queue.request('c'), true);
  queue.cancel('c');
  release();
  await chain;
  assert.deepEqual(sent, ['a', 'b']);

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    queue.request('late', 1500);
    queue.request('gone', 1500);
    queue.request('', 0);
    queue.cancel('gone');
    mock.timers.tick(1500);
    await chain;
    assert.deepEqual(sent, ['a', 'b', '', 'late']);
    queue.request('reset', 1500);
    queue.clear();
    mock.timers.tick(1500);
    await chain;
    assert.equal(sent.length, 4);
  } finally {
    mock.timers.reset();
  }
});

test('remote pictures past the board budget never stay in the document', () => {
  const doc = guarded();
  receive(doc, (source) => {
    for (let i = 0; i < FITTING + 5; i++) source.getMap('assets').set(`asset:${i}`, picture());
  });
  assert.equal(doc.getMap('assets').size, FITTING);
  assert.ok(total(doc) <= BOARD_ASSET_BYTES);
  receive(doc, (source) => source.getMap('assets').set('asset:more', picture()));
  assert.equal(doc.getMap('assets').has('asset:more'), false);
  receive(doc, (source) => source.getMap('assets').set('asset:0', picture()));
  assert.equal(doc.getMap('assets').has('asset:0'), true, 'replacing a picture is counted once');
  receive(doc, (source) => {
    source.getMap('assets').delete('asset:1');
    source.getMap('assets').set('asset:swap', picture());
  });
  assert.equal(doc.getMap('assets').has('asset:swap'), true);
  assert.deepEqual(refusedAssets(doc.getMap('assets'), ['asset:0', 'asset:swap']), []);
});

test('remote entries that are not board content leave the document, local writes are left alone', () => {
  const doc = guarded();
  const pruned: unknown[] = [];
  doc.on('update', (_update: Uint8Array, origin: unknown) => pruned.push(origin));
  receive(doc, (source) => {
    const records = source.getMap('records');
    records.set('shape:ok', shape('shape:ok'));
    records.set('shape:unknown-prop', shape('shape:unknown-prop', 'text', { text: 'x'.repeat(30_000), color: 'black', size: 'm' }));
    records.set('asset:collide', shape('asset:collide'));
    records.set('shape:blob', 'x'.repeat(1000));
    records.set('shape:nested', new Y.Map());
    records.set('shape:wrong-id', shape('shape:other'));
    source.getMap('assets').set('asset:svg', { ...picture(), mime: 'image/svg+xml' });
    source.getMap('assets').set('shape:ok', picture());
    source.getArray('chat').push(['not a message']);
  });
  assert.deepEqual([...doc.getMap('records').keys()].sort(), ['shape:ok', 'shape:unknown-prop']);
  assert.equal(doc.getMap('assets').size, 0);
  assert.ok(pruned.includes('prune'));
  doc.transact(() => doc.getMap('records').set('shape:mine', 'anything'), 'local');
  assert.equal(doc.getMap('records').has('shape:mine'), true);
});

test('content where the board never reads leaves the document even when it is merged unchecked', () => {
  const doc = guarded();
  const marker = 'hidden-payload'.repeat(20);
  receive(doc, (source) => {
    source.getMap('records').set('shape:ok', shape('shape:ok'));
    source.getMap('other').set('a', marker);
    source.getText('text').insert(0, marker);
    source.getText('text').format(0, 5, { note: marker });
    source.getArray('list').push([new Y.Map([['a', marker]])]);
  });
  for (const root of ['records', 'assets']) receive(doc, (source) => {
    const shadow = new Y.Doc();
    shadow.getArray(root).push([marker]);
    Y.applyUpdate(source, Y.encodeStateAsUpdate(shadow));
  });
  receive(doc, (source) => {
    const shadow = new Y.Doc();
    shadow.getMap('chat').set('a', marker);
    shadow.getText('chat2');
    Y.applyUpdate(source, Y.encodeStateAsUpdate(shadow));
  });
  receive(doc, (source) => {
    const shadow = new Y.Doc();
    shadow.getText('chat').insert(0, 'abc');
    shadow.getText('chat').format(0, 2, { note: marker });
    Y.applyUpdate(source, Y.encodeStateAsUpdate(shadow));
  });
  assert.doesNotMatch(Buffer.from(Y.encodeStateAsUpdate(doc)).toString('latin1'), /hidden-payload/);
  assert.deepEqual([...doc.getMap('records').keys()], ['shape:ok']);
});

const bulky = (id: string) => shape(id, 'text', { text: 'x'.repeat(10_000), color: 'black', size: 'm' });
const updateOf = (target: Y.Doc, write: (doc: Y.Doc) => void) => {
  const source = new Y.Doc();
  Y.applyUpdate(source, Y.encodeStateAsUpdate(target));
  const before = Y.encodeStateVector(source);
  write(source);
  return Y.encodeStateAsUpdate(source, before);
};

test('remote updates cannot grow the document past its limit, and a full board can be emptied', () => {
  const doc = guarded();
  const limit = new BoardDocLimit(doc, 50_000, 5000);
  const add = (key: string) => updateOf(doc, (source) => source.getMap('records').set(key, bulky(key)));
  for (let i = 0; i < 4; i++) assert.equal(limit.apply(add(`shape:${i}`), 'remote'), true);
  assert.equal(limit.apply(add('shape:big'), 'remote'), false);
  assert.equal(doc.getMap('records').size, 4);
  assert.ok(Y.encodeStateAsUpdate(doc).length <= 50_000);
  assert.equal(limit.apply(Y.encodeStateAsUpdate(doc), 'remote'), true, 'a full sync of what is already here is not counted twice');

  doc.transact(() => { for (let i = 4; i < 9; i++) doc.getMap('records').set(`shape:${i}`, bulky(`shape:${i}`)); }, 'local');
  const clear = updateOf(doc, (source) => { for (const key of [...source.getMap('records').keys()]) source.getMap('records').delete(key); });
  assert.equal(limit.apply(clear, 'remote'), true, 'deletions pass even over the limit');
  assert.equal(doc.getMap('records').size, 0);
  assert.equal(limit.apply(add('shape:again'), 'remote'), true, 'the freed room is used again');
});

/** A limit on a clock of its own, where encoding the document takes `cost` milliseconds. */
function counted(doc: Y.Doc, maxBytes: number, cost: number) {
  const clock = { at: 0, cost: 0, encodings: 0 };
  class Counted extends BoardDocLimit {
    encode() {
      clock.encodings++;
      clock.cost = cost;
      return super.encode();
    }
  }
  const limit = new Counted(doc, maxBytes, undefined, () => {
    const { at } = clock;
    clock.at += clock.cost;
    clock.cost = 0;
    return at;
  });
  return { limit, clock };
}

test('refused updates do not measure a full board again while nothing changed', () => {
  const doc = guarded();
  const { limit, clock } = counted(doc, 42_000, 200);
  const refetch = new BoardRefetch();
  const add = (key: string) => updateOf(doc, (source) => source.getMap('records').set(key, bulky(key)));
  for (let i = 0; i < 4; i++) limit.apply(add(`shape:${i}`), 'remote');
  const before = clock.encodings;
  const refused = add('shape:more');
  const nothing = Y.encodeStateAsUpdate(new Y.Doc());
  for (let i = 0; i < 300; i++) {
    assert.equal(limit.apply(refused, 'remote'), false);
    refetch.miss(limit.refused);
    assert.equal(refetch.due(limit), null);
    limit.apply(nothing, 'remote');
    limit.apply(Y.encodeStateAsUpdate(doc), 'remote');
  }
  assert.ok(clock.encodings - before <= 1, String(clock.encodings - before));

  limit.encode();
  const saved = clock.encodings;
  assert.equal(limit.apply(refused, 'remote'), false);
  assert.equal(clock.encodings, saved, 'encoding the board for another reason tells its size as well');
});

test('changes that keep coming in on a full board cannot make measuring take all the time', () => {
  const doc = guarded();
  const { limit, clock } = counted(doc, 50_000, 200);
  doc.transact(() => { for (let i = 0; i < 500; i++) doc.getMap('records').set(`shape:${i}`, shape(`shape:${i}`)); }, 'local');
  doc.transact(() => { for (let i = 0; i < 6; i++) doc.getMap('records').set(`shape:big${i}`, bulky(`shape:big${i}`)); }, 'local');
  const refused = updateOf(doc, (source) => source.getMap('records').set('shape:more', bulky('shape:more')));
  const start = clock.at;
  for (let i = 0; i < 500; i++) {
    clock.at += 100;
    assert.equal(limit.apply(updateOf(doc, (source) => source.getMap('records').delete(`shape:${i}`)), 'remote'), true);
    assert.equal(limit.apply(refused, 'remote'), false);
  }
  const elapsed = clock.at - start;
  assert.ok(clock.encodings * 200 <= 1200 + elapsed * 0.05 + 200, `${clock.encodings} measurements in ${elapsed} ms`);

  doc.transact(() => { for (let i = 0; i < 6; i++) doc.getMap('records').delete(`shape:big${i}`); }, 'local');
  assert.equal(limit.settle(), false);
  const wait = limit.settlesIn;
  assert.ok(wait > 0 && wait <= 5000, String(wait));
  clock.at += wait;
  assert.equal(limit.settle(), true);
  assert.equal(limit.size, sizeOf(doc));
  assert.equal(limit.apply(refused, 'remote'), true, 'the freed room is found once the size is known');
});

test('many saves of a busy board do not put off its next measurement, and what fits after a clear is taken soon', () => {
  const doc = guarded();
  const { limit, clock } = counted(doc, 50_000, 250);
  for (let i = 0; i < 9; i++) doc.getMap('records').set(`shape:big${i}`, bulky(`shape:big${i}`));
  const refused = updateOf(doc, (source) => source.getMap('records').set('shape:more', bulky('shape:more')));
  for (let i = 0; i < 600; i++) {
    clock.at += 750;
    limit.apply(updateOf(doc, (source) => source.getMap('records').set('shape:tick', shape('shape:tick'))), 'remote');
    limit.encode();
  }
  doc.transact(() => { for (let i = 0; i < 9; i++) doc.getMap('records').delete(`shape:big${i}`); }, 'remote');
  assert.ok(limit.settlesIn <= 5000, String(limit.settlesIn));
  clock.at += 5000;
  assert.equal(limit.apply(refused, 'remote'), true);
});

test('updates that wait for something missing cannot pile up in the document', () => {
  const doc = guarded();
  const limit = new BoardDocLimit(doc, 1_000_000, 25_000);
  const source = new Y.Doc();
  source.getMap('records').set('shape:first', shape('shape:first'));
  let last = true;
  for (let i = 0; i < 3; i++) {
    const before = Y.encodeStateVector(source);
    source.getMap('records').set(`shape:${i}`, bulky(`shape:${i}`));
    last = limit.apply(Y.encodeStateAsUpdate(source, before), 'remote');
    assert.equal(last, i < 2);
  }
  assert.ok(Y.encodeStateAsUpdate(doc).length < 100);
  assert.equal(limit.apply(Y.encodeStateAsUpdate(source), 'remote'), true);
  assert.equal(doc.getMap('records').size, 4, 'a full sync brings back what was dropped');
});

const limited = (maxBytes?: number) => {
  const doc = guarded();
  return { doc, limit: new BoardDocLimit(doc, maxBytes) };
};
const sizeOf = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc).length;
const emptyMaps = (doc: Y.Doc) => {
  for (const root of ['records', 'assets']) for (const key of [...doc.getMap(root).keys()]) doc.getMap(root).delete(key);
};

test('long keys and root names never settle in the document, whichever way they arrive', () => {
  const long = 'hidden-payload'.repeat(25_000);
  const mallory = new Y.Doc();
  const steps: Uint8Array[] = [];
  mallory.on('update', (update: Uint8Array) => steps.push(update));
  mallory.getMap('records').set('shape:good', shape('shape:good'));
  mallory.getMap('records').set(`shape:${long}`, 1);
  mallory.getMap('records').set(`shape:${long}`, 2);
  mallory.getMap('assets').set(`asset:${long}`, picture());
  mallory.getMap('records').set('asset:elsewhere', 1);
  mallory.getMap(`map${long}`).set('a', 1);
  mallory.getArray(`list${long}`).push([1]);
  mallory.getArray(`list${long}`).push([2]);
  mallory.getText(`text${long}`).insert(0, 'abc');
  mallory.getMap('records').set('shape:nested', new Y.Map([[long, 1]]));
  mallory.getMap('records').delete(`shape:${long}`);
  mallory.getMap('records').set('shape:last', shape('shape:last'));
  const shadow = new Y.Doc();
  shadow.getMap('chat').set(long, 1);
  shadow.getArray('records').push([1]);
  steps.push(Y.encodeStateAsUpdate(shadow));

  const live = limited(100_000);
  for (const step of steps) assert.equal(live.limit.apply(step, 'remote'), true);
  const late = limited(100_000);
  for (const step of [steps[0], ...steps.slice(3), steps[1], steps[2]]) late.limit.apply(step, 'remote');
  const merged = new Y.Doc();
  for (const step of steps) Y.applyUpdate(merged, step);
  assert.ok(sizeOf(merged) > 1_000_000);
  const synced = limited(100_000);
  assert.equal(synced.limit.apply(Y.encodeStateAsUpdate(merged), 'remote'), true, 'a full sync from a member who merged it all still opens');

  for (const { doc, limit } of [live, late, synced]) {
    assert.deepEqual([...doc.getMap('records').keys()].sort(), ['shape:good', 'shape:last']);
    assert.deepEqual([...doc.share.keys()].sort(), ['assets', 'chat', 'records']);
    assert.doesNotMatch(Buffer.from(Y.encodeStateAsUpdate(doc)).toString('latin1'), /hidden-payload|elsewhere/);
    emptyMaps(doc);
    assert.ok(sizeOf(doc) < 600, String(sizeOf(doc)));
    assert.equal(limit.apply(updateOf(doc, (source) => source.getMap('records').set('shape:new', shape('shape:new'))), 'remote'), true);
    assert.equal(doc.getMap('records').has('shape:new'), true);
  }
});

test('members who met refused entries on different ways keep the same board', () => {
  const mallory = new Y.Doc();
  const steps: Uint8Array[] = [];
  mallory.on('update', (update: Uint8Array) => steps.push(update));
  for (let i = 0; i < 6; i++) {
    mallory.getMap('records').set(`shape:${i}`, shape(`shape:${i}`));
    mallory.getMap('records').set('bad key', i);
    mallory.getArray('chat').push([`entry ${i}`]);
    mallory.getArray('other').push([i]);
  }
  const alice = limited();
  const bob = limited();
  for (const step of steps) alice.limit.apply(step, 'remote');
  bob.limit.apply(Y.encodeStateAsUpdate(mallory), 'remote');
  alice.doc.transact(() => { alice.doc.getMap('records').set('shape:0', shape('shape:0', 'note', { text: 'a', color: 'red', size: 's' })); alice.doc.getMap('records').delete('shape:1'); }, 'local');
  bob.doc.transact(() => { bob.doc.getMap('records').set('shape:bob', shape('shape:bob')); bob.doc.getMap('records').set('shape:0', shape('shape:0', 'note', { text: 'b', color: 'red', size: 's' })); }, 'local');
  assert.equal(alice.limit.apply(Y.encodeStateAsUpdate(bob.doc), 'remote'), true);
  assert.equal(bob.limit.apply(Y.encodeStateAsUpdate(alice.doc), 'remote'), true);
  assert.deepEqual(alice.doc.toJSON(), bob.doc.toJSON());
  assert.equal(alice.doc.getMap('records').size, 6);
  assert.equal(alice.doc.getArray('chat').length, 6);
  assert.deepEqual(Y.encodeStateVector(alice.doc), Y.encodeStateVector(bob.doc));
  assert.equal(sizeOf(alice.doc), sizeOf(bob.doc));
});

test('the live content is read out without what deleted entries leave behind, and a board they fill is known as spent', () => {
  const { doc, limit } = limited(1_600_000);
  const spam = new Y.Doc();
  const id = (i: number) => `shape:${String(i).padStart(58, '0')}`;
  spam.transact(() => { for (let i = 0; i < 20_000; i++) spam.getMap('records').set(id(i), 1); });
  emptyMaps(spam);
  assert.equal(limit.apply(Y.encodeStateAsUpdate(spam), 'remote'), true);
  const message = fakeItem('kept');
  doc.transact(() => {
    doc.getMap('records').set('shape:kept', shape('shape:kept'));
    doc.getMap('assets').set('asset:kept', picture());
    doc.getArray('chat').push([message, new Y.Map()]);
  }, 'local');
  const live = liveBoard(doc);
  assert.ok(sizeOf(doc) - live.length > 1_400_000, 'valid keys stay as well');
  assert.equal(limit.spent, true);
  const next = limited(1_600_000);
  next.limit.apply(live, 'remote');
  assert.deepEqual(next.doc.toJSON(), { records: { 'shape:kept': shape('shape:kept') }, assets: { 'asset:kept': picture() }, chat: [message] });
  assert.equal(next.limit.spent, false);

  const full = limited(100_000);
  for (let i = 0; i < 9; i++) full.doc.getMap('records').set(`shape:${i}`, bulky(`shape:${i}`));
  assert.equal(full.limit.spent, false, 'a board full of drawings can be emptied');
});

test('a board with something left out is fetched again as soon as there is room, and repeats are spaced out', () => {
  const { doc, limit } = limited(100_000);
  const refetch = new BoardRefetch();
  const author = new Y.Doc();
  const steps: Uint8Array[] = [];
  author.on('update', (update: Uint8Array) => steps.push(update));
  const send = () => { for (const step of steps.splice(0)) if (!limit.apply(step, 'remote')) refetch.miss(limit.refused); };
  for (let i = 0; i < 10; i++) author.getMap('records').set(`shape:${i}`, bulky(`shape:${i}`));
  send();
  const at = 1_760_000_000_000;
  assert.equal(refetch.pending, true);
  assert.equal(refetch.due(limit, at), null, 'no room yet');
  doc.transact(() => { doc.getMap('records').delete('shape:0'); }, 'local');
  author.getMap('records').set('shape:later', shape('shape:later'));
  send();
  assert.equal(doc.getMap('records').has('shape:later'), false, 'it waits for what was left out');
  const wait = refetch.due(limit, at);
  assert.ok(wait !== null && wait < 1000, 'the board is still at nine tenths of its limit');
  refetch.start(at);
  assert.equal(refetch.pending, false);
  Y.applyUpdate(author, Y.encodeStateAsUpdate(doc));
  assert.equal(limit.apply(Y.encodeStateAsUpdate(author), 'remote'), true);
  assert.equal(doc.getMap('records').has('shape:later'), true);

  const waits: number[] = [];
  let now = at;
  for (let i = 0; i < 5; i++) {
    refetch.miss(1);
    const due = refetch.due(limit, now)!;
    waits.push(due);
    now += due;
    refetch.start(now);
  }
  assert.deepEqual(waits, [10_000, 40_000, 160_000, 300_000, 300_000]);
});

test('a board with a full picture budget still syncs, saves and exports', async () => {
  const doc = guarded();
  receive(doc, (source) => { for (let i = 0; i < FITTING; i++) source.getMap('assets').set(`asset:${i}`, picture()); });
  const update = Y.encodeStateAsUpdate(doc);
  assert.ok(update.length > 16 * 1024 * 1024 - 700_000);
  assert.ok(update.length < BOARD_DOC_MAX_BYTES * 0.8, 'with room left for drawings');
  assert.ok(splitDocUpdate(new Uint8Array(BOARD_SYNC_MAX_BYTES)));
  assert.ok(BOARD_JOIN_MAX_BYTES - BOARD_DOC_MAX_BYTES > 1_000_000, 'a newcomer takes a full board with drawings on top');
  assert.ok(BOARD_SYNC_MAX_BYTES - BOARD_JOIN_MAX_BYTES > 1_000_000, 'a document the others filled still fits a full sync with own drawings on top');
  assert.ok('update' in parseBoardBackup(encodeBoardBackup(update)));
});

test('one update cannot push more saved messages to the signature check than the board keeps', async () => {
  const me = await generateSigningIdentity();
  const doc = guarded();
  const real = await savedItem(me, 'real');
  receive(doc, (source) => source.getArray('chat').push([real]));
  receive(doc, (source) => source.getArray('chat').push(Array.from({ length: 1000 }, (_, i) => fakeItem(`junk${i}`))));
  const chat = doc.getArray('chat');
  assert.equal(chat.length, BOARD_CHAT_KEEP + 1);
  let checks = 0;
  const signers = new BoardItemSigners();
  const admitted = await admitBoardChat(chat, (item) => { checks++; return signers.of(item, ROOM); }, ORIGINS.prune);
  assert.equal(checks, BOARD_CHAT_KEEP + 1);
  assert.deepEqual(admitted.map((m) => m.item.id), ['real'], 'junk does not evict real history');
  assert.equal(chat.length, 1);
});

test('saved chat keeps one signed, non-burning message per id and the newest within the cap', async () => {
  const me = await generateSigningIdentity();
  const items = await Promise.all(Array.from({ length: BOARD_CHAT_KEEP + 3 }, (_, i) => savedItem(me, `m${i}`)));
  const burning = await signBoardItem(me, { id: 'burn', text: 'soon gone', alias, at: 1, ttl: 5 }, ROOM);
  const padded = await signBoardItem(me, { id: 'padded', text: 'x', alias, at: 1, extra: 'hidden' }, ROOM);
  const foreign = await savedItem(me, 'foreign', 'other board', 'channel-b');
  const doc = new Y.Doc();
  const chat = doc.getArray('chat');
  chat.push([burning, padded, foreign, ...items, { ...items.at(-1)! }]);
  const signers = new BoardItemSigners();
  const pending = admitBoardChat(chat, verify(signers), ORIGINS.prune);
  const late = await savedItem(me, 'late');
  chat.push([late]);
  const admitted = await pending;
  assert.equal(admitted.length, BOARD_CHAT_KEEP);
  assert.equal(admitted[0].item.id, 'm3');
  assert.deepEqual(chat.toArray().map((m: any) => m.id), [...admitted.map((m) => m.item.id), 'late']);
});

test('an import reads only admitted board content out of a hostile backup', async () => {
  const me = await generateSigningIdentity();
  const mine = await savedItem(me, 'mine');
  const source = new Y.Doc();
  const records = source.getMap('records');
  records.set('shape:ok', { ...shape('shape:ok'), hidden: 'payload' });
  records.set('shape:img', image('shape:img', 'asset:used'));
  records.set('shape:bad', shape('shape:bad', 'text', { text: 'x', color: 'hotpink', size: 'm' }));
  records.set('shape:blob', { secret: 'payload' });
  records.set('asset:collide', shape('asset:collide'));
  source.getMap('assets').set('asset:used', picture());
  source.getMap('assets').set('asset:orphan', picture());
  source.getMap('hidden').set('payload', 'x'.repeat(10_000));
  source.getArray('records-shadow').push(['payload']);
  source.getArray('chat').push([mine, await savedItem(me, 'foreign', 'other board', 'channel-b'), fakeItem('fake'), { text: 'raw' }]);

  const content = await readBoardImport(Y.encodeStateAsUpdate(source), ROOM);
  assert.ok(content);
  const board = guarded();
  assert.equal(mergeBoardImport(board, content, 'import'), true);
  assert.deepEqual([...board.getMap('records').keys()].sort(), ['shape:img', 'shape:ok']);
  assert.equal('hidden' in (board.getMap('records').get('shape:ok') as object), false);
  assert.deepEqual([...board.getMap('assets').keys()], ['asset:used']);
  assert.deepEqual(board.getArray('chat').toArray(), [mine]);
  assert.deepEqual([...board.share.keys()].sort(), ['assets', 'chat', 'records']);

  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(board));
  assert.doesNotMatch(Buffer.from(Y.encodeStateAsUpdate(peer)).toString('latin1'), /payload|hotpink|other board/);
  assert.equal(await readBoardImport(new Uint8Array([9, 9, 9, 9]), ROOM), null);
});

test('a backup keeps its good shapes next to one the board refuses, and its size is known before it is merged', async () => {
  const source = new Y.Doc();
  source.getMap('records').set('shape:good', shape('shape:good'));
  for (const name of ['toString', 'valueOf', 'hasOwnProperty']) {
    source.getMap('records').set(`shape:${name}`, shape(`shape:${name}`, 'text', { text: '', color: 'black', size: 'm', [name]: 'x' }));
  }
  source.getMap('records').set('shape:big', bulky('shape:big'));
  const content = await readBoardImport(Y.encodeStateAsUpdate(source), ROOM);
  assert.deepEqual(content?.records.map((r) => r.id).sort(), ['shape:big', 'shape:good']);

  const board = guarded();
  const bytes = boardImportBytes(board, content!);
  const before = Y.encodeStateAsUpdate(board).length;
  mergeBoardImport(board, content!, 'import');
  assert.ok(Y.encodeStateAsUpdate(board).length - before <= bytes);
  assert.ok(boardImportBytes(board, content!) < 100, 'what is already on the board is not counted');
});

test('an import overwrites nothing, counts replaced pictures once and respects the board limits', async () => {
  const me = await generateSigningIdentity();
  const source = new Y.Doc();
  source.getMap('records').set('shape:a', image('shape:a', 'asset:0'));
  source.getMap('records').set('shape:b', image('shape:b', 'asset:new'));
  source.getMap('assets').set('asset:0', picture(7));
  source.getMap('assets').set('asset:new', picture());
  source.getArray('chat').push([await savedItem(me, 'old')]);
  const content = (await readBoardImport(Y.encodeStateAsUpdate(source), ROOM))!;

  const full = new Y.Doc();
  for (let i = 0; i < FITTING; i++) full.getMap('assets').set(`asset:${i}`, picture());
  assert.equal(mergeBoardImport(full, content, 'import'), false);
  assert.equal(full.getMap('records').size, 0);
  assert.equal(full.getArray('chat').length, 0);

  const taken = new Y.Doc();
  taken.getMap('records').set('shape:a', shape('shape:a'));
  taken.getMap('records').set('shape:b', shape('shape:b'));
  mergeBoardImport(taken, content, 'import');
  assert.equal(taken.getMap('assets').size, 0, 'a picture no shape would use is not added');

  const board = new Y.Doc();
  board.getMap('records').set('shape:a', shape('shape:a'));
  for (let i = 0; i < FITTING - 1; i++) board.getMap('assets').set(`asset:${i}`, picture());
  const newer = Array.from({ length: BOARD_CHAT_KEEP }, (_, i) => fakeItem(`kept${i}`));
  board.getArray('chat').push(newer);
  for (let round = 0; round < 3; round++) assert.equal(mergeBoardImport(board, content, 'import'), true);
  assert.equal((board.getMap('records').get('shape:a') as any).type, 'text');
  assert.equal((board.getMap('assets').get('asset:0') as any).width, 100);
  assert.equal(board.getMap('assets').size, FITTING);
  assert.deepEqual(board.getArray('chat').toArray(), newer);

  const cleared = new Y.Doc();
  mergeBoardImport(cleared, content, 'import');
  cleared.getMap('records').delete('shape:a');
  mergeBoardImport(cleared, content, 'import');
  assert.equal(cleared.getMap('records').has('shape:a'), true, 'a backup restores what was deleted');
  assert.equal(cleared.getArray('chat').length, 1);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const localKey = async () => boardLocalKey(await hkdfKey(crypto.getRandomValues(new Uint8Array(32))));

test('emptying the board drops the stored copy, an empty board before its first sync does not', async () => {
  const key = await localKey();
  const channel = 'a'.repeat(64);
  const first = new BoardSnapshot(key, channel);
  assert.equal(first.follow(true), false);
  await first.save(new Uint8Array([1, 2, 3]));

  const reopened = new BoardSnapshot(key, channel);
  const pending = reopened.load();
  assert.equal(reopened.follow(false), false, 'nothing is dropped while the copy is being read');
  assert.deepEqual(await pending, new Uint8Array([1, 2, 3]));
  assert.equal(reopened.follow(false), false, 'nothing is dropped before anything arrived');
  assert.ok(await loadLocalBoard(channel));
  reopened.follow(true);
  assert.equal(reopened.follow(false), true);
  await settle();
  assert.equal(await loadLocalBoard(channel), null);
  assert.equal(await new BoardSnapshot(key, channel).load(), null, 'an offline reopen brings nothing back');
});

test('a stored copy that names an edition in front of its update still opens and is written without it from then on', async () => {
  const key = await localKey();
  const channel = 'e'.repeat(64);
  const { doc } = limited();
  doc.transact(() => doc.getMap('records').set('shape:a', shape('shape:a')), 'local');
  const update = Y.encodeStateAsUpdate(doc);
  const name = new TextEncoder().encode('0mgxkq7a1-0123456789abcdef');
  await saveLocalBoard(channel, await sealLocalBoard(key, channel, new Uint8Array([0, name.length, ...name, ...update])));
  const snapshot = new BoardSnapshot(key, channel);
  assert.deepEqual(await snapshot.load(), update);
  await snapshot.save(update);
  assert.deepEqual(await openLocalBoard(key, channel, (await loadLocalBoard(channel))!.sealed), update);
  assert.deepEqual(await new BoardSnapshot(key, channel).load(), update);
});

test('a board past every limit still replaces its older copy and opens again', async () => {
  const key = await localKey();
  const channel = 'd'.repeat(64);
  const snapshot = new BoardSnapshot(key, channel);
  snapshot.follow(true);
  await snapshot.save(new Uint8Array([1, 2, 3]));
  assert.ok(await loadLocalBoard(channel));
  const large = new Uint8Array(BOARD_SYNC_MAX_BYTES + 1).fill(7);
  await snapshot.save(large);
  const kept = await new BoardSnapshot(key, channel).load();
  assert.ok(kept && Buffer.from(kept).equals(large), 'deleted content does not return with the older copy, and nothing else is lost');
});

test('clearing, emptying or leaving cancels a snapshot that is still being sealed', async () => {
  const key = await localKey();
  const channel = 'b'.repeat(64);
  const snapshot = new BoardSnapshot(key, channel);
  for (const overtake of [() => { void snapshot.clear(); }, () => { snapshot.follow(false); }, () => snapshot.invalidate()]) {
    snapshot.follow(true);
    const saving = snapshot.save(new Uint8Array([1]));
    overtake();
    await saving;
    await settle();
    assert.equal(await loadLocalBoard(channel), null);
  }
  const older = snapshot.save(new Uint8Array([1]));
  const newer = snapshot.save(new Uint8Array([2]));
  await Promise.all([older, newer]);
  assert.deepEqual(await openLocalBoard(key, channel, (await loadLocalBoard(channel))!.sealed), new Uint8Array([2]));
});

test('a snapshot sealed across a panic wipe is not written back', async () => {
  const key = await localKey();
  const channel = 'c'.repeat(64);
  const snapshot = new BoardSnapshot(key, channel);

  const across = snapshot.save(new Uint8Array([1]));
  beginWipeEpoch();
  suppressLocalBoards();
  await forgetLocalBoards();
  endWipeEpoch();
  allowLocalBoards();
  await across;
  assert.equal(await loadLocalBoard(channel), null);

  const flags = new Map([[PANIC_FLAG, String(Date.now())]]);
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (k: string) => flags.get(k) ?? null }, configurable: true,
  });
  try {
    const during = snapshot.save(new Uint8Array([2]));
    flags.clear();
    await during;
    assert.equal(await loadLocalBoard(channel), null, 'a save started under the panic flag stays dropped');
  } finally {
    Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

const session = (entries: Record<string, string>) => {
  const data = new Map(Object.entries(entries));
  return { data, getItem: (k: string) => data.get(k) ?? null, removeItem: (k: string) => { data.delete(k); } };
};
const from = (over: Partial<Parameters<typeof takeBoardPassword>[2]> = {}) =>
  ({ given: '', appMode: false, locked: false, linkKey: () => null, ...over });

test('a password handed over for one board never opens another', () => {
  const app = session({ 'whiteboard-share': 'a', 'wb-pw:a': 'for-a' });
  assert.deepEqual(takeBoardPassword(app, 'a', from({ given: 'for-a', appMode: true })), { password: 'for-a', share: '' });
  assert.deepEqual([...app.data.keys()], ['wb-pw:a']);
  assert.deepEqual(takeBoardPassword(app, 'b', from({ appMode: true })), { password: '', share: '' });

  const link = session({ 'whiteboard-share': 'a', 'wb-pw:a': 'for-a' });
  assert.deepEqual(takeBoardPassword(link, 'a', from({ linkKey: () => 'from-link' })), { password: 'from-link', share: '' });
  assert.equal(link.data.has('whiteboard-share'), false);
});

const declarations = (name: string) => {
  const source = ts.createSourceFile('t.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(readFileSync(new URL(`../src/components/tools/${name}.svelte`, import.meta.url), 'utf8'))![1], ts.ScriptTarget.ES2022, true);
  return (fn: string) => ts.transpileModule(source.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === fn)!.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
};

/** Presses the create button of the setup page for `room`; what it leaves in the tab is in the storage it returns. */
function createBoard(room: string, password: string) {
  const tab = session({});
  const storage = { ...tab, setItem: (k: string, v: string) => { tab.data.set(k, v); } };
  const scope = {
    roomName: room, customRoomId: room, password, alias: null, nick: '', weakOk: true, separate: false, sessionStorage: storage, saveAlias() {}, saveNickname() {},
    roomPasswordOk: () => true, acceptWeakBoard() {}, genRoomId: () => room, genPassphrase: () => password,
    handOffPassword: (kind: 'whiteboard', id: string, typed: string) => handOffPassword(kind, id, typed, storage), window: { location: { origin: 'https://x.test', href: '' } },
  };
  new Function('scope', `with (scope) { ${declarations('WhiteboardCreate')('openBoard')}\nopenBoard(); }`)(scope);
  assert.equal(scope.window.location.href, `https://x.test/whiteboard/${room}`);
  return storage;
}

test('a board from the setup page opens with its password and shows the invite once, no other board picks the password up', () => {
  const created = createBoard('mine', ' new password ');
  assert.deepEqual(takeBoardPassword(created, 'mine', from()), { password: 'new password', share: 'new password' });
  assert.deepEqual(takeBoardPassword(created, 'mine', from()), { password: 'new password', share: '' }, 'a reload opens it without the invite');
  assert.equal(takeBoardPassword(created, 'other', from()).password, '');

  const abandoned = createBoard('mine', 'new password');
  assert.deepEqual(takeBoardPassword(abandoned, 'other', from()), { password: '', share: '' });
  assert.deepEqual(Object.fromEntries(abandoned.data), { 'wb-pw:mine': 'new password' });
});

test('stored board passwords stay put while the app lock is engaged', () => {
  const storage = session({ 'whiteboard-share': 'a', 'wb-pw:a': 'secret' });
  assert.deepEqual(takeBoardPassword(storage, 'a', from({ locked: true })), { password: '', share: '' });
  assert.deepEqual(Object.fromEntries(storage.data), { 'wb-pw:a': 'secret' });
  assert.equal(takeBoardPassword(storage, 'a', from({ locked: true, linkKey: () => 'from-link' })).password, 'from-link');
});

const component = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
const parts = ['board/BoardMenu', 'board/BoardPeople', 'board/BoardFiles', 'board/BoardDialog', 'RoomGate'].map((name) => readFileSync(new URL(`../src/components/tools/${name}.svelte`, import.meta.url), 'utf8'));

test('a board forgotten while it is open keeps no copy and no list of who is who', () => {
  assert.match(component, /function stopKeepingRecords\(\) \{\s+keepsRecords = false;[\s\S]*?snapshot\?\.invalidate\(\);\s+snapshot = null;/);
  assert.equal(component.match(/onforget=\{stopKeepingRecords\}/g)?.length, 1);
  assert.equal(component.match(/<SaveRoomButton /g)?.length, 1, 'the menu of the site and of the app draw the same button');
});

test('the board component routes untrusted input through the guarded paths', () => {
  assert.match(component, /takeBoardPassword\(sessionStorage, roomId, \{[\s\S]*?locked: !appMode && isAppLocked\(\),/);
  assert.doesNotMatch(component, /sessionStorage\.getItem\(/);
  assert.match(component, /inbound = inbound\.then\(\(\) => \(cursorFrom && !cursorBacklog\.take\(cursorFrom, data\) \? undefined : handleServerMessage\(data, session\)\)\)/);
  assert.match(component, /ws\.addEventListener\('open', async \(\) => \{\s+resetMembership\(\);/);
  assert.match(component, /!freshEnvelope\(replay, data\.kind, opened\.body\)/);
  assert.match(component, /if \(session !== peers \|\| !session\.greet\(from\)\) return;/);
  assert.match(component, /guardBoardDoc\(ydoc, [\s\S]*?yrecords\.observe/, 'the guard runs before the editor reads an update');
  assert.match(component, /mergeBoardImport\(doc, content, IMPORT_ORIGIN\)/);
  assert.doesNotMatch(component, /Y\.applyUpdate\(ydoc, update, IMPORT_ORIGIN\)/);
  assert.match(component, /admitBoardChat\(ychat, \(item\) => itemSigners\.of\(item, room\), PRUNE_ORIGIN\)/);
  assert.doesNotMatch(component, /Y\.applyUpdate\(/, 'every update passes the size limit');
  assert.match(component, /await target\.save\(update\);\s+noteBoardSize\(update\.length\);/);
  assert.match(component, /const parts = docParts\(update\);\s+if \(!parts\) \{\s+noteBoardFull\(\);/, 'a sync that cannot be sent is not silent');
  assert.equal(component.match(/const entry = burningEntry\(item\);/g)?.length, 2);
  assert.doesNotMatch(component, /Date\.now\(\) \+ (?:item|burn)\.ttl/);
  assert.match(component, /flushLocalBoardOnLeave\(\);\s+destroyed = true;/);
  assert.doesNotMatch(component, /saveLocalBoard|sealLocalBoard/, 'snapshots are written only through BoardSnapshot');
  for (const text of parts) assert.doesNotMatch(text, /sessionStorage|localStorage|Y\.applyUpdate|saveLocalBoard|sealLocalBoard|Date\.now\(|fetch\(|\.send\(/, 'the parts of the board only draw and call back');
});
