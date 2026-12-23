import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  AUTO_PREVIEW_DOWNLOAD_BYTES, CLOCK_SKEW_MS, ConnectionClients, JoinChallenge, LiveSyncInbox, autoPreviewAllowed, isContent,
  liveExpiry, messageTime, messageTtl, relayedContentOk, previewableImage, screenSyncItems, stampPayload, validPayload,
} from '../src/lib/chatProtocol';
import { generateSigningIdentity, signPayload } from '../src/lib/roomSignature';
import { MAX_OFFERS_PER_WINDOW, OFFER_WINDOW_MS, RateWindow, admitCallClient } from '../src/lib/callCrypto';
import { newPresenceState, presenceDeparture } from '../src/lib/chatPresence';
import { CappedMap, CappedSet, ReplayWindow } from '../src/lib/roomAccess';
import { beginWipeEpoch, endWipeEpoch, getWipeEpoch, isWipeInProgress, wipedSince } from '../src/lib/appWipe';
import { outboxStorageKey, writeSealedOutbox } from '../src/lib/chatOutbox';
import { aliasName, parseAlias } from '../src/lib/alias';
import { validMessageRef } from '../src/lib/chatReactions';
import { validVoiceDuration } from '../src/lib/voiceMessage';
import { normalizeChatMode, roomLookup, roomPasswordOk } from '../src/lib/chatRoomSettings';

const globals = new Set(Object.getOwnPropertyNames(globalThis));
const component = readFileSync(new URL('../src/components/tools/ChatRoom.svelte', import.meta.url), 'utf8');
const script = ts.createSourceFile('ChatRoom.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(component)![1], ts.ScriptTarget.ES2022, true);
const declarations = new Map<string, string>();
for (const node of script.statements) {
  if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, node.getText(script));
  if (ts.isVariableStatement(node)) {
    for (const { name } of node.declarationList.declarations) if (ts.isIdentifier(name)) declarations.set(name.text, node.getText(script));
  }
}

/** Runs the component's own declarations. Everything they refer to but `names` omits comes from `scope`. */
function load(names: string[], scope: Record<string, unknown>): Record<string, any> {
  const code = names.map((name) => {
    const text = declarations.get(name);
    assert.ok(text, `ChatRoom declares ${name}`);
    return text;
  }).join('\n');
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText.replace(/^"use strict";\r?\n/, '').replace(/^export \{\};?\r?$/m, '');
  return new Function('scope', `with (scope) { {\n${js}\nreturn { ${names.join(', ')} };\n} }`)(scope);
}

const noop = () => {};
function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

function inbox() {
  const stored: string[] = [];
  const scope: any = {
    validPayload, isContent, relayedContentOk, liveExpiry, messageTime, messageTtl, validMessageRef, validVoiceDuration,
    channelId: 'room', replay: new ReplayWindow(), connectionClients: new ConnectionClients(), clientSigners: new Map(),
    seenMessageIds: new Set(), burnedIds: new Set(), pendingBurns: new Map(), previewAborts: new Map(), messages: [],
    MAX_BURNED: 100, MAX_PENDING_BURNS: 3, MAX_PENDING_BURN_SIGNERS: 8, mySignerId: 'me', roomIdentity: { publicKey: 'me' },
    fsSession: null, burnConfirmMsg: null, roomConfig: { mode: 'live' }, roomTtl: 0, trusted: new Set(['alice', 'me']),
    reactionBook: { forget: noop }, reactions: [] as unknown[], onlineUsers: [], trustTable: {}, typers: [],
    callSignals: Promise.resolve(), handled: [] as string[],
    getRoomTtlSeconds: () => scope.roomTtl,
    authenticate: async (value: any) => ({ id: value._pk, ed: value._pk }),
    sha256B64url: async (text: string) => text,
    senderInfo: (value: any) => ({ key: value.nick, name: value.nick, initials: 'X', color: 'red', nick: value.nick }),
    noteMember: (signer: string) => scope.trusted.has(signer),
    getInitials: () => 'X', followIncoming: noop, dropTyper: noop, noteUnread: noop, autoPreview: noop, clearOnceTimer: noop,
    autoPreviews: () => false, document: { getElementById: () => null }, prefersReducedMotion: () => true,
    forgetLocalMessage: noop, storeLocalSigned: async (id: string) => { stored.push(id); },
    applyReaction: (...args: unknown[]) => scope.reactions.push(args), applyMemberEvent: noop,
    handleCallSignal: async (signal: any) => { scope.handled.push(signal.from); },
    genId: () => 'generated',
  };
  const fns = load([
    'processSigned', 'bindClient', 'seenKey', 'burnKey', 'noteBurned', 'freeMessageId', 'wasBurned', 'applyBurn', 'removeBurnedMessage',
    'normalizeWhiteboardInvite', 'addWhiteboardInviteMessage',
  ], scope);
  const deliver = (signer: string, value: Record<string, unknown>, conn?: string) => {
    const parsed = { ...JSON.parse(stampPayload(JSON.stringify({ nick: signer, ...value }), 'room')), _pk: signer };
    return fns.processSigned(parsed, { fromHistory: false, origin: null, signed: 'signed', conn });
  };
  const texts = () => scope.messages.map((msg: any) => msg.text);
  return { scope, stored, deliver, texts };
}

