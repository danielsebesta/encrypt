import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  AUTO_PREVIEW_DOWNLOAD_BYTES, CLOCK_SKEW_MS, PREVIEW_MEMORY, PreviewBudget, ROW_MEMORY, SEND_PREVIEW_REQUESTS, previewTransferBytes, rowCost, ConnectionClients, KNOWN_AFTER_MS, JoinChallenge, LIVE_SYNC_BURNS, LIVE_SYNC_MESSAGES, LiveSyncInbox, MESSAGE_MAX_AGE_MS, autoPreviewAllowed,
  claimedClient, isContent, liveExpiry, messageTime, messageTtl, planSyncBatches, relayedContentOk, previewableImage, screenSyncItems, speaksForClient, stampPayload,
  AnswerQueue, BurnedIds, PREVIEW_BACKLOG, RelayBudget, signedTextOk, validPayload,
} from '../src/lib/chatProtocol';
import { generateSigningIdentity, idNonce, idTag, ownedId, ownsId, signPayload, signerTag } from '../src/lib/roomSignature';
import { ANSWER_WINDOW_MS, MAX_GREETINGS_PER_WINDOW, MAX_JOINS_PER_WINDOW, MAX_KEY_REQUESTS_PER_WINDOW, MAX_OFFERS_PER_WINDOW, MediaKeySchedule, RateWindow, admitCallClient } from '../src/lib/callCrypto';
import { newPresenceState, presenceDeparture } from '../src/lib/chatPresence';
import { CappedSet, ReplayWindow, accessChannel, overflow } from '../src/lib/roomAccess';
import { beginWipeEpoch, dropRoomRecords, endWipeEpoch, getWipeEpoch, isWipeInProgress, wipedSince } from '../src/lib/appWipe';
import { outboxStorageKey, readSealedOutbox, writeSealedOutbox } from '../src/lib/chatOutbox';
import { aliasColor, aliasKey, aliasName, aliasWire, loadLabel, newAlias, nicknameKey, parseAlias, parseNickname, saveAlias, saveNickname, takeChosenLabel } from '../src/lib/alias';
import { bindLabel, labelSettled, noteLabel } from '../src/lib/chatIdentity';
import { ReactionBook, validMessageRef } from '../src/lib/chatReactions';
import { Absences, MEMBER_LEAVE_GRACE_MS, PRESENCE_ROUND_MS, RETURN_WORD_MS, announcedGone, isDuplicateMemberNotice, memberEventId, shouldSuppressJoin, stillAnnounced } from '../src/lib/chatMemberEvents';
import { dropLockPass, readLockPass, saveLockPass } from '../src/lib/roomLock';
import { takeBoardPassword, takeInviteCopied } from '../src/lib/whiteboardSync';
import { BoardTrust } from '../src/lib/whiteboardProtocol';
import { ForwardSecrecySession, validEphemeralKey } from '../src/lib/chatRatchet';
import { validKemKey } from '../src/lib/hybridKem';
import ChatRelay from '../party/chat';
import { RoomAccess } from '../party/access';
import { loadNotifyPref, saveNotifyPref } from '../src/lib/chatAttention';
import { dropWithdrawal, forgetPushSubscriptionForRoom, loadPushRevocationInfo, pushTagFor, storePushRevocationInfo } from '../src/lib/pushClient';
import { validVoiceDuration } from '../src/lib/voiceMessage';
import { normalizeChatMode, parseBurnSuffix, roomLookup, roomPasswordOk } from '../src/lib/chatRoomSettings';

const globals = new Set(Object.getOwnPropertyNames(globalThis));
const component = readFileSync(new URL('../src/components/tools/ChatRoom.svelte', import.meta.url), 'utf8');
const script = ts.createSourceFile('ChatRoom.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(component)![1], ts.ScriptTarget.ES2022, true);
const declared = (source: ts.SourceFile) => {
  const found = new Map<string, string>();
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node) && node.name) found.set(node.name.text, node.getText(source));
    if (ts.isVariableStatement(node)) {
      for (const { name } of node.declarationList.declarations) if (ts.isIdentifier(name)) found.set(name.text, node.getText(source));
    }
  }
  return found;
};
const declarations = declared(script);
const board = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
const boardDeclarations = declared(ts.createSourceFile('Whiteboard.ts', /<script lang="ts">([\s\S]*?)<\/script>/.exec(board)![1], ts.ScriptTarget.ES2022, true));

/** Runs the component's own declarations. Everything they refer to but `names` omits comes from `scope`. */
const load = (names: string[], scope: Record<string, any>) => {
  const usual: Record<string, unknown> = {
    heldHistory: null, heldBurns: null, heldPass: undefined, takenBack: new Set(), absences: new Absences(), openedAt: Date.now(), announceReturn: noop, takeBackNotices: noop,
    heldNotices: new Map(), doubtTimers: new Set(), awaitReturn: noop, MEMBER_LEAVE_GRACE_MS, PRESENCE_ROUND_MS, RETURN_WORD_MS, roomPass: () => undefined, dropForgottenPassword: async () => '', noteKeptPassword: noop, forgetChannel: noop,
    destroyed: false, keepsRecords: true, mayStore: () => scope.keepsRecords && !isWipeInProgress(),
    storeTrust: (table: unknown) => scope.saveTrustTable?.(scope.trustRoom, table), notePasswordFromLink: async () => {}, vouchForPassword: noop,
  };
  for (const [name, value] of Object.entries(usual)) if (!(name in scope) && !names.includes(name)) scope[name] = value;
  return loadFrom(declarations, names, scope);
};

function loadFrom(source: Map<string, string>, names: string[], scope: Record<string, unknown>): Record<string, any> {
  const code = names.map((name) => {
    const text = source.get(name);
    assert.ok(text, `the component declares ${name}`);
    return text;
  }).join('\n');
  const js = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
    .outputText.replace(/^"use strict";\r?\n/, '').replace(/^export \{\};?\r?$/m, '');
  return new Function('scope', `with (scope) { {\n${js}\nreturn { ${names.join(', ')} };\n} }`)(scope);
}

const noop = () => {};
const BOARD = `chat-${'0f'.repeat(16)}`;
const hex = (name: string) => Buffer.from(name).toString('hex').padEnd(16, '0').slice(0, 16);
const own = (signer: string, name: string) => ownedId(signer, hex(name));
function gate() {
  let open = () => {};
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    get length() { return data.size; },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

const BURNS = [
  'noteBurned', 'cancelled', 'BURNED_PREFIX', 'MAX_STORED_BURNS', 'readBurned', 'writeBurned', 'loadBurned', 'rememberBurned', 'burnLasts', 'wasBurned', 'applyBurn', 'keepBurn',
];
const HISTORY = ['BURN_RECORD_PREFIX', 'isBurnRecord', 'trimLocalHistory', 'readLocalHistory', 'writeLocalHistory', 'storeLocalSigned', 'forgetLocalMessage'];
const burnScope = () => ({
  burnedIds: new BurnedIds(100), pendingBurns: new Set<string>(), burnLog: [] as any[], signerTag, mySignerId: 'me', LIVE_SYNC_BURNS, BURN_RECORD_PREFIX: 'burn:',
  localStorage: memoryStorage(), trustRoom: 'trust', isWipeInProgress, MESSAGE_MAX_AGE_MS, CLOCK_SKEW_MS, ownsId, validMessageRef,
  shouldKeepParticipantHistory: () => true,
});

function inbox() {
  const stored: string[] = [];
  const scope: any = {
    validPayload, signedTextOk, isContent, claimedClient, speaksForClient, relayedContentOk, liveExpiry, messageTime, messageTtl, validVoiceDuration,
    channelId: 'room', replay: new ReplayWindow(), connectionClients: new ConnectionClients(),
    seenMessageIds: new Set(), previewAborts: new Map(), messages: [], ...burnScope(), MAX_PENDING_BURNS: 3, mySignerId: 'me', roomIdentity: { publicKey: 'me' },
    fsSession: null, burnConfirmMsg: null, roomConfig: { mode: 'live' }, roomTtl: 0, trusted: new Set(['alice', 'me']),
    reactionBook: { forget: noop }, reactions: [] as unknown[], onlineUsers: [], trustTable: {}, typers: [],
    callSignals: Promise.resolve(), handled: [] as string[], greetingRate: new RateWindow(MAX_GREETINGS_PER_WINDOW, ANSWER_WINDOW_MS),
    getRoomTtlSeconds: () => scope.roomTtl,
    authenticate: async (value: any) => ({ id: value._pk, ed: value._pk }),
    sha256B64url: async (text: string) => text,
    senderInfo: (value: any) => ({ key: value.nick, name: value.nick, initials: 'X', color: 'red', nick: value.nick }),
    noteMember: (signer: string) => scope.trusted.has(signer),
    getInitials: () => 'X', followIncoming: noop, dropTyper: noop, noteUnread: noop, autoPreview: noop, clearOnceTimer: noop, releasePreview: noop, previewNewest: noop,
    takePreview: () => false, keepRows: (rows: unknown[]) => rows, document: { getElementById: () => null }, prefersReducedMotion: () => true,
    forgetLocalMessage: noop, storeLocalSigned: async (id: string) => { stored.push(id); },
    applyReaction: (...args: unknown[]) => scope.reactions.push(args), applyMemberEvent: noop,
    handleCallSignal: async (signal: any) => { scope.handled.push(signal.from); },
    genId: () => 'generated',
  };
  const fns = load([
    'processSigned', 'seenKey', ...BURNS, 'removeBurnedMessage',
    'INVITED_BOARD_RE', 'normalizeWhiteboardInvite', 'addWhiteboardInviteMessage',
  ], scope);
  const deliver = (signer: string, value: Record<string, unknown>, conn?: string, over = conn ?? `conn-${signer}`) => {
    const parsed = { ...JSON.parse(stampPayload(JSON.stringify({ nick: signer, conn, ...value }), 'room')), _pk: signer };
    return fns.processSigned(parsed, { fromHistory: false, origin: null, signed: 'signed', conn: over });
  };
  const texts = () => scope.messages.map((msg: any) => msg.text);
  return { scope, stored, deliver, texts, fns };
}

const message = (id: string, text: string, extra: Record<string, unknown> = {}) => ({ type: 'chat-message', id, text, createdAt: Date.now(), ...extra });
const says = (signer: string, id: string, text: string, extra: Record<string, unknown> = {}) => message(own(signer, id), text, extra);

test('an id counts only from the signer it was made by', async () => {
  const { scope, stored, deliver, texts } = inbox();
  await deliver('mallory', says('alice', 'shared', 'copied before', { createdAt: 1 }));
  await deliver('alice', says('alice', 'shared', 'alice'));
  await deliver('alice', says('alice', 'shared', 'alice again'));
  await deliver('mallory', says('alice', 'shared', 'copied after'));
  for (const id of [undefined, 'shared', hex('shared'), `${own('mallory', 'a')}0`, own('mallory', 'a').toUpperCase()]) {
    assert.equal(await deliver('mallory', message(id as string, 'free-form')), false);
  }
  for (const type of ['reaction', 'message-burn']) await deliver('mallory', { type, id: own('alice', type), target: own('alice', 'shared'), emoji: '👍' });
  assert.deepEqual(texts(), ['alice']);
  assert.equal(scope.messages[0].id, own('alice', 'shared'));
  assert.deepEqual(stored, [own('alice', 'shared')]);
  assert.deepEqual(scope.reactions, []);

  await deliver('mallory', { type: 'message-burn', id: own('mallory', 'burn'), target: own('alice', 'shared') });
  assert.deepEqual(texts(), ['alice'], 'only its author can burn it');
  await deliver('alice', { type: 'message-burn', id: own('alice', 'burn'), target: own('alice', 'shared') });
  assert.deepEqual(texts(), []);
});

test('a message repeated after the duplicate memory forgot it does not get a second row', async () => {
  const { scope, deliver, texts } = inbox();
  await deliver('alice', says('alice', 'a', 'once'));
  scope.seenMessageIds.clear();
  await deliver('alice', says('alice', 'a', 'twice'));
  assert.deepEqual(texts(), ['once']);
});

test('ids commit to both halves of a real signer id and fit every place they are used', async () => {
  const [alice, mallory] = await Promise.all([generateSigningIdentity(), generateSigningIdentity()]);
  const id = own(alice.publicKey, 'a');
  assert.ok(ownsId(alice.publicKey, id) && validMessageRef(id) && id.length <= 64);
  assert.equal(ownsId(mallory.publicKey, id), false);
  const [ed, pq] = alice.publicKey.split('.');
  const [otherEd, otherPq] = mallory.publicKey.split('.');
  assert.equal(ownsId(`${ed}.${otherPq}`, id), false);
  assert.equal(ownsId(`${otherEd}.${pq}`, id), false);
  assert.equal(idTag(id), signerTag(alice.publicKey));
  assert.equal(ownedId(alice.publicKey, idNonce(id)), id);
  for (const value of [undefined, null, 1, '', idNonce(id), idTag(id)]) assert.equal(ownsId(alice.publicKey, value), false);
});

test('rows, replies, reactions and stored entries stay together across a reload', async () => {
  const live = inbox();
  const storage = memoryStorage();
  const attach = (box: ReturnType<typeof inbox>) => {
    Object.assign(box.scope, {
      localStorage: storage, localHistoryKey: 'k', localKey: {}, cryptoKey: {}, localHistoryLoaded: false, LOCAL_HISTORY_LIMIT: 100, getWipeEpoch, wipedSince,
      scrollToBottom: noop, sealLocal: async (_key: unknown, _id: string, text: string) => text,
      openLocal: async (_key: unknown, _id: string, text: string) => text, reactionBook: new ReactionBook(), reactionLog: [], REACTION_LOG_LIMIT: 10, reactionTick: 0,
    });
    delete box.scope.applyReaction;
    Object.assign(box.scope, load([...HISTORY, 'applyReaction'], box.scope));
    const { processSigned, restoreLocalHistory } = load([
      'processSigned', 'seenKey', ...BURNS, 'removeBurnedMessage', 'restoreLocalHistory',
    ], box.scope);
    const send = async (signer: string, value: Record<string, unknown>) => {
      const parsed = { ...JSON.parse(stampPayload(JSON.stringify({ nick: signer, ...value }), 'room')), _pk: signer };
      await processSigned(parsed, { fromHistory: false, origin: null, signed: JSON.stringify(parsed) });
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { restoreLocalHistory, send };
  };
  const first = attach(live);
  const target = own('alice', 'x');
  await first.send('alice', message(target, 'original', { createdAt: 2000 }));
  await first.send('mallory', message(target, 'copy', { createdAt: 1999 }));
  await first.send('mallory', says('mallory', 'x', 'same nonce', { createdAt: 1999 }));
  await first.send('bob', says('bob', 'r', 'reply', { createdAt: 3000, replyTo: target }));
  await first.send('bob', { type: 'reaction', id: own('bob', 'e'), target, emoji: '👍' });

  const second = inbox();
  const reloaded = attach(second);
  await reloaded.restoreLocalHistory();
  assert.deepEqual(second.texts(), ['same nonce', 'original', 'reply']);
  assert.equal(second.scope.messages.find((msg: any) => msg.id === second.scope.messages[2].replyTo).text, 'original');
  assert.equal(second.scope.reactionBook.summary(target, 'me')[0].count, 1);

  await reloaded.send('mallory', { type: 'message-burn', id: own('mallory', 'b'), target: own('mallory', 'x') });
  const kept = () => JSON.parse(storage.getItem('k')!).map((item: any) => item.id).filter((id: string) => !id.startsWith('burn:'));
  assert.deepEqual(kept(), [target, own('bob', 'r'), `reaction:bob:${own('bob', 'e')}`]);
  await reloaded.send('alice', { type: 'message-burn', id: own('alice', 'b'), target });
  assert.deepEqual(kept(), [own('bob', 'r'), `reaction:bob:${own('bob', 'e')}`]);
  const third = inbox();
  await attach(third).restoreLocalHistory();
  assert.deepEqual(third.texts(), ['reply']);
});

test('one member cannot use up the replay id of another', async () => {
  for (const origin of ['sync', null] as const) {
    const { scope, texts } = inbox();
    const { processSigned } = load(['processSigned', 'seenKey', 'wasBurned'], scope);
    const genuine = { ...JSON.parse(stampPayload(JSON.stringify(says('alice', 'a', 'hello')), 'room')), _pk: 'alice' };
    const hostile = { ...JSON.parse(stampPayload(JSON.stringify({ type: 'x' }), 'room')), _id: genuine._id, _pk: 'mallory' };
    await processSigned(hostile, { fromHistory: false, origin: null });
    const context = { fromHistory: origin === 'sync', origin, signed: 'signed' };
    await processSigned({ ...genuine }, context);
    scope.seenMessageIds.clear();
    await processSigned({ ...genuine }, context);
    assert.deepEqual(texts(), ['hello']);
  }
});

test('reactions are stored apart from messages', async () => {
  const { scope, stored, deliver } = inbox();
  await deliver('mallory', { type: 'reaction', id: own('mallory', 'next'), target: 'x', emoji: '👍' });
  await deliver('alice', says('alice', 'next', 'hello'));
  assert.equal(scope.messages.length, 1);
  assert.deepEqual(stored, [`reaction:mallory:${own('mallory', 'next')}`, own('alice', 'next')]);
});

test('a burn that arrives first holds only for its own author', async () => {
  const { scope, deliver, texts } = inbox();
  const burn = (signer: string, id: string, target: string) => deliver(signer, { type: 'message-burn', id: own(signer, id), target });
  await burn('mallory', 'b1', own('alice', 'a1'));
  await deliver('alice', says('alice', 'a1', 'kept'));
  assert.deepEqual(texts(), ['kept']);

  await burn('alice', 'b2', own('alice', 'a2'));
  await deliver('alice', says('alice', 'a2', 'burned before it arrived'));
  await burn('mallory', 'b3', own('alice', 'a3'));
  await deliver('alice', says('alice', 'a3', 'view once, already opened', { once: true }));
  assert.deepEqual(texts(), ['kept']);

  for (let i = 0; i < 10; i++) await burn('mallory', `flood${i}`, `t${i}`);
  assert.equal(scope.pendingBurns.size, 3);
});

test('the room lifetime and a sane creation time apply to every received message', async () => {
  const { scope, deliver } = inbox();
  scope.roomTtl = 300;
  await deliver('alice', says('alice', 'a', 'no ttl', { ttl: 0 }));
  await deliver('alice', says('alice', 'b', 'long ttl', { ttl: 86400 }));
  await deliver('alice', says('alice', 'c', 'ahead', { createdAt: Date.now() + 20_000 }));
  assert.deepEqual(scope.messages.map((msg: any) => msg.ttl), [300, 300, 300]);
  assert.ok(scope.messages.every((msg: any) => msg.time <= Date.now()));
});

const signal = (signer: string, name: string) => ({ type: 'call-signal', from: own(signer, name), action: 'join' });

test('one connection cannot speak for a second client id', async () => {
  const { scope, deliver } = inbox();
  await deliver('alice', signal('alice', 'first'), 'tag');
  assert.equal(await deliver('alice', signal('alice', 'second'), 'tag'), false);
  await deliver('alice', signal('alice', 'first'), 'tag');
  await scope.callSignals;
  assert.deepEqual(scope.handled, [own('alice', 'first'), own('alice', 'first')]);
  assert.equal(scope.connectionClients.depart('tag'), own('alice', 'first'));
});

test('a replayed frame does not move a client id to the replaying connection', async () => {
  const parsed = { ...JSON.parse(stampPayload(JSON.stringify({ ...signal('alice', 'id'), conn: 'real', nick: 'alice' }), 'room')), _pk: 'alice' };
  for (const seenFirst of [true, false]) {
    const { scope } = inbox();
    const { processSigned } = load(['processSigned', 'seenKey'], scope);
    const receive = (conn?: string) => processSigned({ ...parsed }, { fromHistory: false, origin: null, conn });
    if (seenFirst) await receive('real');
    assert.equal(await receive('replayer'), false);
    assert.equal(await receive(), false, 'a frame the relay names no connection for is refused too');
    if (!seenFirst) await receive('real');
    assert.equal(scope.connectionClients.depart('replayer'), undefined);
    assert.equal(scope.connectionClients.depart('real'), own('alice', 'id'), 'the refused copy does not block the original');
  }
});

async function presentRoom() {
  const box = inbox();
  const { scope } = box;
  const [self, peer] = await Promise.all(['me', 'alice'].map((signer) => ForwardSecrecySession.create({
    channel: 'room', self: { pk: signer, clientId: own(signer, 'id') }, secret: new Uint8Array(32), send: async () => {},
  })));
  Object.assign(scope, {
    fsSession: self, validEphemeralKey, validKemKey, liveClients: new Map(), leaveTimers: new Map(), members: new Map(), sweepTypers: noop,
    TYPING_HOLD_MS: 1, MEMBER_LEAVE_GRACE_MS: 1000, addOnlineUser: noop, refreshOnline: noop, sendPresence: async () => {}, left: [] as string[],
    liveSync: { left: (signer: string) => scope.left.push(signer), request: noop }, sendMemberEvent: noop,
  });
  Object.assign(scope, load(['fsMember', 'clientArrived', 'clientDeparted', 'awaitReturn', 'onMemberLeft'], scope));
  const presence = (signer: string, name: string, tag: string, owner = signer) =>
    box.deliver(signer, { type: 'presence', clientId: own(owner, name), fs: peer.publicKey, kem: peer.kemPublicKey }, tag);
  const depart = (tag: string) => scope.onMemberLeft(scope.connectionClients.depart(tag));
  const close = () => {
    self.destroy();
    peer.destroy();
    for (const timer of scope.leaveTimers.values()) clearTimeout(timer);
  };
  return { ...box, presence, depart, close };
}

test('a member who announces the client id of another first does not lock its owner out', async () => {
  const { scope, deliver, presence, close } = await presentRoom();
  const from = own('alice', 'id');
  for (const type of ['verify', 'verify-ack', 'presence', 'fs-key', 'chat-sync']) {
    assert.equal(await deliver('mallory', { type, clientId: from }, 'mallory-tag'), false, type);
    assert.equal(await deliver('alice', { type }, 'alice-tag'), false, `${type} without a client id`);
  }
  assert.equal(await deliver('mallory', { type: 'call-signal', from, action: 'join' }, 'mallory-tag'), false);
  assert.equal(scope.liveClients.size, 0);
  await presence('alice', 'id', 'alice-tag');
  assert.deepEqual([...scope.liveClients], [['alice', new Set([own('alice', 'id')])]]);
  close();
});

test('a departure is attributed however many client ids another member went through', async () => {
  const { scope, deliver, presence, depart, close } = await presentRoom();
  await presence('alice', 'id', 'alice-tag');
  for (let i = 0; i < 4200; i++) {
    await deliver('mallory', { ...signal('mallory', `m${i}`) }, `m${i}`);
    if (i < 4170) scope.connectionClients.depart(`m${i}`);
  }
  await depart('alice-tag');
  assert.equal(scope.liveClients.get('alice').size, 0);
  assert.ok(scope.leaveTimers.has('alice'));
  assert.deepEqual(scope.left, ['alice']);
  close();
});

test('a presence asking for a missing chain key reaches the member it names', async () => {
  const [me, other] = await Promise.all([generateSigningIdentity(), generateSigningIdentity()]);
  const { scope, deliver, close } = await presentRoom();
  const session = scope.fsSession;
  const wanted: string[] = [];
  scope.roomIdentity = me;
  scope.fsSession = { memberWants: async (member: any) => { wanted.push(member.clientId); }, memberSeen: async () => {} };
  const ask = (want: unknown[]) => deliver('alice', { type: 'presence', clientId: own('alice', 'id'), fs: session.publicKey, kem: session.kemPublicKey, want }, 'tag');
  await ask([other.publicKey]);
  assert.deepEqual(wanted, []);
  await ask([other.publicKey, me.publicKey]);
  assert.deepEqual(wanted, [own('alice', 'id')]);
  assert.equal(await ask([me.publicKey.split('.')[0]]), false);
  scope.fsSession = session;
  close();
});

function relay(name: string) {
  const connections: any[] = [];
  const room = new ChatRelay({
    name, env: {}, getConnections: () => connections,
    storage: { get: async () => undefined, put: async () => {}, setAlarm: async () => {}, deleteAll: async () => {} } as any,
  });
  const connect = (id: string) => {
    const conn: any = { id, state: null, sent: [] as any[], setState(state: unknown) { this.state = state; }, send(text: string) { this.sent.push(JSON.parse(text)); }, close: noop };
    connections.push(conn);
    room.onConnect(conn);
    return conn;
  };
  return { room, connect };
}

test('the relay repeats an id for each connection once and tells a connection its own tag', async () => {
  const token = 'a'.repeat(64);
  const { room, connect } = relay(await accessChannel(token));
  const [mallory, alice, bob] = ['m', 'a', 'b'].map(connect);
  for (const conn of [mallory, alice, bob]) await room.onMessage(JSON.stringify({ type: 'join', token, config: { mode: 'live', authMode: 'password', v: 3 } }), conn);
  const id = await memberEventId('room', 'left', 'someone');
  const send = (conn: any, payload: string) => room.onMessage(JSON.stringify({ type: 'message', id, payload }), conn);
  await send(mallory, 'x'.repeat(16));
  await send(alice, 'y'.repeat(16));
  await send(alice, 'z'.repeat(16));
  const got = bob.sent.filter((frame: any) => frame.type === 'message');
  assert.deepEqual(got.map((frame: any) => frame.payload[0]), ['x', 'y']);
  assert.deepEqual(got.map((frame: any) => frame.from), [mallory, alice].map((conn) => conn.sent[0].tag));
  assert.equal(alice.sent.filter((frame: any) => frame.type === 'ack').length, 2);
  for (const conn of [mallory, alice, bob]) room.onClose(conn);
});

test('control frames carry the tag of the connection they leave on', async () => {
  const sent: any[] = [];
  const sealing = gate();
  const scope: any = {
    cryptoKey: {}, connTag: '', onConnTag: noop, genId: () => hex('nonce'), relayBudget: new RelayBudget(),
    ws: { readyState: 1, send: (text: string) => sent.push(JSON.parse(JSON.parse(text).payload)) },
    encryptMessage: async (_key: unknown, text: string) => { await sealing.wait; return text; },
  };
  const { sendEncryptedControl, readConnTag } = load(['sendEncryptedControl', 'readConnTag'], scope);
  await sendEncryptedControl({ type: 'presence' });
  assert.equal(sent.length, 0);
  readConnTag({ data: JSON.stringify({ type: 'init', tag: 'one' }) });
  assert.equal(scope.connTag, 'one');
  const stale = sendEncryptedControl({ type: 'presence' });
  scope.connTag = 'two';
  sealing.open();
  await stale;
  assert.equal(sent.length, 0, 'the connection changed while the frame was sealed');
  await sendEncryptedControl({ type: 'presence' });
  assert.deepEqual(sent, [{ type: 'presence', conn: 'two' }]);
});

test('nothing is announced on a connection before its tag is known', async () => {
  const listeners: Record<string, (event?: any) => unknown> = {};
  const announced: string[] = [];
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const scope: any = {
    PartySocket: class { addEventListener(type: string, run: () => unknown) { listeners[type] = run; } }, window: { location: { host: 'h' } }, partyHost: '',
    channelId: 'c', cryptoKey: {}, fsSession: null, ws: null, verifying: false, serverConnectStartedAt: 0, connected: false, joinedRoom: true, connTag: '', onConnTag: noop,
    inbound: Promise.resolve(), heartbeatInterval: undefined, setInterval: () => 0, callActive: false, serverLatencyMs: null, recordServerLatencySample: noop,
    scheduleMediaKeyRotation: noop, sendServerPing: noop, restartDisconnectedPeers: noop, flushOutbox: noop, requeueInflight: noop, noteSocketGone: noop,
    relayBudget: new RelayBudget(), answers: new AnswerQueue(), resetPresence: noop, updateServerQuality: noop, handleServerMessage: noop, announceJoined: async () => { announced.push(scope.connTag); },
  };
  load(['connectWs', 'readConnTag'], scope).connectWs();
  for (const tag of ['one', 'two']) {
    const before = announced.length;
    void listeners.open();
    await settle();
    assert.equal(announced.length, before);
    listeners.message({ data: JSON.stringify({ type: 'init', tag }) });
    await settle();
    listeners.close({ code: 1006 });
    assert.equal(scope.connTag, '');
  }
  assert.deepEqual(announced, ['one', 'two']);
});

test('an unsent message kept under a foreign or older id is sent under an id of its own', async () => {
  const storage = memoryStorage();
  const now = Date.now();
  const mine = own('me', 'mine');
  const entry = (id: string) => ({ id, text: id, createdAt: now, ttl: 0 });
  await writeSealedOutbox(storage as any, 'r', 'c', [entry(mine), entry(own('old-key', 'x')), entry('0123456789abcdef')], async (text) => text);
  const scope: any = {
    sessionStorage: storage, channelId: 'c', roomId: 'r', cryptoKey: {}, outboxRestoredFor: '', readSealedOutbox, decryptMessage: async (_key: unknown, text: string) => text,
    ownsId, ownedId, mySignerId: 'me', genId: () => Math.random().toString(16).slice(2).padEnd(16, '0').slice(0, 16), burnedIds: new Set(), seenMessageIds: new Set(),
    messages: [], outbox: [], aliasWire: noop, alias: {}, nickname: null, identity: {}, myInitials: '', scrollToBottom: noop, flushOutbox: noop, persistOutboxSoon: noop,
  };
  await load(['restoreOutbox', 'genMessageId', 'seenKey', 'cancelled'], scope).restoreOutbox();
  assert.equal(scope.outbox.length, 3);
  assert.equal(scope.outbox[0].id, mine);
  assert.ok(scope.outbox.every((payload: any) => ownsId('me', payload.id)));
  assert.deepEqual(scope.messages.map((msg: any) => msg.id), scope.outbox.map((payload: any) => payload.id));
});

test('the relay sees no part of an id that names its signer', () => {
  const sent: any[] = [];
  const acked: string[] = [];
  const scope: any = {
    netOffline: false, joinedRoom: true, idNonce, ownedId, relayBudget: new RelayBudget(), mySignerId: 'alice', onRelayAck: (id: string) => acked.push(id),
    ws: { readyState: 1, send: (text: string) => sent.push(JSON.parse(text)) },
  };
  const { transmit, handleServerMessage } = load(['transmit', 'handleServerMessage'], scope);
  transmit('wire', own('alice', 'a'), 1);
  assert.equal(sent[0].id, hex('a'));
  handleServerMessage({ data: JSON.stringify({ type: 'ack', id: sent[0].id }) });
  assert.deepEqual(acked, [own('alice', 'a')]);
});

test('a member notice is not held back by another under a guessed id', async () => {
  const { scope, applyMemberEvent, noteMember } = people();
  noteMember('carol-key', named('Carol'));
  const nonce = await memberEventId('room', 'left', 'carol-key');
  const notice = (signer: string, name: string) => applyMemberEvent(ownedId(signer, nonce), { kind: 'left', name, createdAt: Date.now() }, signer);
  assert.equal(notice('mallory', 'nobody'), false);
  assert.equal(notice('alice', 'carol-key'), true);
  assert.equal(notice('bob', 'carol-key'), false);
  assert.deepEqual(scope.messages.map((msg: any) => msg.text), ['Carol left']);
});

const PEOPLE = [
  'senderInfo', 'myLabelKey', 'labelName', 'noteMember', 'recordMember', 'shownName', 'noticeFlagged', 'reactionsOf', 'sentLabel', 'heldLabel',
  'describeMemberEvent', 'memberEventSubject', 'applyMemberEvent', 'showNotice', 'showHeldNotice', 'holdNotice', 'judgeLeave', 'alreadyGone', 'saidJoined', 'MAX_HELD_STRANGERS', 'LEAVE_TURN_MS',
  'takeBackNotices', 'clientArrived', 'clientDeparted', 'awaitReturn', 'announceLeave', 'resetPresence', 'maybeOfferSafetyCompare', 'offerPendingSafetyCompares', 'dismissSafetyPrompt', 'trustKey',
];
const named = (nick: string) => ({ key: nicknameKey(nick), name: nick, initials: 'X', color: 'red', nick });

function people(extra: Record<string, unknown> = {}) {
  const dict: Record<string, string> = {
    'chat.leftRoom': '{name} left', 'chat.joinedRoom': '{name} joined', 'chat.renamed': '{from} is now {to}', 'chat.keyNew': 'New key', 'chat.guest': 'Guest', 'chat.you': 'You',
    'chat.alias.animal.1': 'Otter', 'chat.alias.adj.2': 'Quiet',
  };
  const scope: any = {
    dict, t: (words: Record<string, string>, key: string) => words[key] ?? key, aliasName, aliasColor, aliasKey, parseAlias, parseNickname, nicknameKey,
    getInitials: () => 'X', safeColor: () => 'red', messageTime, bindLabel, noteLabel, labelSettled, saveTrustTable: noop, isDuplicateMemberNotice,
    trustTable: {}, trustRoom: 'room', members: new Map(), memberList: [], mySignerId: 'me', nickname: 'Dan', alias: { a: 0, n: 0, h: 0 }, identity: { name: 'Dan' },
    messages: [], recentMemberNotices: [], keepRows: (rows: unknown[]) => rows, liveClients: new Map(), verified: true, safetyPrompt: null, safetyPromptSeen: new Set(), reactionBook: new ReactionBook(),
    safetyNumber: async () => 'safety', keyCode: async () => 'code', forgetLocalMessage: noop,
    leaveTimers: new Map(), messageTtl, getRoomTtlSeconds: () => 0, storeLocalSigned: async () => {}, followIncoming: noop, refreshOnline: noop, joinedRoom: true, sendMemberEvent: async () => true,
    connectionClients: new ConnectionClients(), onlineUsers: [], typers: [], liveSync: { rejoined: noop }, ...extra,
  };
  return { scope, ...load(PEOPLE, scope) } as Record<string, any>;
}

test('a leave notice names the member its key belongs to, and only while they are gone', () => {
  const { scope, applyMemberEvent, noteMember } = people();
  noteMember('alice-key', named('Alice'));
  noteMember('mallory-key', named('Mallory'));
  scope.liveClients.set('alice-key', new Set(['c1']));
  const left = (signer: string, name: string, id: string) => applyMemberEvent(own(signer, id), { kind: 'left', name, createdAt: Date.now() }, signer);
  for (const name of ['Alice', 'Alice was removed', 'alice-key', 'me', 'mallory-key', '__proto__']) assert.equal(left('mallory-key', name, name), false, name);
  assert.deepEqual(scope.messages, []);
  scope.liveClients.set('alice-key', new Set());
  assert.equal(left('mallory-key', 'alice-key', 'gone'), true);
  assert.equal(scope.messages[0].text, 'Alice left');
});

test('nobody can report a member gone who may still return without a word', (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000_000 });
  const forgotten: string[] = [];
  const { scope, applyMemberEvent, noteMember, clientArrived, clientDeparted, resetPresence } = people({
    sent: [], sendMemberEvent: async (...args: unknown[]) => { scope.sent.push(args); return true; }, forgetLocalMessage: (id: string) => forgotten.push(id),
  });
  noteMember('alice-key', named('Alice'));
  noteMember('mallory-key', named('Mallory'));
  let n = 0;
  const left = (fromHistory = false, at = Date.now()) => {
    const id = own('mallory-key', `n${n++}`);
    return applyMemberEvent(id, { kind: 'left', name: 'alice-key', createdAt: at }, 'mallory-key', undefined, fromHistory) ? id : '';
  };
  const pass = (ms: number) => context.mock.timers.tick(ms);
  scope.absences.joined();
  assert.equal(left(), '', 'before the others had time to answer');
  pass(PRESENCE_ROUND_MS - 1);
  clientArrived('alice-key', 'c1');
  pass(RETURN_WORD_MS);

  clientDeparted('c1', 'alice-key');
  assert.equal(left(), '', 'during a short disconnect');
  assert.equal(left(true), '');
  pass(MEMBER_LEAVE_GRACE_MS - 1000);
  const early = left();
  assert.ok(early, 'another member whose clock runs a little ahead');
  clientArrived('alice-key', 'c2');
  assert.deepEqual([scope.messages, forgotten, scope.recentMemberNotices], [[], [`member-event:${early}`], []], 'back in time, so she never left');
  assert.ok(scope.takenBack.has(`member-event:${early}`));

  resetPresence();
  pass(1000);
  scope.absences.joined();
  assert.equal(left(), '', 'after a reconnect of the reader');
  pass(PRESENCE_ROUND_MS + 1000);
  assert.equal(left(), '', 'she was here moments ago');
  const past = left(true, Date.now() - 60_000);
  assert.ok(past);
  clientArrived('alice-key', 'c3');
  assert.equal(scope.messages.length, 0, 'a notice slipped in with the history goes as well');

  clientDeparted('c3', 'alice-key');
  pass(MEMBER_LEAVE_GRACE_MS);
  assert.deepEqual(scope.sent, [['left', { name: 'alice-key' }]], 'announced by this client once the grace period is over');
  assert.ok(left());
  pass(60_000);
  clientArrived('alice-key', 'c4');
  assert.equal(scope.messages.length, 1, 'she was gone long enough and announces her return herself');
});

