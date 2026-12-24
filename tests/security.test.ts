import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, decrypt, to14BitChunks, from14BitChunks } from '../src/lib/aesGcm';
import { encryptData, decryptData } from '../src/lib/fileCrypto';
import { accessChannel, safeColor, ReplayWindow } from '../src/lib/roomAccess';
import { parseAllowedFetchUrl } from '../src/lib/sendAllowlist';
import { readLimited } from '../src/lib/httpLimits';
import { issueTurnGrant, verifyTurnGrant } from '../src/lib/turnGrant';
import { stampPayload, validPayload } from '../src/lib/chatProtocol';
import Chat from '../party/chat';
import Whiteboard from '../party/whiteboard';
import { RoomAccess, connectionRequest } from '../party/access';
import { GET as fetchFile } from '../src/pages/api/send/fetch';
import { SEND_AUTH_KEY_HEADER } from '../src/lib/sendClient';
import { generateVapidKeys } from '../src/lib/webPush';
import { RealtimeRooms } from '../src/adapters/node/realtime';

test('new text encryption round trips Unicode, randomizes output and authenticates every part', async () => {
  const first = await encrypt('Příliš 🔒', 'secret');
  assert.equal(await decrypt(first, 'secret'), 'Příliš 🔒');
  assert.notDeepEqual(first, await encrypt('Příliš 🔒', 'secret'));
  await assert.rejects(decrypt(first, 'wrong'));
  for (const offset of [0, 8, 24, 36, first.length - 1]) {
    const altered = first.slice(); altered[offset] ^= 1;
    await assert.rejects(decrypt(altered, 'secret'));
  }
});

test('file metadata round trips long and non-ASCII names', async () => {
  for (const name of ['a.txt', 'a'.repeat(240) + '.txt', 'ž'.repeat(300) + '.txt']) {
    const data = new Uint8Array(20000).fill(7);
    assert.deepEqual(await decryptData(await encryptData(data, 'secret', name), 'secret'), { data, name });
  }
});

test('word format preserves both sides of the old 16-bit boundary', () => {
  for (const size of [0, 1, 2, 65534, 65535, 65536, 65537, 200000]) {
    const data = Uint8Array.from({ length: size }, (_, i) => i % 251);
    assert.deepEqual(from14BitChunks(to14BitChunks(data)), data);
  }
  assert.throws(() => from14BitChunks([16384]));
  assert.throws(() => from14BitChunks(to14BitChunks(new Uint8Array(100)).slice(0, 3)));
});

test('URL policy rejects local networks, nonstandard ports, credentials and deceptive hosts', () => {
  for (const u of ['http://upload.nolog.cz/x', 'https://127.0.0.1/', 'https://[::1]/', 'https://upload.nolog.cz:8080/',
    'https://upload.nolog.cz.evil.test/', 'https://evil.test@upload.nolog.cz/', 'file:///etc/passwd', 'https://dl.encrypt.click/file']) assert.equal(parseAllowedFetchUrl(u), null, u);
  assert.ok(parseAllowedFetchUrl('https://upload.nolog.cz/file'));
});

test('bounded reader cancels chunked bodies that exceed the cap', async () => {
  let cancelled = false;
  const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(8)); }, cancel() { cancelled = true; } });
  await assert.rejects(readLimited(new Response(stream), 10), /large/);
  assert.equal(cancelled, true);
  await assert.rejects(readLimited(new Response('x', { headers: { 'content-length': '100' } }), 10));
});

test('download proxy never serves active upstream content as a document', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('<svg onload="alert(1)"/>', { headers: { 'Content-Type': 'image/svg+xml' } });
  try {
    const url = new URL(`https://encrypt.click/api/send/fetch?url=${encodeURIComponent('https://upload.nolog.cz/download/0123456789abcdef/')}`);
    const response = await fetchFile({ url, request: new Request(url, { headers: { [SEND_AUTH_KEY_HEADER]: 'A'.repeat(86) } }) } as any);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'application/octet-stream');
    assert.match(response.headers.get('Content-Disposition')!, /attachment/);
    assert.match(response.headers.get('Content-Security-Policy')!, /sandbox/);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  } finally { globalThis.fetch = original; }
});