const message = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ type: 'chat-message', id, text, createdAt: Date.now(), ...extra });

test('a member reusing a message id neither hides nor replaces the first one', async () => {
  const { scope, stored, deliver, texts } = inbox();
  await deliver('mallory', message('shared', 'first by mallory'));
  await deliver('alice', message('shared', 'alice'));
  await deliver('alice', message('shared', 'alice again'));
  assert.deepEqual(texts(), ['first by mallory', 'alice']);
  assert.equal(new Set(scope.messages.map((msg: any) => msg.id)).size, 2);
  assert.equal(scope.messages[1].ref, 'shared');
  assert.ok(validMessageRef(scope.messages[1].id));
  assert.deepEqual(stored, ['shared', scope.messages[1].id]);

  await deliver('alice', { type: 'message-burn', id: 'burn', target: 'shared' });
  assert.deepEqual(texts(), ['first by mallory'], 'a burn removes only what its author sent');
});

test('reactions are stored apart from messages that use the same id', async () => {
  const { scope, stored, deliver } = inbox();
  await deliver('mallory', { type: 'reaction', id: 'next', target: 'x', emoji: '👍' });
  await deliver('alice', message('next', 'hello'));
  assert.equal(scope.messages.length, 1);
  assert.deepEqual(stored, ['reaction:mallory:next', 'next']);
});

test('a burn that arrives first holds only for its own author', async () => {
  const { scope, deliver, texts } = inbox();
  await deliver('mallory', { type: 'message-burn', id: 'b1', target: 'a1' });
  await deliver('alice', message('a1', 'kept'));
  assert.deepEqual(texts(), ['kept']);

  await deliver('alice', { type: 'message-burn', id: 'b2', target: 'a2' });
  await deliver('alice', message('a2', 'burned before it arrived'));
  await deliver('mallory', { type: 'message-burn', id: 'b3', target: 'a3' });
  await deliver('alice', message('a3', 'view once, already opened', { once: true }));
  assert.deepEqual(texts(), ['kept']);

  for (let i = 0; i < 10; i++) await deliver('mallory', { type: 'message-burn', id: `flood${i}`, target: `t${i}` });
  assert.equal(scope.pendingBurns.size, 3);
});

test('the room lifetime and a sane creation time apply to every received message', async () => {
  const { scope, deliver } = inbox();
  scope.roomTtl = 300;
  await deliver('alice', message('a', 'no ttl', { ttl: 0 }));
  await deliver('alice', message('b', 'long ttl', { ttl: 86400 }));
  await deliver('alice', message('c', 'ahead', { createdAt: Date.now() + 20_000 }));
  assert.deepEqual(scope.messages.map((msg: any) => msg.ttl), [300, 300, 300]);
  assert.ok(scope.messages.every((msg: any) => msg.time <= Date.now()));
});

test('one connection cannot speak for a second client id', async () => {
  const { scope, deliver } = inbox();
  const signal = (from: string) => ({ type: 'call-signal', from, action: 'join' });
  await deliver('alice', signal('first'), 'tag');
  assert.equal(await deliver('alice', signal('second'), 'tag'), false);
  await deliver('alice', signal('first'), 'tag');
  await scope.callSignals;
  assert.deepEqual(scope.handled, ['first', 'first']);
  assert.equal(scope.clientSigners.has('second'), false);
});