test('a client that was itself disconnected does not announce members it could not have heard from', (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000_000 });
  const sent: unknown[] = [];
  const scope: any = {
    liveClients: new Map([['alice', new Set(['c1'])]]), leaveTimers: new Map(), members: new Map([['alice', {}]]), mySignerId: 'a-me', refreshOnline: noop, joinedRoom: true, messages: [],
    sendMemberEvent: async (...args: unknown[]) => { sent.push(args); return true; },
  };
  const { clientDeparted } = load(['clientDeparted', 'awaitReturn', 'announceLeave', 'showHeldNotice', 'alreadyGone', 'LEAVE_TURN_MS'], scope);
  clientDeparted('c1', 'alice');
  context.mock.timers.tick(MEMBER_LEAVE_GRACE_MS - 1000);
  scope.absences.joined();
  context.mock.timers.tick(1000);
  assert.deepEqual(sent, []);
  context.mock.timers.tick(PRESENCE_ROUND_MS);
  assert.equal(sent.length, 1);

  scope.liveClients.set('alice', new Set(['c2']));
  clientDeparted('c2', 'alice');
  scope.joinedRoom = false;
  context.mock.timers.tick(MEMBER_LEAVE_GRACE_MS);
  assert.equal(sent.length, 1);
});

/** Pages of several members on one relay, each running the component's own code on a shared clock. */
function relayRoom(context: any) {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000_000 });
  const pages = new Map<string, any>();
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const pass = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      context.mock.timers.tick(1000);
      await settle();
    }
  };
  const relay = (from: string, deliver: (page: any) => void) => { for (const page of pages.values()) if (page.pk !== from && page.online) deliver(page); };
  const open = async (pk: string) => {
    const stored: string[] = [];
    const page: any = { pk, online: false, stored, connection: 0 };
    const fns = people({
      mySignerId: pk, nickname: pk, identity: { name: pk }, stored, storeLocalSigned: async (id: string) => { if (!stored.includes(id)) stored.push(id); }, verified: false,
      forgetLocalMessage: (id: string) => { if (stored.includes(id)) stored.splice(stored.indexOf(id), 1); }, seenKey: (signer: string, id: string) => `${signer} ${id}`, seenMessageIds: new Set(),
      cryptoKey: {}, roomConfig: { mode: 'ttl-3600' }, roomId: 'r', ownedId, aliasWire: () => undefined, joinedRoom: false, sendMemberEvent: undefined,
      memberEventId: async (_: string, kind: string, subject: string, at: number) => `${kind}-${subject}-${Math.floor(at / MEMBER_LEAVE_GRACE_MS)}`,
      sendContent: async (payload: any) => {
        const signed = JSON.stringify(payload);
        if (page.online) relay(pk, (other) => other.hear(pk, signed));
        return { signed };
      },
      ws: { readyState: 1, send: noop }, isIosDevice: () => false, callActive: false, disconnectedAt: 0, joinAnnounced: true, joinAfterAbsence: false, localStorage: memoryStorage(), accessToken: 't', pendingRoomConfig: null,
      sendPushMute: noop, syncPush: async () => {}, queueOwedBurns: noop, flushOutbox: async () => {}, historyReady: true, serverPresence: 1, startPasswordVerification: noop, joinChallenge: { issue: noop },
      sendEncryptedControl: async () => {}, presenceFields: () => ({}), verifying: false,
    });
    delete fns.scope.sendMemberEvent;
    const own = load([...PEOPLE, 'sendMemberEvent', 'announceJoined'], fns.scope);
    Object.assign(page, own, {
      scope: fns.scope,
      hear: (signer: string, signed: string, fromHistory = false) => {
        const parsed = JSON.parse(signed);
        if (fns.scope.seenMessageIds.has(parsed.id)) return;
        fns.scope.seenMessageIds.add(parsed.id);
        if (own.applyMemberEvent(parsed.id, parsed, signer, signed, fromHistory)) stored.push(`member-event:${parsed.id}`);
      },
      rows: () => fns.scope.messages.toSorted((a: any, b: any) => a.time - b.time).map((msg: any) => msg.text),
    });
    pages.set(pk, page);
    await join(pk);
    return page;
  };
  const join = async (pk: string) => {
    const page = pages.get(pk);
    const away = page.leftAt !== undefined && Date.now() - page.leftAt >= MEMBER_LEAVE_GRACE_MS;
    page.online = true;
    page.connection++;
    await page.announceJoined();
    page.scope.verified = true;
    relay(pk, (other) => {
      for (const [here, there] of [[page, other], [other, page]]) {
        here.noteMember(there.pk, named(there.pk));
        here.clientArrived(there.pk, `${there.pk}-${there.connection}`);
      }
    });
    if (away) await page.sendMemberEvent('joined');
    await settle();
  };
  // The relay sees the connection end at once, the page itself only when it calls `notice`.
  const drop = (pk: string) => {
    const page = pages.get(pk);
    page.online = false;
    page.leftAt = Date.now();
    relay(pk, (other) => other.clientDeparted(`${pk}-${page.connection}`, pk));
  };
  const notice = (pk: string) => {
    const page = pages.get(pk);
    page.scope.joinedRoom = false;
    page.resetPresence();
  };
  const cut = (pk: string) => { drop(pk); notice(pk); };
  const forge = (from: string, about: string, at = Date.now()) => {
    const signed = JSON.stringify({ type: 'member-event', id: own(from, `${at}`), kind: 'left', name: about, nick: from, createdAt: at });
    relay(from, (page) => page.hear(from, signed));
  };
  const told = (page: any, name: string) => {
    const left = page.rows().filter((text: string) => text === `${name} left`).length;
    assert.equal(page.stored.length, page.scope.messages.length, 'what is shown is what is stored');
    return left;
  };
  return { open, join, drop, notice, cut, pass, forge, told };
}

test('a true departure is recorded once by a member whose own connection was down around that time', async (context) => {
  const { open, join, drop, notice, cut, pass, told } = relayRoom(context);
  const [bob, carol, dora] = [await open('bob'), await open('carol'), await open('dora')];
  await open('alice');
  await pass(60);
  drop('bob');
  drop('alice');
  await pass(30);
  notice('bob');
  await pass(1);
  await join('bob');
  await pass(100);
  assert.deepEqual([told(carol, 'alice'), told(dora, 'alice'), told(bob, 'alice')], [1, 1, 0], 'too early for this one to tell');
  await pass(300);
  for (const page of [bob, carol, dora]) assert.equal(told(page, 'alice'), 1, page.pk);

  await join('alice');
  await pass(60);
  for (const page of [bob, carol, dora]) assert.deepEqual(page.rows().slice(-2), ['alice left', 'alice joined'], page.pk);
  cut('alice');
  await pass(200);
  for (const page of [bob, carol, dora]) assert.equal(told(page, 'alice'), 2, 'the next departure is another one');
});

test('a departure is recorded by a member who was alone or offline when it was due', async (context) => {
  const { open, join, cut, pass, told } = relayRoom(context);
  const bob = await open('bob');
  await open('alice');
  await pass(60);
  cut('alice');
  await pass(100);
  cut('bob');
  await pass(30);
  await join('bob');
  assert.equal(told(bob, 'alice'), 0);
  await pass(6);
  assert.equal(told(bob, 'alice'), 1);

  await join('alice');
  await pass(60);
  cut('bob');
  await pass(10);
  cut('alice');
  await pass(600);
  await join('bob');
  await pass(MEMBER_LEAVE_GRACE_MS / 1000 - 5);
  assert.equal(told(bob, 'alice'), 1, 'she may have left only a moment ago');
  await pass(10);
  assert.equal(told(bob, 'alice'), 2);
  cut('bob');
  await pass(300);
  await join('bob');
  await pass(300);
  assert.equal(told(bob, 'alice'), 2);
});