function fakeRoom(name: string) {
  const connections: any[] = [];
  const stored = new Map();
  const alarms: number[] = [];
  const host = { name, env: {}, getConnections: () => connections.values(), storage: {
    get: async (key: string) => stored.get(key), put: async (key: string, value: unknown) => { stored.set(key, value); },
    delete: async (key: string) => stored.delete(key), list: async () => new Map(), deleteAll: async () => stored.clear(),
    setAlarm: async (time: number) => { alarms.length = 0; alarms.push(time); }, deleteAlarm: async () => { alarms.length = 0; },
  } } as any;
  function conn(id: string) {
    const c = { id, state: null as any, messages: [] as any[], closed: 0,
      setState(value: any) { this.state = value; }, send(value: string) { this.messages.push(JSON.parse(value)); }, close(code: number) { this.closed = code; } };
    connections.push(c); return c;
  }
  function drop(c: any) { const i = connections.indexOf(c); if (i >= 0) connections.splice(i, 1); }
  return { host, conn, drop, stored, alarms };
}

for (const Server of [Chat, Whiteboard]) test(`${Server.name}: unauthorized lock, authorized join, and preconnected lock bypass`, async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const server = new Server(room.host);
  const bad = room.conn('bad'), good = room.conn('good'), waiting = room.conn('waiting');
  server.onConnect(bad as any); server.onConnect(good as any); server.onConnect(waiting as any);
  await server.onMessage(JSON.stringify({ type: 'lock' }), bad as any);
  await server.onMessage(JSON.stringify({ type: 'join', token, config: { mode: 'live', authMode: 'password', v: 3 } }), good as any);
  assert.equal(good.closed, 0);
  await server.onMessage(JSON.stringify({ type: 'lock' }), good as any);
  assert.ok(good.messages.some(m => m.type === 'locked'));
  await server.onMessage(JSON.stringify({ type: 'join', token }), waiting as any);
  assert.equal(waiting.closed, 4001);
  await server.onMessage(JSON.stringify({ type: 'unlock' }), bad as any);
  assert.equal(good.messages.filter(m => m.type === 'unlocked').length, 0);
  server.onClose(bad as any); server.onClose(waiting as any); server.onClose(good as any);
});

test('chat: a returning member learns on joining that the room was unlocked in the meantime', async () => {
  const token = 'a'.repeat(64);
  const join = (pass?: string) => JSON.stringify({ type: 'join', token, pass, config: { mode: 'live', authMode: 'password', v: 3 } });
  for (const ending of ['unlock', 'leave', 'none']) {
    const room = fakeRoom(await accessChannel(token));
    const server = new Chat(room.host);
    const member = room.conn('member');
    server.onConnect(member as any);
    await server.onMessage(join(), member as any);
    await server.onMessage(JSON.stringify({ type: 'lock' }), member as any);
    const { pass } = member.messages.find(m => m.type === 'locked');
    const returning = room.conn('returning');
    server.onConnect(returning as any);
    assert.equal(returning.messages[0].locked, true);
    if (ending === 'unlock') await server.onMessage(JSON.stringify({ type: 'unlock' }), member as any);
    if (ending === 'leave') { room.drop(member); server.onClose(member as any); }
    await server.onMessage(join(pass), returning as any);
    assert.equal(returning.closed, 0);
    assert.equal(returning.messages.some(m => m.type === 'unlocked'), ending !== 'none', ending);
    server.onClose(returning as any); server.onClose(member as any);
  }
});

