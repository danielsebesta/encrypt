import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validShapeRecord, validAssetRecord, assetBytes, burningEntry, sanitizeScribbles, validBoardChatItem, IMAGE_MAX_EDGE, type BoardChatItem } from '../src/lib/whiteboardRecords';
import * as Y from 'yjs';
import { readFileSync } from 'node:fs';
import { COLOR_IDS, DASH_IDS, FILL_IDS, FONTS, GEO_IDS, SIZE_IDS } from '@quickdrawjs/core';
import { MAX_DOC_PARTS, splitDocUpdate, DocPartAssembler, encodeBoardBackup, parseBoardBackup, BOARD_BACKUP_MAX_BYTES } from '../src/lib/whiteboardSync';
import {
  SEALED_BOARD_BACKUP_FORMAT,
  SEALED_BOARD_BACKUP_VERSION,
  encodeEncryptedBoardBackup,
  decodeEncryptedBoardBackup,
  isSealedBoardBackup,
} from '../src/lib/whiteboardBackupCrypto';
import { boardLocalKey, sealLocalBoard, openLocalBoard } from '../src/lib/whiteboardCrypto';
import { hkdfKey } from '../src/lib/kdf';
import { jpegPicture, pngPicture, webpPicture } from './boardPictures';

const FAST = { memory: 8192, iterations: 1, parallelism: 1 };

const shape = (type: string, props: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ id: 'shape:abc123', typeName: 'shape', type, x: 10, y: 20, rot: 0, z: 1, props, ...extra });

test('accepts every shape kind the editor creates', () => {
  const ok = [
    shape('draw', { pts: [0, 0, 0.5, 4, 4, 0.5], color: 'black', size: 'm', dash: 'draw', done: true }),
    shape('highlight', { pts: [0, 0, 0.5], color: 'yellow', size: 'l', done: false }),
    shape('geo', { geo: 'star', w: 160, h: 160, color: 'blue', size: 'm', dash: 'solid', fill: 'semi', font: 'draw', label: 'hi' }),
    shape('arrow', { dx: 30, dy: -10, bend: 4, color: 'red', size: 's', dash: 'dashed' }),
    shape('line', { dx: 1, dy: 1, bend: 0, color: 'green', size: 'xl', dash: 'dotted' }),
    shape('text', { text: 'Ahoj\nsvěte', color: 'violet', size: 'm', font: 'sans', autosize: true, scale: 1 }),
    shape('note', { text: '', color: 'yellow', size: 'm', font: 'draw', scale: 1.4 }),
    shape('image', { w: 320, h: 200, assetId: 'asset:abc123' }),
  ];
  for (const rec of ok) assert.equal(validShapeRecord(rec, rec.id), true, rec.type);
});

test('rejects records that could break rendering or leak data', () => {
  const geo = { geo: 'rectangle', w: 10, h: 10, color: 'black', size: 'm', dash: 'draw', fill: 'none' };
  const bad: [unknown, string][] = [
    [shape('geo', geo), 'shape:other'],
    [shape('geo', { ...geo, color: 'hotpink' }), 'shape:abc123'],
    [shape('geo', { ...geo, w: 0 }), 'shape:abc123'],
    [shape('geo', { ...geo, nested: { a: 1 } }), 'shape:abc123'],
    [shape('geo', { geo: 'rectangle', w: 10, h: 10, color: 'black', size: 'm' }), 'shape:abc123'],
    [shape('geo', geo, { x: Infinity }), 'shape:abc123'],
    [shape('image', { w: 10, h: 10 }), 'shape:abc123'],
    [shape('image', { w: 0, h: 10, assetId: 'asset:x' }), 'shape:abc123'],
    [shape('image', { w: 10, h: 10, assetId: 'https://evil.example/a.png' }), 'shape:abc123'],
    [shape('geo', { ...geo, assetId: 'asset:x' }), 'shape:abc123'],
    [{ id: 'asset:x', typeName: 'asset', src: 'https://evil.example/a.png', w: 1, h: 1 }, 'asset:x'],
    [shape('draw', { pts: [0, 0], color: 'black', size: 'm' }), 'shape:abc123'],
    [shape('draw', { pts: [0, 0, NaN], color: 'black', size: 'm' }), 'shape:abc123'],
    [shape('text', { text: 'x'.repeat(20001), color: 'black', size: 'm' }), 'shape:abc123'],
    [JSON.parse('{"id":"shape:abc123","typeName":"shape","type":"text","x":0,"y":0,"rot":0,"z":0,"props":{"__proto__":{"a":1},"text":"","color":"black","size":"m"}}'), 'shape:abc123'],
    [null, 'shape:abc123'],
  ];
  for (const [rec, key] of bad) assert.equal(validShapeRecord(rec, key), false, JSON.stringify(rec)?.slice(0, 80));
});