test('someone always announces a departure, also when the member whose turn it is left too or never met them', async (context) => {
  const { open, cut, pass, told } = relayRoom(context);
  const [dave, erin] = [await open('dave'), await open('erin')];
  await open('carol');
  await open('alice');
  await pass(60);
  cut('alice');
  await pass(60);
  cut('carol');
  await pass(61);
  for (const page of [dave, erin]) assert.deepEqual([told(page, 'alice'), told(page, 'carol')], [1, 0], page.pk);
  const aaron = await open('aaron');
  await pass(120);
  for (const page of [dave, erin]) assert.deepEqual([told(page, 'alice'), told(page, 'carol')], [1, 1], page.pk);
  assert.deepEqual(aaron.rows(), []);
});

test('a false leave notice is not shown, whether it comes early, during a short disconnect or right after it', async (context) => {
  const { open, join, cut, pass, forge, told } = relayRoom(context);
  const bob = await open('bob');
  const mallory = await open('mallory');
  const early = async () => { forge('mallory', 'alice'); await pass(1); };
  const alice = await open('alice');
  await early();
  await alice.sendMemberEvent('joined');
  await pass(60);
  await early();
  cut('alice');
  await early();
  await pass(30);
  await early();
  await pass(65);
  await early();
  await join('alice');
  await early();
  await alice.sendMemberEvent('joined');
  await pass(300);
  assert.equal(told(bob, 'alice'), 0, 'also when a reloaded page announces a join again');

  cut('bob');
  cut('alice');
  await pass(5);
  await join('bob');
  await early();
  await pass(20);
  await early();
  await join('alice');
  await early();
  await pass(300);
  assert.equal(told(bob, 'alice'), 0, 'not after a disconnect of the reader either');
  assert.equal(told(mallory, 'alice'), 0);
});

test('an earlier join does not vouch for a leave notice about a member who is here', async (context) => {
  const { open, join, cut, pass, forge, told } = relayRoom(context);
  const bob = await open('bob');
  await open('mallory');
  const alice = await open('alice');
  const joinedAt = Date.now();
  await alice.sendMemberEvent('joined');
  await pass(20);
  cut('bob');
  await pass(2);
  await join('bob');
  await pass(1);
  forge('mallory', 'alice');
  forge('mallory', 'alice', joinedAt);
  await pass(300);
  assert.deepEqual(bob.rows(), ['alice joined'], 'right after the reader reconnected');
  assert.equal(told(bob, 'alice'), 0);

  await pass(300);
  const event = (kind: string, at: number, signer: string) => JSON.stringify({ type: 'member-event', id: own(signer, `${kind}${at}`), kind, ...(kind === 'left' ? { name: 'alice' } : {}), nick: signer, createdAt: at });
  for (const seconds of [0, 3, 50]) {
    for (const [when, early] of [['late', false], ['early', true]] as const) {
      const dan = await open(`dan-${when}-${seconds}`);
      if (early) {
        dan.scope.liveClients.clear();
        dan.scope.absences.clear();
        dan.scope.absences.joined();
      }
      dan.hear('alice', event('joined', joinedAt, 'alice'), true);
      dan.hear('mallory', event('left', joinedAt + seconds * 1000, 'mallory'), true);
      if (early) dan.clientArrived('alice', 'again');
      await pass(60);
      assert.deepEqual(dan.rows(), ['alice joined'], `${seconds} s after the join, from a history that came ${early ? 'before' : 'after'} her presence`);
      assert.equal(told(dan, 'alice'), 0);
    }
  }
});

test('a notice stands when the member says to have been away, however long this browser had missed them', async (context) => {
  const { open, join, drop, notice, pass, told } = relayRoom(context);
  const bob = await open('bob');
  await open('carol');
  await open('alice');
  await pass(60);
  drop('bob');
  drop('alice');
  await pass(30);
  notice('bob');
  await pass(1);
  await join('bob');
  await pass(95);
  assert.equal(told(bob, 'alice'), 0);
  await join('alice');
  await pass(30);
  assert.deepEqual(bob.rows(), ['alice left', 'alice joined']);
  assert.equal(told(bob, 'alice'), 1);

  const event = (kind: string, minutesAgo: number, signer: string) => JSON.stringify({ type: 'member-event', id: own(signer, `${kind}${minutesAgo}`), kind, ...(kind === 'left' ? { name: 'alice' } : {}), nick: signer, createdAt: Date.now() - minutesAgo * 60_000 });
  const history = [['left', 60, 'carol'], ['left', 57, 'bob']] as const;
  for (const said of [true, false]) {
    const dan = await open(said ? 'dan' : 'don');
    dan.scope.liveClients.clear();
    dan.scope.absences.clear();
    dan.scope.absences.joined();
    dan.noteMember('alice', named('alice'));
    for (const [kind, ago, signer] of history) dan.hear(signer, event(kind, ago, signer), true);
    assert.equal(told(dan, 'alice'), 1, 'two members told of the same absence');
    await pass(60);
    dan.clientArrived('alice', 'again');
    await pass(3);
    if (said) dan.hear('alice', event('joined', 0, 'alice'));
    await pass(60);
    assert.deepEqual(dan.rows(), said ? ['alice left', 'alice joined'] : []);
    assert.equal(told(dan, 'alice'), said ? 1 : 0);

    dan.hear('alice', event('joined', 45, 'alice'), true);
    dan.hear('carol', event('left', 30, 'carol'), true);
    if (!said) assert.equal(told(dan, 'alice'), 0, 'nobody can tell yet, she is here');
    dan.hear('alice', event('joined', 28, 'alice'), true);
    assert.equal(told(dan, 'alice'), said ? 2 : 1, 'an absence the history tells of from both sides');
  }
});

test('another room hears nothing about the members missed in this one', () => {
  const cleared: unknown[] = [];
  const scope: any = { heldPass: 'pass', leaveTimers: new Map([['alice', setTimeout(() => cleared.push('timer'), 0)]]), heldNotices: new Map([['alice', {}]]), absences: new Absences() };
  scope.absences.gone('alice');
  load(['forgetChannel'], scope).forgetChannel();
  assert.deepEqual([scope.heldPass, scope.leaveTimers.size, scope.heldNotices.size, scope.absences.missing()], [undefined, 0, 0, []]);
  assert.match(component, /if \(channelId && channelId !== secret\.channel\) forgetChannel\(\);\r?\n\s+accessToken = secret\.token; channelId = secret\.channel;/);
});

test('a member learns from the history that others saw them leave, and announces the return once', async () => {
  const announced: string[] = [];
  const storage = memoryStorage();
  const { scope, applyMemberEvent, noteMember } = people({ sendMemberEvent: async (kind: string) => { announced.push(kind); return true; }, localStorage: storage, roomId: 'r', shouldSuppressJoin, stillAnnounced, announcedGone });
  noteMember('alice-key', named('Alice'));
  const day = 24 * 3600 * 1000;
  const event = (signer: string, kind: string, at: number, fromHistory: boolean, id: string) =>
    applyMemberEvent(own(signer, id), { kind, ...(kind === 'left' ? { name: 'me' } : { nick: 'Dan' }), createdAt: at }, signer, undefined, fromHistory);
  assert.equal(event('me', 'joined', Date.now() - day, true, 'j'), true);
  Object.assign(scope, { joinAnnounced: true, joinAfterAbsence: false, returnAnnounced: false });
  const fns = load(['myNotices', 'announceReturn', 'announceJoin'], scope);
  await fns.announceJoin();
  assert.deepEqual(announced, [], 'nobody saw this member go');
  assert.equal(event('alice-key', 'left', Date.now(), false, 'now'), false, 'not while this page is open');
  assert.equal(event('alice-key', 'left', Date.now() + 1000, true, 'soon'), false);
  fns.announceReturn();
  assert.equal(scope.joinAnnounced, true);

  assert.equal(event('alice-key', 'left', Date.now() - day / 2, true, 'left'), true);
  assert.equal(scope.messages.at(-1).text, 'Dan left');
  fns.announceReturn();
  assert.equal(scope.joinAnnounced, false, 'which lets the join be announced again');
  await fns.announceJoin();
  assert.deepEqual(announced, ['joined']);
  scope.joinAnnounced = true;
  fns.announceReturn();
  assert.equal(scope.joinAnnounced, true);
});

test('a rename notice speaks only for its signer, from a name that key held', () => {
  const { scope, applyMemberEvent, noteMember, noticeFlagged } = people();
  noteMember('alice-key', named('Alice'));
  noteMember('mallory-key', named('Mallory'));
  let n = 0;
  const renamed = (from: string, to: string, fields: Record<string, unknown>) =>
    applyMemberEvent(own('mallory-key', `r${n++}`), { kind: 'renamed', from, to, ...fields, createdAt: Date.now() }, 'mallory-key');
  assert.equal(renamed('Alice', 'Mallory', { nick: 'Mallory' }), false);
  assert.equal(renamed('The admin', 'x', { nick: 'Mal' }), false);
  assert.equal(renamed('Mallory', 'Bob', { nick: 'Mal' }), true);
  noteMember('mallory-key', named('Alice'));
  assert.equal(renamed('Mallory', 'Alice', { nick: 'Alice' }), true);
  assert.deepEqual(scope.messages.map((msg: any) => msg.text), ['Mallory is now Mal', 'Mallory is now Alice']);
  assert.equal(noticeFlagged(scope.messages[1].notice, []), true);
  noteMember('mallory-key', { ...named(''), ...{ key: '2-1-30', name: 'Quiet Otter' } });
  assert.equal(renamed('2-1-30', 'Mallory', { nick: 'Mallory' }), true, 'random names travel as their numbers');
  assert.equal(scope.messages[2].text, 'Quiet Otter is now Mallory');
});

test('a member who tried many names can still announce a rename, and earlier notices stay unmarked', () => {
  const { scope, applyMemberEvent, noteMember, noticeFlagged } = people();
  noteMember('alice-key', named('Alice'));
  assert.equal(applyMemberEvent(own('alice-key', 'j'), { kind: 'joined', nick: 'Alice', createdAt: Date.now() }, 'alice-key'), true);
  for (let i = 0; i < 7; i++) noteMember('alice-key', named(`Try-${i}x`));
  noteMember('alice-key', named('Alice'));
  noteMember('alice-key', named('Zoe'));
  assert.equal(applyMemberEvent(own('alice-key', 'r'), { kind: 'renamed', from: 'Alice', to: 'Zoe', nick: 'Zoe', createdAt: Date.now() }, 'alice-key'), true);
  assert.deepEqual(scope.messages.map((msg: any) => [msg.text, noticeFlagged(msg.notice, [])]), [['Alice joined', false], ['Alice is now Zoe', false]]);
  assert.equal(noteMember('mallory-key', named('Alice')), false);
});

test('a refused notice is not stored and cannot return with the history', async () => {
  const { scope, stored, deliver } = inbox();
  const alice = `${'A'.repeat(43)}.${'A'.repeat(43)}`;
  scope.applyMemberEvent = () => false;
  await deliver('mallory', { type: 'member-event', id: own('mallory', 'n'), kind: 'left', name: alice });
  assert.deepEqual(stored, []);
  scope.applyMemberEvent = () => true;
  await deliver('mallory', { type: 'member-event', id: own('mallory', 'n2'), kind: 'left', name: alice });
  assert.equal(stored.length, 1);
});

test('reactions and typing mark a name used by a key that is not trusted for it', async () => {
  const { scope, noteMember, shownName, reactionsOf, trustKey } = people();
  noteMember('alice-key', named('Alice'));
  noteMember('mallory-key', named('Alice'));
  scope.reactionBook.apply({ id: 'r', target: 'm', emoji: '👍', remove: false, reactor: 'mallory-key', name: 'Alice', at: 1 });
  scope.reactionBook.apply({ id: 'r2', target: 'm', emoji: '👍', remove: false, reactor: 'alice-key', name: 'Alice', at: 2 });
  assert.deepEqual(reactionsOf('m', 0, [])[0].names, ['Alice (New key)', 'Alice']);
  assert.equal(shownName('mallory-key', 'Alice', []), 'Alice (New key)');
  assert.equal(shownName('unknown', 'Alice', []), 'Alice (New key)');
  trustKey('mallory-key');
  assert.deepEqual(reactionsOf('m', 0, [])[0].names, ['Alice', 'Alice']);

  const box = inbox();
  const noted: string[] = [];
  Object.assign(box.scope, { noteMember: (pk: string) => { noted.push(pk); return false; }, TYPING_HOLD_MS: 6000, sweepTypers: noop });
  await box.deliver('mallory', { type: 'typing', nick: 'alice' });
  assert.deepEqual(noted, ['mallory']);
  assert.equal(box.scope.typers[0].id, 'mallory');
  assert.equal(component.match(/\{typers\[\d\]\.sender\}/), null);
});

test('the safety prompt follows a rename, and a click aimed at the earlier name trusts nothing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_760_000_000_000 });
  const { scope, noteMember, trustKey } = people();
  noteMember('dan-key', named('Danny'));
  noteMember('alice-key', named('Alice'));
  noteMember('mallory-key', named('Danny'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scope.safetyPrompt.name, 'Danny');
  let shown = '';
  const prompt = scope.safetyPrompt;
  Object.defineProperty(scope, 'safetyPrompt', { configurable: true, get: () => prompt, set: (value) => { shown = value?.name ?? 'closed'; } });
  noteMember('mallory-key', named('Alice'));
  assert.equal(shown, 'Alice', 'assigned again, so the banner renders the new name');
  trustKey('mallory-key');
  assert.deepEqual(scope.trustTable['nick:alice'], ['alice-key']);
  t.mock.timers.tick(1000);
  trustKey('mallory-key');
  assert.deepEqual(scope.trustTable['nick:alice'], ['alice-key', 'mallory-key']);
});

for (const file of ['ChatRoom', 'Whiteboard']) {
  test(`${file} keeps keys, trust and labels apart for one room name with two passwords`, async (t) => {
    const local = memoryStorage();
    const session = memoryStorage();
    for (const [name, value] of [['localStorage', local], ['sessionStorage', session]] as const) {
      Object.defineProperty(globalThis, name, { configurable: true, value });
      t.after(() => { Reflect.deleteProperty(globalThis, name); });
    }
    const tables = new Map<string, any>();
    const onBoard = file === 'Whiteboard';
    const scope: any = {
      roomId: 'party', sharePassword: 'pw-a', dict: {}, destroyed: false, keepsRecords: true, isWipeInProgress, getWipeEpoch, wipedSince, loadLabel, takeChosenLabel, bindLabel, aliasName, aliasColor, aliasWire, aliasKey, nicknameKey,
      loadRoomIdentity: async (room: string) => ({ publicKey: `key of ${room}` }), loadTrustTable: (room: string) => tables.get(room) ?? {},
      saveTrustTable: (room: string, table: unknown) => { tables.set(room, table); }, keyCode: async () => '', loadVerified: () => new Set(), loadBurned: noop, genId: () => hex('g'), ownedId,
      alias: newAlias(), nickname: null, identity: {}, me: {}, boardKey: null, identityRoom: '', roomIdentity: null, mySignerId: '', myPk: '', memberList: [], memberCodes: {}, comparedKeys: new Set(), differingKeys: new Set(), trust: null, onTrustChange: noop,
      labelName: (key: string) => key, clientId: '', trustRoom: '', trustTable: {}, verifiedPks: new Set(), myKeyCode: '', checkingRoom: false, unsupportedBrowser: false, BoardTrust,
    };
    const { setupIdentity } = onBoard ? loadFrom(boardDeclarations, ['setupIdentity', 'useLabel'], scope) : load(['setupIdentity', 'myLabelKey'], scope);
    const enter = async (channel: string, pwd: string) => {
      assert.equal(await setupIdentity(onBoard ? channel : `chat:${channel}`, pwd), true);
      return { name: scope.identity.name, pk: onBoard ? scope.myPk : scope.mySignerId };
    };
    saveAlias('party', { a: 1, n: 1, h: 1 });
    saveNickname('party', 'Dan');
    const first = await enter('channel-a', 'pw-a');
    assert.equal(first.name, 'Dan');
    if (onBoard) scope.trust.note('alice', 'nick:alice', 'Alice');
    const second = await enter('channel-b', 'pw-b');
    assert.notEqual(second.name, 'Dan');
    assert.notEqual(second.pk, first.pk);
    if (onBoard) {
      assert.deepEqual(scope.me.nick, undefined);
      assert.equal(scope.trust.note('mallory', 'nick:alice', 'Alice'), true);
    }
    assert.equal(tables.size, 2);
    assert.equal((await enter('channel-a', 'pw-a')).name, 'Dan', 'the label is still there for its own group');
    saveNickname('party', 'Dan');
    saveAlias('party', { a: 1, n: 1, h: 1 });
    assert.notEqual((await enter('channel-c', 'pw from a link')).name, 'Dan', 'only the room the form opened takes the label');
    beginWipeEpoch();
    const before = local.data.size;
    scope.destroyed = true;
    assert.equal(await setupIdentity('channel-d', 'pw-a'), false);
    endWipeEpoch();
    assert.equal(local.data.size, before);
  });
}

test('a board invite names its signer and flags an unknown key', async () => {
  const { scope, deliver } = inbox();
  await deliver('mallory', { type: 'whiteboard-invite', id: own('mallory', 'w'), roomId: BOARD, password: 'secret' });
  assert.equal(scope.messages[0].pk, 'mallory');
  assert.equal(scope.messages[0].keyWarning, true);
});

test('a rename from an untrusted key flags its messages and leaves the member list alone', async () => {
  const { scope, deliver } = inbox();
  await deliver('mallory', says('mallory', 'm', 'hi'));
  await deliver('mallory', { type: 'whiteboard-invite', id: own('mallory', 'w'), roomId: BOARD, password: 'secret' });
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
    dict, aliasName, parseAlias, noteLabel, saveTrustTable: noop, myLabelKey: () => '', identity: { name: '' },
    recordMember: (_pk: string, _who: unknown, trusted: boolean) => { noted.push(trusted); return trusted; },
  };
  const { noteMember } = load(['noteMember', 'labelName'], scope);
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
    ...burnScope(), mySignerId: 'me', outbox: [], fileOutbox: [], failedPayloads: new Map(), inflight: new Map(),
    sendTries: new Map(), outboxFlush: false, flushAgain: false, cryptoKey: {}, ws: { readyState: 1 }, joinedRoom: true, netOffline: false, relayAcks: false,
    roomConfig: { mode: 'live' }, fsSession: {}, messages: [], sessionStorage: storage, roomId: 'r', channelId: 'c', outboxRestoredFor: 'c',
    outboxPersistTimer: undefined, outboxWrite: Promise.resolve(), writeSealedOutbox, getWipeEpoch,
    sealMessage: async (_key: unknown, text: string) => text, storeLocalSigned: async () => {},
    buildContent: async (payload: any) => { await building.get(payload.id); return { signed: payload.id, wire: payload.id }; },
    transmit: (wire: string) => { sent.push(wire); return true; },
    sendFile: async (_file: unknown, { queued }: any) => { sent.push(queued.msgId); }, uploading: false,
  };
  const fns = load([...BURNS, 'flushOutbox', 'sendWaitingFiles', 'filesLeaving', 'fileNotSent', 'cancelOutgoing', 'seenKey', 'unsentEntries', 'writeOutbox', 'persistOutboxNow', 'burnDelivered'], scope);
  const queue = (...ids: string[]) => { scope.outbox = ids.map((id) => ({ type: 'chat-message', id, text: id, createdAt: Date.now() })); };
  return Object.assign(fns, { scope, sent, storage, building, queue });
}