test('a replayed frame does not move a client id to the replaying connection', async () => {
  const { scope } = inbox();
  const parsed = { ...JSON.parse(stampPayload(JSON.stringify({ type: 'call-signal', from: 'alice-id', action: 'join', nick: 'alice' }), 'room')), _pk: 'alice' };
  const { processSigned } = load(['processSigned', 'bindClient', 'seenKey'], scope);
  await processSigned({ ...parsed }, { fromHistory: false, origin: null, conn: 'real' });
  await processSigned({ ...parsed }, { fromHistory: false, origin: null, conn: 'replayer' });
  assert.equal(scope.connectionClients.depart('replayer'), undefined);
  assert.equal(scope.connectionClients.depart('real'), 'alice-id');
});

test('a board invite names its signer and flags an unknown key', async () => {
  const { scope, deliver } = inbox();
  await deliver('mallory', { type: 'whiteboard-invite', id: 'w', roomId: 'chat-board', password: 'secret' });
  assert.equal(scope.messages[0].pk, 'mallory');
  assert.equal(scope.messages[0].keyWarning, true);
});

test('a rename from an untrusted key flags its messages and leaves the member list alone', async () => {
  const { scope, deliver } = inbox();
  await deliver('mallory', message('m', 'hi'));
  await deliver('mallory', { type: 'whiteboard-invite', id: 'w', roomId: 'chat-board', password: 'secret' });
  scope.onlineUsers = [{ key: 'alice', name: 'alice' }];
  await deliver('mallory', { type: 'rename', nick: 'alice' });
  assert.deepEqual(scope.onlineUsers, [{ key: 'alice', name: 'alice' }]);
  assert.ok(scope.messages.every((msg: any) => msg.sender === 'alice' && msg.keyWarning));
  assert.equal(scope.messages[1].whiteboard.sender, 'alice');
});

test('a name remembered from an earlier visit cannot be imitated by a new key', () => {
  const dict = { 'chat.alias.animal.1': 'Otter', 'chat.alias.adj.2': 'Quiet' };
  const noted: boolean[] = [];
  const scope: any = {
    trustTable: { 'nick:alice': ['alice-key'], '2-1-30': ['otter-key'] }, trustRoom: 'room', members: new Map(), mySignerId: '',
    dict, aliasName, parseAlias, saveTrustTable: noop, myLabelKey: () => '', identity: { name: '' },
    recordMember: (_pk: string, _who: unknown, trusted: boolean) => { noted.push(trusted); return trusted; },
  };
  const { noteMember } = load(['noteMember', 'lookalike', 'labelName'], scope);
  assert.equal(noteMember('mallory', { key: 'nick:a1ice', name: 'A1ice' }), false);
  assert.equal(noteMember('mallory', { key: 'nick:quiet.otter', name: 'Quiet.Otter' }), false);
  assert.equal(noteMember('bob-key', { key: 'nick:bob', name: 'Bob' }), true);
  assert.equal(noteMember('alice-key', { key: 'nick:alice_', name: 'Alice_' }), true, 'the owner may vary their own name');
});

function sender() {
  const sent: string[] = [];
  const storage = memoryStorage();
  const building = new Map<string, Promise<void>>();
  const scope: any = {
    burnedIds: new Set(), MAX_BURNED: 100, mySignerId: 'me', outbox: [], fileOutbox: [], failedPayloads: new Map(), inflight: new Map(),
    sendTries: new Map(), outboxFlush: false, cryptoKey: {}, ws: { readyState: 1 }, joinedRoom: true, netOffline: false, relayAcks: false,
    roomConfig: { mode: 'live' }, fsSession: {}, messages: [], sessionStorage: storage, roomId: 'r', channelId: 'c', outboxRestoredFor: 'c',
    outboxPersistTimer: undefined, outboxWrite: Promise.resolve(), writeSealedOutbox, getWipeEpoch,
    sealMessage: async (_key: unknown, text: string) => text, storeLocalSigned: async () => {},
    buildContent: async (payload: any) => { await building.get(payload.id); return { signed: payload.id, wire: payload.id }; },
    transmit: (wire: string) => { sent.push(wire); return true; },
    sendFile: async (_file: unknown, _voice: unknown, id: string) => { sent.push(id); },
  };
  const fns = load(['flushOutbox', 'cancelOutgoing', 'cancelled', 'noteBurned', 'seenKey', 'burnKey', 'unsentEntries', 'writeOutbox', 'persistOutboxNow'], scope);
  const queue = (...ids: string[]) => { scope.outbox = ids.map((id) => ({ type: 'chat-message', id, text: id, createdAt: Date.now() })); };
  return Object.assign(fns, { scope, sent, storage, building, queue });
}