test('chat rooms always keep a cleanup alarm that moves with activity and only deletes an empty room', async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const server = new Chat(room.host);
  const first = room.conn('first');
  server.onConnect(first as any);
  await server.onMessage(JSON.stringify({ type: 'join', token, config: { mode: 'live', authMode: 'password', v: 3 } }), first as any);
  assert.equal(room.stored.size, 1);
  assert.equal(room.alarms.length, 1);
  room.drop(first); server.onClose(first as any);
  assert.equal(room.alarms.length, 1);
  const again = room.conn('again');
  server.onConnect(again as any);
  await server.onMessage(JSON.stringify({ type: 'join', token }), again as any);
  await server.onAlarm();
  assert.equal(room.stored.size, 1);
  assert.equal(room.alarms.length, 1);
  room.drop(again); server.onClose(again as any);
  await server.onAlarm();
  assert.equal(room.stored.size, 0);
  room.alarms.length = 0;
  const next = room.conn('next');
  server.onConnect(next as any);
  await server.onMessage(JSON.stringify({ type: 'join', token }), next as any);
  assert.equal(room.alarms.length, 1);
  room.drop(next); server.onClose(next as any);
});

test('chat: a socket that never joins neither schedules nor moves the cleanup alarm and does not hold up deletion', async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const visit = async (server: Chat, id: string, message?: object) => {
    const c = room.conn(id);
    server.onConnect(c as any);
    if (message) await server.onMessage(JSON.stringify(message), c as any);
    return c;
  };
  const leave = (server: Chat, c: any) => { room.drop(c); server.onClose(c); };
  const stranger = new Chat(room.host);
  leave(stranger, await visit(stranger, 'idle'));
  leave(stranger, await visit(stranger, 'guess', { type: 'join', token: 'b'.repeat(64) }));
  assert.equal(room.alarms.length, 0);
  assert.equal(room.stored.size, 0);

  const owner = new Chat(room.host);
  leave(owner, await visit(owner, 'owner', { type: 'join', token }));
  assert.equal(room.alarms.length, 1);
  room.alarms[0] = 1234;
  const later = new Chat(room.host);
  await later.onStart();
  leave(later, await visit(later, 'idle'));
  assert.deepEqual(room.alarms, [1234]);
  const waiting = await visit(later, 'waiting');
  await later.onAlarm();
  assert.equal(room.stored.size, 0);
  assert.deepEqual(room.alarms, [1234]);
  leave(later, waiting);
});

test('TURN grants reject tampering, missing secret and expired grants', async () => {
  const secret = 's'.repeat(32), room = 'a'.repeat(64);
  const grant = await issueTurnGrant(secret, room);
  assert.equal(await verifyTurnGrant(secret, grant), room);
  assert.equal(await verifyTurnGrant('', grant), null);
  assert.equal(await verifyTurnGrant(secret, grant.replace(/^a/, 'b')), null);
  const original = Date.now;
  Date.now = () => original() + 61000;
  try { assert.equal(await verifyTurnGrant(secret, grant), null); } finally { Date.now = original; }
});

test('client-selected duplicate connection IDs do not inherit authorization', async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const access = new RoomAccess(room.host);
  const legitimate = room.conn('same-id'), impostor = room.conn('same-id');
  assert.equal(await access.join(legitimate as any, token, () => false), true);
  assert.equal(access.has(impostor as any), false);
  access.remove(impostor as any);
  assert.equal(access.has(legitimate as any), true);
  const request = new Request('https://relay.test/parties/main/room?_pk=chosen');
  const first = connectionRequest(request), second = connectionRequest(request);
  assert.notEqual(new URL(first.url).searchParams.get('_pk'), 'chosen');
  assert.notEqual(first.url, second.url);
  const padded = new URL(connectionRequest(new Request(`https://relay.test/parties/main/room?a=${'x'.repeat(16_000)}&_pk=chosen&b`)).url);
  assert.deepEqual([...padded.searchParams.keys()], ['_pk']);
  assert.equal(padded.pathname, '/parties/main/room');
});