test('every prop has to hold the type its shape draws with', () => {
  const style = { color: 'black', size: 'm' };
  const geo = { geo: 'rectangle', w: 10, h: 10, dash: 'draw', fill: 'none', ...style };
  const arrow = { dx: 1, dy: 1, dash: 'solid', ...style };
  const bad: [string, Record<string, unknown>][] = [
    ['text', { text: 5, ...style }],
    ['note', { text: true, ...style }],
    ['geo', { ...geo, label: 5 }],
    ['geo', { ...geo, labelScale: -1 }],
    ['geo', { ...geo, w: '5' }],
    ['geo', { ...geo, h: true }],
    ['arrow', { ...arrow, dx: 'x' }],
    ['line', { ...arrow, dy: null }],
    ['line', { ...arrow, bend: 'x' }],
    ['text', { text: '', ...style, scale: '2' }],
    ['text', { text: '', ...style, scale: true }],
    ['text', { text: '', ...style, scale: 0 }],
    ['text', { text: '', ...style, autosize: 1 }],
    ['text', { text: '', ...style, w: -1 }],
    ['draw', { pts: [0, 0, 0.5], ...style, done: 'yes' }],
    ['draw', { pts: [0, 0, 0.5], ...style, note: 'not a prop of a stroke' }],
    ['image', { w: '10', h: 10, assetId: 'asset:x' }],
  ];
  for (const [type, props] of bad) assert.equal(validShapeRecord(shape(type, props), 'shape:abc123'), false, JSON.stringify(props));
});

test('a prop named after an inherited method is refused without throwing', () => {
  for (const name of [...Object.getOwnPropertyNames(Object.prototype), 'prototype']) {
    const props = JSON.parse(`{"text":"","color":"black","size":"m",${JSON.stringify(name)}:"x"}`);
    assert.equal(validShapeRecord(shape('text', props), 'shape:abc123'), false, name);
  }
  assert.equal(validAssetRecord({ mime: 'toString', width: 1, height: 1, data: 'AAAA' }, 'asset:abc'), false);
});

test('a disappearing message counts from its signed send time', () => {
  const item = (at: number) => ({ id: 'abc', text: 'x', alias: [1, 2, 3], at, ttl: 10, _pk: 'key', _pq: '', _sig: '', _pqsig: '' }) as BoardChatItem;
  const now = 1_760_000_000_000;
  assert.equal(burningEntry(item(now), now)?.expiresAt, now + 10_000);
  assert.equal(burningEntry(item(now - 4000), now)?.expiresAt, now + 6000, 'a late delivery gets what is left');
  assert.equal(burningEntry(item(now - 10_000), now), null, 'an expired message does not come back');
  assert.equal(burningEntry(item(now + 60_000), now)?.expiresAt, now + 10_000, 'a future stamp does not extend it');
  const id = burningEntry(item(now), now)!.id;
  assert.equal(validBoardChatItem({ ...item(now), id }), false, 'no saved message can carry the id it is listed under');
  assert.notEqual(burningEntry({ ...item(now), _pk: 'other' }, now)!.id, id, 'nor can another author');
});

test('laser trails are trimmed and cleaned for the wire', () => {
  const long = Array.from({ length: 200 }, (_, i) => ({ x: i + 0.123, y: -i }));
  const out = sanitizeScribbles([
    { points: long, opacity: 0.456 },
    { points: [{ x: 'a', y: 1 }], opacity: 1 },
    'junk',
    { points: [{ x: 1, y: 2 }], opacity: 7 },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].points.length, 80);
  assert.deepEqual(out[0].points.at(-1), { x: 199.1, y: -199 });
  assert.equal(out[0].opacity, 0.46);
  assert.equal(out[1].opacity, 1);
  assert.deepEqual(sanitizeScribbles('nope'), []);
});