test('a message burned while queued, or while being sealed, is never sent or kept', async () => {
  const app = sender();
  const slow = gate();
  app.building.set('a', slow.wait);
  app.queue('a', 'b', 'c');
  app.scope.fileOutbox = [{ msgId: 'f', file: {} }];
  app.scope.messages = [{ id: 'f', pending: true }];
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

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

async function historyMember(identity?: Awaited<ReturnType<typeof generateSigningIdentity>>, storage = memoryStorage()) {
  const me = identity ?? await generateSigningIdentity();
  const box = inbox();
  const { scope } = box;
  Object.assign(scope, {
    localStorage: storage, localHistoryKey: 'k', localKey: {}, cryptoKey: {}, localHistoryLoaded: false, LOCAL_HISTORY_LIMIT: 1000, getWipeEpoch, wipedSince,
    sealLocal: async (_key: unknown, _id: string, text: string) => text, openLocal: async (_key: unknown, _id: string, text: string) => text,
    scrollToBottom: noop, mySignerId: me.publicKey, roomIdentity: me, screenSyncItems, reactionLog: [], planSyncBatches, LIVE_SYNC_MESSAGES, syncPauseMs: () => 0,
    noteMember: () => true, authenticate: async (value: any) => ({ id: value._pk, ed: value._pk }),
    fsSession: { sealSync: async (_member: unknown, batch: string[]) => batch }, ws: { readyState: 1 }, liveClients: new Map([['peer', new Set(['id'])]]),
    sendEncryptedControl: async (batch: string[]) => { scope.batches.push(batch); }, batches: [] as string[][],
  });
  Object.assign(scope, load(HISTORY, scope));
  const fns = load(['processSigned', 'seenKey', ...BURNS, 'removeBurnedMessage', 'restoreLocalHistory', 'applyLiveHistorySync', 'sendLiveHistorySync'], scope);
  fns.loadBurned('trust');
  await fns.restoreLocalHistory();
  const receive = async (signed: string) => {
    const session = scope.fsSession;
    scope.fsSession = null;
    await fns.processSigned(JSON.parse(signed), { fromHistory: false, origin: null, signed });
    scope.fsSession = session;
    await settled();
  };
  const syncTo = async (other: { take: (batches: string[][]) => Promise<void> }) => {
    scope.batches = [];
    await fns.sendLiveHistorySync({ pk: 'peer', clientId: 'id' });
    await other.take(scope.batches);
  };
  const take = async (batches: string[][], via = 'peer') => {
    for (const batch of batches) assert.equal(await fns.applyLiveHistorySync(batch, via), true);
    await settled();
  };
  const sign = (value: Record<string, unknown>) => signPayload(me, stampPayload(JSON.stringify(value), 'room'));
  return { ...box, fns, me, storage, receive, syncTo, take, sign, reload: () => historyMember(me, storage) };
}

test('a deleted message stays deleted after a reload, and history tells members who missed it', async () => {
  const [author, applied, away] = await Promise.all([historyMember(), historyMember(), historyMember()]);
  const target = own(author.me.publicKey, 'x');
  const original = await author.sign({ type: 'chat-message', id: target, text: 'secret' });
  const burn = await author.sign({ type: 'message-burn', id: own(author.me.publicKey, 'b'), target });
  for (const member of [author, applied, away]) await member.receive(original);
  for (const member of [author, applied]) await member.receive(burn);
  assert.deepEqual(applied.texts(), []);

  const early = await historyMember();
  await away.syncTo(early);
  assert.deepEqual(early.texts(), ['secret']);
  for (const member of [author, applied]) {
    const back = await member.reload();
    await away.syncTo(back);
    assert.deepEqual(back.texts(), [], 'a reloaded member refuses it');
    assert.doesNotMatch(member.storage.getItem('k')!, /secret/);
  }

  const again = await applied.reload();
  await again.syncTo(early);
  assert.deepEqual(early.texts(), [], 'a newcomer who already took it drops it');
  const late = await historyMember();
  await again.syncTo(late);
  await away.syncTo(late);
  assert.deepEqual(late.texts(), []);
  await late.syncTo(away);
  assert.deepEqual(away.texts(), []);
  assert.deepEqual((await away.reload()).texts(), []);

  again.scope.localStorage.removeItem('encrypt.click:chat-burned:trust');
  const signedOnly = await again.reload();
  assert.ok(signedOnly.scope.burnedIds.has(target), 'the signed burn alone is enough');
});

test('history sync takes a burn only from the author of its target', async () => {
  const [author, mallory] = await Promise.all([historyMember(), historyMember()]);
  const target = own(author.me.publicKey, 'x');
  await author.receive(await author.sign({ type: 'chat-message', id: target, text: 'mine' }));
  await author.take([[await mallory.sign({ type: 'message-burn', id: own(mallory.me.publicKey, 'b'), target })]]);
  assert.deepEqual(author.texts(), ['mine']);
  assert.equal(author.scope.burnedIds.size + author.scope.pendingBurns.size, 0);
});

test('a burned message with a timer is remembered for a day and never passed on', async () => {
  const { scope, deliver } = inbox();
  const until = (id: string) => JSON.parse(scope.localStorage.getItem('encrypt.click:chat-burned:trust')).find((entry: any) => entry[0] === id)[1];
  for (const [name, extra] of [['timed', { ttl: 30 }], ['once', { ttl: 30, once: true }], ['plain', {}]] as const) {
    await deliver('alice', says('alice', name, name, extra));
    await deliver('alice', { type: 'message-burn', id: own('alice', `b${name}`), target: own('alice', name) });
  }
  assert.ok(until(own('alice', 'timed')) > Date.now() + MESSAGE_MAX_AGE_MS);
  assert.ok(until(own('alice', 'once')) > Date.now() + MESSAGE_MAX_AGE_MS);
  assert.equal(until(own('alice', 'plain')), 0);
  assert.deepEqual(scope.burnLog.map((entry: any) => entry.target), [own('alice', 'plain')]);
});

test('a burn that newcomers would refuse is never kept, so history still reaches them', async () => {
  const [author, mallory, bob, newcomer] = await Promise.all([historyMember(), historyMember(), historyMember(), historyMember()]);
  const mine = own(author.me.publicKey, 'x');
  await bob.receive(await author.sign({ type: 'chat-message', id: mine, text: 'hello' }));
  const odd = [{ ttl: 60 }, { ttl: 0 }, { text: 'x'.repeat(200_000) }, { file: null }, { note: 1 }, { _pad: '0'.repeat(65_536) }];
  for (const [i, extra] of [...odd, ...odd].entries()) {
    await bob.receive(await mallory.sign({ type: 'message-burn', id: own(mallory.me.publicKey, `b${i}`), target: own(mallory.me.publicKey, `t${i}`), ...extra }));
  }
  assert.deepEqual(bob.scope.burnLog, []);
  assert.equal(bob.scope.burnedIds.size, 0);
  const back = await bob.reload();
  const gone = own(author.me.publicKey, 'gone');
  await back.receive(await author.sign({ type: 'message-burn', id: own(author.me.publicKey, 'b'), target: gone }));
  await back.syncTo(newcomer);
  assert.deepEqual(newcomer.texts(), ['hello']);
  assert.ok(newcomer.scope.burnedIds.has(gone));
});

test('a flood of burns under made-up keys does not bring a deleted message back', async () => {
  const [author, bob, carol, away] = await Promise.all([historyMember(), historyMember(), historyMember(), historyMember()]);
  const target = own(author.me.publicKey, 'x');
  const original = await author.sign({ type: 'chat-message', id: target, text: 'secret' });
  const burn = await author.sign({ type: 'message-burn', id: own(author.me.publicKey, 'b'), target });
  for (const member of [bob, carol, away]) await member.receive(original);
  await bob.receive(burn);
  await bob.syncTo({ take: (batches) => carol.take(batches, 'bob') });
  assert.deepEqual(carol.texts(), []);

  const crowd = await Promise.all(Array.from({ length: 130 }, () => generateSigningIdentity()));
  const flood = await Promise.all(crowd.map((me, i) => signPayload(me, stampPayload(JSON.stringify({ type: 'message-burn', id: own(me.publicKey, `b${i}`), target: own(me.publicKey, `t${i}`) }), 'room'))));
  const reloaded = await carol.reload();
  await reloaded.take([[burn, ...flood]], 'mallory');
  assert.equal(reloaded.scope.burnedIds.size, 100);
  assert.equal(reloaded.scope.burnLog.length, 100);
  for (const member of [reloaded, await reloaded.reload()]) {
    assert.ok(member.scope.burnedIds.has(target));
    assert.ok(member.scope.burnLog.some((entry: any) => entry.target === target));
    await away.syncTo(member);
    assert.deepEqual(member.texts(), []);
  }
});

test('spaces around a burn do not let one member crowd older burns out of the history', async () => {
  const [author, mallory, bob, newcomer] = await Promise.all([historyMember(), historyMember(), historyMember(), historyMember()]);
  const gone = own(author.me.publicKey, 'gone');
  await bob.receive(await author.sign({ type: 'message-burn', id: own(author.me.publicKey, 'b'), target: gone }));
  const padded: string[] = [];
  for (let i = 0; i < 16; i++) {
    const burn = await mallory.sign({ type: 'message-burn', id: own(mallory.me.publicKey, `b${i}`), target: own(mallory.me.publicKey, `t${i}`) });
    padded.push(burn.replace(/}$/, `${' '.repeat(280_000)}}`));
  }
  for (const burn of padded) await bob.receive(burn);
  assert.equal(bob.scope.burnLog.length, 1);
  assert.equal(await bob.fns.applyLiveHistorySync(padded, 'mallory'), false);
  for (const [i, burn] of padded.entries()) await bob.scope.storeLocalSigned(`burn:padded-${i}`, burn, Date.now());
  const back = await bob.reload();
  assert.equal(back.scope.burnLog.length, 1);
  await back.syncTo(newcomer);
  assert.ok(newcomer.scope.burnedIds.has(gone));
});

test('burns of made-up ids do not displace deletions of messages that were here, however many members send them', async () => {
  const [author, bob, away] = await Promise.all([historyMember(), historyMember(), historyMember()]);
  bob.scope.burnedIds = new BurnedIds();
  const deletions: string[] = [];
  for (let i = 0; i < 20; i++) {
    const target = own(author.me.publicKey, `x${i}`);
    const original = await author.sign({ type: 'chat-message', id: target, text: `secret ${i}` });
    for (const member of [bob, away]) await member.receive(original);
    deletions.push(await author.sign({ type: 'message-burn', id: own(author.me.publicKey, `b${i}`), target }));
  }
  for (const burn of deletions.slice(0, 19)) await bob.receive(burn);
  const crowd = await Promise.all(Array.from({ length: 6 }, () => generateSigningIdentity()));
  for (const me of crowd) {
    for (let i = 0; i < 19; i++) await bob.receive(await signPayload(me, stampPayload(JSON.stringify({ type: 'message-burn', id: own(me.publicKey, `b${i}`), target: own(me.publicKey, `t${i}`) }), 'room')));
  }
  await bob.receive(deletions[19]);
  for (const member of [bob, await bob.reload()]) {
    assert.equal(member.scope.burnLog.length, 100);
    assert.equal(member.scope.burnLog.filter((entry: any) => ownsId(author.me.publicKey, entry.target)).length, 20);
  }
  await bob.syncTo(away);
  assert.deepEqual(away.texts(), []);
});

test('the stored list of burns gives up those of whoever filled it', () => {
  const { scope } = inbox();
  const key = 'encrypt.click:chat-burned:trust';
  const kept = own('alice', 'x');
  scope.burnedIds = new BurnedIds();
  scope.localStorage.setItem(key, JSON.stringify([[kept, 0, 0, ['bob']], ...Array.from({ length: 1999 }, (_, i) => [own(`s${i}`, 'x'), 0, 0, ['mallory']])]));
  const { loadBurned, noteBurned, rememberBurned } = load(BURNS, scope);
  loadBurned('trust');
  noteBurned(own('late', 'x'), 'mallory');
  rememberBurned(own('late', 'x'));
  const stored = JSON.parse(scope.localStorage.getItem(key));
  assert.equal(stored.length, 2000);
  assert.deepEqual(stored[0], [kept, 0, 0, ['bob']]);
  assert.deepEqual(stored.at(-1), [own('late', 'x'), 0, 0, ['mallory'], 1]);
  assert.ok(!stored.some((entry: any) => entry[0] === own('s0', 'x')));
});

test('one member burning many messages of its own keeps the ids others deleted in memory', async () => {
  const { scope, deliver } = inbox();
  await deliver('alice', { type: 'message-burn', id: own('alice', 'b'), target: own('alice', 'x') });
  for (let i = 0; i < 300; i++) await deliver('mallory', { type: 'message-burn', id: own('mallory', `b${i}`), target: own('mallory', `t${i}`) });
  assert.equal(scope.burnedIds.size, 100);
  assert.ok(scope.burnedIds.has(own('alice', 'x')));
  assert.ok(scope.burnedIds.has(own('mallory', 't299')));
});

function burner(storage = memoryStorage()) {
  const app = sender();
  const { scope, sent } = app;
  const target = own('me', 'x');
  Object.assign(scope, {
    localStorage: storage, seenMessageIds: new Set(), messages: [{ id: target, mine: true, text: 'x', pk: 'me' }], burnConfirmMsg: null, appMode: true, dict: {},
    t: (_dict: unknown, key: string) => key, notices: [] as string[], onNotice: (text: string) => scope.notices.push(text), alias: {}, aliasWire: noop, nickname: null,
    ownedId, genId: () => Math.random().toString(16).slice(2).padEnd(16, '0').slice(0, 16), clearOnceTimer: noop, previewAborts: new Map(), releasePreview: noop, reactionBook: { forget: noop },
    document: { getElementById: () => null }, prefersReducedMotion: () => true, forgetLocalMessage: noop, markSlowLater: noop, patchMessage: noop, setInterval: () => 1,
    ackWatch: undefined, ACK_MAX_TRIES: 3, sayDeleted: noop, deleting: null, onceClearTimers: new Map(), ONCE_CLEAR_MS: 1, autoPreviews: () => false,
    buildContent: async (payload: any) => ({ signed: 'signed', wire: `${payload.type} ${payload.target}` }),
    transmit: (wire: string) => { if (scope.netOffline || !scope.joinedRoom) return false; sent.push(wire); return true; },
  });
  const fns = load([
    ...BURNS, 'cancelOutgoing', 'unsentEntries', 'writeOutbox', 'persistOutboxNow', 'flushOutbox', 'sendWaitingFiles', 'filesLeaving', 'fileNotSent', 'seenKey', 'genMessageId', 'removeBurnedMessage', 'burnPayload', 'sendMessageBurn',
    'burnDelivered', 'noteBurnWaiting', 'queueOwedBurns', 'confirmBurnOwnMessage', 'awaitAck', 'onRelayAck', 'sendFailed', 'requeueInflight', 'revealOnce',
  ], scope);
  const confirm = async () => { scope.burnConfirmMsg = scope.messages[0]; await fns.confirmBurnOwnMessage(); };
  const owed = () => JSON.parse(storage.getItem('encrypt.click:chat-burned:trust') ?? '[]').filter((entry: any) => entry[2]).map((entry: any) => entry[0]);
  return Object.assign(fns, { scope, sent, target, confirm, owed, wire: `message-burn ${target}` });
}

test('a burn that cannot leave waits in the outbox, says so and is sent after rejoining', async () => {
  for (const blocked of [{ netOffline: true }, { joinedRoom: false }]) {
    const app = burner();
    Object.assign(app.scope, blocked);
    await app.confirm();
    assert.deepEqual(app.sent, []);
    assert.deepEqual(app.scope.notices, ['chat.burnWaiting']);
    assert.deepEqual(app.owed(), [app.target]);
    Object.assign(app.scope, { netOffline: false, joinedRoom: true, relayAcks: true });
    app.queueOwedBurns();
    await app.flushOutbox();
    assert.deepEqual(app.sent, [app.wire]);
    assert.deepEqual(app.owed(), [app.target], 'sent is not yet delivered');
    app.onRelayAck([...app.scope.inflight.keys()][0], true);
    assert.deepEqual(app.owed(), []);
  }
});

test('a burn the relay never confirmed is sent again, on the next connection and after a reload', async () => {
  const storage = memoryStorage();
  const app = burner(storage);
  app.scope.relayAcks = true;
  await app.confirm();
  assert.deepEqual(app.scope.notices, []);
  app.requeueInflight();
  await app.flushOutbox();
  assert.deepEqual(app.sent, [app.wire, app.wire]);
  for (let i = 0; i < 3; i++) {
    app.requeueInflight(true);
    await app.flushOutbox();
  }
  assert.deepEqual(app.scope.notices, ['chat.burnWaiting']);
  assert.equal(app.scope.failedPayloads.size, 0);

  const reloaded = burner(storage);
  reloaded.scope.messages = [];
  reloaded.queueOwedBurns();
  reloaded.queueOwedBurns();
  await reloaded.flushOutbox();
  assert.deepEqual(reloaded.sent, [app.wire]);
  assert.deepEqual(reloaded.owed(), []);
});

test('opening a view-once message while the connection is down still burns it later', async () => {
  const app = burner();
  app.scope.joinedRoom = false;
  const msg = { id: own('alice', 'x'), once: true, mine: false, revealed: false, text: 'secret' };
  app.scope.messages = [msg];
  await app.revealOnce(msg);
  app.scope.joinedRoom = true;
  await app.flushOutbox();
  assert.deepEqual(app.sent, [`message-burn ${msg.id}`]);
  for (const timer of app.scope.onceClearTimers.values()) clearTimeout(timer);
});

test('an unopened view-once message cannot be copied and its text is not in the page', async () => {
  const copied: string[] = [];
  const { copyMessageText } = load(['copyMessageText', 'sealedOnce'], { actionMenuFor: null, navigator: { clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
  const msg = { text: 'secret', once: true, mine: false, revealed: false };
  await copyMessageText(msg);
  assert.deepEqual(copied, []);
  await copyMessageText({ ...msg, revealed: true });
  await copyMessageText({ ...msg, mine: true });
  assert.equal(copied.length, 2);
  assert.match(component, /\{#if sheetMsg\.text && !sealedOnce\(sheetMsg\)\}/);
  const veils = [...component.matchAll(/<span class="chat-once-reveal__blur"[^>]*>(.*)<\/span>/g)];
  assert.equal(veils.length, 1);
  assert.match(component, /<OnceSeal \{dict\} \{locale\} seconds=\{ONCE_CLEAR_MS \/ 1000\} onopen=\{\(\) => revealOnce\(msg\)\} \/>/, 'the seal on the site is not given the message');
  assert.match(component, /text=\{sealedOnce\(msg\) \? '' : msg\.text\}/, 'and neither is its menu');
  for (const veil of veils) assert.doesNotMatch(veil[1], /msg\.text/);
});

function uploader() {
  const payloads: any[] = [];
  const uploads: any[] = [];
  const stored: string[] = [];
  const scope: any = {
    cryptoKey: {}, uploading: false, netOffline: false, ws: { readyState: 1 }, joinedRoom: true, verified: true, serverPresence: 2, liveClients: new Map([['peer', new Set(['id'])]]),
    roomConfig: { mode: 'live' }, roomTtl: 0, getRoomTtlSeconds: () => scope.roomTtl, ONCE_TTL_SECONDS: 60, onceEnabled: false, fileOutbox: [], outbox: [], outboxFlush: false, flushAgain: false,
    fsSession: {}, messages: [], identity: {}, myInitials: '', alias: {}, aliasWire: noop, nickname: null, mySignerId: 'me', genId: () => Math.random().toString(16).slice(2).padEnd(16, '0').slice(0, 16),
    ownedId, seenMessageIds: new Set(), burnedIds: new Set(), scrollToBottom: noop, t: (_dict: unknown, key: string) => key, dict: {}, uploadMeter: { reset: noop, report: noop },
    arrayToB64url: () => 'key', encryptDataWithKey: async (bytes: Uint8Array) => bytes, FIRST_PARTY_ENVELOPE_LIMIT: 1e9, SEND_ENVELOPE_LIMIT: 0,
    uploadFirstParty: async (body: Uint8Array, _dict: unknown, options: any) => { uploads.push({ text: new TextDecoder().decode(body), burn: options.burn }); return scope.refuse ? null : { url: 'u' }; },
    buildContent: async (payload: any) => { payloads.push(payload); return { signed: 'signed', wire: 'wire' }; }, transmit: () => true,
    storeLocalSigned: async (id: string) => { stored.push(id); }, isPreviewable: () => false, autoPreview: noop, TEXT_AS_FILE_LIMIT: 2000, parseBurnSuffix, inputText: '',
    onNotice: noop, fileError: '', uploadSnap: null, uploadingId: '',
    sendMessage: async () => { payloads.push('text'); }, clock: Date.now(), scheduleClock: Date.now(), scheduledDrafts: [], clearOnceTimer: noop, previewAborts: new Map(), releasePreview: noop, reactionBook: { forget: noop },
  };
  const fns = load([
    'sendFile', 'queueFileMessage', 'sendFileMessage', 'sendWaitingFiles', 'filesLeaving', 'fileNotSent', 'queueFiles', 'retryFile', 'removeUnsentFile', 'flushOutbox', 'messageLifetime', 'soleRecipient', 'membersKnown', 'cancelled', 'seenKey', 'genMessageId', 'handleSend', 'tick', 'retryQueued', 'markSlowLater', 'SLOW_SEND_MS', 'slowTimers', 'failedPayloads',
  ], scope);
  return Object.assign(fns, { scope, payloads, uploads, stored });
}
const file = () => new File(['data'], 'a.bin');

test('a queued attachment keeps the view-once choice it was made with', async () => {
  const app = uploader();
  Object.assign(app.scope, { netOffline: true, onceEnabled: true });
  await app.sendFile(file());
  assert.equal(app.scope.onceEnabled, false);
  await app.sendFile(file());
  app.scope.messages[0].time -= 120_000;
  app.tick();
  assert.equal(app.scope.messages.length, 2, 'a file still waiting does not run out');

  Object.assign(app.scope, { netOffline: false, onceEnabled: true });
  await app.flushOutbox();
  assert.deepEqual(app.payloads.map((payload) => [payload.once, payload.ttl]), [[true, 60], [undefined, 0]]);
  assert.deepEqual(app.uploads.map((upload) => upload.burn), [true, false]);
  assert.equal(app.stored.length, 1);
  assert.equal(app.scope.onceEnabled, true, 'the switch belongs to the next message');
  assert.ok(app.scope.messages[0].time > Date.now() - 60_000);
  assert.equal(new TextDecoder().decode(app.scope.messages[0].fileData.data), 'data', 'the sender opens its own copy');
});

test('a failed view-once attachment is retried as view once, and an unsent one gives the switch back', async () => {
  const app = uploader();
  Object.assign(app.scope, { netOffline: true, onceEnabled: true, refuse: true });
  await app.sendFile(file());
  app.scope.netOffline = false;
  await app.flushOutbox();
  assert.equal(app.scope.messages[0].failed, true);
  app.scope.refuse = false;
  app.scope.transmit = () => false;
  app.retryFile(app.scope.messages[0]);
  await settled();
  app.scope.transmit = () => true;
  app.retryFile(app.scope.messages[0]);
  await settled();
  assert.ok(app.payloads.every((payload) => payload.once === true && payload.ttl === 60));
  assert.equal(app.payloads.length, 2);

  Object.assign(app.scope, { refuse: true, onceEnabled: true });
  await app.sendFile(file());
  assert.equal(app.scope.onceEnabled, true);
});

test('a file retried while another one uploads is sent once that upload ends', async () => {
  for (const queuedUpload of [false, true]) {
    const app = uploader();
    app.scope.netOffline = true;
    await app.sendFile(file());
    Object.assign(app.scope, { netOffline: false, refuse: true });
    await app.flushOutbox();
    const [failed] = app.scope.messages;
    assert.equal(failed.failed, true);
    app.scope.refuse = false;
    const uploading = gate();
    app.scope.encryptDataWithKey = async (bytes: Uint8Array) => { await uploading.wait; return bytes; };
    if (queuedUpload) {
      const [first] = app.scope.fileOutbox;
      app.scope.fileOutbox = [];
      app.scope.netOffline = true;
      await app.sendFile(file());
      app.scope.netOffline = false;
      void app.flushOutbox();
      app.scope.fileOutbox = [first];
    } else void app.sendFile(file());
    app.retryQueued(failed);
    await settled();
    assert.equal(app.payloads.length, 0);
    uploading.open();
    await settled();
    assert.equal(app.payloads.length, 2);
    assert.ok(app.payloads.some((payload) => payload.id === failed.id));
    assert.deepEqual(app.scope.fileOutbox, []);
  }
});

test('files stand in the talk at once and leave one after another', async () => {
  const app = uploader();
  const first = gate();
  let running = 0;
  let most = 0;
  app.scope.encryptDataWithKey = async (bytes: Uint8Array) => { most = Math.max(most, ++running); await first.wait; running--; return bytes; };
  void app.sendFileMessage(file());
  app.scope.onceEnabled = true;
  void app.sendFileMessage(file());
  void app.sendFileMessage(file());
  assert.deepEqual(app.scope.messages.map((m: any) => [m.pending, m.once]), [[true, false], [true, true], [true, false]]);
  assert.equal(app.payloads.length, 0);
  first.open();
  await settled();
  assert.equal(most, 1);
  assert.deepEqual(app.payloads.map((payload) => payload.id), app.scope.messages.map((m: any) => m.id));
  assert.deepEqual(app.payloads.map((payload) => payload.once), [undefined, true, undefined]);
  assert.ok(app.scope.messages.every((m: any) => !m.pending && !m.unsent), 'a sent file is no longer held');
});

test('files chosen together all open once when that is on', async () => {
  const app = uploader();
  Object.assign(app.scope, { onceEnabled: true, MAX_FILE: 10, tooLarge: () => 'too large' });
  app.queueFiles([file(), new File(['far too long'], 'b.bin'), file()]);
  await settled();
  assert.deepEqual(app.payloads.map((payload) => payload.once), [true, true]);
  assert.equal(app.scope.onceEnabled, false);
  assert.equal(app.scope.fileError, 'too large');
});

test('a file that failed waits to be asked for again, and a removed one never leaves', async () => {
  const app = uploader();
  Object.assign(app.scope, {
    refuse: true, cancelOutgoing: (id: string) => { app.scope.burnedIds.add(id); app.scope.fileOutbox = app.scope.fileOutbox.filter((item: any) => item.msgId !== id); },
    removeBurnedMessage: (id: string) => { app.scope.messages = app.scope.messages.filter((m: any) => m.id !== id); },
  });
  await app.sendFileMessage(file());
  await app.sendFileMessage(file());
  assert.deepEqual(app.scope.messages.map((m: any) => m.failed), [true, true]);
  app.scope.refuse = false;
  await app.flushOutbox();
  assert.equal(app.payloads.length, 0, 'the connection coming back does not send them either');
  await app.sendFileMessage(file());
  assert.equal(app.payloads.length, 1, 'sending something else does not send the failed ones');
  const [again, gone] = app.scope.messages;
  app.removeUnsentFile(gone);
  app.retryFile(again);
  await settled();
  await app.flushOutbox();
  assert.deepEqual(app.payloads.map((payload) => payload.id).slice(1), [again.id]);
  assert.equal(app.scope.messages.length, 2);
});

test('a file whose upload broke with the connection leaves again with the connection', async () => {
  const app = uploader();
  Object.assign(app.scope, { uploadFirstParty: async () => { app.scope.netOffline = true; return null; } });
  await app.sendFileMessage(file());
  assert.deepEqual(app.scope.messages.map((m: any) => [m.pending, Boolean(m.failed)]), [[true, false]]);
  Object.assign(app.scope, { netOffline: false, uploadFirstParty: async () => ({ url: 'u' }) });
  await app.flushOutbox();
  assert.equal(app.payloads.length, 1);
  assert.equal(app.scope.messages[0].pending, undefined);
});

test('turning view once on during an upload does not change that upload or get lost', async () => {
  const app = uploader();
  const sending = app.sendFile(file());
  app.scope.onceEnabled = true;
  await sending;
  assert.equal(app.payloads[0].once, undefined);
  assert.equal(app.scope.onceEnabled, true);
});

test('a view-once file sent right after rejoining waits to learn who is there', async () => {
  const app = uploader();
  Object.assign(app.scope, { liveClients: new Map(), verified: false, onceEnabled: true });
  const sending = app.sendFile(file());
  await settled();
  assert.equal(app.uploads.length, 0);
  Object.assign(app.scope, { liveClients: new Map([['peer', new Set(['id'])]]), verified: true });
  await sending;
  assert.equal(app.uploads[0].burn, true);
});

test('a long message keeps the timer it ends with', async () => {
  const long = 'x'.repeat(2001);
  for (const netOffline of [false, true]) {
    const app = uploader();
    Object.assign(app.scope, { netOffline, inputText: `${long} !30` });
    await app.handleSend();
    app.scope.netOffline = false;
    await app.flushOutbox();
    assert.equal(app.payloads[0].ttl, 30);
    assert.equal(app.uploads[0].text, long);
    assert.equal(app.scope.messages[0].ttl, 30);
    assert.deepEqual(app.stored, []);
  }
  const app = uploader();
  app.scope.onceEnabled = true;
  app.scope.inputText = `${long} !300`;
  await app.handleSend();
  assert.equal(app.payloads[0].ttl, 60);
  app.scope.inputText = `${'x'.repeat(1999)} !30`;
  await app.handleSend();
  assert.equal(app.payloads[1], 'text');
});

test('attachments are fetched from a bounded list under a preview budget and stop when cancelled', async () => {
  const calls: any[] = [];
  let sealedWithKey = true;
  const scope: any = {
    previewTransferBytes, PREVIEW_TIMEOUT_MS: 30_000, isKeyEnvelope: () => sealedWithKey, downloadSources: (urls: string[]) => urls.slice(0, 2),
    downloadFirstSource: async (urls: string[], hooks: any, limits: any) => {
      calls.push({ urls, limits });
      for (const url of urls) { hooks.onSource?.(url); return { url, bytes: new Uint8Array(1) }; }
      return null;
    },
    isSendUrl: () => false, decryptSendBlob: async () => assert.fail('not a Send link'),
    decryptData: async () => ({ data: new Uint8Array(1), name: 'n' }),
  };
  const { openChatFile } = load(['openChatFile'], scope);
  const msg = { file: { urls: ['a', 'b', 'c'], key: 'k', size: 8 * 1024 * 1024 } };
  const abort = new AbortController();
  assert.ok(await openChatFile(msg, abort.signal));
  assert.deepEqual(calls[0], { urls: ['a', 'b'], limits: { budget: AUTO_PREVIEW_DOWNLOAD_BYTES, timeoutMs: 30_000 } });
  assert.ok(await openChatFile(msg));
  assert.deepEqual(calls[1].limits, {});
  await openChatFile({ file: { ...msg.file, size: 1024 * 1024 } }, abort.signal);
  assert.equal(calls[2].limits.budget, 1.125 * 1024 * 1024 + 256 * 1024, 'a small file may not transfer as much as a large one');
  sealedWithKey = false;
  scope.decryptData = async () => assert.fail('a password envelope would cost a derivation');
  assert.equal(await openChatFile(msg), null);
  abort.abort();
  assert.equal(await openChatFile(msg, abort.signal), null);
});

test('a file counts as expired only when every source says that it is gone', async () => {
  for (const [reasons, gone] of [[['HTTP 404', 'HTTP 404'], true], [['HTTP 404', 'Failed to fetch'], false], [['HTTP 503'], false]] as const) {
    const scope: any = {
      fileGone: () => false, messages: [], fileError: '', dict: {}, t: (_: unknown, key: string) => key,
      openChatFile: async (_msg: unknown, _preview: unknown, onFailure: (url: string, reason: string) => void) => { reasons.forEach((reason) => onFailure('u', reason)); return null; },
    };
    const { downloadChatFile } = load(['downloadChatFile'], scope);
    const msg: any = { file: { urls: ['a'], key: 'k', size: 1, name: 'n' } };
    assert.equal(await downloadChatFile(msg), false);
    assert.equal(Boolean(msg.fileError), gone);
    assert.equal(scope.fileError, gone ? '' : 'chat.fileDownloadFailed');
  }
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
  const { autoPreview } = load(['autoPreview', 'autoPreviews', 'heldPreviews', 'releasePreview', 'trimPreviews'], Object.assign(scope, { overflow, PREVIEW_MEMORY, lightbox: null, sourcePresent: () => true }));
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
    clock: now, scheduleClock: now, scheduledDrafts: [], clearOnceTimer: noop, previewAborts: new Map(), releasePreview: noop, reactionBook: { forget: noop },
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
    clearDeferredSignal: noop, removeCallPeer: noop, scheduleMediaKeyRotation: () => calls.push('rotate'),
    dropCallParticipant: (id: string) => calls.push(`participant ${id}`), onMemberLeft: async (id: string) => calls.push(`left ${id}`),
    markVerified: noop, clientId: 'me', answers: new AnswerQueue(),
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
    liveSync: { rejoined: () => { rejoined = true; } }, refreshOnline: noop, mySignerId: 'me',
  };
  load(['resetPresence'], scope).resetPresence();
  assert.equal(scope.liveClients.size + scope.onlineUsers.length + scope.typers.length, 0);
  assert.equal(connectionClients.depart('tag'), undefined);
  assert.equal(rejoined, true);
});

test('history from a member no join was exchanged with is not even decrypted', async () => {
  let opened = 0;
  const identity = await generateSigningIdentity();
  const item = await signPayload(identity, stampPayload(JSON.stringify({ type: 'chat-message', id: own(identity.publicKey, 'h'), text: 'old' }), 'room'));
  let items = [item];
  const applied: string[] = [];
  const scope: any = {
    roomConfig: { mode: 'live' }, fsSession: { openSync: async () => { opened++; return items; } }, syncInbox: new LiveSyncInbox(), signerTag,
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

const SIGNALS = ['handleCallSignal', 'takeSignal', 'answerJoin', 'clearDeferredSignal'];

function call() {
  const log: string[] = [];
  const scope: any = {
    clientId: 'me', CALL_ID: 'call', isCallPublicKey: () => true, callDebug: noop, shortPeerId: String, admitCallClient,
    callParticipants: new Set(), callPeerMap: new Map(), pendingIce: new Map(), signerTag, idTag, MAX_CALL_PEERS: 16,
    MAX_PENDING_ICE_PER_PEER: 64, callActive: false, callNoticeDismissed: false, activeCallNotice: null,
    senderInfo: () => ({ name: 'n' }), noteCallParticipant: (id: string) => scope.callParticipants.add(id),
    ensureCallPeer: (id: string) => { const peer = { id }; scope.callPeerMap.set(id, peer); return peer; },
    notePeerMediaKeys: noop, syncCallPeers: noop, isRelayCandidateInit: () => true,
    sendCallSignal: async (signal: any) => { log.push(signal.action); },
    shareMediaKey: async () => { log.push('media-key'); },
    createAndSendOffer: async () => { log.push('offer'); },
    joinRate: new RateWindow(MAX_JOINS_PER_WINDOW, ANSWER_WINDOW_MS), offerRate: new RateWindow(MAX_OFFERS_PER_WINDOW, ANSWER_WINDOW_MS),
    keyRate: new RateWindow(MAX_KEY_REQUESTS_PER_WINDOW, ANSWER_WINDOW_MS), deferredSignals: new Map(), callSignals: Promise.resolve(),
  };
  return { scope, log };
}

test('one member cannot fill a call with made-up client ids', async () => {
  const { scope } = call();
  const { handleCallSignal } = load(['handleCallSignal'], scope);
  for (let i = 0; i < 40; i++) {
    await handleCallSignal({ callId: 'call', from: own('mallory', `m${i}`), action: 'presence', pub: 'p' }, 'mallory');
  }
  await handleCallSignal({ callId: 'call', from: own('alice', 'id'), action: 'presence', pub: 'p' }, 'alice');
  assert.equal(scope.callParticipants.size, 5);
  assert.ok(scope.callParticipants.has(own('alice', 'id')));
});

test('a joining member gets the offer before the media key, so the key is not refused', async () => {
  const { scope, log } = call();
  scope.callActive = true;
  scope.clientId = 'a';
  const { handleCallSignal } = load(SIGNALS, scope);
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
      offerRate: new RateWindow(MAX_OFFERS_PER_WINDOW, ANSWER_WINDOW_MS), deferredSignals: new Map(), callActive: true, idTag,
      callSignals: Promise.resolve(), answerOffer: async (signal: any) => { answered.push(signal.n); },
    };
    const { takeSignal } = load(['takeSignal', 'clearDeferredSignal'], scope);
    for (let n = 0; n < 50; n++) await takeSignal({ action: 'offer', from: 'peer', n });
    assert.equal(answered.length, MAX_OFFERS_PER_WINDOW);
    mock.timers.tick(ANSWER_WINDOW_MS);
    await scope.callSignals;
    assert.equal(answered.at(-1), 49);
    assert.equal(answered.length, MAX_OFFERS_PER_WINDOW + 1);
    assert.equal(scope.deferredSignals.size, 0);
  } finally {
    mock.timers.reset();
  }
});

test('one member joining over and over gets few answers, whichever ids it uses, and the last join still counts', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const { scope, log } = call();
    Object.assign(scope, {
      callActive: true, clientId: 'zz', dropCallParticipant: (id: string) => scope.callParticipants.delete(id),
      removeCallPeer: (id: string) => { clearDeferredSignal(id); scope.callPeerMap.delete(id); },
    });
    const { handleCallSignal, clearDeferredSignal } = load(SIGNALS, scope);
    const last = own('mallory', 'i75');
    for (let i = 0; i < 76; i++) {
      const from = own('mallory', `i${i}`);
      await handleCallSignal({ callId: 'call', from, action: 'join', pub: 'p' }, 'mallory');
      if (from !== last) await handleCallSignal({ callId: 'call', from, action: 'leave', pub: 'p' }, 'mallory');
    }
    assert.equal(log.length, 2 * MAX_JOINS_PER_WINDOW);
    await handleCallSignal({ callId: 'call', from: own('alice', 'id'), action: 'join', pub: 'p' }, 'alice');
    assert.equal(log.length, 2 * MAX_JOINS_PER_WINDOW + 2, 'others are answered as before');
    mock.timers.tick(ANSWER_WINDOW_MS);
    await scope.callSignals;
    assert.ok(scope.callPeerMap.has(last));

    log.length = 0;
    scope.notePeerMediaKeys = () => true;
    for (let i = 0; i < 100; i++) await handleCallSignal({ callId: 'call', from: last, action: i % 2 ? 'media' : 'media-key-request', pub: `p${i}` }, 'mallory');
    assert.equal(log.length, MAX_KEY_REQUESTS_PER_WINDOW);
  } finally {
    mock.timers.reset();
  }
});

test('a member announcing itself over and over is greeted a few times only', async () => {
  const { scope, deliver } = inbox();
  const sent: string[] = [];
  Object.assign(scope, {
    queueAnswer: (_kind: string, _to: string, { payload }: any) => { sent.push(payload().type); }, presenceFields: () => ({}), callActive: true,
    sendCallSignal: async (signal: any) => { sent.push(signal.action); }, addOnlineUser: noop, clientArrived: noop, syncInbox: new LiveSyncInbox(), fsMember: () => null, passwordConfirmed: false,
  });
  const from = own('mallory', 'c');
  scope.connectionClients.bind('tag', from);
  for (let i = 0; i < 75; i++) await deliver('mallory', { type: 'verify', clientId: from, challenge: `c${i}` }, 'tag');
  assert.equal(sent.length, 2 * MAX_GREETINGS_PER_WINDOW);
  sent.length = 0;
  scope.connectionClients.bind('tag-2', own('alice', 'c'));
  await deliver('alice', { type: 'verify', clientId: own('alice', 'c'), challenge: 'x'.repeat(65) }, 'tag-2');
  assert.deepEqual(sent, [], 'an oversized challenge is not echoed');
  await deliver('alice', { type: 'verify', clientId: own('alice', 'c'), challenge: crypto.randomUUID() }, 'tag-2');
  assert.deepEqual(sent, ['verify-ack', 'presence']);
});

test('a call signal under an oversized sender id is refused before it is answered', async () => {
  const { scope, deliver } = inbox();
  for (const from of [`!${'a'.repeat(505_000)}`, `${'a'.repeat(505_000)}-${hex('x')}`, 7]) {
    assert.equal(await deliver('alice', { type: 'call-signal', action: 'join', from }, 'tag'), false);
  }
  await scope.callSignals;
  assert.deepEqual(scope.handled, []);
  assert.equal(await deliver('alice', signal('alice', 'c'), 'tag'), true);
  await scope.callSignals;
  assert.deepEqual(scope.handled, [own('alice', 'c')]);
});

const SENDING = ['queueAnswer', 'sendAnswers', 'answering', 'ANSWER_CHARS', 'sendEncryptedControl', 'sendCallSignal'];
const turn = () => new Promise((resolve) => setImmediate(resolve));

function sending(now: () => number) {
  const sent: any[] = [];
  const scope: any = {
    cryptoKey: {}, connTag: 'one', genId: () => 'id', relayBudget: new RelayBudget(now), answers: new AnswerQueue(), callRun: 0, callActive: true,
    ws: { readyState: 1, send: (text: string) => sent.push(JSON.parse(JSON.parse(text).payload)) },
    encryptMessage: async (_key: unknown, text: string) => text.padEnd(9_000), clientId: own('me', 'c'), CALL_ID: 'call', aliasWire: noop, alias: {}, nickname: undefined, callDebug: noop,
    shortPeerId: String, micMuted: true, screenSharing: false, cameraOff: true, callKeyPair: { publicKey: 'p' }, callKem: null,
  };
  return { scope, sent };
}

test('answers wait for room in the relay window, one for each kind and recipient, and never hold up whoever asks for them', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let now = 0;
    const { scope, sent } = sending(() => now);
    const { sendCallSignal } = load(SENDING, scope);
    const ask = (rounds: number) => Promise.all(Array.from({ length: rounds * 100 }, (_, i) => sendCallSignal({ action: 'join', to: `p${i % 100}`, audio: i })));
    const tick = async (ms: number) => { for (let t = 0; t < ms; t += 500) { now += 500; mock.timers.tick(500); await turn(); } };
    await ask(3);
    for (let i = 0; i < 100; i++) await turn();
    const first = sent.length;
    assert.ok(first >= 50 && first < 100);
    await sendCallSignal({ action: 'media-key', to: 'p99' }, true);
    for (let i = 0; i < 5; i++) await turn();
    assert.equal(sent.at(-1).action, 'media-key', 'a rotated key goes ahead of answers');
    await tick(12_000);
    for (let i = 0; i < 100; i++) await turn();
    assert.equal(sent.length, 102);
    assert.ok(sent.slice(1).every((signal) => signal.action !== 'join' || signal.audio >= 200), 'only the newest is sent');

    await ask(1);
    await turn();
    const before = sent.length;
    scope.connTag = 'two';
    await tick(24_000);
    assert.ok(sent.slice(before).every((signal) => signal.conn === 'two'));
  } finally {
    mock.timers.reset();
  }
});

// Every member runs the component's own sending and departure code over a real session, and the relay's own limits apply.
async function crowd(size: number, flooded = false) {
  const LATENCY_MS = 50;
  const queue: { at: number; to: any; from: any; payload: any }[] = [];
  const online = new Set<any>();
  const closed: string[] = [];
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const NAMES = [...SENDING, 'sendGrants', 'presenceFields', 'sendPresence', 'scheduleWant', 'onMemberLeft', 'unlockRoom'].filter((name) => declarations.has(name));
  const create = async (i: number) => {
    const { scope } = sending(Date.now);
    const member: any = { id: own(`m${i}`, 'c'), pk: `m${i}`.padEnd(43, 'x'), read: [], grants: 0, inbound: Promise.resolve(), scope };
    const conn: any = { id: member.id, state: { joined: true }, setState() {}, send() {}, close: (_code: number, reason: string) => closed.push(reason) };
    const access = new RoomAccess({ getConnections: () => [conn] } as any);
    member.send = (payload: any) => { if (online.has(member)) for (const to of online) if (to !== member) queue.push({ at: Date.now() + LATENCY_MS, to, from: member, payload }); };
    Object.assign(scope, {
      clientId: member.id, liveClients: new Map(), wantTimer: undefined, PartySocket: class {}, ForwardSecrecySession, signerTag, connectionClients: { present: () => true, firstHeard: () => 0 },
      destroyed: false, pendingSecret: { base: {} }, fsSession: null, channelId: 'room', roomIdentity: { publicKey: member.pk }, roomId: 'r', needsPassword: false, checkingRoom: true,
      roomMessageKey: async () => ({}), roomForwardSecret: async () => secret.slice(), forwardLocalKey: async () => ({}), localStorage: memoryStorage(), configStamp: () => 'live', MODE_PREFIX: '', LOCAL_HISTORY_PREFIX: '',
      onRoomMode: noop, serverPresence: 0, announceJoined: noop, restoreScheduledDrafts: noop, restoreLocalHistory: noop, restoreOutbox: noop, connectWs: noop, localKey: null, keyConfig: null, roomConfig: {},
      localHistoryKey: '', localHistoryLoaded: false, verifying: false,
      encryptMessage: async (_key: unknown, text: string) => text.padEnd(Math.max(11_000, Math.ceil((text.length + 5_200) * 1.9))),
      ws: { readyState: 1, send: (text: string) => {
        access.allow(conn, text);
        const payload = JSON.parse(JSON.parse(text).payload);
        if (payload.type === 'fs-key') member.grants++;
        if (payload.type === 'presence' || payload.type === 'fs-key') member.send(payload);
      } },
    });
    Object.assign(scope, load(NAMES, scope));
    await scope.unlockRoom({ mode: 'live' });
    member.info = { clientId: member.id, pk: member.pk, pub: scope.fsSession.publicKey, kem: scope.fsSession.kemPublicKey };
    return member;
  };
  const members = await Promise.all(Array.from({ length: size }, (_, i) => create(i)));
  for (const member of members) online.add(member);
  const read = async (me: any, sender: string, outer: any) => {
    const text = await me.scope.fsSession.open(sender, outer);
    if (typeof text === 'string') me.read.push(text);
    else if (text) me.scope.scheduleWant();
  };
  const handle = async (me: any, from: any, payload: any) => {
    const session = me.scope.fsSession;
    if (payload.type === 'fs') return read(me, from.pk, payload);
    const released = payload.type === 'fs-key' ? await session.acceptGrant(from.pk, payload) : [];
    if (payload.want?.includes(me.pk)) await session.memberWants(from.info);
    else await session.memberSeen(from.info);
    for (const item of released) await read(me, item.sender, item.outer);
  };
  const step = async () => {
    if (flooded) for (const { scope } of online) for (let i = 0; i < 4; i++) scope.queueAnswer(`join ${i}`, `p${Date.now() % 31}`, { payload: () => ({ type: 'call-signal' }) });
    while (queue.length && queue[0].at <= Date.now()) {
      const { to, from, payload } = queue.shift()!;
      if (online.has(to)) to.inbound = to.inbound.then(() => (payload.type === 'left' ? to.scope.onMemberLeft(from.id) : handle(to, from, payload)));
    }
    await Promise.all(members.map((member) => member.inbound));
    for (let i = 0; i < 3; i++) await turn();
    mock.timers.tick(50);
  };
  const pass = async (ms: number) => { for (let t = 0; t < ms; t += 50) await step(); };
  const say = async (from: any, text: string) => from.send(await from.scope.fsSession.seal(text));
  const leave = async (gone: any) => {
    online.delete(gone);
    await Promise.all([...online].map((member) => { member.inbound = member.inbound.then(() => member.scope.onMemberLeft(gone.id)); return member.inbound; }));
  };
  const close = (gone: any) => {
    gone.send({ type: 'left' });
    online.delete(gone);
  };
  for (const member of members) for (const other of members) if (other !== member) await member.scope.fsSession.memberSeen(other.info);
  for (const member of members) await say(member, 'hello');
  await pass(12_000);
  return { members, online, closed, pass, say, leave, close };
}

for (const [size, flooded, gaps] of [[16, false, [100, 200]], [32, false, [100]], [16, true, [100, 500, 700]], [32, true, [300]]] as const) {
  for (const gap of gaps) {
    test(`a message sent before the others answered a departure is read by all who stay: room of ${size}, departures ${gap} ms apart${flooded ? ', flooded with requests' : ''}`, async () => {
      mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
      try {
        const { members, online, closed, pass, say, close } = await crowd(size, flooded);
        const [alice] = members;
        const heard: any[] = [];
        const { send } = alice;
        alice.send = (payload: any) => { heard.push(payload); send(payload); };
        const texts = Array.from({ length: 8 }, (_, i) => `after ${i}`);
        const left: any[] = [];
        for (const [i, text] of texts.entries()) {
          left.push(members[size - 1 - i]);
          close(left[i]);
          await pass(gap / 2);
          await say(alice, text);
          await pass(gap / 2);
        }
        await pass(flooded ? 15_000 : 3_000);
        for (const member of online) if (member !== alice) assert.deepEqual(member.read.filter((text: string) => text !== 'hello').sort(), texts);
        assert.deepEqual(closed, []);

        for (const [i, gone] of left.entries()) {
          const readable = async () => {
            const read: string[] = [];
            for (const type of ['fs', 'fs-key', 'fs']) {
              for (const payload of heard) {
                if (payload.type !== type) continue;
                if (type === 'fs-key') await gone.scope.fsSession.acceptGrant(alice.pk, payload);
                else {
                  const text = await gone.scope.fsSession.open(alice.pk, payload);
                  if (typeof text === 'string') read.push(text);
                }
              }
            }
            return read;
          };
          const known = gap / 2 > 50 ? i : i + 1;
          assert.ok((await readable()).every((text) => texts.indexOf(text) < known), 'what was sent once a departure was handled stays closed to whoever left, with every frame at hand');
        }
        for (const { scope } of members) {
          scope.answers.drop();
          scope.fsSession.destroy();
        }
      } finally {
        mock.timers.reset();
      }
    });
  }
}

for (const [size, flooded] of [[16, false], [24, false], [32, false], [16, true]] as const) {
  test(`in a room of ${size}${flooded ? ' flooded with requests' : ''}, everyone who stays reads what was sent between departures in quick succession`, async () => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    try {
      const { members, online, closed, pass, say, leave } = await crowd(size, flooded);
      const [alice] = members;
      for (const member of online) member.grants = 0;
      const texts = Array.from({ length: 6 }, (_, i) => `after ${i}`);
      for (const [i, text] of texts.entries()) {
        await leave(members[size - 1 - i]);
        await pass(500);
        await say(alice, text);
        await pass(1_500);
      }
      await pass(flooded ? 20_000 : 1_000);
      for (const member of online) if (member !== alice) assert.deepEqual(member.read.filter((text: string) => text !== 'hello'), texts);
      assert.equal(online.size, size - 6);
      assert.ok(Math.max(...[...online].map((member) => member.grants)) <= 24, 'a departure does not cost a frame for each other member');
      assert.deepEqual(closed, []);
      for (const { scope } of members) {
        scope.answers.drop();
        scope.fsSession.destroy();
      }
    } finally {
      mock.timers.reset();
    }
  });
}

test('a media key still in use is not dropped for the one that will follow it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let now = 0;
    const { scope, sent } = sending(() => now);
    const { sendCallSignal } = load(SENDING, scope);
    for (let i = 0; i < 200; i++) await sendCallSignal({ action: 'join', to: `p${i}` });
    for (const keyId of [254, 255, 0]) await sendCallSignal({ action: 'media-key', to: 'bob', keyId });
    for (const sdpMid of ['0', '1']) await sendCallSignal({ action: 'ice', to: 'bob', candidate: { candidate: 'relay', sdpMid } });
    for (let t = 0; t < 60; t++) { now += 1_000; mock.timers.tick(1_000); for (let i = 0; i < 80; i++) await turn(); }
    assert.deepEqual(sent.filter(({ action }) => action === 'media-key').map(({ keyId }) => keyId).sort(), [0, 255]);
    assert.equal(sent.filter(({ action }) => action === 'ice').length, 2);
  } finally {
    mock.timers.reset();
  }
});