test('CSS declaration injection and repeated ciphertext are rejected', () => {
  assert.equal(safeColor('hsl(40, 65%, 55%)'), 'hsl(40, 65%, 55%)');
  assert.notEqual(safeColor('red;background:url(https://attacker.test)'), 'red;background:url(https://attacker.test)');
  const replay = new ReplayWindow(); assert.equal(replay.accept('ciphertext'), true); assert.equal(replay.accept('ciphertext'), false);
});

test('authenticated chat context rejects cross-room and stale control messages', () => {
  const message = JSON.parse(stampPayload(JSON.stringify({ type: 'verify', challenge: 'fresh' }), 'room'));
  assert.equal(validPayload(message, 'room'), true);
  assert.equal(validPayload(message, 'different'), false);
  assert.equal(validPayload(message, 'room', true), false);
  assert.equal(validPayload({ ...message, _sentAt: Date.now() - 61000 }, 'room'), false);
  assert.equal(validPayload({ ...message, _sentAt: Date.now() + 60000 }, 'room'), false);
  const chat = JSON.parse(stampPayload(JSON.stringify({ type: 'chat-message', text: 'hi' }), 'room'));
  assert.equal(validPayload({ ...chat, _sentAt: Date.now() - 2 * 3600_000 }, 'room'), true);
  assert.equal(validPayload({ ...chat, _sentAt: Date.now() - 25 * 3600_000 }, 'room'), false);
  assert.equal(validPayload({ ...chat, _sentAt: Date.now() - 25 * 3600_000 }, 'room', true), true);
  const named = JSON.parse(stampPayload(JSON.stringify({ type: 'chat-message', text: 'hi', nick: 'Marek' }), 'room'));
  assert.equal(validPayload(named, 'room'), true);
  assert.equal(validPayload({ ...named, nick: 'Ma rek' }, 'room'), false);
  assert.equal(validPayload({ ...named, nick: 'a'.repeat(25) }, 'room'), false);
  assert.equal(validPayload({ ...named, nick: 7 }, 'room'), false);
  const rename = JSON.parse(stampPayload(JSON.stringify({ type: 'rename', nick: 'Marek', prev: '1-2-3' }), 'room'));
  assert.equal(validPayload(rename, 'room'), true);
  assert.equal(validPayload({ ...rename, prev: 'x'.repeat(65) }, 'room'), false);
  assert.equal(validPayload(rename, 'room', true), false);
});

test('chat relay pushes sleeping devices: encrypted tag for keyed targets, empty wake for old ones', async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const vapid = await generateVapidKeys();
  room.host.env = { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey };
  const legacy = 'https://fcm.googleapis.com/fcm/send/legacy';
  room.stored.set('push-endpoints', [legacy, 'https://evil.example/x']);
  const server = new Chat(room.host);
  const sleeper = room.conn('sleeper'), sender = room.conn('sender');
  server.onConnect(sleeper as any); server.onConnect(sender as any);
  for (const c of [sleeper, sender]) await server.onMessage(JSON.stringify({ type: 'join', token, config: { mode: 'live', authMode: 'password', v: 3 } }), c as any);
  const endpoint = 'https://fcm.googleapis.com/fcm/send/keyed';
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', ua.publicKey)).toString('base64url');
  const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
  const tag = 'T'.repeat(22);
  await server.onMessage(JSON.stringify({ type: 'push-subscribe', endpoint, tag, keys: { p256dh, auth } }), sleeper as any);
  await server.onMessage(JSON.stringify({ type: 'push-subscribe', endpoint: 'https://evil.example/y', tag, keys: { p256dh, auth } }), sender as any);
  const stored = room.stored.get('push-endpoints');
  assert.equal(stored.length, 2);
  assert.deepEqual(stored[1], { endpoint, tag, p256dh, auth });
  room.drop(sleeper); server.onClose(sleeper as any);
  const original = globalThis.fetch;
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(null, { status: 201 }); }) as any;
  try {
    await server.onMessage(JSON.stringify({ type: 'message', id: 'm1', payload: 'A'.repeat(64) }), sender as any);
    for (let i = 0; i < 20 && calls.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
  } finally { globalThis.fetch = original; }
  assert.deepEqual(calls.map((c) => c.url).sort(), [endpoint, legacy].sort());
  const keyed = calls.find((c) => c.url === endpoint)!;
  const headers = keyed.init.headers as Record<string, string>;
  assert.equal(headers['Content-Encoding'], 'aes128gcm');
  const body = keyed.init.body as Uint8Array;
  assert.ok(body.length > 86 && !Buffer.from(body).toString('latin1').includes(tag));
  const plain = calls.find((c) => c.url === legacy)!;
  assert.equal(plain.init.body, undefined);
  server.onClose(sender as any);
});

