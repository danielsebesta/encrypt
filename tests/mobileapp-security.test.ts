import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { PANIC_FLAG, beginWipeEpoch, clearRoomPasswordHandoffs, endWipeEpoch, isWipeInProgress, wipeRoomStorage } from '../src/lib/appWipe';
import { saveNotifyPref } from '../src/lib/chatAttention';
import { RETENTION_CHOICES, acceptWeakBoard, roomPasswordOk, weakBoardAccepted } from '../src/lib/chatRoomSettings';
import { forgetPushSubscriptionForRoom, storePushRevocationInfo } from '../src/lib/pushClient';
import { accessChannel, roomSecret } from '../src/lib/roomAccess';
import { genRoomPassphrase } from '../src/lib/roomPassphrase';
import { generateVapidKeys } from '../src/lib/webPush';
import Chat from '../party/chat';

const component = readFileSync(new URL('../src/components/app/MobileApp.svelte', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const script = component.slice(component.indexOf('<script lang="ts">') + '<script lang="ts">'.length, component.indexOf('\n</script>'));
const template = component.slice(component.indexOf('\n</script>'));

/** The source of one function of the component, or of one handler declared inside onMount. */
function block(name: string): string {
  const head = new RegExp(`^( {2}| {4})(?:(?:async )?function ${name}\\(|const ${name} = )`, 'm').exec(script);
  assert.ok(head, `MobileApp.svelte has no ${name}`);
  const rest = script.slice(head.index);
  const end = new RegExp(`^${head[1]}\\};?$`, 'm').exec(rest);
  assert.ok(end, `${name} does not close`);
  return rest.slice(0, end.index + end[0].length).replace(/^ {4}const /, 'var ');
}

const FUNCTIONS = [
  'tabForKind', 'normalizeRoomId', 'labelForRoom', 'withShots', 'pushViewState', 'consumeOverlayGuard', 'endRowInteraction',
  'closeNewRoomSheet', 'closeJoinRoomSheet', 'openNewRoom', 'boardSessionPassword', 'handOffSavedBoard', 'enterRoom', 'openSavedRoom',
  'savedRoomPassword', 'openBoardInvite', 'confirmDelete', 'releaseRoomPush', 'revokeAtRelay', 'handleCreateRoom', 'syncRoomMode',
  'persistRoom', 'noteRoomPassword', 'flushPendingSecrets', 'handleJoinRoom', 'saveLastView', 'showHub', 'endActiveCall', 'showRoom',
  'reopenRoom', 'openLinkedRoom', 'dismissOverlays', 'engageLock', 'tryUnlock', 'wipeLocalSecrets', 'handlePanic',
  'handlePopState', 'onSwMessage',
];

const compiled = transformSync(FUNCTIONS.map(block).join('\n'), { loader: 'ts' }).code;

function memoryStorage(entries: Record<string, string> = {}): Storage {
  const store = new Map(Object.entries(entries));
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
}

const keys = (storage: Storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i)!).sort();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const STRONG = genRoomPassphrase();

type Sandbox = Record<string, any>;

function app(overrides: Sandbox = {}) {
  const session = memoryStorage();
  const local = memoryStorage();
  const calls: string[] = [];
  const toasts: string[] = [];
  const log = (name: string, result?: unknown) => (...args: unknown[]) => {
    calls.push([name, ...args.filter((a) => typeof a === 'string')].join(' '));
    return result;
  };
  const done = (name: string, result?: unknown) => (...args: unknown[]) => Promise.resolve(log(name, result)(...args));
  const history = {
    state: null as any,
    pushState(state: unknown) { this.state = state; calls.push('push'); },
    replaceState(state: unknown) { this.state = state; calls.push('replace'); },
    back: () => { calls.push('back'); },
    go: () => { calls.push('go'); },
  };
  const sandbox: Sandbox = {
    sessionStorage: session,
    localStorage: local,
    window: { history, location: { href: 'https://app.test/app', search: '', host: 'app.test' } },
    document: { querySelector: () => null, activeElement: null },
    URLSearchParams, AbortController, setTimeout, clearTimeout, Promise, Map, Set,

    dict: {}, t: (_: unknown, key: string) => key,
    ready: true, locked: false, lockBusy: false, lockError: '', lockEnabled: true, unlockAbort: null,
    deferredOpen: null, skipNextPop: false, shareKept: false,
    wiping: false, wipeEpoch: 0, wipeIssueOpen: false, wipeIssue: { data: false, push: false },
    activeView: 'hub', activeRoomId: '', activeRoomLabel: '', activeTab: 'chats', searchQuery: '', chatFilter: 'all',
    boardReturnRoom: null, roomEnteredViaPush: false, roomConn: 'connected', roomReconnect: null,
    callRoom: null, roomCallState: { ready: false, joining: false, active: false }, roomHangup: log('hangup'),
    scroller: null, tabScroll: {}, overlayGuard: false, shotsMode: false, rooms: [],
    openOverlays: {}, childOverlay: false, childGuardTimer: undefined, closeChildOverlay: () => false,
    newRoomSheetOpen: false, joinRoomSheetOpen: false, actionsRoom: null, actionTarget: null, lastRowFocus: null,
    rememberOfferOpen: false, rememberOfferDue: false, rememberPasswords: true, pendingClearBoard: null,
    newRoomName: '', newRoomPassword: '', newRoomKind: 'chat', newRoomMode: 'live', newRoomAttempted: false, newRoomWeakOk: false, retentionSeconds: 3600,
    defaultRoomMode: 'live', creatingRoom: false, joiningRoom: false, joinRoomId: '', joinRoomPassword: '', joinAttempted: false,
    reportedModes: new Map(), pendingSecrets: new Map(), savedSecretIds: new Set(),

    RETENTION_CHOICES, acceptWeakBoard, roomPasswordOk, validRoomId: (id: string) => /^[A-Za-z0-9_-]{1,64}$/.test(id),
    prepareLockScreen: () => clearRoomPasswordHandoffs(session),
    clearRoomPasswordHandoffs: () => clearRoomPasswordHandoffs(session),
    unlock: async () => true, warmPasskeyRef: done('warmPasskeyRef'),
    unlockVault: done('unlockVault', true), vaultSessionKey: () => null, revealSecret: async () => null,
    getRoom: done('getRoom', null), saveRoom: done('saveRoom'), renameRoom: done('renameRoom'), touchRoom: done('touchRoom'),
    setRoomMode: done('setRoomMode'), forgetRoom: done('forgetRoom'), loadRooms: done('loadRooms'),
    forgetPushSubscriptionForRoom: (id: string) => forgetPushSubscriptionForRoom(id, local),
    triggerHaptic: () => {}, showToast: (message: string) => { toasts.push(message); }, restoreHubScroll: () => {},
    focusFirstInvalid: log('focusFirstInvalid'), RELAY_REVOKE_TIMEOUT_MS: 2000,
    ...overrides,
  };
  createContext(sandbox);
  runInContext(compiled, sandbox);
  return { s: sandbox, session, local, calls, toasts, history };
}

const writes = (calls: string[]) => calls.filter((c) => /^(touchRoom|saveRoom|renameRoom|setRoomMode|push|unlockVault)\b/.test(c));

test('nothing writes a handoff, stores a room or opens one while locked', async () => {
  const { s, session, calls } = app({ locked: true, newRoomName: 'alpha', newRoomPassword: STRONG, joinRoomId: 'beta', joinRoomPassword: 'secret' });
  await s.openSavedRoom({ id: 'chat:alpha', kind: 'chat', roomId: 'alpha', mode: 'live', label: 'alpha', secret: {} });
  await s.handleCreateRoom();
  s.handleJoinRoom();
  s.openBoardInvite('board', 'secret');
  s.persistRoom('chat', 'alpha', 'alpha');
  s.syncRoomMode('alpha', 'live');
  s.noteRoomPassword('chat', 'alpha', 'secret');
  assert.equal(await s.savedRoomPassword(), null);
  s.saveLastView();
  s.enterRoom('alpha', 'chat', 'alpha');
  await settle();
  assert.deepEqual(keys(session), []);
  assert.deepEqual(writes(calls), []);
  assert.equal(s.localStorage.length, 0);
  assert.equal(s.activeView, 'hub');
});

test('a weak password creates a room in the app only after the user opts out of the rules', async () => {
  for (const kind of ['chat', 'whiteboard'] as const) {
    const refused = app({ newRoomKind: kind, newRoomName: 'alpha', newRoomPassword: 'pizza' });
    await refused.s.handleCreateRoom();
    assert.deepEqual(keys(refused.session), []);
    const empty = app({ newRoomKind: kind, newRoomName: 'alpha', newRoomPassword: '  ', newRoomWeakOk: true });
    await empty.s.handleCreateRoom();
    assert.deepEqual(keys(empty.session), []);
    const { s, session } = app({ newRoomKind: kind, newRoomName: 'alpha', newRoomPassword: 'pizza', newRoomWeakOk: true });
    await s.handleCreateRoom();
    if (kind === 'whiteboard') assert.equal(weakBoardAccepted(session, 'alpha'), true);
    else assert.equal(JSON.parse(session.getItem('chat-room-config')!).weakOk, true);
    assert.equal(s.newRoomWeakOk, false);
  }
});

test('a lock that engages during a passkey prompt stops the saved room from opening', async () => {
  const state = app({ revealSecret: async () => ({ value: 'secret' }) });
  state.s.unlockVault = async () => { state.s.locked = true; return true; };
  await state.s.openSavedRoom({ id: 'whiteboard:alpha', kind: 'whiteboard', roomId: 'alpha', mode: 'live', label: 'alpha', secret: {} });
  assert.deepEqual(keys(state.session), []);
  assert.equal(state.s.activeView, 'hub');
});

test('a password is not flushed to the vault once the lock engages', async () => {
  const state = app({ vaultSessionKey: () => ({}) });
  state.s.pendingSecrets.set('chat:alpha', { kind: 'chat', roomId: 'alpha', password: 'secret' });
  state.s.getRoom = async () => { state.s.locked = true; return null; };
  await state.s.flushPendingSecrets();
  assert.deepEqual(writes(state.calls), []);
  assert.equal(state.s.pendingSecrets.size, 1);
});

test('locking closes the open room, ends its call and brings it back only after unlock', async () => {
  const { s, session, calls } = app({
    activeView: 'room', activeRoomId: 'alpha', activeRoomLabel: 'Alpha', roomEnteredViaPush: true,
    callRoom: { id: 'alpha', label: 'Alpha' }, roomCallState: { ready: true, joining: false, active: true },
  });
  for (const key of ['chat-pw:alpha', 'wb-pw:board', 'chat-password', 'chat-share-password', 'chat-room-config', 'whiteboard-password', 'whiteboard-share-password']) session.setItem(key, 'secret');
  s.engageLock();
  assert.deepEqual(keys(session), []);
  assert.equal(s.locked, true);
  assert.equal(s.activeView, 'hub');
  assert.equal(s.activeRoomId, '');
  assert.equal(s.callRoom, null);
  assert.ok(calls.includes('hangup'));

  s.unlock = async () => false;
  await s.tryUnlock();
  assert.equal(s.activeView, 'hub');

  session.setItem('chat-pw:alpha', 'written by a derivation that outlived the lock');
  s.unlock = async () => true;
  await s.tryUnlock();
  assert.deepEqual(keys(session), []);
  assert.equal(s.activeView, 'room');
  assert.equal(s.activeRoomId, 'alpha');
  assert.equal(s.roomEnteredViaPush, true);
  assert.ok(!calls.includes('push'), 'the history entry of the room is still current');
});

test('an open overlay is closed by the lock without its history step undoing the queued room', async () => {
  const { s, calls, history } = app({ activeView: 'room', activeRoomId: 'alpha', overlayGuard: true, newRoomSheetOpen: true, newRoomPassword: STRONG });
  s.engageLock();
  assert.equal(s.newRoomSheetOpen, false);
  assert.equal(s.newRoomPassword, '');
  assert.ok(calls.includes('back'));
  s.onSwMessage({ data: { type: 'encrypt-open-room', roomId: 'gamma' } });
  history.state = { view: 'hub', tab: 'chats' };
  s.handlePopState({ state: history.state });
  await s.tryUnlock();
  assert.equal(s.activeRoomId, 'gamma');
});

test('a room link opened while locked keeps its password in memory until unlock', async () => {
  const { s, session, calls } = app({ locked: true });
  await s.openLinkedRoom('whiteboard', 'board', 'from-link');
  assert.deepEqual(keys(session), []);
  assert.deepEqual(writes(calls), []);
  assert.equal(s.activeView, 'hub');
  await s.tryUnlock();
  await settle();
  assert.equal(session.getItem('wb-pw:board'), 'from-link');
  assert.equal(s.activeView, 'board');
  assert.equal(s.activeRoomId, 'board');
  assert.ok(calls.includes('push'));
  assert.ok(calls.includes('getRoom chat') || calls.includes('getRoom whiteboard board'), 'the room entry is stored after unlock');
});

test('a saved board that was open gets its password back from the unlocked vault', async () => {
  const { s, session } = app({
    activeView: 'board', activeRoomId: 'board', vaultSessionKey: () => ({}),
    getRoom: async () => ({ secret: {} }), revealSecret: async () => ({ value: 'saved' }),
  });
  s.engageLock();
  assert.deepEqual(keys(session), []);
  await s.tryUnlock();
  await settle();
  assert.equal(session.getItem('wb-pw:board'), 'saved');
  assert.equal(s.activeView, 'board');
});

test('back navigation and notification taps wait for unlock, and only the latest one opens', async () => {
  const { s, calls, history } = app({ locked: true });
  history.state = { view: 'room', roomId: 'beta', kind: 'chat' };
  s.handlePopState({ state: history.state });
  assert.equal(s.activeView, 'hub');
  s.onSwMessage({ data: { type: 'encrypt-open-room', roomId: 'gamma' } });
  assert.equal(s.activeView, 'hub');
  assert.deepEqual(writes(calls), []);
  await s.tryUnlock();
  assert.equal(s.activeRoomId, 'gamma');
  assert.ok(calls.includes('push'));

  const back = app({ locked: true });
  back.s.handlePopState({ state: { view: 'room', roomId: 'beta', kind: 'chat' } });
  await back.s.tryUnlock();
  assert.equal(back.s.activeRoomId, 'beta');
  assert.ok(!back.calls.includes('push'));

  const home = app({ locked: true });
  home.s.handlePopState({ state: { view: 'room', roomId: 'beta', kind: 'chat' } });
  home.s.handlePopState({ state: { view: 'hub', tab: 'chats' } });
  await home.s.tryUnlock();
  assert.equal(home.s.activeView, 'hub');
});

test('a notification for the room that was open when the app locked does not stack a second history entry', async () => {
  const { s, calls, history } = app({ activeView: 'room', activeRoomId: 'alpha' });
  history.state = { view: 'room', roomId: 'alpha', kind: 'chat' };
  s.engageLock();
  s.onSwMessage({ data: { type: 'encrypt-open-room', roomId: 'alpha' } });
  await s.tryUnlock();
  assert.equal(s.activeRoomId, 'alpha');
  assert.ok(!calls.includes('push'));
});

test('the template mounts no room, key panel or upload form behind the lock', () => {
  assert.match(template, /\{#if ready && !locked && mountedRoomId\}/);
  assert.match(template, /\{#if !locked\}\s*<div class="app-wb-wrapper">\s*<Whiteboard\b/);
  assert.match(template, /\{#if !locked \|\| shareKept\}\s*<div class="app-upload-wrapper app-content">\s*<ShareForm\b/);
  assert.match(template, /\{#if keysSheetOpen && !locked\}\s*<KeysPanel\b/);
  assert.match(script, /if \(lockEnabled\) engageLock\(\);\n {4}ready = true;/, 'the lock engages before anything can render');
});

test('a board only ever receives its own password', () => {
  const { s, session } = app();
  session.setItem('wb-pw:a', 'password-of-a');
  session.setItem('whiteboard-password', 'password-of-a');
  session.setItem('whiteboard-share-password', 'password-of-a');
  assert.equal(s.boardSessionPassword('b'), '');
  assert.deepEqual(keys(session), ['wb-pw:a']);
  assert.equal(s.boardSessionPassword('a'), 'password-of-a');
});

test('the app never writes a password under a key that is not scoped to a room', async () => {
  assert.doesNotMatch(script, /setItem\('(?:chat|whiteboard|whiteboard-share)-password'/);
  assert.match(script, /removeItem\('chat-password'\);\n {6}sessionStorage\.removeItem\('chat-share-password'\);[\s\S]*?ready = true;/, 'leftovers are dropped before any room can mount');
  for (const kind of ['chat', 'whiteboard']) {
    const { s, session } = app({ newRoomKind: kind, newRoomName: 'alpha', newRoomPassword: STRONG, revealSecret: async () => ({ value: 'saved' }) });
    await s.handleCreateRoom();
    await s.openSavedRoom({ id: `${kind}:beta`, kind, roomId: 'beta', mode: 'live', label: 'beta', secret: {} });
    s.openBoardInvite('gamma', 'invited');
    const written = keys(session).filter((key) => /password/.test(key));
    assert.deepEqual(written, kind === 'chat' ? ['chat-share-password'] : []);
    const prefix = kind === 'chat' ? 'chat-pw' : 'wb-pw';
    assert.equal(session.getItem(`${prefix}:alpha`), STRONG);
    assert.equal(session.getItem(`${prefix}:beta`), 'saved');
    assert.equal(session.getItem('wb-pw:gamma'), 'invited');
  }
});

test('creating a room in the app needs a password that passes every rule', async () => {
  for (const [name, password] of [['alpha', 'aaaaaaaaaaaaaaaaaaaa'], ['alpha', 'password12345678'], ['harbor', `Harbor-${STRONG}`], ['alpha', 'Short1!']]) {
    const { s, session, calls } = app({ newRoomName: name, newRoomPassword: password });
    await s.handleCreateRoom();
    assert.equal(s.activeView, 'hub', password);
    assert.deepEqual(keys(session), [], password);
    assert.ok(calls.includes('focusFirstInvalid'), password);
  }
  const { s } = app({ newRoomName: 'alpha', newRoomPassword: STRONG });
  await s.handleCreateRoom();
  assert.equal(s.activeView, 'room');
  assert.doesNotMatch(component, /recommended: true/);
});

const pushInfo = { endpoint: 'https://fcm.googleapis.com/fcm/send/device', tag: 'D'.repeat(22) };

async function relay(password: string, roomId: string) {
  const { token, channel } = await roomSecret(password, roomId, 'chat');
  assert.equal(await accessChannel(token), channel);
  const vapid = await generateVapidKeys();
  const rooms = new Map<string, ReturnType<typeof open>>();
  function open(name: string) {
    const connections: any[] = [];
    const stored = new Map<string, unknown>();
    const host = {
      name,
      env: { VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey },
      getConnections: () => connections.values(),
      storage: {
        get: async (key: string) => stored.get(key), put: async (key: string, value: unknown) => { stored.set(key, value); },
        delete: async (key: string) => stored.delete(key), list: async () => new Map(), deleteAll: async () => stored.clear(),
        setAlarm: async () => {}, deleteAlarm: async () => {},
      },
    } as any;
    const server = new Chat(host);
    const connect = (receive: (message: string) => void = () => {}) => {
      const conn = {
        id: crypto.randomUUID(), state: null as unknown,
        setState(value: unknown) { this.state = value; }, send: receive, close() {},
      };
      connections.push(conn);
      server.onConnect(conn);
      return {
        send: (message: unknown) => server.onMessage(typeof message === 'string' ? message : JSON.stringify(message), conn),
        leave: () => { connections.splice(connections.indexOf(conn), 1); server.onClose(conn); },
      };
    };
    return { stored, connect };
  }
  const at = (name: string) => rooms.get(name) ?? rooms.set(name, open(name)).get(name)!;
  class Socket {
    private listeners: ((event: { data: string }) => void)[] = [];
    private link;
    constructor({ room }: { room: string }) {
      this.link = at(room).connect((data) => queueMicrotask(() => this.listeners.forEach((listener) => listener({ data }))));
    }
    addEventListener(_: string, listener: (event: { data: string }) => void) { this.listeners.push(listener); }
    send(message: string) { void this.link.send(message); }
    close() { this.link.leave(); }
  }
  const member = at(channel).connect();
  await member.send({ type: 'join', token, config: { mode: 'live', authMode: 'password', createdAt: 1, v: 3 } });
  await member.send({ type: 'push-subscribe', endpoint: pushInfo.endpoint, tag: pushInfo.tag });
  member.leave();
  const targets = () => (at(channel).stored.get('push-endpoints') as unknown[] | undefined) ?? [];
  assert.equal(targets().length, 1);
  return { Socket, targets, rooms, channel };
}

async function forget(options: { saved: string | null; otherRoom?: boolean }) {
  const server = await relay(STRONG, 'alpha');
  const state = app({
    PartySocket: server.Socket, roomSecret,
    revealSecret: async () => (options.saved ? { value: options.saved } : null),
    actionTarget: { id: 'chat:alpha', kind: 'chat', roomId: 'alpha' },
    callRoom: { id: 'alpha', label: 'alpha' },
  });
  if (options.otherRoom !== false) {
    saveNotifyPref(state.local, 'other', true);
    state.local.setItem('encrypt.click:chat-push-tag:other', 'O'.repeat(22));
  }
  storePushRevocationInfo('alpha', pushInfo, state.local);
  state.s.pendingSecrets.set('chat:alpha', { kind: 'chat', roomId: 'alpha', password: STRONG });
  await state.s.confirmDelete();
  return { ...state, server };
}

async function until(done: () => boolean) {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
}

test('forgetting a room withdraws its wake registration at the relay', async () => {
  const { s, server, calls, toasts } = await forget({ saved: STRONG });
  await until(() => server.targets().length === 0);
  await settle();
  assert.deepEqual(server.targets(), []);
  assert.deepEqual(toasts, ['app.row.removed']);
  assert.ok(calls.includes('forgetRoom'));
  assert.ok(calls.includes('hangup'));
  assert.equal(s.callRoom, null);
  assert.equal(s.pendingSecrets.size, 0);
});

test('forgetting a room says so when its relay could not be told', async () => {
  const unknown = await forget({ saved: null });
  await until(() => unknown.toasts.length > 1);
  assert.deepEqual(unknown.toasts, ['app.row.removed', 'app.row.removedPushLeft']);
  assert.equal(unknown.server.targets().length, 1);

  const stale = await forget({ saved: 'a-password-the-room-no-longer-uses' });
  await until(() => stale.toasts.length > 1);
  assert.deepEqual(stale.toasts, ['app.row.removed', 'app.row.removedPushLeft']);
  assert.equal(stale.server.targets().length, 1);
  for (const [name, room] of stale.server.rooms) {
    if (name !== stale.server.channel) assert.equal(room.stored.size, 0, 'a wrong password must not create a room');
  }

  const dropped = await forget({ saved: null, otherRoom: false });
  await settle();
  assert.deepEqual(dropped.toasts, ['app.row.removed'], 'the browser subscription itself was dropped');
});

type Wipe = { push?: () => Promise<boolean>; unconfirmed?: string[]; vault?: () => Promise<unknown> };

function wipe({ push = async () => true, unconfirmed = [], vault = async () => {} }: Wipe = {}) {
  const order: string[] = [];
  const ok = async () => {};
  const state = app({
    PANIC_FLAG, panicDialogOpen: true, overlayGuard: true, activeTab: 'settings',
    beginWipeEpoch, endWipeEpoch: () => { order.push('endWipeEpoch'); assert.equal(state.local.getItem(PANIC_FLAG), null); endWipeEpoch(); },
    suppressLocalBoards: () => order.push('suppress'), allowLocalBoards: () => order.push('allow'),
    forgetPushRooms: push, forgetEverything: vault, forgetChatIdentity: ok, forgetSharePasswords: ok, forgetLocalBoards: ok,
    forgetIdentity: ok, forgetContacts: ok, clearUserContentCaches: ok, unconfirmedIdbDeletions: () => unconfirmed,
    renewDeviceMark: () => order.push(state.local.getItem(PANIC_FLAG) ? 'mark' : 'mark again'), resetRememberPasswords: () => {}, clearLock: () => order.push('clearLock'),
  });
  state.s.wipeRoomStorage = () => { order.push('wipeSecrets'); wipeRoomStorage(state.local, state.session); };
  state.session.setItem('chat-pw:alpha', 'secret');
  return { ...state, order };
}

test('a confirmed panic wipe reports success and ends the wipe last', async () => {
  const { s, order, toasts, session, calls } = wipe();
  await s.handlePanic();
  assert.deepEqual(toasts, ['app.settings.wipeDone']);
  assert.equal(s.wipeIssueOpen, false);
  assert.deepEqual(order, ['suppress', 'mark', 'clearLock', 'wipeSecrets', 'mark again', 'allow', 'endWipeEpoch']);
  assert.deepEqual(keys(session), []);
  assert.equal(isWipeInProgress(), false);
  assert.equal(s.wiping, false);
  assert.ok(calls.includes('back'));
});

test('the wipe is marked in progress while data is being erased', async () => {
  let during = false;
  const { s } = wipe({ vault: async () => { during = isWipeInProgress(); } });
  await s.handlePanic();
  assert.equal(during, true);
});

test('the panic wipe never claims success it could not confirm, and still clears local secrets', async () => {
  const cases: [string, Wipe, { data: boolean; push: boolean }][] = [
    ['blocked database', { unconfirmed: ['encrypt.click:room-vault'] }, { data: true, push: false }],
    ['deletion that throws', { vault: async () => { throw new Error('boom'); } }, { data: true, push: false }],
    ['deletion that throws at once', { vault: () => { throw new Error('boom'); } }, { data: true, push: true }],
    ['push still subscribed', { push: async () => false }, { data: false, push: true }],
    ['push cleanup that fails', { push: async () => { throw new Error('boom'); } }, { data: false, push: true }],
  ];
  for (const [name, setup, issue] of cases) {
    const { s, order, toasts, session, calls } = wipe(setup);
    await s.handlePanic();
    assert.deepEqual(toasts, [], name);
    assert.equal(s.wipeIssueOpen, true, name);
    assert.deepEqual({ ...s.wipeIssue }, issue, name);
    assert.deepEqual(order.slice(-4), ['wipeSecrets', 'mark again', 'allow', 'endWipeEpoch'], name);
    assert.deepEqual(keys(session), [], name);
    assert.equal(s.wiping, false, name);
    assert.equal(isWipeInProgress(), false, name);
    assert.ok(!calls.includes('back'), `${name}: the dialog takes over the history entry`);
  }
});