test('large doc updates split into parts and reassemble in any order', () => {
  const update = new Uint8Array(1000).map((_, i) => i % 251);
  const parts = splitDocUpdate(update, 300)!;
  assert.equal(parts.length, 4);
  const asm = new DocPartAssembler();
  const order = [2, 0, 3];
  for (const i of order) assert.deepEqual(asm.accept('peer', parts[i]), { received: order.indexOf(i) + 1, total: 4 });
  assert.equal(asm.accept('peer', parts[0]), null);
  const done = asm.accept('peer', parts[1]);
  assert.deepEqual(done?.update, update);
  assert.equal(splitDocUpdate(new Uint8Array(10), 300), null);
  assert.equal(splitDocUpdate(new Uint8Array(300 * MAX_DOC_PARTS + 1), 300), null);
});

test('part assembly is kept per sender, bounded and expires', () => {
  let now = 0;
  const asm = new DocPartAssembler(500, () => now);
  const parts = splitDocUpdate(new Uint8Array(600), 300)!;
  assert.ok(asm.accept('a', parts[0]));
  assert.equal(asm.accept('b', parts[1])?.update, undefined);
  assert.equal(asm.accept('a', parts[1]), null);

  const small = splitDocUpdate(new Uint8Array(400), 300)!;
  now = 200_000;
  assert.deepEqual(asm.accept('c', small[1]), { received: 1, total: 2 });
  asm.drop('c');
  assert.deepEqual(asm.accept('c', small[0]), { received: 1, total: 2 });

  const bad = parts[0].slice();
  bad[0] = 9;
  assert.equal(asm.accept('d', bad), null);
});

test('a second assembly of the same sender leaves the first alone, and both share one size limit', () => {
  const asm = new DocPartAssembler(1000);
  const [board, picture, third] = [700, 250, 250].map((bytes) => splitDocUpdate(new Uint8Array(bytes).fill(1), 200)!);
  for (const part of board.slice(0, 3)) assert.ok(asm.accept('a', part));
  assert.ok(asm.accept('a', picture[0]));
  assert.equal(asm.accept('a', picture[1])?.update?.length, 250);
  assert.equal(asm.accept('a', board[3])?.update?.length, 700);

  for (const part of board.slice(0, 3)) asm.accept('a', part);
  const large = splitDocUpdate(new Uint8Array(900), 300)!;
  assert.ok(asm.accept('a', large[0]));
  assert.equal(asm.accept('a', large[1]), null, 'past the limit of the sender');
  asm.drop('a');
  for (const parts of [board, picture, third]) asm.accept('a', parts[0]);
  assert.equal(asm.pending, 2);
});