for (const Server of [Chat, Whiteboard]) test(`${Server.name}: authorization and lock survive a hibernation wake-up`, async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const before = new Server(room.host);
  const member = room.conn('member'), other = room.conn('other');
  before.onConnect(member as any); before.onConnect(other as any);
  await before.onMessage(JSON.stringify({ type: 'join', token, config: { mode: 'live', authMode: 'password', v: 3 } }), member as any);
  await before.onMessage(JSON.stringify({ type: 'lock' }), member as any);
  const after = new Server(room.host);
  await (after as any).onStart?.();
  assert.equal(after.access.has(member as any), true);
  assert.equal(after.access.has(other as any), false);
  assert.equal(after.access.locked(), true);
  await after.onMessage(JSON.stringify({ type: 'unlock' }), other as any);
  assert.equal(after.access.locked(), true);
  await after.onMessage(JSON.stringify({ type: 'unlock' }), member as any);
  assert.equal(after.access.locked(), false);
});

for (const [Server, budget] of [[Chat, 150], [Whiteboard, 300]] as const) test(`${Server.name}: a rate-limited member is revoked before its socket finishes closing`, async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const server = new Server(room.host);
  const flooder = room.conn('flooder'), peer = room.conn('peer');
  const join = JSON.stringify({ type: 'join', token, config: { mode: 'live', authMode: 'password', v: 3 } });
  for (const c of [flooder, peer]) { server.onConnect(c as any); await server.onMessage(join, c as any); }
  await server.onMessage(JSON.stringify({ type: 'lock' }), flooder as any);
  for (let i = 0; i < budget && !flooder.closed; i++) await server.onMessage('{}', flooder as any);
  assert.equal(flooder.closed, 4008);
  assert.equal(server.access.has(flooder as any), false);
  assert.equal(server.access.locked(), true, 'the lock outlives the member who set it');

  const relay = JSON.stringify(Server === Chat
    ? { type: 'message', id: 'late', payload: 'A'.repeat(64) }
    : { type: 'envelope', kind: 'doc', id: 'late', payload: 'A'.repeat(64) });
  const received = peer.messages.length;
  const original = Date.now;
  Date.now = () => original() + 11_000;
  try {
    await server.onMessage(relay, flooder as any);
    await server.onMessage(join, flooder as any);
    const rebuilt = new Server(room.host);
    await (rebuilt as any).onStart?.();
    await rebuilt.onMessage(relay, flooder as any);
    await rebuilt.onMessage(join, flooder as any);
    assert.equal(rebuilt.access.has(flooder as any), false);
  } finally { Date.now = original; }
  assert.equal(peer.messages.length, received);
  const sent = flooder.messages.length;
  await server.onMessage(relay, peer as any);
  assert.equal(flooder.messages.length, sent);

  const before = peer.messages.length;
  room.drop(flooder); server.onClose(flooder as any);
  const departure = peer.messages.slice(before);
  assert.ok(!departure.some(m => m.type === 'unlocked'));
  assert.ok(departure.some(m => m.type === 'presence' && m.count === 1 && (Server !== Chat || m.left === flooder.state.tag)));
  server.onClose(peer as any);
});