test('a message burned while queued, or while being sealed, is never sent or kept', async () => {
  const app = sender();
  const slow = gate();
  app.building.set('a', slow.wait);
  app.queue('a', 'b', 'c');
  app.scope.fileOutbox = [{ msgId: 'f', file: {} }];
  const flushing = app.flushOutbox();
  app.cancelOutgoing('a');
  app.cancelOutgoing('b');
  app.cancelOutgoing('f');
  slow.open();
  await flushing;
  assert.deepEqual(app.sent, ['c']);
  assert.deepEqual(app.scope.outbox, []);
  assert.deepEqual(app.scope.fileOutbox, []);
});

test('burning an unsent message removes its stored copy at once', async () => {
  const app = sender();
  const key = outboxStorageKey('r', 'c');
  app.queue('a');
  app.scope.failedPayloads.set('a', app.scope.outbox[0]);
  app.storage.setItem(key, 'old');
  app.cancelOutgoing('a');
  assert.equal(app.storage.getItem(key), null);
  await app.scope.outboxWrite;
  assert.equal(app.storage.getItem(key), null);
});

test('history is not written for a message burned, or an app wiped, while it was being sealed', async () => {
  const written: unknown[] = [];
  let seal = gate();
  const scope: any = {
    shouldKeepParticipantHistory: () => true, localHistoryKey: 'k', localKey: {}, burnedIds: new Set(), getWipeEpoch, wipedSince,
    sealLocal: async () => { await seal.wait; return 'sealed'; }, readLocalHistory: () => [], writeLocalHistory: (items: unknown) => written.push(items),
  };
  const { storeLocalSigned } = load(['storeLocalSigned'], scope);
  const burned = storeLocalSigned('a', 'signed', 1);
  scope.burnedIds.add('a');
  seal.open();
  await burned;

  seal = gate();
  const wiped = storeLocalSigned('b', 'signed', 1);
  beginWipeEpoch();
  endWipeEpoch();
  seal.open();
  await wiped;
  assert.equal(written.length, 0);
  await storeLocalSigned('c', 'signed', 1);
  assert.equal(written.length, 1);
});

test('attachments are fetched from a bounded list under a preview budget and stop when cancelled', async () => {
  const calls: any[] = [];
  const scope: any = {
    AUTO_PREVIEW_DOWNLOAD_BYTES, PREVIEW_TIMEOUT_MS: 30_000, downloadSources: (urls: string[]) => urls.slice(0, 2),
    downloadFirstSource: async (urls: string[], hooks: any, limits: any) => {
      calls.push({ urls, limits });
      for (const url of urls) { hooks.onSource?.(url); return { url, bytes: new Uint8Array(1) }; }
      return null;
    },
    isSendUrl: () => false, decryptSendBlob: async () => assert.fail('not a Send link'),
    decryptData: async () => ({ data: new Uint8Array(1), name: 'n' }),
  };
  const { openChatFile } = load(['openChatFile'], scope);
  const msg = { file: { urls: ['a', 'b', 'c'], key: 'k' } };
  const abort = new AbortController();
  assert.ok(await openChatFile(msg, abort.signal));
  assert.deepEqual(calls[0], { urls: ['a', 'b'], limits: { budget: AUTO_PREVIEW_DOWNLOAD_BYTES, timeoutMs: 30_000 } });
  assert.ok(await openChatFile(msg));
  assert.deepEqual(calls[1].limits, {});
  abort.abort();
  assert.equal(await openChatFile(msg, abort.signal), null);
});

test('large files wait for the download button and an oversized image is never decoded', async () => {
  let fetched = 0;
  const bomb = new Uint8Array(33);
  bomb.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 1, 0x86, 0xa0, 0, 1, 0x86, 0xa0]);
  const scope: any = {
    autoPreviewAllowed, previewableImage, previewAborts: new Map(), IMAGE_EXTS: new Set(['png']), IMAGE_MIME: {}, messages: [],
    stickToBottom: false, getFileExt: () => 'png', isPreviewable: () => true, withPreviewSlot: (run: () => unknown) => run(),
    openChatFile: async () => { fetched++; return { data: bomb }; }, decodeImage: async () => assert.fail('decoded'), scrollToBottom: noop,
  };
  const { autoPreview } = load(['autoPreview', 'autoPreviews'], scope);
  const large: any = { id: 'l', file: { name: 'a.png', size: 100 * 1024 * 1024 } };
  await autoPreview(large);
  assert.equal(fetched, 0);
  assert.equal(large.previewState, undefined);
  const small: any = { id: 's', file: { name: 'a.png', size: 33 } };
  await autoPreview(small);
  assert.equal(fetched, 1);
  assert.equal(small.previewState, 'failed');
});