test('board chat items are bounded and well-formed', () => {
  const ok = {
    id: 'abc123', text: 'hi **there**', alias: [1, 2, 3], at: 1_760_000_000_000,
    _pk: `${'k'.repeat(42)}A.${'h'.repeat(42)}A`, _pq: `${'q'.repeat(1749)}A`, _sig: `${'s'.repeat(85)}A`, _pqsig: `${'p'.repeat(3226)}A`,
  };
  assert.equal(validBoardChatItem(ok), true);
  assert.equal(validBoardChatItem({ ...ok, nick: 'Dan' }), true);
  assert.equal(validBoardChatItem({ ...ok, nick: 'Dan <b>' }), false);
  assert.equal(validBoardChatItem({ ...ok, _sig: undefined }), false);
  assert.equal(validBoardChatItem({ ...ok, _pqsig: undefined }), false);
  assert.equal(validBoardChatItem({ ...ok, _pq: undefined }), false);
  assert.equal(validBoardChatItem({ ...ok, _pk: 'short' }), false);
  assert.equal(validBoardChatItem({ ...ok, _pk: 'k'.repeat(43) }), false);
  assert.equal(validBoardChatItem({ ...ok, _pq: 'q'.repeat(1749) }), false);
  assert.equal(validBoardChatItem({ ...ok, _pqsig: 'p'.repeat(3228) }), false);
  assert.equal(validBoardChatItem({ ...ok, _pk: `${'k'.repeat(42)}B.${'h'.repeat(42)}A` }), false, 'only the canonical spelling of a key');
  assert.equal(validBoardChatItem({ ...ok, _sig: `${'s'.repeat(85)}B` }), false);
  assert.equal(validBoardChatItem({ ...ok, _pq: `${'q'.repeat(1749)}B` }), false);
  assert.equal(validBoardChatItem({ ...ok, _pqsig: `${'p'.repeat(3226)}B` }), false);
  assert.equal(validBoardChatItem({ ...ok, ttl: 5 }), true);
  assert.equal(validBoardChatItem({ ...ok, ttl: 0 }), false);
  assert.equal(validBoardChatItem({ ...ok, text: '   ' }), false);
  assert.equal(validBoardChatItem({ ...ok, text: 'x'.repeat(2001) }), false);
  assert.equal(validBoardChatItem({ ...ok, id: 'bad id!' }), false);
  assert.equal(validBoardChatItem({ ...ok, alias: [1, 2] }), false);
  assert.equal(validBoardChatItem({ ...ok, at: 'now' }), false);
  assert.equal(validBoardChatItem(null), false);
});

test('a board backup round-trips the whole document and merges into another board', () => {
  const doc = new Y.Doc();
  doc.getMap('records').set('shape:a', shape('text', { text: 'hi', color: 'black', size: 'm' }) as any);
  const text = encodeBoardBackup(Y.encodeStateAsUpdate(doc));
  const parsed = JSON.parse(text);
  assert.equal(parsed.format, 'encrypt-click-board');
  assert.equal(parsed.v, 1);
  const result = parseBoardBackup(text);
  assert.ok('update' in result);
  const other = new Y.Doc();
  other.getMap('records').set('shape:b', shape('text', { text: 'there', color: 'black', size: 'm' }) as any);
  Y.applyUpdate(other, result.update);
  assert.deepEqual([...other.getMap('records').keys()].sort(), ['shape:a', 'shape:b']);
});

test('a sealed local board snapshot round-trips under the room-derived local key', async () => {
  const messageBase = await hkdfKey(crypto.getRandomValues(new Uint8Array(32)));
  const localKey = await boardLocalKey(messageBase);
  const channel = 'a'.repeat(64);
  const doc = new Y.Doc();
  doc.getMap('records').set('shape:a', shape('text', { text: 'kept', color: 'black', size: 'm' }) as any);
  const update = Y.encodeStateAsUpdate(doc);
  const sealed = await sealLocalBoard(localKey, channel, update);
  assert.match(sealed, /^[A-Za-z0-9_-]+$/);
  assert.equal(await openLocalBoard(localKey, 'b'.repeat(64), sealed), null);
  const opened = await openLocalBoard(localKey, channel, sealed);
  assert.ok(opened);
  const other = new Y.Doc();
  other.getMap('records').set('shape:b', shape('text', { text: 'peer', color: 'black', size: 'm' }) as any);
  Y.applyUpdate(other, opened!);
  assert.deepEqual([...other.getMap('records').keys()].sort(), ['shape:a', 'shape:b']);
  assert.equal((other.getMap('records').get('shape:a') as any).props.text, 'kept');
});

test('a sealed local board rejects a wrong key or a tampered ciphertext', async () => {
  const messageBase = await hkdfKey(crypto.getRandomValues(new Uint8Array(32)));
  const localKey = await boardLocalKey(messageBase);
  const otherKey = await boardLocalKey(await hkdfKey(crypto.getRandomValues(new Uint8Array(32))));
  const channel = 'c'.repeat(64);
  const sealed = await sealLocalBoard(localKey, channel, new Uint8Array([1, 2, 3, 4]));
  assert.equal(await openLocalBoard(otherKey, channel, sealed), null);
  const at = sealed.length >> 1;
  const flipped = sealed.slice(0, at) + (sealed[at] === 'A' ? 'B' : 'A') + sealed.slice(at + 1);
  assert.equal(await openLocalBoard(localKey, channel, flipped), null);
});