test('node rooms stop dispatching a connection once the server has started closing it', async () => {
  const storage = { get: async () => undefined, put: async () => {}, setAlarm: async () => {} };
  const db = { setAlarmListener() {}, nextAlarm: () => null, takeDueAlarms: () => [], storage: () => storage };
  const rooms = new RealtimeRooms(db as any, {}, 0);
  const name = await accessChannel('a'.repeat(64));
  const codes: number[] = [];
  const peer = rooms.connect('main', name, { send() {}, close(code) { codes.push(code!); } });
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  await settle();
  const { room } = (rooms as any).instances.get(`main:${name}`);
  const handle = room.onMessage.bind(room);
  let dispatched = 0;
  room.onMessage = (...args: unknown[]) => { dispatched++; return handle(...args); };
  for (let i = 0; i < 170; i++) peer.message('{}');
  await settle();
  assert.deepEqual(codes, [4008]);
  assert.equal(dispatched, 151);
  peer.message('{}');
  await settle();
  assert.equal(dispatched, 151);
  peer.closed();
  await rooms.shutdown(100);
});

async function pushRoom(stored: object[] = []) {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  room.host.env = { VAPID_PUBLIC_KEY: 'A'.repeat(87), VAPID_PRIVATE_KEY: 'A'.repeat(43) };
  room.stored.set('push-endpoints', stored);
  const server = new Chat(room.host);
  const send = (conn: any, message: object, target = server) => target.onMessage(JSON.stringify(message), conn);
  const member = async (id: string) => {
    const c = room.conn(id);
    server.onConnect(c as any);
    await send(c, { type: 'join', token, config: { mode: 'live', authMode: 'password', v: 3 } });
    return c;
  };
  const targets = () => room.stored.get('push-endpoints') as { endpoint: string; tag?: string }[];
  const endpoints = () => targets().map(item => item.endpoint);
  const leave = () => { for (const c of [...room.host.getConnections()]) server.onClose(c); };
  return { room, server, send, member, targets, endpoints, leave };
}

const pushEndpoint = (name: string | number) => `https://fcm.googleapis.com/fcm/send/${name}`;
const pushTag = (letter: string) => letter.repeat(22);
const subscription = (name: string, letter: string, epoch?: unknown) =>
  ({ type: 'push-subscribe', endpoint: pushEndpoint(name), tag: pushTag(letter), keys: { p256dh: 'B'.repeat(87), auth: 'C'.repeat(22) }, epoch });

test('a full push list refuses newcomers instead of evicting other devices', async () => {
  const others = Array.from({ length: 64 }, (_, i) => ({ endpoint: pushEndpoint(i) }));
  const h = await pushRoom(others);
  const newcomer = await h.member('newcomer');
  for (let i = 0; i < 70; i++) await h.send(newcomer, subscription(`flood${i}`, 'F'));
  assert.deepEqual(h.targets(), others);
  assert.equal(newcomer.state.push, undefined);

  const owner = await h.member('owner');
  await h.send(owner, subscription('5', 'O'));
  assert.equal(h.targets().length, 64);
  assert.equal(h.targets().find(item => item.endpoint === pushEndpoint(5))?.tag, pushTag('O'));
  await h.send(owner, subscription('rotated', 'O'));
  const expected = [...others.map(item => item.endpoint).filter(e => e !== pushEndpoint(5)), pushEndpoint('rotated')];
  assert.deepEqual(h.endpoints().sort(), expected.sort());
  h.leave();
});

test('each connection and each device tag holds one push registration', async () => {
  const h = await pushRoom();
  const a = await h.member('a'), b = await h.member('b');
  await h.send(b, subscription('other', 'B'));
  await h.send(a, subscription('first', 'A'));
  await h.send(a, subscription('second', 'D'));
  assert.deepEqual(h.endpoints(), [pushEndpoint('other'), pushEndpoint('second')]);
  const again = await h.member('again');
  await h.send(again, subscription('third', 'D'));
  assert.deepEqual(h.endpoints(), [pushEndpoint('other'), pushEndpoint('third')]);
  h.leave();
});