test('every change of a call participant reaches the call view as a new object', () => {
  const pc = {};
  const peer: any = { id: 'p1', pc, stream: null, state: 'connecting', muted: true, cameraOff: true, screenSharing: false, volume: 1, audioMuted: false, audioLevel: 0, speaking: false };
  const scope: Record<string, any> = { callPeerMap: new Map([['p1', peer]]), callPeers: [], peerAudioMonitors: new Map(), stopAudioLevelMonitor: noop };
  Object.assign(scope, load(['syncCallPeers', 'setPeerVolume', 'setPeerAudioMuted', 'stopPeerAudioMonitor'], scope));
  scope.syncCallPeers();
  const stream = {};
  const changes: [() => void, Record<string, unknown>][] = [
    [() => { peer.stream = stream; scope.syncCallPeers(); }, { stream }],
    [() => { peer.state = 'connected'; scope.syncCallPeers(); }, { state: 'connected' }],
    [() => { peer.muted = false; peer.cameraOff = false; scope.syncCallPeers(); }, { muted: false, cameraOff: false }],
    [() => { peer.speaking = true; peer.audioLevel = 0.5; scope.syncCallPeers(); }, { speaking: true, audioLevel: 0.5 }],
    [() => scope.stopPeerAudioMonitor('p1'), { speaking: false, audioLevel: 0 }],
    [() => scope.setPeerVolume('p1', 0.4), { volume: 0.4 }],
    [() => scope.setPeerAudioMuted('p1', true), { audioMuted: true }],
  ];
  for (const [change, expected] of changes) {
    const [shown] = scope.callPeers;
    const before = { ...shown };
    change();
    const [next] = scope.callPeers;
    assert.notEqual(next, shown, `${Object.keys(expected)} redraws the tile`);
    assert.deepEqual(shown, before);
    for (const [key, value] of Object.entries(expected)) assert.equal(next[key], value);
  }
  assert.equal(scope.callPeerMap.get('p1'), peer);
  assert.equal(peer.pc, pc);
});