test('an encrypted board backup round-trips and rejects a wrong password', async () => {
  const doc = new Y.Doc();
  doc.getMap('records').set('shape:a', shape('text', { text: 'secret', color: 'black', size: 'm' }) as any);
  const update = Y.encodeStateAsUpdate(doc);
  const text = await encodeEncryptedBoardBackup(update, 'board-pass', { params: FAST });
  const parsed = JSON.parse(text);
  assert.equal(parsed.format, SEALED_BOARD_BACKUP_FORMAT);
  assert.equal(parsed.v, SEALED_BOARD_BACKUP_VERSION);
  assert.equal(typeof parsed.envelope, 'string');
  assert.match(parsed.envelope, /^[A-Za-z0-9_-]+$/);
  assert.doesNotMatch(text, /secret/);
  const opened = await decodeEncryptedBoardBackup(text, 'board-pass');
  const other = new Y.Doc();
  Y.applyUpdate(other, opened);
  assert.equal((other.getMap('records').get('shape:a') as any).props.text, 'secret');
  await assert.rejects(decodeEncryptedBoardBackup(text, 'wrong-pass'), /Wrong password/);
  await assert.rejects(decodeEncryptedBoardBackup(JSON.stringify({ format: 'encrypt-click-board', v: 1, update: 'AAAA' }), 'board-pass'), /invalid/);
});

test('a saved board tells by itself whether it needs a password', async () => {
  const update = Y.encodeStateAsUpdate(new Y.Doc());
  const plain = encodeBoardBackup(update);
  const sealed = await encodeEncryptedBoardBackup(update, 'board-pass', { params: FAST });
  assert.deepEqual([plain, sealed, '', 'nope', 'null', '[]', '{}'].map(isSealedBoardBackup), [false, true, false, false, false, false, false]);
});

test('an encrypted backup of the largest board that can be exported opens again', async () => {
  const update = new Uint8Array(BOARD_BACKUP_MAX_BYTES).fill(0xa5);
  const text = await encodeEncryptedBoardBackup(update, 'board-pass', { params: FAST });
  const opened = await decodeEncryptedBoardBackup(text, 'board-pass');
  assert.equal(opened.length, update.length);
  assert.equal(Buffer.compare(opened, update), 0);
  assert.ok(text.length < BOARD_BACKUP_MAX_BYTES * 3, 'the file picker accepts it');
  await assert.rejects(encodeEncryptedBoardBackup(new Uint8Array(BOARD_BACKUP_MAX_BYTES + 1), 'board-pass', { params: FAST }), /too-large/);
  await assert.rejects(decodeEncryptedBoardBackup(' '.repeat(BOARD_BACKUP_MAX_BYTES * 2), 'board-pass'), /too-large/);
});

test('board backups with the wrong format, version or encoding are refused', () => {
  const update = 'AAAA';
  assert.deepEqual(parseBoardBackup('nope'), { error: 'invalid' });
  assert.deepEqual(parseBoardBackup('[]'), { error: 'invalid' });
  assert.deepEqual(parseBoardBackup(JSON.stringify({ format: 'other', v: 1, update })), { error: 'invalid' });
  assert.deepEqual(parseBoardBackup(JSON.stringify({ format: 'encrypt-click-board', v: 2, update })), { error: 'invalid' });
  assert.deepEqual(parseBoardBackup(JSON.stringify({ format: 'encrypt-click-board', v: 1, update: 'AA-_' })), { error: 'invalid' });
  assert.deepEqual(parseBoardBackup(JSON.stringify({ format: 'encrypt-click-board', v: 1, update: 'AAA' })), { error: 'invalid' });
  assert.ok('update' in parseBoardBackup(JSON.stringify({ format: 'encrypt-click-board', v: 1, update })));
  assert.deepEqual(parseBoardBackup('x'.repeat(Math.ceil(BOARD_BACKUP_MAX_BYTES / 3) * 4 + 2048)), { error: 'too-large' });
});