test('push registrations can be revoked by endpoint or tag after a reconnect, with an acknowledgement', async () => {
  const h = await pushRoom();
  const first = await h.member('first'), second = await h.member('second'), other = await h.member('other');
  await h.send(first, subscription('mine', 'M'));
  await h.send(second, subscription('tagged', 'T'));
  await h.send(other, subscription('theirs', 'X'));
  const fresh = await h.member('fresh');
  const acks = (c: any) => c.messages.filter((m: any) => m.type === 'push-unsubscribed');

  const stranger = h.room.conn('stranger');
  h.server.onConnect(stranger as any);
  await h.send(stranger, { type: 'push-unsubscribe', endpoint: pushEndpoint('theirs') });
  await h.send(fresh, { type: 'push-unsubscribe' });
  await h.send(fresh, { type: 'push-unsubscribe', endpoint: 'https://evil.example/x', tag: 'short' });
  assert.equal(h.targets().length, 3);
  assert.equal(acks(stranger).length, 0);
  assert.deepEqual(acks(fresh), [{ type: 'push-unsubscribed' }, { type: 'push-unsubscribed' }]);

  fresh.messages.length = 0;
  const mine = { endpoint: pushEndpoint('mine'), tag: pushTag('M') };
  await h.send(fresh, { type: 'push-unsubscribe', ...mine });
  await h.send(fresh, { type: 'push-unsubscribe', ...mine });
  await h.send(fresh, { type: 'push-unsubscribe', tag: pushTag('T') });
  assert.deepEqual(h.endpoints(), [pushEndpoint('theirs')]);
  assert.equal(first.state.push, undefined);
  assert.equal(second.state.push, undefined);
  assert.equal(other.state.push, pushEndpoint('theirs'));
  assert.deepEqual(acks(fresh), [
    { type: 'push-unsubscribed', ...mine },
    { type: 'push-unsubscribed', ...mine },
    { type: 'push-unsubscribed', tag: pushTag('T') },
  ]);

  await h.send(other, { type: 'push-unsubscribe' });
  assert.deepEqual(h.targets(), []);
  assert.deepEqual(acks(other), [{ type: 'push-unsubscribed', endpoint: pushEndpoint('theirs') }]);
  h.leave();
});

test('a device outside a locked room can withdraw its own push registration without becoming a member', async () => {
  const h = await pushRoom();
  const token = 'a'.repeat(64);
  const device = await h.member('device'), member = await h.member('member');
  await h.send(device, subscription('mine', 'M'));
  await h.send(member, subscription('theirs', 'X'));
  h.server.onClose(device as any);
  device.close(1000);
  await h.send(member, { type: 'lock' });
  member.messages.length = 0;

  const outside = (id: string) => {
    const c = h.room.conn(id);
    h.server.onConnect(c as any);
    c.messages.length = 0;
    return c;
  };
  const mine = { endpoint: pushEndpoint('mine'), tag: pushTag('M') };
  const stranger = outside('stranger');
  for (const wrong of [undefined, 'b'.repeat(64), 'A'.repeat(64), 1]) await h.send(stranger, { type: 'push-unsubscribe', token: wrong, ...mine });
  assert.equal(h.targets().length, 2);
  assert.deepEqual(stranger.messages, []);

  const back = outside('back');
  await h.send(back, { type: 'push-unsubscribe', token });
  await h.send(back, { type: 'push-unsubscribe', token, endpoint: pushEndpoint('guess'), tag: pushTag('G') });
  assert.equal(h.targets().length, 2, 'the password alone removes nobody');
  await h.send(back, { type: 'push-unsubscribe', token, ...mine });
  assert.deepEqual(h.endpoints(), [pushEndpoint('theirs')]);
  assert.deepEqual(back.messages.at(-1), { type: 'push-unsubscribed', ...mine });

  await h.send(back, { type: 'push-subscribe', ...mine });
  await h.send(back, { type: 'message', id: 'late', payload: 'A'.repeat(32) });
  await h.send(back, { type: 'unlock' });
  assert.deepEqual(h.endpoints(), [pushEndpoint('theirs')]);
  assert.deepEqual(member.messages, [], 'members notice nothing');
  h.leave();
});