test('nothing of a call is sent after the leave that ends it', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let now = 0;
    const { scope, sent } = sending(() => now);
    const { sendCallSignal } = Object.assign(scope, load(SENDING, scope));
    Object.assign(scope, {
      closeCallFullscreen: noop, callParticipants: new Set(), callPeerMap: new Map(), pendingIce: new Map(), deferredSignals: new Map(), offerRate: new Map(), joinRate: new Map(), keyRate: new Map(),
      mediaKeys: null, frameCrypto: null, mediaKeySenders: new Set(), mediaKeyRequestedAt: new Map(), callPeers: [], stopAllAudioMonitors: noop, stopRelayStatsMonitor: noop, localStream: null,
      stopMicProcessing: noop, screenTrack: null, callJoining: false, activeCallNotice: null, callNoticeDismissed: false, callAudioMuted: false, callSettingsOpen: false, updateRelayQuality: noop, callError: '',
      relayConnected: false, relayRttMs: null,
    });
    const { endCall } = load(['endCall', 'cleanupCall'], scope);
    for (let i = 0; i < 200; i++) await sendCallSignal({ action: i % 2 ? 'join' : 'offer', to: `p${i % 31}` });
    await turn();
    await endCall(true);
    await sendCallSignal({ action: 'ice', to: 'p1', candidate: { candidate: 'late' } });
    for (let t = 0; t < 30; t++) { now += 1_000; mock.timers.tick(1_000); await turn(); }
    assert.equal(sent.at(-1).action, 'leave');
    assert.equal(sent.filter((signal) => signal.action === 'leave').length, 1);
    assert.equal(sent.at(-1).pub, 'p');
  } finally {
    mock.timers.reset();
  }
});

test('members who ask for answers without end hold up neither messages nor the key change after a leave', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    const { scope, deliver, texts } = inbox();
    const { scope: calls } = call();
    const { scope: out, sent } = sending(Date.now);
    const closed: string[] = [];
    const conn: any = { id: 'c', state: { joined: true }, setState() {}, send() {}, close: (_code: number, reason: string) => closed.push(reason) };
    const access = new RoomAccess({ getConnections: () => [conn] } as any);
    const record = out.ws.send;
    out.ws.send = (text: string) => { access.allow(conn, text); record(text); };
    const { shareMediaKey: _, sendCallSignal: __, ...callScope } = calls;
    const active: number[] = [];
    Object.assign(scope, out, callScope, {
      noteMember: () => true, presenceFields: () => ({}), addOnlineUser: noop, clientArrived: noop, syncInbox: new LiveSyncInbox(), fsMember: () => null, passwordConfirmed: false,
      callSignals: Promise.resolve(), callActive: true, frameCrypto: null, mediaKeySenders: new Set(), mediaKeyRequestedAt: new Map(), callParticipants: new Set(),
      clearPeerRestart: noop, stopPeerAudioMonitor: noop, refreshRelayStats: noop, dropCallParticipant: (id: string) => scope.callParticipants.delete(id),
      ensureCallPeer: (id: string) => { const peer = scope.callPeerMap.get(id) ?? { id, pc: { close: noop } }; scope.callPeerMap.set(id, peer); return peer; },
      createAndSendOffer: async (peer: any) => scope.sendCallSignal({ action: 'offer', to: peer.id }),
      shareMediaKey: async (id: string, rotated = false) => scope.sendCallSignal({ action: 'media-key', to: id, keyId: scope.mediaKeys.latest.id }, rotated),
    });
    delete scope.handleCallSignal;
    Object.assign(scope, load([...SENDING, ...SIGNALS, 'removeCallPeer', 'scheduleMediaKeyRotation', 'mediaKeyRotated'], scope));
    scope.mediaKeys = new MediaKeySchedule((key) => active.push(key.id), scope.mediaKeyRotated);
    scope.mediaKeys.start();
    let inbound: Promise<unknown> = Promise.resolve();
    const queue = (...args: Parameters<typeof deliver>) => { inbound = inbound.then(() => deliver(...args)); };
    const signals = (who: string, action: string) => queue(who, { type: 'call-signal', callId: 'call', from: own(who, 'c'), action, pub: 'p' }, `conn-${who}`);
    const step = async (ms: number, crowd: string[]) => {
      for (const who of crowd) {
        queue(who, { type: 'verify', clientId: own(who, 'c'), challenge: crypto.randomUUID() }, `conn-${who}`);
        for (const action of ['join', 'media-key-request', 'join', 'media-key-request']) signals(who, action);
      }
      for (let i = 0; i < 20; i++) await turn();
      mock.timers.tick(ms);
    };
    signals('alice', 'join');
    signals('bob', 'join');
    const crowd = Array.from({ length: 10 }, (_, i) => `mallory${i}`);
    for (let t = 0; t < 60; t++) await step(500, crowd);
    assert.ok(scope.callPeerMap.has(own('bob', 'c')));
    assert.ok(scope.answers.size > 0, 'more is asked for than the relay takes');

    const before = scope.mediaKeys.latest.id;
    const from = sent.length;
    signals('bob', 'leave');
    queue('alice', says('alice', 'x', 'still here'));
    await step(0, []);
    assert.ok(!scope.callPeerMap.has(own('bob', 'c')), 'the leave is handled at once');
    assert.deepEqual(texts(), ['still here']);
    for (let t = 0; t < 10; t++) await step(500, crowd);
    assert.notEqual(active.at(-1), before, 'a new key is in use within five seconds');
    const given = sent.slice(from).filter((signal) => signal.action === 'media-key' && signal.keyId !== before);
    assert.ok(given.some((signal) => signal.to === own('alice', 'c')), 'and whoever stayed was given it');
    assert.ok(!given.some((signal) => signal.to === own('bob', 'c')));
    assert.deepEqual(closed, []);
    assert.ok(scope.answers.size < 100);
  } finally {
    mock.timers.reset();
  }
});