test('a message without a usable time expires, and its file counts as gone', () => {
  const now = Date.now();
  const scope: any = {
    clock: now, scheduleClock: now, scheduledDrafts: [], clearOnceTimer: noop, previewAborts: new Map(), reactionBook: { forget: noop },
    FILE_LIFETIME_MS: 86_400_000, CLOCK_SKEW_MS,
    messages: [{ id: 'nan', ttl: 5, time: NaN }, { id: 'live', ttl: 0, time: now }, { id: 'ok', ttl: 60, time: now, remaining: 60 }],
  };
  const { tick, fileGone } = load(['tick', 'fileGone'], scope);
  tick();
  assert.deepEqual(scope.messages.map((msg: any) => msg.id), ['live', 'ok']);
  for (const time of [NaN, Infinity, now + 10 * 86_400_000, now - 2 * 86_400_000]) assert.equal(fileGone({ time }), true, String(time));
  assert.equal(fileGone({ time: now }), false);
});

test('a departure revokes call keys and rotates even before the password is confirmed', async () => {
  const calls: string[] = [];
  const connectionClients = new ConnectionClients();
  connectionClients.bind('tag', 'gone');
  const challenge = new JoinChallenge();
  challenge.issue();
  const scope: any = {
    presenceDeparture, presenceState: newPresenceState(3), connectionClients, serverPresence: 3, lastPresenceCount: 3,
    cryptoKey: {}, joinedRoom: true, verifying: true, verified: false, joinChallenge: challenge, callSignals: Promise.resolve(),
    callActive: true, pendingIce: new Map([['gone', []]]), mediaKeySenders: new Set(['gone']), callPeerMap: new Map(),
    frameCrypto: { dropPeer: (id: string) => calls.push(`drop ${id}`) }, activeCallNotice: { from: 'gone' },
    clearDeferredOffer: noop, removeCallPeer: noop, scheduleMediaKeyRotation: () => calls.push('rotate'),
    dropCallParticipant: (id: string) => calls.push(`participant ${id}`), onMemberLeft: async (id: string) => calls.push(`left ${id}`),
    markVerified: noop, clientId: 'me',
  };
  const { handleServerMessage } = load(['handleServerMessage', 'revokeCallMember'], scope);
  await handleServerMessage({ data: JSON.stringify({ type: 'presence', count: 2, left: 'tag' }) });
  await scope.callSignals;
  assert.ok(calls.includes('rotate') && calls.includes('drop gone') && calls.includes('left gone'));
  assert.equal(scope.pendingIce.size, 0);
  assert.equal(scope.activeCallNotice, null);

  calls.length = 0;
  connectionClients.bind('impostor', 'me');
  await handleServerMessage({ data: JSON.stringify({ type: 'presence', count: 1, left: 'impostor' }) });
  await scope.callSignals;
  assert.deepEqual(calls, ['left me']);
});

test('losing the connection forgets who is present', () => {
  let rejoined = false;
  const connectionClients = new ConnectionClients();
  connectionClients.bind('tag', 'a');
  const scope: any = {
    connectionClients, liveClients: new Map([['pk', new Set(['a'])]]), onlineUsers: [{}], typers: [{}],
    liveSync: { rejoined: () => { rejoined = true; } }, refreshOnline: noop,
  };
  load(['resetPresence'], scope).resetPresence();
  assert.equal(scope.liveClients.size + scope.onlineUsers.length + scope.typers.length, 0);
  assert.equal(connectionClients.depart('tag'), undefined);
  assert.equal(rejoined, true);
});

test('history from a member no join was exchanged with is not even decrypted', async () => {
  let opened = 0;
  const identity = await generateSigningIdentity();
  const item = await signPayload(identity, stampPayload(JSON.stringify({ type: 'chat-message', id: 'h', text: 'old' }), 'room'));
  let items = [item];
  const applied: string[] = [];
  const scope: any = {
    roomConfig: { mode: 'live' }, fsSession: { openSync: async () => { opened++; return items; } }, syncInbox: new LiveSyncInbox(),
    screenSyncItems, channelId: 'room', seenMessageIds: new Set(), messages: [], scrollToBottom: noop,
    processSigned: async (_value: unknown, ctx: any) => { applied.push(ctx.signer); },
  };
  const { receiveLiveHistorySync } = load(['receiveLiveHistorySync', 'applyLiveHistorySync', 'seenKey'], scope);
  await receiveLiveHistorySync('peer', { c: 'sealed' });
  assert.equal(opened, 0);
  scope.syncInbox.expect('peer');
  await receiveLiveHistorySync('peer', { c: 'sealed' });
  assert.deepEqual(applied, [identity.publicKey]);

  items = [item, 'x', 'x', 'x', 'x'];
  await receiveLiveHistorySync('peer', { c: 'sealed' });
  await receiveLiveHistorySync('peer', { c: 'sealed' });
  assert.equal(opened, 2, 'a refused batch closes the door');
  assert.equal(applied.length, 1);
});