test('a push subscribe older than the latest mute is ignored, also after hibernation', async () => {
  const h = await pushRoom();
  const c = await h.member('c');
  await h.send(c, { type: 'push-unsubscribe', epoch: 2 });
  assert.deepEqual(c.messages.at(-1), { type: 'push-unsubscribed', epoch: 2 }, 'the answer says which mute it belongs to');
  await h.send(c, subscription('device', 'D', 1));
  assert.deepEqual(h.targets(), []);
  await h.send(c, subscription('device', 'D', 3));
  await h.send(c, subscription('device', 'D', 3));
  assert.deepEqual(h.endpoints(), [pushEndpoint('device')]);
  await h.send(c, { type: 'push-unsubscribe', endpoint: pushEndpoint('device'), tag: pushTag('D'), epoch: 4 });
  const rebuilt = new Chat(h.room.host);
  await rebuilt.onStart();
  await h.send(c, subscription('device', 'D', 3), rebuilt);
  assert.deepEqual(h.targets(), []);
  await h.send(c, subscription('device', 'D', 5), rebuilt);
  assert.deepEqual(h.endpoints(), [pushEndpoint('device')]);
  h.leave();
});

for (const Server of [Chat, Whiteboard]) test(`${Server.name}: a locked room lets its members back in and nobody else`, async () => {
  const token = 'a'.repeat(64);
  const room = fakeRoom(await accessChannel(token));
  const server = new Server(room.host);
  const enter = async (id: string, pass?: string) => {
    const c = room.conn(id);
    server.onConnect(c as any);
    await server.onMessage(JSON.stringify({ type: 'join', token, pass, config: { mode: 'live', authMode: 'password', v: 3 } }), c as any);
    return c;
  };
  const leave = (c: any) => { room.drop(c); server.onClose(c); };
  const passOf = (c: any) => c.messages.findLast((m: any) => m.type === 'locked')?.pass as string;

  const ann = await enter('ann'), bob = await enter('bob');
  await server.onMessage(JSON.stringify({ type: 'lock' }), ann as any);
  const pass = passOf(bob);
  assert.match(pass, /^[0-9a-f-]{36}$/);
  assert.equal(passOf(ann), pass, 'one pass for all, so it cannot tell members apart');

  for (const guess of [undefined, 'x', crypto.randomUUID()]) assert.equal((await enter('eve', guess)).closed, 4001);
  assert.equal(server.access.joinedCount(), 2);

  leave(ann);
  assert.equal(server.access.locked(), true);
  assert.equal((await enter('eve again')).closed, 4001);
  const annBack = await enter('ann', pass);
  assert.equal(annBack.closed, 0);
  leave(bob);
  assert.equal(server.access.locked(), true, 'a returning member carries the lock on');

  await server.onMessage(JSON.stringify({ type: 'unlock' }), annBack as any);
  assert.ok(annBack.messages.some((m) => m.type === 'unlocked'));
  const carl = await enter('carl');
  assert.equal(carl.closed, 0);

  await server.onMessage(JSON.stringify({ type: 'lock' }), carl as any);
  assert.notEqual(passOf(carl), pass);
  assert.equal((await enter('old pass', pass)).closed, 4001);
  leave(annBack); leave(carl);
  assert.equal(server.access.locked(), false, 'an empty room is open again');
  assert.equal((await enter('dave')).closed, 0);
  assert.ok(![...room.stored.keys()].some((key: string) => key.includes('lock')), 'nothing about the lock is stored');
});