test('a call moves to a new key soon after the last change, however fast one member leaves and joins', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const shared: number[] = [];
    const active: number[] = [];
    const scope: any = { callActive: true, callDebug: noop, callPeerMap: new Map([['alice', { id: 'alice' }]]) };
    scope.shareMediaKey = async () => { shared.push(scope.mediaKeys.latest.id); };
    const fns = load(['scheduleMediaKeyRotation', 'mediaKeyRotated'], scope);
    scope.mediaKeys = new MediaKeySchedule((key) => active.push(key.id), fns.mediaKeyRotated);
    scope.mediaKeys.start();
    for (let ms = 0; ms < 20_000; ms += 50) {
      if (ms % 1_500 === 0) fns.scheduleMediaKeyRotation();
      mock.timers.tick(50);
      assert.ok(shared.length - active.length + 1 <= 1, 'at most one key is waiting');
    }
    assert.ok(active.length > 6);
    for (let ms = 0; ms < 5_000; ms += 50) mock.timers.tick(50);
    assert.equal(active.at(-1), shared.at(-1));
    const settledAt = active.length;
    mock.timers.tick(60_000);
    assert.equal(active.length, settledAt);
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

const DEVICE = 'https://push.example/x';

function push() {
  const frames: any[] = [];
  const storage = memoryStorage() as ReturnType<typeof memoryStorage> & Storage;
  const subscribing = gate();
  const cached = new Set<string>();
  const scope: any = {
    notifyOn: true, notifySupported: true, joinedRoom: true, pushKey: 'key', roomId: 'r', roomLabel: '', dict: {}, appMode: false, keepsRecords: true,
    ws: { readyState: 1, send: (text: string) => frames.push(JSON.parse(text)) }, localStorage: storage, isWipeInProgress, Notification: { permission: 'granted' },
    t: () => '', notifyBurst: { reset: noop }, saveNotifyPref, loadNotifyPref, pushTagFor: (room: string) => pushTagFor(room, storage), syncPush: noop,
    loadPushRevocationInfo: (room: string) => loadPushRevocationInfo(room, storage),
    storePushRevocationInfo: (room: string, info: any) => storePushRevocationInfo(room, info, storage),
    dropWithdrawal: (room: string, info: any) => dropWithdrawal(room, info, storage),
    rememberPushRoom: async (tag: string) => { cached.add(tag); }, forgetPushRoom: async (tag: string) => { cached.delete(tag); },
    subscribeForPush: async () => { await subscribing.wait; return { endpoint: DEVICE, keys: { p256dh: 'p', auth: 'a' } }; },
    outboxPersistTimer: undefined, outboxWrite: Promise.resolve(), readLocalHistory: () => [], readBurned: () => [], readLockPass: noop, trustRoom: 'chat:c', channelId: 'c', onForgotten: noop,
    dropRecordsOf: async (...args: unknown[]) => { scope.dropped = args; },
  };
  saveNotifyPref(storage, 'r', true);
  const fns = load([
    'PUSH_MUTE_PREFIX', 'pushEpoch', 'pendingPushMute', 'setPushMute', 'sendPushMute', 'confirmPushMute', 'subscribePush', 'toggleNotifications', 'stopKeepingRecords', 'forgottenElsewhere',
  ], scope);
  const confirm = (frame: any) => fns.confirmPushMute({ type: 'push-unsubscribed', endpoint: frame.endpoint, tag: frame.tag, epoch: frame.epoch });
  return Object.assign(fns, { scope, frames, storage, subscribing, cached, confirm }) as Record<string, any>;
}

test('a mute made while subscribing wins, and stays until the relay confirms it', async () => {
  const app = push();
  const subscribe = app.subscribePush();
  await app.toggleNotifications();
  app.subscribing.open();
  await subscribe;
  assert.deepEqual(app.frames.map((frame: any) => frame.type), ['push-unsubscribe']);
  assert.equal(app.frames[0].tag, pushTagFor('r', app.storage));
  assert.ok(app.frames[0].epoch > 0);
  assert.equal(loadPushRevocationInfo('r', app.storage)?.endpoint, DEVICE, 'the endpoint is remembered for a later revocation');

  app.sendPushMute();
  assert.equal(app.frames.length, 2, 'an unconfirmed mute is sent again after rejoining');
  assert.ok(app.frames[1].epoch > app.frames[0].epoch);
  app.confirm({ ...app.frames[1], tag: 'someone-else' });
  app.confirm(app.frames[0]);
  assert.ok(app.pendingPushMute());
  assert.ok(loadPushRevocationInfo('r', app.storage));
  app.confirm(app.frames[1]);
  assert.equal(app.pendingPushMute(), null);
  assert.equal(loadPushRevocationInfo('r', app.storage), null, 'nothing is left to withdraw');
});

test('a mute made offline is replayed, and a new registration takes its place only once it is on record', async () => {
  const app = push();
  app.subscribing.open();
  await app.subscribePush();
  assert.equal(app.frames.at(-1).type, 'push-subscribe');
  app.scope.joinedRoom = false;
  await app.toggleNotifications();
  assert.equal(app.frames.length, 1);
  app.scope.joinedRoom = true;
  app.sendPushMute();
  assert.deepEqual(app.frames.slice(1).map((frame: any) => [frame.type, frame.endpoint]), [['push-unsubscribe', DEVICE]]);

  await app.toggleNotifications();
  assert.ok(app.pendingPushMute(), 'turning notifications on is not a registration yet');
  app.confirm(app.frames[1]);
  const { subscribeForPush } = app.scope;
  app.scope.subscribeForPush = async () => null;
  await app.subscribePush();
  assert.ok(app.pendingPushMute());
  app.scope.subscribeForPush = subscribeForPush;
  await app.subscribePush();
  assert.equal(app.pendingPushMute(), null);
  assert.equal(app.frames.at(-1).type, 'push-subscribe');
  assert.ok(app.frames.at(-1).epoch > app.frames[1].epoch);
});

test('the answer to an earlier mute does not settle a later one', async () => {
  const app = push();
  app.subscribing.open();
  await app.subscribePush();
  await app.toggleNotifications();
  await app.toggleNotifications();
  await app.subscribePush();
  await app.toggleNotifications();
  const mutes = app.frames.filter((frame: any) => frame.type === 'push-unsubscribe');
  assert.equal(mutes.length, 2);
  assert.equal(mutes[0].tag, mutes[1].tag);
  app.confirm(mutes[0]);
  assert.ok(app.pendingPushMute());
  assert.ok(loadPushRevocationInfo('r', app.storage));
  app.confirm(mutes[1]);
  assert.equal(app.storage.data.size, 1, 'only the tag of this device stays');
});

test('a chat stays silent after it was muted or forgotten in another tab', async () => {
  const app = push();
  app.subscribing.open();
  saveNotifyPref(app.storage, 'r', false);
  await app.subscribePush();
  assert.deepEqual([app.scope.notifyOn, app.frames.length, app.storage.data.size], [false, 0, 0]);

  for (const elsewhere of [false, true]) {
    const late = push();
    const subscribe = late.subscribePush();
    if (elsewhere) saveNotifyPref(late.storage, 'r', false);
    else await late.stopKeepingRecords();
    late.storage.data.clear();
    late.subscribing.open();
    await subscribe;
    assert.equal(late.storage.data.size, 0, 'a subscription that was still being made leaves no record');
    assert.equal(late.frames.some((frame: any) => frame.type === 'push-subscribe'), false);
  }
});

test('forgetting an open chat withdraws its registration, and it never registers again by itself', async () => {
  const app = push();
  app.subscribing.open();
  await app.subscribePush();
  const { tag } = app.frames[0];
  assert.deepEqual([...app.cached], [tag]);

  await app.stopKeepingRecords();
  assert.deepEqual(app.pendingPushMute(), { endpoint: DEVICE, tag });
  const { info } = await forgetPushSubscriptionForRoom('r', app.storage);
  assert.deepEqual(info, { endpoint: DEVICE, tag });
  assert.deepEqual([app.scope.notifyOn, app.frames.at(-1).type, app.cached.size], [false, 'push-unsubscribe', 0]);

  await app.subscribePush();
  await app.toggleNotifications();
  await app.subscribePush();
  assert.equal(app.scope.notifyOn, true, 'the user can still have them while the page is open');
  await app.toggleNotifications();
  assert.equal(app.frames.length, 2);
  assert.deepEqual(app.pendingPushMute(), { endpoint: DEVICE, tag }, 'the only copy of what the relay has to drop');
  assert.equal(app.storage.data.size, 1);

  app.sendPushMute();
  app.confirm(app.frames.at(-1));
  assert.equal(app.storage.data.size, 0);
});

test('a pending withdrawal survives notifications that are turned on and off without registering', async () => {
  const app = push();
  const old = { endpoint: DEVICE, tag: 'O'.repeat(22) };
  app.scope.notifyOn = false;
  app.setPushMute(old);
  app.scope.subscribeForPush = async () => null;
  await app.toggleNotifications();
  await app.subscribePush();
  await app.toggleNotifications();
  assert.deepEqual(app.pendingPushMute(), old);
  assert.deepEqual(app.frames.map((frame: any) => [frame.type, frame.tag]), [['push-unsubscribe', old.tag]]);
});

test('a chat that is forgotten in another tab stops storing, drops what it knows and helps to withdraw', async () => {
  const app = push();
  app.subscribing.open();
  await app.subscribePush();
  const { tag } = app.frames[0];
  await forgetPushSubscriptionForRoom('r', app.storage);
  await app.forgottenElsewhere();
  assert.deepEqual([app.scope.keepsRecords, app.scope.notifyOn], [false, false]);
  assert.deepEqual(app.scope.dropped, ['chat', 'r', ['c']]);
  assert.deepEqual([app.frames.at(-1).type, app.frames.at(-1).endpoint, app.frames.at(-1).tag], ['push-unsubscribe', DEVICE, tag]);
  app.confirm(app.frames.at(-1));
  assert.equal(app.storage.data.size, 0);
  app.scope.dropped = null;
  await app.forgottenElsewhere();
  assert.equal(app.scope.dropped, null, 'told twice, it does nothing more');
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

test('an invite to a board under any name but a generated one is dropped', async () => {
  const { scope, deliver } = inbox();
  for (const roomId of ['team-board', 'chat-board', `${BOARD}0`, BOARD.toUpperCase(), ` ${BOARD}`, '../chat', 7]) {
    await deliver('mallory', { type: 'whiteboard-invite', id: own('mallory', `w${roomId}`), roomId, password: 'secret' });
  }
  assert.equal(scope.messages.length, 0);
  const { genWhiteboardRoomId } = load(['genWhiteboardRoomId'], { genId: () => hex('g') });
  await deliver('mallory', { type: 'whiteboard-invite', id: own('mallory', 'ok'), roomId: genWhiteboardRoomId(), password: 'secret' });
  assert.equal(scope.messages.length, 1, 'the names this app makes are accepted');
});

test('settings left by a room that never opened reach no other room', async () => {
  const start = async (roomId: string, stored: Record<string, string>, link: string | null = null, appMode = false) => {
    const storage = memoryStorage();
    for (const [key, value] of Object.entries(stored)) storage.setItem(key, value);
    const entered: string[] = [];
    const noted: string[] = [];
    const scope: any = {
      window: {}, appShotsEnabled: () => false, sessionStorage: storage, roomId, takeRoomKeyFromHash: () => link, isAppLocked: () => false, appMode, savedPasswordReady: false,
      checkingRoom: false, needsPassword: false, passwordInput: '', sharePassword: '', weakOk: false, inviteSent: false, pendingRoomConfig: null, roomConfig: { mode: 'live' }, normalizeChatMode,
      notePasswordFromLink: async (...args: string[]) => { noted.push(args.join(' ')); }, enterWithPassword: async (password: string) => { entered.push(password); },
    };
    await load(['initChat', 'normalizeRoomConfig'], scope).initChat();
    assert.equal(storage.data.has('chat-room-config'), false);
    return { entered, noted, share: scope.sharePassword, weakOk: scope.weakOk, mode: scope.pendingRoomConfig?.mode ?? null };
  };
  const config = JSON.stringify({ room: 'a', created: true, mode: 'ttl-3600', authMode: 'password', createdAt: 1, v: 3, weakOk: true });
  const left = { 'chat-pw:a': 'dummy-a', 'chat-room-config': config };
  const none = { share: '', weakOk: false, mode: null, noted: [] };
  assert.deepEqual(await start('a', left), { entered: ['dummy-a'], share: 'dummy-a', weakOk: true, mode: 'ttl-3600', noted: [] });
  for (const appMode of [false, true]) {
    assert.deepEqual(await start('b', { ...left, 'chat-pw:b': 'dummy-b' }, null, appMode), { ...none, entered: ['dummy-b'] });
    assert.deepEqual(await start('b', left, null, appMode), { ...none, entered: [] });
  }
  assert.deepEqual(await start('b', left, 'linked'), { ...none, entered: ['linked'], noted: ['chat b linked'] });
  assert.deepEqual(await start('a', left, 'linked'), { ...none, entered: ['linked'], noted: ['chat a linked'] });
});

test('a chat that is closed while it opens does not connect', async () => {
  for (const stage of ['none', 'history', 'outbox', 'keys']) {
    const sockets: string[] = [];
    const local = memoryStorage();
    let closedSession = 0;
    const scope: any = {
      destroyed: false, ws: null, pendingSecret: { base: {} }, cryptoKey: null, localKey: null, fsSession: null, channelId: 'c', clientId: 'me', roomIdentity: { publicKey: 'me' }, roomId: 'r',
      keyConfig: null, roomConfig: {}, localHistoryKey: '', localHistoryLoaded: false, needsPassword: false, checkingRoom: true, verifying: false, serverConnectStartedAt: 0, partyHost: 'relay',
      roomMessageKey: async () => ({}), roomForwardSecret: async () => new Uint8Array(32), forwardLocalKey: async () => ({}), localStorage: local, configStamp: () => 'live', MODE_PREFIX: 'mode:', LOCAL_HISTORY_PREFIX: 'h:',
      ForwardSecrecySession: { create: async () => { if (stage === 'keys') scope.destroyed = true; return { destroy: () => { closedSession++; } }; } },
      onRoomMode: noop, wantTimer: undefined, serverPresence: 0, announceJoined: noop, restoreScheduledDrafts: noop,
      restoreLocalHistory: async () => { if (stage === 'history') scope.destroyed = true; }, restoreOutbox: async () => { if (stage === 'outbox') scope.destroyed = true; },
      PartySocket: class { constructor() { sockets.push('open'); } addEventListener() {} }, heartbeatInterval: undefined, setInterval: () => 0,
    };
    await load(['unlockRoom', 'connectWs', 'dropForwardSecrecy'], scope).unlockRoom({ mode: 'live' });
    assert.equal(sockets.length, stage === 'none' ? 1 : 0, stage);
    if (stage === 'keys') assert.deepEqual([closedSession, scope.cryptoKey, local.data.size], [1, null, 0]);
  }
});

test('a chat forgotten while it is open stores nothing more, until it is saved again', async () => {
  const local = memoryStorage();
  const session = memoryStorage();
  const scope: any = {
    ...burnScope(), localStorage: local, sessionStorage: session, isWipeInProgress, keepsRecords: true, verifiedPks: new Set(), trustRoom: 'chat:c', trustTable: {}, safetyPrompt: null,
    saveTrustTable: (room: string) => local.setItem(`trust:${room}`, '{}'), localHistoryKey: 'k', localKey: {}, burnedIds: new BurnedIds(10), LOCAL_HISTORY_LIMIT: 10, getWipeEpoch, wipedSince,
    sealLocal: async () => 'sealed', outboxPersistTimer: undefined, onForgotten: () => session.setItem('told', '1'), roomId: 'r', channelId: 'c', cryptoKey: {}, scheduledDrafts: [{}],
    writeSealedOutbox: async () => session.setItem('outbox', 'x'), writeSealedDrafts: async () => session.setItem('drafts', 'x'), unsentEntries: () => [{}], sealMessage: noop, outboxRestoredFor: 'c',
    notifyOn: false, readLockPass: noop, roomIdentity: { publicKey: 'me' }, keepRoomIdentity: async (room: string) => { local.setItem(`identity:${room}`, 'x'); }, alias: {}, nickname: null,
    saveLabel: (room: string) => local.setItem(`label:${room}`, 'x'), roomLocked: false, acceptedPassword: 'pw', keyConfig: {}, MODE_PREFIX: 'mode:', configStamp: () => 'live', onRoomSaved: () => { scope.told = true; },
  };
  const fns = load([
    ...HISTORY.filter((name) => name !== 'forgetLocalMessage'), 'mayStore', 'stopKeepingRecords', 'VERIFIED_PREFIX', 'setVerified', 'storeVerified', 'storeTrust', 'BURNED_PREFIX', 'MAX_STORED_BURNS', 'readBurned', 'writeBurned', 'rememberBurned', 'burnLasts',
    'outboxWrite', 'writeOutbox', 'persistOutboxNow', 'persistScheduledDrafts', 'keepRecordsAgain',
  ], scope);
  const act = async () => {
    fns.setVerified('alice', true);
    fns.storeTrust({});
    fns.rememberBurned(own('me', 'x'), true);
    fns.persistOutboxNow();
    await fns.persistScheduledDrafts();
    await fns.storeLocalSigned('id', 'signed', 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  await act();
  assert.equal(local.data.size, 4);
  assert.equal(session.data.size, 2);
  const late = fns.storeLocalSigned('id-2', 'signed', 1);
  await fns.stopKeepingRecords();
  local.data.clear();
  session.data.clear();
  await late;
  await act();
  assert.deepEqual([local.data.size, session.data.size], [0, 0]);

  await fns.storeLocalSigned('id-3', 'signed', 1);
  fns.keepRecordsAgain();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(scope.told, true);
  assert.deepEqual([...local.data.keys()].sort(), [
    'encrypt.click:chat-burned:chat:c', 'encrypt.click:chat-verified:chat:c', 'identity:chat:c', 'k', 'label:chat:c', 'mode:c', 'trust:chat:c',
  ]);
  assert.deepEqual(JSON.parse(local.data.get('k')!).map((item: any) => item.id), ['id', 'id-2', 'id-3'], 'also what came while the room was forgotten');
  assert.deepEqual([...session.data.keys()].sort(), ['chat-pw:r', 'drafts', 'outbox']);
  await fns.storeLocalSigned('id-4', 'signed', 1);
  assert.equal(JSON.parse(local.data.get('k')!).length, 4);
});

test('a chat saved again keeps what another tab stored for it in the meantime', async () => {
  const local = memoryStorage();
  const item = (id: string, createdAt: number) => ({ type: 'message', id, v: 3, sealed: 'x', createdAt });
  const burn = (id: string) => [own('me', id), 0, 0, ['tag'], 0];
  const scope: any = {
    ...burnScope(), localStorage: local, sessionStorage: memoryStorage(), isWipeInProgress, keepsRecords: false, trustRoom: 'chat:c', localHistoryKey: 'k', LOCAL_HISTORY_LIMIT: 10, burnedIds: new BurnedIds(10),
    heldHistory: [item('mine', 1), item('both', 2)], heldBurns: [burn('b')], notifyOn: false, roomIdentity: {}, channelId: 'c', keepRoomIdentity: async () => {}, saveLabel: noop, alias: {}, nickname: null, storeTrust: noop,
    storeVerified: noop, trustTable: {}, roomLocked: false, acceptedPassword: 'pw', roomId: 'r', keyConfig: null, persistOutboxNow: noop, persistScheduledDrafts: async () => {}, onRoomSaved: undefined,
  };
  scope.burnedIds.add('burned', 'tag', true);
  local.setItem('k', JSON.stringify([item('both', 2), item('burned', 3), item('theirs', 4)]));
  const fns = load(['keepRecordsAgain', 'readLocalHistory', 'writeLocalHistory', 'trimLocalHistory', 'isBurnRecord', 'BURNED_PREFIX', 'readBurned', 'writeBurned'], scope);
  local.setItem('encrypt.click:chat-burned:chat:c', JSON.stringify([burn('a'), burn('b')]));
  fns.keepRecordsAgain();
  assert.deepEqual(JSON.parse(local.data.get('k')!).map((entry: any) => entry.id), ['mine', 'both', 'theirs']);
  assert.deepEqual(JSON.parse(local.data.get('encrypt.click:chat-burned:chat:c')!).map((entry: any) => entry[0]), [own('me', 'a'), own('me', 'b')]);
});

test('an open room stores again when another tab saves it, and otherwise only notes that it is saved', async () => {
  for (const source of [declarations, boardDeclarations]) {
    const calls: string[] = [];
    const scope: any = { keepsRecords: false, roomId: 'r', noteKeptPassword: async (...args: string[]) => { calls.push(args.join(' ')); }, keepRecordsAgain: () => { calls.push('again'); } };
    const { savedElsewhere } = loadFrom(source, ['savedElsewhere'], scope);
    await savedElsewhere();
    scope.keepsRecords = true;
    await savedElsewhere();
    assert.deepEqual(calls, ['again', `${source === declarations ? 'chat' : 'whiteboard'} r`]);
  }
});

const LOCK = ['roomPass', 'keepRoomPass', 'dropRoomPass'];

test('a locked room that was forgotten elsewhere can be rejoined, and its pass is stored only while records are kept', async () => {
  for (const kind of ['chat', 'whiteboard'] as const) {
    const session = memoryStorage();
    const sent: any[] = [];
    const listeners: Record<string, (event: any) => unknown> = {};
    const scope: any = {
      sessionStorage: session, channelId: 'c', roomId: 'r', keepsRecords: true, heldPass: undefined, roomLocked: true, isWipeInProgress: () => false,
      readLockPass: (channel: string) => readLockPass(channel, session), saveLockPass: (channel: string, pass: unknown) => saveLockPass(channel, pass, session), dropLockPass: (channel: string) => dropLockPass(channel, session),
      notifyOn: false, readLocalHistory: () => [], readBurned: () => [], trustRoom: 'chat:c', outboxPersistTimer: undefined, outboxWrite: Promise.resolve(), onForgotten: noop, persistTimer: null, snapshot: null, sendPushMute: noop, heldHistory: null, heldBurns: null,
      dropRecordsOf: async (of: string, room: string, channels: string[]) => dropRoomRecords(of as 'chat', room, channels, memoryStorage() as any, session as any),
    };
    const join = kind === 'chat' ? 'announceJoined' : 'connectWs';
    Object.assign(scope, kind === 'chat' ? {
      cryptoKey: {}, ws: { readyState: 1, send: (text: string) => sent.push(JSON.parse(text)) }, isIosDevice: () => false, callActive: false, disconnectedAt: 0, joinedRoom: false, accessToken: 't', roomConfig: {}, pendingRoomConfig: null,
      absences: new Absences(), heldNotices: new Map(), syncPush: async () => {}, queueOwedBurns: noop, flushOutbox: async () => {}, serverPresence: 1, historyReady: true, verifying: false, verified: true, joinChallenge: { issue: noop }, sendEncryptedControl: noop, presenceFields: noop,
    } : {
      PartySocket: class { addEventListener(name: string, listener: (event: any) => unknown) { listeners[name] = listener; } }, ws: null, partyHost: 'relay', window: {}, verifying: false, verified: false, resetMembership: noop, joiningUntil: 0, JOIN_SYNC_MS: 0,
      connected: false, accessToken: 't', seal: async () => null, me: {}, heartbeatInterval: undefined, setInterval: () => 0, HEARTBEAT_INTERVAL_MS: 1, socketSend: (text: string) => sent.push(JSON.parse(text)), docUsed: () => false,
    });
    const fns = loadFrom(kind === 'chat' ? declarations : boardDeclarations, [...LOCK, 'stopKeepingRecords', 'forgottenElsewhere', join], scope);
    const rejoin = async () => {
      await fns[join]();
      if (kind === 'whiteboard') await listeners.open({});
      return sent.at(-1).pass;
    };
    fns.keepRoomPass('first');
    assert.equal(session.data.get('room-lock:c'), 'first');
    await fns.forgottenElsewhere();
    assert.equal(session.data.size, 0, kind);
    assert.equal(await rejoin(), 'first', kind);
    fns.keepRoomPass('second');
    assert.equal(session.data.size, 0, 'a room that was forgotten leaves no pass behind');
    assert.equal(await rejoin(), 'second');
    fns.dropRoomPass();
    assert.equal(await rejoin(), undefined, 'gone once the room is unlocked or refused this page');
  }
  assert.match(component, /data\.locked === true && !roomPass\(\)/);
  assert.match(component, /function shutOut\(\) \{\r?\n\s+dropRoomPass\(\);/);
  assert.match(board, /event\.code === 4001\) \{\r?\n\s+dropRoomPass\(\);/);
  assert.match(board, /if \(channelId !== access\.channel\) heldPass = undefined;/);
  for (const text of [component, board]) assert.equal(text.match(/\b(?:read|save|drop)LockPass\(/g)?.length, 4, 'nothing goes past the pass held in memory');
});

test('a room asks for the password when it was forgotten while its tab was away', async () => {
  for (const linked of [null, 'from-link']) {
    const session = memoryStorage();
    session.setItem('chat-pw:r', 'kept');
    session.setItem('wb-pw:r', 'kept');
    const entered: string[] = [];
    const scope: any = {
      window: {}, appShotsEnabled: () => false, sessionStorage: session, roomId: 'r', takeRoomKeyFromHash: () => linked, isAppLocked: () => false, appMode: true, savedPasswordReady: false, checkingRoom: false, needsPassword: false,
      passwordInput: '', enterWithPassword: async (password: string) => { entered.push(password); }, entryRun: 0, takeBoardPassword, takeInviteCopied, initialPassword: 'kept', sharePassword: '', readyOpen: false, readyCopied: false, destroyed: false, notePasswordFromLink: async () => {},
      dropForgottenPassword: async (kind: string) => { session.removeItem(`${kind === 'chat' ? 'chat-pw' : 'wb-pw'}:r`); return 'kept'; },
    };
    await load(['initChat'], scope).initChat();
    assert.deepEqual([entered, scope.needsPassword], linked ? [[linked], false] : [[], true]);
    entered.length = 0;
    scope.needsPassword = false;
    if (linked) scope.initialPassword = '';
    await loadFrom(boardDeclarations, ['initRoom'], scope).initRoom();
    assert.deepEqual([entered, scope.needsPassword], linked ? [[linked], false] : [[], true], 'also when the app hands the board what the tab kept');
  }
  for (const [text, kind] of [[component, 'chat'], [board, 'whiteboard']]) assert.equal(text.match(new RegExp(`noteKeptPassword\\('${kind}', roomId\\)`, 'g'))?.length, 3, 'noted on entry, when saved and when saved again');
});

test('a board that is saved again after it was forgotten keeps a copy and its records again', async () => {
  const local = memoryStorage();
  const session = memoryStorage();
  const told: string[] = [];
  const snapshots: any[] = [];
  const scope: any = {
    keepsRecords: true, persistTimer: null, snapshot: { invalidate: noop }, channelId: 'c', roomId: 'b', noteKeptPassword: async () => {}, entryRun: 1, destroyed: false, cryptoKey: {}, boardKey: {}, identityRoom: 'whiteboard:c', trustTable: {},
    alias: {}, me: {}, roomLocked: true, acceptedPassword: 'weak', canCreate: true, roomPasswordOk, isWipeInProgress, localStorage: local, sessionStorage: session, heldPass: undefined,
    readLockPass: () => session.data.get('lock'), saveLockPass: (_: string, pass: string) => session.setItem('lock', pass), acceptWeakBoard: () => session.setItem('weak-ok', '1'),
    keepRoomIdentity: async (room: string) => local.setItem(`identity:${room}`, 'x'), saveLabel: (room: string) => local.setItem(`label:${room}`, 'x'), saveTrustTable: (room: string) => local.setItem(`trust:${room}`, 'x'),
    boardLocalKey: async () => 'local-key', BoardSnapshot: class { constructor(...args: unknown[]) { snapshots.push(args); } }, scheduleLocalPersist: () => told.push('stored'),
    onForgotten: () => told.push('forgotten'), onRoomSaved: () => told.push('saved'),
    dropRecordsOf: async (...args: unknown[]) => { told.push(args.join(' ')); session.data.clear(); },
  };
  session.setItem('lock', 'pass');
  const fns = loadFrom(boardDeclarations, [...LOCK, 'stopKeepingRecords', 'forgottenElsewhere', 'keepRecordsAgain'], scope);
  await fns.forgottenElsewhere();
  await fns.forgottenElsewhere();
  assert.deepEqual([scope.keepsRecords, scope.snapshot], [false, null]);
  assert.deepEqual(told, ['forgotten', 'whiteboard b c']);
  await fns.keepRecordsAgain();
  assert.equal(scope.keepsRecords, true);
  assert.deepEqual(snapshots, [['local-key', 'c']]);
  assert.deepEqual(told.slice(2), ['saved', 'stored']);
  assert.deepEqual([...local.data.keys()].sort(), ['identity:whiteboard:c', 'label:whiteboard:c', 'trust:whiteboard:c']);
  assert.deepEqual(Object.fromEntries(session.data), { lock: 'pass', 'wb-pw:b': 'weak', 'weak-ok': '1' });
  await fns.keepRecordsAgain();
  assert.equal(snapshots.length, 1);
});

test('an open room listens for being forgotten elsewhere and hands both ends to the save dialog', () => {
  for (const [text, kind] of [[component, 'chat'], [board, 'whiteboard']]) {
    assert.match(text, new RegExp(`stopWatchingForgotten = watchRoomForgotten\\('${kind}', roomId, forgottenElsewhere, savedElsewhere\\);`));
    assert.match(text, /onDestroy\(\(\) => \{\r?\n    stopWatchingWipe\?\.\(\);\r?\n    stopWatchingForgotten\?\.\(\);/);
    const buttons = text.match(/<SaveRoomButton /g)?.length;
    assert.equal(text.match(/<SaveRoomButton [^\n]*onforget=\{stopKeepingRecords\} onsaved=\{keepRecordsAgain\} \/>/g)?.length, buttons);
    assert.equal(buttons, kind === 'chat' ? 2 : 1);
  }
  const boardMenu = readFileSync(new URL('../src/components/tools/board/BoardMenu.svelte', import.meta.url), 'utf8');
  assert.match(board, /<BoardMenu\b[^]*?\{#snippet saveRoom\(variant\)\}\s*<SaveRoomButton [^\n]*\{variant\}[^\n]*\s*\{\/snippet\}\s*<\/BoardMenu>/);
  assert.deepEqual(boardMenu.match(/\{@render saveRoom\([^)]*\)\}/g), ["{@render saveRoom('konsta')}", "{@render saveRoom('menu')}"], 'both menus draw the button of the board');
  assert.doesNotMatch(boardMenu, /SaveRoomButton/);
  assert.equal(component.match(/<SaveRoomButton [^\n]*away=\{blurWhenAway && blurred\}/g)?.length, 2, 'its dialog leaves the chat for document.body');
});

test('opening a board from the app leaves its password to the app', () => {
  const storage = memoryStorage();
  const opened: string[] = [];
  load(['openWhiteboardNewTab'], { composerMenuOpen: true, appMode: true, onOpenBoardApp: (id: string) => opened.push(id), sessionStorage: storage })
    .openWhiteboardNewTab({ roomId: 'chat-board', password: 'pw' });
  assert.deepEqual([...storage.data], [], 'the app checks its saved boards before it stores anything');
  assert.deepEqual(opened, ['chat-board']);
});

test('a board opened in its own tab gets the password under its own name before the tab moves on', async () => {
  const order: string[] = [];
  const storage = memoryStorage();
  const tab = { sessionStorage: storage, location: { set href(url: string) { order.push(`${url} ${[...storage.data].join()}`); } } };
  await load(['openWhiteboardNewTab'], {
    composerMenuOpen: true, appMode: false, getWhiteboardUrl: () => 'board-url', sessionStorage: memoryStorage(),
    notePasswordFromLink: async (_: string, __: string, ___: string, given: unknown) => { await Promise.resolve(); order.push(given === storage ? 'noted' : 'wrong tab'); },
  }).openWhiteboardNewTab({ roomId: BOARD, password: 'pw' }, tab);
  assert.deepEqual(order, ['noted', `board-url wb-pw:${BOARD},pw`]);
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
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function previews(budget = new PreviewBudget()) {
  const urls = { made: 0, live: new Set<string>(), revoked: [] as string[] };
  const fetched: string[] = [];
  const scope: any = {
    autoPreviewAllowed, previewableImage, previewTransferBytes, overflow, PREVIEW_MEMORY, SEND_PREVIEW_REQUESTS, PreviewBudget: function () { return budget; },
    previewAborts: new Map(), lightbox: null, closeLightbox: () => { scope.lightbox = null; }, clearOnceTimer: noop, reactionBook: { forget: noop },
    connectionClients: new ConnectionClients(), PREVIEW_BACKLOG, timers: [] as { run: () => void; ms: number }[],
    setTimeout: (run: () => void, ms: number) => scope.timers.push({ run, ms }),
    downloadSources: (list: string[]) => list, isSendUrl: (url: string) => url.startsWith('send'), clock: Date.now(), scheduleClock: Date.now(), scheduledDrafts: [],
    openChatFile: async (msg: any) => { fetched.push(msg.id); return { data: scope.bytes?.(msg) ?? new Uint8Array(PNG) }; }, decodeImage: async () => { await scope.decoding; return { width: 1, height: 1 }; },
    URL: {
      createObjectURL: () => { const url = `blob:${++urls.made}`; urls.live.add(url); return url; },
      revokeObjectURL: (url: string) => { assert.ok(urls.live.delete(url), `${url} is revoked once`); urls.revoked.push(url); },
    },
    messages: [], stickToBottom: false, scrollToBottom: noop, ...burnScope(), forgetLocalMessage: noop, burnConfirmMsg: null,
    document: { getElementById: () => null }, prefersReducedMotion: () => true,
  };
  const fns = load([
    'IMAGE_EXTS', 'TEXT_EXTS', 'IMAGE_MIME', 'getFileExt', 'PREVIEW_CONCURRENCY', 'previewActive', 'previewWaiting', 'withPreviewSlot', 'isPreviewable', 'autoPreviews', 'fileGone', 'FILE_LIFETIME_MS',
    'previewBudget', 'heldPreviews', 'previewTimer', 'sourceOf', 'sourcePresent', 'previewSource', 'takePreview', 'previewNewest', 'releasePreview', 'trimPreviews', 'autoPreview', 'tick', ...BURNS, 'removeBurnedMessage',
  ], scope);
  const row = (id: string, pk = 'mallory', extra: Record<string, unknown> = {}) => {
    scope.connectionClients.heard(`conn-${pk}`, pk);
    const msg: any = { id, pk, mine: false, time: Date.now(), ttl: 0, revealed: true, file: { name: 'a.png', size: 70, urls: ['u'] }, ...extra };
    scope.messages = [...scope.messages, msg];
    return msg;
  };
  return { ...fns, scope, urls, fetched, row } as Record<string, any>;
}

test('a member cannot make this browser download previews without end, and others still get theirs', () => {
  let now = 1_000_000;
  const { row, takePreview, scope } = previews(new PreviewBudget(() => now));
  const taken = (pk: string, count: number, extra = {}) => Array.from({ length: count }, (_, i) => takePreview(row(`${pk}${i}`, pk, extra))).filter(Boolean).length;
  assert.equal(taken('mallory', 100), 20);
  assert.equal(taken('alice', 5), 5);
  const send = { file: { name: 'a.png', size: 70, urls: ['send1', 'send2'] } };
  assert.equal(taken('bob', 10, send), 2);
  for (let i = 0; i < 20; i++) taken(`key${i}`, 20);
  assert.equal(taken('carol', 1), 0, 'all previews together leave room for the member\'s own downloads');
  now += 60_000;
  for (const key of ['m1', 'm2', 'm3']) taken(key, 20);
  assert.equal(taken('alice', 5), 5, 'three busy members leave some for the others');
  now += 60_000;
  for (const key of ['m1', 'm2']) taken(key, 20);
  for (const key of ['m1', 'm2']) scope.connectionClients.depart(`conn-${key}`);
  const { heard } = scope.connectionClients;
  scope.connectionClients.heard = noop;
  assert.equal(taken('x1', 20), 4, 'and that part is only for members who are here');
  scope.connectionClients.heard = heard;
  now += 60_000;
  scope.connectionClients.clear();
  scope.connectionClients.heard = noop;
  assert.equal(['x1', 'x2', 'x3'].reduce((sum, key) => sum + taken(key, 20), 0), 20, 'those who are not here share one budget');
  scope.connectionClients = new ConnectionClients();
  now += 60_000;
  assert.equal(taken('mallory', 100, { file: { name: 'a.png', size: 8 * 1024 * 1024, urls: ['u'] } }), 11, 'large files run out of bytes first');
  assert.equal(taken('alice', 1, { time: scope.clock - 2 * 86_400_000 }), 0, 'an expired file is not asked for');
  assert.equal(taken('alice', 5), 5);
});

test('history spends the preview budget on the newest attachments', async () => {
  const { row, previewNewest, fetched, scope } = previews();
  for (let i = 0; i < 30; i++) row(`m${i}`);
  previewNewest();
  await settled();
  assert.deepEqual(fetched, Array.from({ length: 20 }, (_, i) => `m${29 - i}`));
  assert.equal(scope.messages[0].previewState, undefined, 'the rest wait for the next minute');
  assert.equal(scope.messages[29].previewState, 'ready');
  assert.equal(scope.timers.length, 1);
});

test('previews over the budget load once the minute has passed, and members take turns', async () => {
  let now = 1_000_000;
  const { row, previewNewest, takePreview, fetched, scope } = previews(new PreviewBudget(() => now));
  const pass = async () => {
    const { run, ms } = scope.timers.shift();
    assert.ok(ms > 0 && ms <= 60_000);
    now += ms;
    run();
    await settled();
  };
  for (let i = 0; i < 30; i++) row(`bob${i}`, 'bob');
  previewNewest();
  await settled();
  assert.equal(fetched.length, 20);
  await pass();
  assert.equal(fetched.length, 30);
  assert.equal(scope.timers.length, 0, 'nothing is left to wait for');

  now += 60_000;
  const live = (id: string, pk: string) => { const msg = row(id, pk); if (takePreview(msg)) { msg.previewState = 'loading'; fetched.push(id); } };
  for (const key of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6']) for (let i = 0; i < 100; i++) live(`${key}-${i}`, key);
  live('alice', 'alice');
  assert.ok(!fetched.includes('alice'), 'six busy members use up the minute');
  await pass();
  assert.ok(fetched.includes('alice'), 'whoever got nothing goes first in the next one');
  fetched.length = 0;
  for (let minute = 0; scope.timers.length; minute++) {
    assert.ok(minute < 10);
    await pass();
  }
  assert.ok(!fetched.includes('m1-0'), 'old rows of a flood are not worked through');
});

test('a preview is released once its message is burned, expires or is removed while it decodes', async () => {
  for (const remove of ['burn', 'expire'] as const) {
    for (const decoding of [false, true]) {
      const app = previews();
      const slow = gate();
      if (decoding) app.scope.decoding = slow.wait;
      const msg = app.row(own('mallory', 'x'), 'mallory', remove === 'expire' ? { ttl: 60, remaining: 60 } : {});
      const done = app.autoPreview(msg);
      await settled();
      assert.equal(app.urls.live.size, 1);
      if (remove === 'burn') app.removeBurnedMessage(msg.id);
      else {
        msg.time = 0;
        app.tick();
      }
      slow.open();
      await done;
      assert.deepEqual(app.scope.messages, []);
      assert.deepEqual([app.urls.live.size, app.urls.revoked.length, app.heldPreviews.size], [0, 1, 0], `${remove} ${decoding}`);
      assert.equal(app.scope.previewAborts.size, 0);
    }
  }
  assert.match(component, /for \(const id of \[\.\.\.heldPreviews\.keys\(\)\]\) releasePreview\(id\);/, 'closing the room releases the rest');
});

test('a preview reaches a row that was replaced while it loaded', async () => {
  const app = previews();
  const slow = gate();
  app.scope.decoding = slow.wait;
  const done = app.autoPreview(app.row('x'));
  await settled();
  app.scope.messages = app.scope.messages.map((msg: any) => ({ ...msg, keyWarning: false }));
  slow.open();
  await done;
  assert.equal(app.scope.messages[0].previewState, 'ready');
  assert.ok(app.urls.live.has(app.scope.messages[0].preview.url));
});

test('previews kept in memory are limited for each sender, oldest first', async () => {
  const app = previews();
  app.scope.overflow = (entries: any, sender: any, _cost: any, limits: any) => overflow(entries, sender, () => 40 * 1024 * 1024, limits);
  await app.autoPreview(app.row('alice', 'alice'));
  for (let i = 0; i < 5; i++) await app.autoPreview(app.row(`m${i}`));
  assert.deepEqual(app.scope.messages.map((msg: any) => msg.previewState), ['ready', 'failed', 'failed', 'ready', 'ready', 'ready']);
  assert.equal(app.urls.live.size, 4);
});

const keepingRows = (scope: any) => {
  Object.assign(scope, { rowCost, ROW_MEMORY, overflow });
  Object.assign(scope, load(['sourceOf', 'sourcePresent', 'rowsDropped', 'keepRows'], scope));
};

test('one connection speaks for one signer, so a member cannot flood a room under made-up keys', async () => {
  const { scope, deliver, texts } = inbox();
  keepingRows(scope);
  let unread = 0;
  scope.noteUnread = () => { unread++; };
  for (let i = 0; i < 300; i++) await deliver('alice', says('alice', `a${i}`, 'kept'));
  for (let i = 0; i < 5_300; i++) await deliver(`key${i}`, says(`key${i}`, 'x', 'flood'), undefined, 'conn-mallory');
  for (let i = 0; i < 5; i++) await deliver('alice', says('alice', `b${i}`, 'new'));
  assert.equal(texts().filter((text: string) => text === 'kept').length, 300);
  assert.equal(texts().filter((text: string) => text === 'new').length, 5);
  assert.equal(texts().filter((text: string) => text === 'flood').length, 1);
  assert.equal(unread, scope.messages.length);
});

test('rows passed on in a sync, or left by connections that are gone, do not push out members who are here', async () => {
  const { scope, deliver, fns } = inbox();
  keepingRows(scope);
  const from = (pk: string) => scope.messages.filter((msg: any) => msg.pk === pk).length;
  const big = { signed: 's'.repeat(200_000) };
  const pass = (i: number, via: string) => {
    const signer = `made-up-${via}-${i}`;
    const parsed = { ...JSON.parse(stampPayload(JSON.stringify(says(signer, 'x', 'x'.repeat(200_000))), 'room')), _pk: signer };
    return fns.processSigned(parsed, { fromHistory: true, origin: 'sync', signer, via, ...big });
  };
  for (let i = 0; i < 100; i++) await deliver('alice', says('alice', `a${i}`, 'x'.repeat(5_000)));
  for (let i = 0; i < 150; i++) await pass(i, 'mallory');
  assert.equal(from('alice'), 100);
  assert.equal(scope.messages.length - 100, Math.floor(ROW_MEMORY.perSender / 404_000), 'all of it counts for the member who passed it on');

  for (let conn = 0; conn < 400; conn++) {
    for (let i = 0; i < 2; i++) await deliver(`guest${conn}`, says(`guest${conn}`, `x${i}`, 'x'.repeat(200_000)));
    scope.connectionClients.depart(`conn-guest${conn}`);
  }
  assert.equal(from('alice'), 100);
  await deliver('alice', says('alice', 'last', 'still shown'));
  assert.equal(scope.messages.at(-1).text, 'still shown');
  assert.match(component, /\{#if rowsDropped\}<p class="chat-system">\{t\(dict, 'chat\.rowsDropped'\)\}/);
});

test('a member who is here keeps the rows a flooder passed on, also after leaving', async () => {
  const { scope, deliver, fns } = inbox();
  keepingRows(scope);
  const from = (pk: string) => scope.messages.filter((msg: any) => msg.pk === pk).length;
  const pass = (signer: string, id: string, via: string, text: string, origin = 'sync', createdAt = Date.now()) => {
    const parsed = { ...JSON.parse(stampPayload(JSON.stringify(says(signer, id, text, { createdAt })), 'room')), _pk: signer };
    return fns.processSigned(parsed, { fromHistory: true, origin, signer, via, signed: 'signed' });
  };
  const flood = async (name: string) => { for (let i = 0; i < 160; i++) await deliver('mallory', says('mallory', `${name}${i}`, 'x'.repeat(200_000))); };
  await deliver('mallory', says('mallory', 'first', 'hi'));
  for (let i = 0; i < 100; i++) await pass('alice', `old${i}`, 'mallory', 'x'.repeat(5_000), 'sync', Date.now() - 60_000);
  await deliver('alice', says('alice', 'live', 'hi'));
  await flood('m');
  assert.equal(from('alice'), 101);
  scope.connectionClients.depart('conn-alice');
  await flood('n');
  assert.equal(from('alice'), 101);

  await deliver('alice', says('alice', 'back', 'newest'), undefined, 'conn-alice-2');
  for (let i = 0; i < 90; i++) await pass('alice', `older${i}`, 'mallory', 'x'.repeat(200_000), 'sync', Date.now() - 600_000);
  assert.ok(scope.messages.some((msg: any) => msg.text === 'newest'), 'her oldest rows go first, however late they arrive');
  assert.ok(scope.messages.some((msg: any) => msg.id === own('alice', 'old0')));

  for (let i = 0; i < 100; i++) await pass('carol', `c${i}`, 'mallory', 'x'.repeat(200_000));
  assert.ok(from('carol') + from('mallory') <= ROW_MEMORY.perSender / 204_000, 'a signer nobody heard still counts for the member who brought it');
  await pass('dave', 'd', 'local', 'kept here', 'local');
  assert.equal(scope.sourceOf({ pk: 'dave', via: 'local' }), 'local');
});

test('keys left behind by a flooder who reconnects give way before a member who was here and left', async () => {
  const { scope, deliver } = inbox();
  keepingRows(scope);
  const from = (pk: string) => scope.messages.filter((msg: any) => msg.pk === pk).length;
  await deliver('bob', says('bob', 'x', 'here'));
  for (let i = 0; i < 300; i++) await deliver('alice', says('alice', `a${i}`, 'x'.repeat(5_000)));
  scope.connectionClients.depart('conn-alice');
  const reconnecting = async (start: number, extra = {}) => {
    for (let conn = start; conn < start + 60; conn++) {
      for (let i = 0; i < 5; i++) await deliver(`guest${conn}`, says(`guest${conn}`, `x${i}`, 'x'.repeat(200_000), extra));
      scope.connectionClients.depart(`conn-guest${conn}`);
    }
  };
  await reconnecting(0, { createdAt: Date.now() - 3_600_000 });
  assert.equal(from('alice'), 300);
  assert.ok(scope.messages.reduce((sum: number, msg: any) => sum + rowCost(msg), 0) <= ROW_MEMORY.total);

  scope.connectionClients.clear();
  await deliver('bob', says('bob', 'y', 'here'), undefined, 'conn-bob-2');
  await reconnecting(60);
  assert.equal(from('alice'), 300, 'also once this browser itself has reconnected');
  assert.equal(from('bob'), 2);
});

test('a flood of keys used before a member arrived does not take the rows of that member once it has left', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
  try {
    for (const [rows, minutes, kept] of [[50, 0, 50], [50, 10, 50], [300, 10, 300]]) {
      const { scope, deliver } = inbox();
      keepingRows(scope);
      const from = (pk: string) => scope.messages.filter((msg: any) => msg.pk.startsWith(pk)).length;
      const flood = async (name: string, conns: number) => {
        for (let conn = 0; conn < conns; conn++) {
          for (let i = 0; i < 5; i++) await deliver(`${name}${conn}`, says(`${name}${conn}`, `x${i}`, 'x'.repeat(200_000)));
          mock.timers.tick(1_000);
          scope.connectionClients.depart(`conn-${name}${conn}`);
        }
      };
      await flood('mallory-a', 50);
      await deliver('carol', says('carol', 'first', 'x'.repeat(5_000)));
      mock.timers.tick(minutes * 60_000);
      for (let i = 1; i < rows; i++) await deliver('carol', says('carol', `c${i}`, 'x'.repeat(5_000)));
      scope.connectionClients.depart('conn-carol');
      for (let i = 0; i < 300; i++) await deliver('bob', says('bob', `b${i}`, 'x'.repeat(5_000)));
      assert.equal(from('carol'), kept, 'after ordinary messages of someone else');
      await flood('mallory-b', 2);
      assert.equal(from('carol'), kept);
      assert.ok(from('mallory') > 0);
      if (minutes) {
        await flood('mallory-c', 150);
        assert.equal(from('carol'), kept, 'however many keys follow');
      }
      assert.equal(from('bob'), 300);
      assert.ok(scope.messages.reduce((sum: number, msg: any) => sum + rowCost(msg), 0) <= ROW_MEMORY.total);
    }
  } finally {
    mock.timers.reset();
  }
});

test('a few keys that held a connection for long do not take the rows of a short visitor', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000_000 });
  try {
    const { scope, deliver } = inbox();
    keepingRows(scope);
    const from = (pk: string) => scope.messages.filter((msg: any) => msg.pk === pk).length;
    const names = ['m1', 'm2', 'm3', 'm4'];
    for (const name of names) for (let i = 0; i < 80; i++) await deliver(name, says(name, `x${i}`, 'x'.repeat(200_000)));
    mock.timers.tick(600_000);
    for (const name of names) scope.connectionClients.depart(`conn-${name}`);
    for (let i = 0; i < 30; i++) await deliver('dave', says('dave', `d${i}`, 'x'.repeat(5_000)));
    scope.connectionClients.depart('conn-dave');
    for (let i = 0; i < 100; i++) await deliver('bob', says('bob', `b${i}`, 'x'.repeat(5_000)));
    assert.equal(from('dave'), 30);
  } finally {
    mock.timers.reset();
  }
});

test('small leftovers of many senders do not shrink the share of the others', () => {
  const entries = [...Array.from({ length: 400 }, (_, i) => [`tiny${i}`, 1] as const), ...Array.from({ length: 1_200 }, (_, i) => [`big${i % 3}`, 1] as const), ...Array.from({ length: 150 }, () => ['late', 1] as const)];
  const order: string[] = [...new Set(entries.map(([name]) => name))];
  const dropped = overflow(entries, ([name]) => name, () => 1, { perSender: 1_000, total: 1_200 }, () => false, (name) => order.indexOf(name));
  assert.equal(entries.length - dropped.size, 1_200);
  assert.equal([...dropped].filter(([name]) => name === 'late').length, 25, 'cut to an even part of three quarters, not to a 404th');
});

test('a full memory forgets who stayed the shortest, so nobody who stayed longer loses a place to a flood of keys', () => {
  let now = 0;
  const clients = new ConnectionClients(256, 3, () => now);
  const visit = (name: string, ms: number) => { clients.heard(name, name); now += ms; clients.depart(name); };
  visit('alice', KNOWN_AFTER_MS);
  for (let i = 0; i < 20; i++) visit(`m${i}`, 5_000);
  visit('carol', KNOWN_AFTER_MS);
  for (let i = 20; i < 40; i++) visit(`m${i}`, 5_000);
  assert.deepEqual(['alice', 'carol', 'm0', 'm39'].map((name) => [clients.knows(name), clients.stayed(name)]), [[true, true], [true, true], [true, false], [false, false]]);
  assert.ok(clients.firstHeard('alice') < clients.firstHeard('carol'));

  const returning = new ConnectionClients(256, 3, () => now);
  returning.heard('one', 'dave');
  now += KNOWN_AFTER_MS / 2;
  returning.clear();
  assert.deepEqual([returning.present('dave'), returning.stayed('dave')], [false, false]);
  returning.heard('two', 'dave');
  now += KNOWN_AFTER_MS / 2;
  returning.depart('two');
  assert.deepEqual([returning.stayed('dave'), returning.firstHeard('dave')], [true, 0], 'several visits count together');
});

test('a full memory of who was here takes no new keys, so it forgets nobody', () => {
  const clients = new ConnectionClients(256, 3);
  for (const name of ['alice', 'bob', 'm1', 'm2']) { clients.heard(name, name); clients.depart(name); }
  assert.deepEqual(['alice', 'bob', 'm1', 'm2'].map((name) => clients.firstHeard(name)), [0, 1, 2, Infinity]);
  assert.deepEqual(['alice', 'm2'].map((name) => [clients.knows(name), clients.present(name)]), [[true, false], [false, false]]);
});

test('a message there is no room for is not counted as unread', async () => {
  const { scope, deliver } = inbox();
  let counted = 0;
  Object.assign(scope, { keepRows: (rows: unknown[]) => rows.slice(0, -1), noteUnread: () => { counted++; }, followIncoming: () => { counted++; } });
  await deliver('alice', says('alice', 'x', 'hi'));
  assert.equal(counted, 0);
  scope.keepRows = (rows: unknown[]) => rows;
  await deliver('alice', says('alice', 'y', 'hi'));
  assert.equal(counted, 2);
});

test('a flood of rows pushes out the flooder, not the rest of the room', async () => {
  const { scope, deliver } = inbox();
  keepingRows(scope);
  await deliver('alice', says('alice', 'a', 'kept'));
  scope.messages.push({ id: 'mine', mine: true, text: 'x'.repeat(ROW_MEMORY.perSender + 1), pk: 'me' });
  for (let i = 0; i < 100; i++) await deliver('mallory', says('mallory', `m${i}`, 'x'.repeat(200_000)));
  const from = (pk: string) => scope.messages.filter((msg: any) => msg.pk === pk);
  assert.equal(from('alice').length, 1);
  assert.equal(from('me').length, 1);
  assert.equal(from('mallory').length, 78);
  assert.equal(from('mallory').at(-1).id, own('mallory', 'm99'));
  const honest = { text: 'x'.repeat(2000), signed: 'x'.repeat(8000) };
  assert.ok(1000 * rowCost(honest) <= ROW_MEMORY.perSender, 'everything a reload restores fits');
});

test('past the total the heaviest sender gives way first', () => {
  const entries = [...'abc'.repeat(2), ...'m'.repeat(9)].map((pk, id) => ({ pk, id }));
  const kept = (limits: { perSender: number; total: number }) => {
    const dropped = overflow(entries, ({ pk }) => pk, () => 1, limits);
    return entries.filter((entry) => !dropped.has(entry)).map(({ pk }) => pk).join('');
  };
  assert.equal(kept({ perSender: 9, total: 15 }), 'abcabcmmmmmmmmm');
  assert.equal(kept({ perSender: 5, total: 15 }), 'abcabcmmmmm');
  assert.equal(kept({ perSender: 9, total: 8 }), 'abcabcmm');
  assert.equal([...overflow(entries, ({ pk }) => pk, () => 1, { perSender: 9, total: 14 })][0].id, 6, 'its oldest entry');

  const crowd = [...'aaaa', ...Array.from({ length: 20 }, (_, i) => `gone${i}`)];
  const left = overflow(crowd.entries(), ([, pk]) => pk, () => 1, { perSender: 9, total: 8 }, (pk) => pk === 'a');
  assert.equal(crowd.filter((pk, i) => pk === 'a' && ![...left].some(([at]) => at === i)).length, 4, 'those who are gone share one place');
});

test('a long quoted message is parsed once, however often the list changes or its sender is renamed', async () => {
  const { scope, deliver } = inbox();
  let parsed = 0;
  const quotes: any = { t: (_dict: unknown, key: string) => key, dict: {}, safeColor: () => 'red', sealedOnce: () => false, plainSnippet: (text: string) => { parsed++; return text.slice(0, 9); } };
  const { quoteOf } = load(['quoteOf', 'messageSnippet', 'snippetCache'], quotes);
  await deliver('mallory', says('mallory', 'long', 'x'.repeat(1000)));
  const id = own('mallory', 'long');
  for (let i = 0; i < 50; i++) {
    if (i % 10 === 0) await deliver('mallory', { type: 'rename', nick: `Mal${i}` });
    assert.equal(quoteOf(id, new Map(scope.messages.map((msg: any) => [msg.id, msg]))).text, 'x'.repeat(9));
  }
  assert.equal(parsed, 1);
  scope.messages[0].text = 'changed';
  assert.equal(quoteOf(id, new Map([[id, scope.messages[0]]])).text, 'changed');
});