function call() {
  const log: string[] = [];
  const scope: any = {
    clientId: 'me', CALL_ID: 'call', isCallPublicKey: () => true, callDebug: noop, shortPeerId: String, admitCallClient,
    callParticipants: new Set(), callPeerMap: new Map(), pendingIce: new Map(), clientSigners: new Map(), MAX_CALL_PEERS: 16,
    MAX_PENDING_ICE_PER_PEER: 64, callActive: false, callNoticeDismissed: false, activeCallNotice: null,
    senderInfo: () => ({ name: 'n' }), noteCallParticipant: (id: string) => scope.callParticipants.add(id),
    ensureCallPeer: (id: string) => { const peer = { id }; scope.callPeerMap.set(id, peer); return peer; },
    notePeerMediaKeys: noop, syncCallPeers: noop, isRelayCandidateInit: () => true,
    sendCallSignal: async (signal: any) => { log.push(signal.action); },
    shareMediaKey: async () => { log.push('media-key'); },
    createAndSendOffer: async () => { log.push('offer'); },
  };
  return { scope, log };
}

test('one member cannot fill a call with made-up client ids', async () => {
  const { scope } = call();
  const { handleCallSignal } = load(['handleCallSignal'], scope);
  for (let i = 0; i < 40; i++) {
    scope.clientSigners.set(`m${i}`, 'mallory');
    await handleCallSignal({ callId: 'call', from: `m${i}`, action: 'presence', pub: 'p' }, 'mallory');
  }
  scope.clientSigners.set('alice-id', 'alice');
  await handleCallSignal({ callId: 'call', from: 'alice-id', action: 'presence', pub: 'p' }, 'alice');
  assert.equal(scope.callParticipants.size, 5);
  assert.ok(scope.callParticipants.has('alice-id'));
});

test('a joining member gets the offer before the media key, so the key is not refused', async () => {
  const { scope, log } = call();
  scope.callActive = true;
  scope.clientId = 'a';
  const { handleCallSignal } = load(['handleCallSignal'], scope);
  await handleCallSignal({ callId: 'call', from: 'b', action: 'join', pub: 'p' }, 'bob');
  assert.deepEqual(log, ['offer', 'media-key']);
});

test('candidates and media keys are held only for a bounded set of peers', async () => {
  const { scope } = call();
  const { handleIce } = load(['handleIce'], scope);
  for (let i = 0; i < 40; i++) await handleIce({ from: `p${i}`, candidate: {} });
  assert.equal(scope.pendingIce.size, 16);

  let decapsulated = 0;
  const keys = load(['acceptMediaKey'], {
    frameCrypto: {}, callKeyPair: {}, callKem: {}, isMediaKeyId: () => true, isCallPublicKey: () => true, validKemCiphertext: () => true,
    callPeerMap: new Map(), mediaKeySenders: new Set(), MAX_CALL_PEERS: 16, kemOpen: () => { decapsulated++; throw new Error(); },
  });
  await keys.acceptMediaKey({ from: 'stranger', keyId: 1, pub: 'p', e: 'e' });
  assert.equal(decapsulated, 0);
});

test('a flood of offers is answered at a limited rate, ending with the newest', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const answered: number[] = [];
    const scope: any = {
      offerRate: new RateWindow(MAX_OFFERS_PER_WINDOW, OFFER_WINDOW_MS), deferredOffers: new Map(), callActive: true,
      callSignals: Promise.resolve(), answerOffer: async (signal: any) => { answered.push(signal.n); },
    };
    const { takeOffer } = load(['takeOffer', 'clearDeferredOffer'], scope);
    for (let n = 0; n < 50; n++) await takeOffer({ from: 'peer', n });
    assert.equal(answered.length, MAX_OFFERS_PER_WINDOW);
    mock.timers.tick(OFFER_WINDOW_MS);
    await scope.callSignals;
    assert.equal(answered.at(-1), 49);
    assert.equal(answered.length, MAX_OFFERS_PER_WINDOW + 1);
    assert.equal(scope.deferredOffers.size, 0);
  } finally {
    mock.timers.reset();
  }
});