test('embedded pictures must be small raster images whose bytes match their type', () => {
  const webp = webpPicture(1600, 900, 1024);
  const ok = { mime: 'image/webp', width: 1600, height: 900, data: webp };
  assert.equal(validAssetRecord(ok, 'asset:abc'), true);
  assert.equal(validAssetRecord({ ...ok, mime: 'image/jpeg', data: jpegPicture(1600, 900) }, 'asset:abc'), true);
  assert.equal(validAssetRecord({ ...ok, mime: 'image/png', data: pngPicture(1600, 900) }, 'asset:abc'), true);
  assert.equal(validAssetRecord(ok, 'bad key!'), false);
  assert.equal(validAssetRecord({ ...ok, mime: 'image/svg+xml' }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, mime: 'image/jpeg' }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, width: IMAGE_MAX_EDGE + 1 }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, height: 0 }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, width: 1.5 }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, data: webp.slice(0, -1) }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, data: webp.slice(0, -4) + '!!!!' }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, data: webpPicture(1600, 900, 525_006) }, 'asset:abc'), false);
  assert.equal(validAssetRecord({ ...ok, src: 'data:image/webp;base64,' }, 'asset:abc'), false);
  assert.equal(validAssetRecord(null, 'asset:abc'), false);
  assert.equal(assetBytes('AAAA'), 3);
  assert.equal(assetBytes('AA=='), 1);
  assert.equal(assetBytes('AAA='), 2);
});

test('the size a picture declares is the size it decodes at', () => {
  // Encoded by a browser canvas of 37 by 23 pixels, without the colour profile.
  const lossy = 'UklGRkwAAABXRUJQVlA4IEAAAADQAwCdASolABcAPm02l0ikIyIhJWgAgA2JZwB2AABX74bgAP7zaZf/FAKRw53/6+AKeJAAAAAA';
  const lossless = 'UklGRjAAAABXRUJQVlA4TCMAAAAvJIAFEA8QEfMfQiCQZLK/6QgR/Y/gAQAAAAAAAAAAAAAAAAA=';
  const samples: [string, string][] = [
    ['image/webp', lossy], ['image/webp', lossless], ['image/webp', webpPicture(37, 23)],
    ['image/png', pngPicture(37, 23)], ['image/jpeg', jpegPicture(37, 23)],
  ];
  for (const [mime, data] of samples) {
    assert.equal(validAssetRecord({ mime, width: 37, height: 23, data }, 'asset:abc'), true, `${mime} ${data.slice(16, 24)}`);
    assert.equal(validAssetRecord({ mime, width: 1, height: 1, data }, 'asset:abc'), false);
    assert.equal(validAssetRecord({ mime, width: 23, height: 37, data }, 'asset:abc'), false);
  }
  for (const [mime, data] of [['image/webp', webpPicture(16000, 16000)], ['image/png', pngPicture(20000, 20000)], ['image/jpeg', jpegPicture(20000, 20000)]]) {
    assert.equal(validAssetRecord({ mime, width: 1600, height: 1600, data }, 'asset:abc'), false, mime);
  }
  for (const [mime, data] of [
    ['image/png', 'iVBORw0KGgo' + 'A'.repeat(1013)],
    ['image/webp', 'UklGR' + 'A'.repeat(1019)],
    ['image/jpeg', '/9j/' + 'A'.repeat(1020)],
    ['image/jpeg', '/9j/'],
  ]) assert.equal(validAssetRecord({ mime, width: 1, height: 1, data }, 'asset:abc'), false, 'no readable header');
});

test('everything the board can draw with has a name, and every shape an icon', () => {
  const en = JSON.parse(readFileSync(new URL('../src/locales/en.json', import.meta.url), 'utf8')) as Record<string, string>;
  const board = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
  const names = { geo: GEO_IDS, colors: COLOR_IDS, sizes: SIZE_IDS, dashes: DASH_IDS, fills: FILL_IDS, fonts: Object.keys(FONTS) };
  for (const [group, ids] of Object.entries(names)) for (const id of ids) assert.ok(en[`whiteboard.${group}.${id}`], `whiteboard.${group}.${id}`);
  for (const id of GEO_IDS) assert.match(board, new RegExp(`\\b${id}: 'shape-${id}'`), `${id} has no icon`);
});