test('ICE restarts stop after a limit and resume when the connection returns', async () => {
  let offers = 0;
  let scheduled = 0;
  const peer = { id: 'p', restartAttempts: 0, pc: { iceConnectionState: 'failed' } };
  const scope: any = {
    MAX_ICE_RESTARTS: 10, ICE_RESTART_RETRY_MS: [1], callDebug: noop, shortPeerId: String, callActive: true, ws: { readyState: 1 },
    callPeerMap: new Map([['p', peer]]), schedulePeerRestart: () => { scheduled++; }, applyFreshIceServers: async () => {},
    isCallOfferer: () => true, createAndSendOffer: async () => { offers++; }, clearPeerRestart: noop, peerMediaConnected: () => false,
  };
  const { restartPeerIce, restartDisconnectedPeers } = load(['restartPeerIce', 'restartDisconnectedPeers'], scope);
  for (let i = 0; i < 30; i++) await restartPeerIce(peer);
  assert.equal(offers, 10);
  assert.equal(scheduled, 10);
  restartDisconnectedPeers();
  await restartPeerIce(peer);
  assert.equal(offers, 11);
});

function push() {
  const frames: any[] = [];
  const storage = memoryStorage();
  const subscribing = gate();
  const revocations: unknown[] = [];
  const scope: any = {
    notifyOn: true, notifySupported: true, joinedRoom: true, pushKey: 'key', roomId: 'r', roomLabel: '', dict: {}, appMode: false,
    ws: { readyState: 1, send: (text: string) => frames.push(JSON.parse(text)) }, localStorage: storage, isWipeInProgress,
    t: () => '', notifyBurst: { reset: noop }, saveNotifyPref: noop, pushTagFor: () => 'tag', syncPush: noop,
    loadPushRevocationInfo: () => null, storePushRevocationInfo: (...args: unknown[]) => revocations.push(args),
    rememberPushRoom: async () => {}, forgetPushRoom: async () => {},
    subscribeForPush: async () => { await subscribing.wait; return { endpoint: 'https://push.example/x', keys: null }; },
  };
  const fns = load(['PUSH_MUTE_PREFIX', 'pushEpoch', 'pendingPushMute', 'setPushMute', 'sendPushMute', 'confirmPushMute', 'subscribePush', 'toggleNotifications'], scope);
  return Object.assign(fns, { scope, frames, storage, subscribing, revocations });
}

test('a mute made while subscribing wins, and stays until the relay confirms it', async () => {
  const app = push();
  const subscribe = app.subscribePush();
  await app.toggleNotifications();
  app.subscribing.open();
  await subscribe;
  assert.deepEqual(app.frames.map((frame) => frame.type), ['push-unsubscribe']);
  assert.equal(app.frames[0].tag, 'tag');
  assert.ok(app.frames[0].epoch > 0);
  assert.equal(app.revocations.length, 1, 'the endpoint is remembered for a later revocation');

  app.sendPushMute();
  assert.equal(app.frames.length, 2, 'an unconfirmed mute is sent again after rejoining');
  assert.ok(app.frames[1].epoch > app.frames[0].epoch);
  app.confirmPushMute({ tag: 'someone-else' });
  assert.ok(app.pendingPushMute());
  app.confirmPushMute({ tag: 'tag' });
  assert.equal(app.pendingPushMute(), null);
});

test('a mute made offline is replayed and blocks subscribing until notifications are turned on', async () => {
  const app = push();
  app.scope.joinedRoom = false;
  await app.toggleNotifications();
  assert.equal(app.frames.length, 0);
  app.scope.joinedRoom = true;
  app.sendPushMute();
  assert.deepEqual(app.frames.map((frame) => frame.type), ['push-unsubscribe']);
  app.scope.notifyOn = true;
  app.subscribing.open();
  await app.subscribePush();
  assert.equal(app.frames.length, 1);
  app.setPushMute(null);
  await app.subscribePush();
  assert.equal(app.frames.at(-1).type, 'push-subscribe');
  assert.ok(app.frames.at(-1).epoch > app.frames[0].epoch);
});

const STRONG = 'Correct-Horse7-Battery-Staple-Orbit';

test('a room is created from a saved entry or the app only with a strong password, an accepted weak one or one this device already used there', async () => {
  assert.equal(roomPasswordOk(STRONG, 'room'), true);
  for (const [password, weakOk, seen, creates, unlocks] of [
    ['sixteen-chars-pw', false, null, false, false],
    ['sixteen-chars-pw', true, null, false, true],
    ['sixteen-chars-pw', false, '3:live', true, false],
    [STRONG, false, null, true, true],
  ] as const) {
    const log: string[] = [];
    const scope: any = {
      pendingSecret: {}, cryptoKey: null, roomLookup, normalizeChatMode, roomPasswordOk, rememberedMode: () => seen, appMode: true,
      acceptedPassword: password, roomId: 'room', roomConfig: { mode: 'live' }, pendingRoomConfig: null, roomMissing: false,
      checkingRoom: true, ws: null, unlockRoom: async () => { log.push('create'); }, handleConfigMismatch: noop,
    };
    await load(['openWithConfig'], scope).openWithConfig(null);
    assert.equal(log.length === 1, creates);
    assert.equal(scope.roomMissing, !creates);

    const entry: string[] = [];
    const saved: any = {
      roomPasswordOk, normalizeChatMode, roomSecret: async () => ({ token: 't', channel: 'c' }), roomId: 'room', getWipeEpoch, wipedSince, destroyed: false, appMode: false, isAppLocked: () => false,
      setupIdentity: async () => true, sessionStorage: memoryStorage(), rememberedMode: () => seen, ws: null, weakOk,
      accessToken: '', channelId: '', pendingSecret: null, acceptedPassword: '', needsPassword: true, checkingRoom: false, roomConfig: {},
      pendingRoomConfig: { mode: 'live' }, unlockRoom: async () => { entry.push('unlock'); }, connectWs: () => entry.push('ask server'),
    };
    await load(['enterWithPassword'], saved).enterWithPassword(password);
    assert.deepEqual(entry, [unlocks ? 'unlock' : 'ask server']);
    assert.equal(saved.weakOk, false, 'the exception covers one entry only');
  }
});

test('the standalone page does not enter with a kept password while the app is locked', async () => {
  for (const [locked, appMode, expected] of [[true, false, []], [false, false, ['kept']], [true, true, ['kept']]] as const) {
    const entered: string[] = [];
    const storage = memoryStorage();
    storage.setItem('chat-pw:r', 'kept');
    const scope: any = {
      window: {}, appShotsEnabled: () => false, sessionStorage: storage, roomId: 'r', takeRoomKeyFromHash: () => null,
      isAppLocked: () => locked, appMode, savedPasswordReady: false, checkingRoom: false, needsPassword: false, passwordInput: '', enterWithPassword: async (password: string) => { entered.push(password); },
    };
    await load(['initChat'], scope).initChat();
    assert.deepEqual(entered, expected);
    if (!expected.length) assert.equal(scope.needsPassword, true);
  }
});

test('opening a board from the app hands its password to that board only', () => {
  const storage = memoryStorage();
  const opened: string[] = [];
  load(['openWhiteboardNewTab'], { composerMenuOpen: true, appMode: true, onOpenBoardApp: (id: string) => opened.push(id), sessionStorage: storage })
    .openWhiteboardNewTab({ roomId: 'chat-board', password: 'pw' });
  assert.deepEqual([...storage.data], [['wb-pw:chat-board', 'pw']]);
  assert.deepEqual(opened, ['chat-board']);
});

test('every variable the loaded declarations assign was provided to them', () => {
  assert.deepEqual(Object.getOwnPropertyNames(globalThis).filter((name) => !globals.has(name)), []);
});

test('room creation requires every password rule unless the creator opts out', () => {
  const form = readFileSync(new URL('../src/components/tools/ChatCreate.svelte', import.meta.url), 'utf8');
  assert.match(form, /const strong = roomPasswordOk\(password, roomId\);\n\s+if \(!strong && !\(weakOk && password\.trim\(\)\)\)/);
  assert.doesNotMatch(form, /recommended: true|passwordLongEnough/);
  assert.equal(roomPasswordOk('aaaaaaaaaaaaaaaaaaaa', 'room'), false);
});

test('per-room bookkeeping that members can grow forgets its oldest entries past a cap', () => {
  const seen = new CappedSet<string>(3);
  for (const id of ['a', 'b', 'c', 'd']) seen.add(id);
  assert.deepEqual([...seen], ['b', 'c', 'd']);
  const signers = new CappedMap<string, string>(2);
  signers.set('one', 'x').set('two', 'y').set('three', 'z');
  assert.deepEqual([...signers.keys()], ['two', 'three']);
});
