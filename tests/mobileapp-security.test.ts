import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { PANIC_FLAG, beginWipeEpoch, clearRoomPasswordHandoffs, endWipeEpoch, isWipeInProgress, wipeRoomStorage } from '../src/lib/appWipe';
import { RETENTION_CHOICES, acceptWeakBoard, roomPasswordOk, weakBoardAccepted } from '../src/lib/chatRoomSettings';
import { dropPasswordFromLink, handOffPassword, passwordFromLink, vouchForPassword } from '../src/lib/roomVault';
import { genRoomPassphrase } from '../src/lib/roomPassphrase';
import { readInvite } from '../src/lib/inviteLink';
import { withRoomKey } from '../src/lib/roomLinkKey';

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
  'tabForKind', 'normalizeRoomId', 'labelForRoom', 'withShots', 'markForgotten', 'withoutForgottenMark', 'leaveForgottenEntry', 'pushEntry', 'guardHasLeft', 'pushOverlayGuard', 'pushViewState', 'consumeOverlayGuard', 'endRowInteraction',
  'closeNewRoomSheet', 'closeJoinRoomSheet', 'dismissRemember', 'dropNames', 'expectConn', 'forgetConn', 'openNewRoom', 'boardSessionPassword', 'handOffSavedBoard', 'enterRoom', 'openSavedRoom',
  'savedRoomPassword', 'openBoardInvite', 'confirmDelete', 'handleCreateRoom', 'syncRoomMode',
  'persistRoom', 'noteRoomPassword', 'noteForgotten', 'noteSavedAgain', 'flushPendingSecrets', 'takeInvite', 'handleJoinRoom', 'saveLastView', 'showHub', 'endActiveCall', 'showRoom',
  'reopenRoom', 'openLinkedRoom', 'dismissOverlays', 'engageLock', 'tryUnlock', 'wipeLocalSecrets', 'handlePanic',
  'handlePopState', 'onSwMessage', 'onWipedElsewhere',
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
    url: '?room=alpha&kind=chat',
    pushState(state: unknown) { this.state = state; calls.push('push'); },
    replaceState(state: unknown, _: string, url: string) { this.state = state; this.url = url; calls.push('replace'); },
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
    boardReturnRoom: null, roomEnteredViaPush: false, chatConn: 'connected', chatReconnect: null, boardConn: 'connected', boardReconnect: null,
    callRoom: null, roomCallState: { ready: false, joining: false, active: false }, roomHangup: log('hangup'),
    scroller: null, tabScroll: {}, overlayGuard: false, guardLeaving: false, entryAfterBack: null, shotsMode: false, rooms: [],
    openOverlays: {}, childOverlay: false, childGuardTimer: undefined, closeChildOverlay: () => false, keysSheetOpen: false, leaveHeldView: () => false, dropUploadCheck: () => {},
    newRoomSheetOpen: false, joinRoomSheetOpen: false, actionsRoom: null, actionTarget: null, lastRowFocus: null,
    removing: null, renameValue: '', rememberNeedsConfirm: false, vaultExportWeakOk: false, rememberOfferOpen: false, rememberOfferDue: false, rememberPasswords: true, pendingClearBoard: null,
    newRoomName: '', newRoomPassword: '', newRoomKind: 'chat', newRoomMode: 'live', newRoomAttempted: false, newRoomWeakOk: false, retentionSeconds: 3600,
    defaultRoomMode: 'live', creatingRoom: false, joiningRoom: false, joinRoomId: '', joinRoomPassword: '', joinAttempted: false, joinInvite: null, joinElsewhere: false, joinCard: null, platform: 'material', readInvite, pulse: () => {},
    reportedModes: new Map(), pendingSecrets: new Map(), savedSecretIds: new Set(),

    forgottenRooms: new Set(), tick: async () => {},
    handOffPassword: (kind: 'chat', id: string, password: string) => handOffPassword(kind, id, password, session),
    vouchForPassword: (kind: 'chat', id: string) => vouchForPassword(kind, id, session),
    passwordFromLink: (kind: 'chat', id: string) => passwordFromLink(kind, id, session),
    dropPasswordFromLink: (kind: 'chat', id: string) => dropPasswordFromLink(kind, id, session),
    // As in the vault: the mark goes up at once and comes down when no room of that name is saved.
    notePasswordFromLink: async (kind: string, id: string, password: string) => {
      if (session.getItem(`${kind === 'chat' ? 'chat-pw' : 'wb-pw'}:${id}`) === password) return;
      session.setItem(`room-link:${kind}:${id}`, '1');
      if (!(await sandbox.getRoom(kind, id))) session.removeItem(`room-link:${kind}:${id}`);
    },
    RETENTION_CHOICES, acceptWeakBoard, roomPasswordOk, validRoomId: (id: string) => /^[A-Za-z0-9_-]{1,64}$/.test(id),
    prepareLockScreen: () => clearRoomPasswordHandoffs(session),
    clearRoomPasswordHandoffs: () => clearRoomPasswordHandoffs(session),
    unlock: async () => true, warmPasskeyRef: done('warmPasskeyRef'),
    unlockVault: done('unlockVault', true), vaultSessionKey: () => null, revealSecret: async () => null,
    getRoom: done('getRoom', null), saveRoom: done('saveRoom'), renameRoom: done('renameRoom'), touchRoom: done('touchRoom'),
    setRoomMode: done('setRoomMode'), forgetRoom: done('forgetRoom', { pushEnded: Promise.resolve(true) }), loadRooms: done('loadRooms'),
    isWipeInProgress: () => isWipeInProgress(local),
    triggerHaptic: () => {}, showToast: (message: string) => { toasts.push(message); }, restoreHubScroll: () => {},
    focusFirstInvalid: log('focusFirstInvalid'), LAST_VIEW_KEY: 'encrypt.click:chat-last-view',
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
  await s.openBoardInvite('board', 'secret');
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
  for (const key of ['chat-pw:alpha', 'wb-pw:board', 'room-link:chat:alpha', 'chat-room-config', 'whiteboard-share']) session.setItem(key, 'secret');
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
  assert.equal(s.boardSessionPassword('b'), '');
  assert.deepEqual(keys(session), ['wb-pw:a']);
  assert.equal(s.boardSessionPassword('a'), 'password-of-a');
});

test('the app never writes a password under a key that is not scoped to a room', async () => {
  assert.doesNotMatch(script, /setItem\('(?:chat|whiteboard|whiteboard-share)-password'/);
  for (const kind of ['chat', 'whiteboard']) {
    const { s, session } = app({ newRoomKind: kind, newRoomName: 'alpha', newRoomPassword: STRONG, revealSecret: async () => ({ value: 'saved' }) });
    await s.handleCreateRoom();
    await s.openSavedRoom({ id: `${kind}:beta`, kind, roomId: 'beta', mode: 'live', label: 'beta', secret: {} });
    await s.openBoardInvite('gamma', 'invited');
    const written = keys(session).filter((key) => /password/.test(key));
    assert.deepEqual(written, []);
    if (kind === 'chat') assert.equal(JSON.parse(session.getItem('chat-room-config')!).room, 'beta', 'the settings name their room');
    const prefix = kind === 'chat' ? 'chat-pw' : 'wb-pw';
    assert.equal(session.getItem(`${prefix}:alpha`), STRONG);
    assert.equal(session.getItem(`${prefix}:beta`), 'saved');
    assert.equal(session.getItem('wb-pw:gamma'), 'invited');
  }
});

test('a board invite never replaces the password or borrows the name of a board that is already saved', async () => {
  const saved = { id: 'whiteboard:gamma', kind: 'whiteboard', roomId: 'gamma', label: 'Mine', secret: {} };
  const open = async (held: string | null, vault: string | null) => {
    const state = app({ activeView: 'room', activeRoomId: 'alpha', rooms: [saved], getRoom: async () => saved, revealSecret: async () => (vault ? { value: vault } : null) });
    if (held) state.session.setItem('wb-pw:gamma', held);
    await state.s.openBoardInvite('gamma', 'invited');
    await settle();
    return state;
  };
  for (const [held, vault] of [['mine', null], [null, 'mine'], ['mine', 'invited']] as const) {
    const { s, session, toasts } = await open(held, vault);
    assert.equal(session.getItem('wb-pw:gamma'), held);
    assert.equal(s.activeView, 'room');
    assert.deepEqual(toasts, ['app.boardInviteTaken']);
  }
  const same = await open('invited', null);
  assert.deepEqual([same.s.activeView, same.s.activeRoomLabel], ['board', 'Mine']);

  const proven = await open(null, 'invited');
  proven.s.showRoom({ kind: 'whiteboard', roomId: 'gamma', label: '', viaPush: true });
  assert.equal(proven.s.activeRoomLabel, 'Mine');

  const unknown = await open(null, null);
  assert.deepEqual([unknown.s.activeView, unknown.s.activeRoomLabel], ['board', 'gamma'], 'the saved name is not shown for a board that may be another one');
  unknown.s.noteRoomPassword('whiteboard', 'gamma', 'invited');
  assert.equal(unknown.s.pendingSecrets.size, 0, 'and its password is not saved into the entry');
  await unknown.s.openSavedRoom({ ...saved, secret: undefined });
  assert.equal(unknown.session.getItem('wb-pw:gamma'), null, 'the saved board asks for its own password');
});

/** Like a browser: back() lands a moment after it is called, on the entry below the one that is there by then. */
function realHistory() {
  const entries: any[] = [{ view: 'hub', tab: 'chats' }];
  let at = 0;
  const history = {
    get state() { return entries[at]; },
    get entries() { return entries; },
    pushState(state: unknown) { entries.splice(++at, entries.length, state); },
    replaceState(state: unknown) { entries[at] = state; },
    back() { this.go(-1); },
    go(steps: number) { setTimeout(() => { at = Math.max(0, at + steps); history.onpop({ state: entries[at] }); }, 5); },
    onpop: (_: { state: unknown }) => {},
  };
  return history;
}
const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a board made from the sheet of a chat stays open while the step back of the sheet is still on its way', async () => {
  const history = realHistory();
  const { s } = app();
  s.window.history = history;
  history.onpop = s.handlePopState;
  s.enterRoom('alpha', 'chat', 'alpha');
  s.pushOverlayGuard();
  s.consumeOverlayGuard();
  await s.openBoardInvite('sunny-pier-24', 'secret');
  await later(20);
  assert.equal(s.activeView, 'board');
  assert.equal(s.activeRoomId, 'sunny-pier-24');
  assert.deepEqual(history.entries.map((entry: any) => `${entry.view} ${entry.roomId ?? ''}`.trim()), ['hub', 'room alpha', 'board sunny-pier-24']);
  history.back();
  await later(20);
  assert.equal(s.activeView, 'room', 'back leads to the chat');
  history.back();
  await later(20);
  assert.equal(s.activeView, 'hub');
});

test('a sheet that opens while another one is stepping back gets its own step, and gives it back', async () => {
  const history = realHistory();
  const { s } = app();
  s.window.history = history;
  history.onpop = s.handlePopState;
  s.pushOverlayGuard();
  s.consumeOverlayGuard();
  s.pushOverlayGuard();
  await later(20);
  assert.equal(history.entries.length, 2);
  assert.equal(s.overlayGuard, true);
  s.consumeOverlayGuard();
  s.pushOverlayGuard();
  s.consumeOverlayGuard();
  await later(20);
  assert.equal(history.state.overlay, undefined, 'a guard that was dropped before it was written leaves nothing behind');
  assert.equal(s.overlayGuard, false);
});

test('a pasted invite opens the room it names under its own password, and never stands in the field', async () => {
  const { s, session } = app({ joinRoomSheetOpen: true });
  s.window.location.host = 'app.test';
  assert.equal(s.takeInvite(withRoomKey('https://app.test/chat/sunny-pier-24', 'from link')), true);
  assert.equal(s.joinRoomId + s.joinRoomPassword, '');
  s.handleJoinRoom();
  await settle();
  assert.equal(session.getItem('chat-pw:sunny-pier-24'), 'from link');
  assert.equal(s.activeRoomId, 'sunny-pier-24');
  assert.equal(s.joinInvite, null, 'the sheet lets go of the password');

  const other = app({ joinRoomSheetOpen: true });
  other.s.window.location.host = 'app.test';
  other.s.takeInvite(withRoomKey('https://elsewhere.test/chat/sunny-pier-24', 'theirs'));
  assert.equal(other.s.joinRoomId, 'https://elsewhere.test/chat/sunny-pier-24');
  other.s.handleJoinRoom();
  assert.deepEqual(keys(other.session), [], 'a link to another site opens nothing here');
  assert.equal(other.s.activeView, 'hub');
});

test('a second tap or a lock while the saved boards are checked opens nothing', async () => {
  for (const change of [{ locked: true }, { activeRoomId: 'beta' }]) {
    const { s, session } = app({ activeView: 'room', activeRoomId: 'alpha' });
    const opening = s.openBoardInvite('gamma', 'invited');
    Object.assign(s, change);
    await opening;
    assert.equal(s.activeView, 'room');
    assert.deepEqual(keys(session), []);
  }
});

test('a link password stays out of a saved room that only shares the name', async () => {
  const saved = { id: 'chat:team', kind: 'chat', roomId: 'team', mode: 'live', label: 'Team' };
  const { s, session } = app({ rooms: [saved], getRoom: async () => saved, vaultSessionKey: () => ({}) });
  session.setItem('chat-room-config', JSON.stringify({ room: 'team', created: true }));
  await s.openLinkedRoom('chat', 'team', 'of-the-link');
  await settle();
  assert.equal(session.getItem('chat-pw:team'), 'of-the-link');
  assert.equal(session.getItem('chat-room-config'), null, 'settings from before the link are dropped');
  s.noteRoomPassword('chat', 'team', 'of-the-link');
  assert.equal(s.pendingSecrets.size, 0);
  s.showHub();
  s.onSwMessage({ data: { type: 'encrypt-open-room', roomId: 'team' } });
  assert.equal(session.getItem('chat-pw:team'), null);

  await s.openLinkedRoom('chat', 'team', 'of-the-link');
  await s.openSavedRoom(saved);
  assert.equal(session.getItem('chat-pw:team'), null);

  const fresh = app({ vaultSessionKey: () => null });
  await fresh.s.openLinkedRoom('chat', 'team', 'of-the-link');
  await settle();
  await fresh.s.openSavedRoom(saved);
  assert.equal(fresh.session.getItem('chat-pw:team'), 'of-the-link', 'a room saved from the link keeps its password');
});

test('Back empties every sheet it closes, and neither a lock nor a wipe leaves the name of a room behind', () => {
  let dropped = 0;
  const { s } = app({ dropUploadCheck: () => { dropped++; } });
  const secrets = () => Object.assign(s, {
    joinRoomSheetOpen: true, joinRoomPassword: 'typed', joinInvite: { kind: 'chat', roomId: 'a', password: 'of the link' }, newRoomPassword: 'typed too', vaultExportPw: 'third',
    removing: { label: 'secret club' }, renameValue: 'secret club',
  });
  secrets();
  s.handlePopState({ state: { view: 'hub', tab: 'chats' } });
  assert.deepEqual([s.joinRoomSheetOpen, s.joinRoomPassword, s.joinInvite, s.newRoomPassword, s.vaultExportPw], [false, '', null, '', '']);
  secrets();
  dropped = 0;
  s.activeTab = 'files';
  s.engageLock();
  assert.equal(dropped, 0, 'a share that stays under the lock keeps its check');
  s.activeTab = 'chats';
  s.engageLock();
  assert.equal(dropped, 1);
  assert.deepEqual([s.removing, s.renameValue], [null, '']);
  secrets();
  s.wipeLocalSecrets(false);
  assert.equal(dropped, 2, 'nothing goes out after a wipe');
  assert.deepEqual([s.removing, s.renameValue], [null, '']);
});

test('Back leaves a question inside the key sheet before the sheet itself', () => {
  let asking = true;
  const { s, calls } = app({ activeTab: 'settings', keysSheetOpen: true, overlayGuard: true, leaveHeldView: () => asking });
  s.handlePopState({ state: { view: 'hub', tab: 'settings' } });
  assert.deepEqual([s.keysSheetOpen, s.overlayGuard, calls.filter((c) => c === 'push').length], [true, true, 1]);
  asking = false;
  s.handlePopState({ state: { view: 'hub', tab: 'settings' } });
  assert.deepEqual([s.keysSheetOpen, s.overlayGuard], [false, false]);
});

test('a board opened from the list keeps a running call, another chat ends it', () => {
  const call = { id: 'talk', label: 'Talk' };
  const { s } = app({ callRoom: call, roomCallState: { ready: true, joining: false, active: true } });
  s.enterRoom('board-1', 'whiteboard');
  assert.deepEqual([s.callRoom, s.roomCallState.active, s.chatConn, s.boardConn], [call, true, 'connected', 'loading']);
  s.enterRoom('other', 'chat');
  assert.deepEqual([s.callRoom, s.roomCallState.active], [null, false]);
});

test('a chat behind a board and the board keep their own connection state', async () => {
  const { s } = app({ activeView: 'room', activeRoomId: 'talk', callRoom: { id: 'talk' }, chatConn: 'connected' });
  await s.openBoardInvite('board-1', STRONG);
  assert.deepEqual([s.chatConn, s.boardConn], ['connected', 'loading']);
  s.showHub();
  assert.deepEqual([s.chatConn, s.boardConn], ['connected', 'connected']);
  s.chatConn = 'connecting';
  s.showHub();
  assert.equal(s.chatConn, 'connecting', 'the chat of a running call reports only changes');
  const source = readFileSync(new URL('../src/components/tools/Whiteboard.svelte', import.meta.url), 'utf8');
  assert.match(source, /: connected && verified\s+\? 'connected'/, 'an open socket is not an open board');
});

test('a room behind the password of a link never appears under the label of the saved room of that name', async () => {
  for (const kind of ['chat', 'whiteboard'] as const) {
    const saved = { id: `${kind}:team`, kind, roomId: 'team', mode: 'live', label: 'My family' };
    const { s, history, session } = app({ rooms: [saved], getRoom: async () => saved });
    await s.openLinkedRoom(kind, 'team', 'of-the-link');
    await settle();
    assert.equal(s.activeRoomLabel, 'team');
    assert.equal(history.state.label, 'team');
    s.handlePopState({ state: history.state });
    assert.equal(s.activeRoomLabel, 'team', 'closing an overlay does not bring the saved label in');
    await s.openLinkedRoom(kind, 'team', null);
    assert.equal(s.activeRoomLabel, 'team', 'nor does a reload, which has no password in the address any more');
    s.activeRoomLabel = '';
    assert.equal(s.labelForRoom('team', '', kind), 'team');

    await s.openSavedRoom(saved);
    assert.equal(s.activeRoomLabel, 'My family');
    handOffPassword(kind, 'team', 'my own', session);
    await s.openLinkedRoom(kind, 'team', 'my own');
    assert.equal(s.activeRoomLabel, 'My family', 'a link with the password this tab already uses for the room is the same room');
  }
});

test('the password of a room forgotten while it is open is not saved when it is confirmed later', async () => {
  for (const kind of ['chat', 'whiteboard'] as const) {
    const { s, calls } = app({ vaultSessionKey: () => ({}) });
    s.enterRoom('alpha', kind, 'alpha', false);
    s.noteForgotten(kind, 'alpha');
    calls.length = 0;
    s.noteRoomPassword(kind, 'alpha', STRONG);
    s.persistRoom(kind, 'alpha', 'alpha');
    await settle();
    assert.equal(s.pendingSecrets.size, 0);
    assert.deepEqual(writes(calls), []);
    s.vaultSessionKey = () => null;
    s.noteRoomPassword(kind, 'alpha', STRONG);
    assert.deepEqual([s.pendingSecrets.size, s.rememberOfferDue], [0, false], 'nor is the user asked to remember it');
    s.vaultSessionKey = () => ({});

    await s.openBoardInvite('gamma', 'invited');
    s.noteForgotten('whiteboard', 'gamma');
    s.handlePopState({ state: { view: kind === 'chat' ? 'room' : 'board', roomId: 'alpha', kind } });
    calls.length = 0;
    s.noteRoomPassword(kind, 'alpha', STRONG);
    await settle();
    assert.deepEqual(writes(calls), [], 'forgetting a second room does not lift the first');

    s.enterRoom('alpha', kind, 'alpha', false);
    s.noteRoomPassword(kind, 'alpha', STRONG);
    await settle();
    assert.ok(calls.includes('saveRoom'), 'a room the user opens anew is remembered as before');
  }
});

test('a room forgotten while its password is being stored does not stay saved', async () => {
  let stored = false;
  const state = app({ vaultSessionKey: () => ({}) });
  Object.assign(state.s, {
    getRoom: async () => (stored ? { id: 'chat:alpha' } : null),
    saveRoom: async () => { state.s.noteForgotten('chat', 'alpha'); stored = true; },
    forgetRoom: async () => { stored = false; },
  });
  state.s.noteRoomPassword('chat', 'alpha', STRONG);
  await settle();
  assert.equal(stored, false);

  const early = app({ vaultSessionKey: () => ({}) });
  early.s.getRoom = async () => { early.s.noteForgotten('chat', 'alpha'); return null; };
  early.s.noteRoomPassword('chat', 'alpha', STRONG);
  await settle();
  assert.deepEqual(writes(early.calls), []);
});

test('reloading while a forgotten room is still open lands on the list', () => {
  for (const kind of ['chat', 'whiteboard'] as const) {
    const tab = kind === 'chat' ? 'chats' : 'boards';
    const reload = (history: { state: any; url: string }) => {
      const next = app();
      next.history.state = structuredClone(history.state);
      return { left: next.s.leaveForgottenEntry(), url: next.history.url, state: next.history.state };
    };
    const { s, history } = app();
    s.enterRoom('alpha', kind, 'alpha', false);
    const before = history.state;
    assert.equal(reload(history).left, null, 'a room that is not forgotten opens again');

    s.pushOverlayGuard();
    s.noteForgotten(kind, 'alpha');
    assert.equal(reload(history).left, tab, 'from the entry of an open menu');
    history.state = before;
    s.handlePopState({ state: before });
    assert.equal(s.activeRoomId, 'alpha', 'the room itself stays open');
    s.pushOverlayGuard();
    assert.equal(reload(history).left, tab);
    history.state = { ...before, overlay: true };
    s.handlePopState({ state: history.state });
    assert.equal(history.state.overlay, false);
    const { left, url, state } = reload(history);
    assert.deepEqual([left, url], [tab, `?tab=${tab}`]);
    assert.doesNotMatch(JSON.stringify(state), /alpha/);
  }
  assert.match(script, /const forgottenTab = leaveForgottenEntry\(\);\n {4}if \(forgottenTab\) \{\n {6}roomParam = null;/);
});

test('a room forgotten while it is open is neither saved again nor reopened later', () => {
  const { s, local } = app({ activeView: 'room', activeRoomId: 'alpha' });
  s.pendingSecrets.set('chat:alpha', {});
  s.noteForgotten('chat', 'alpha');
  assert.equal(s.pendingSecrets.size, 0);
  s.saveLastView();
  assert.doesNotMatch(local.getItem('encrypt.click:chat-last-view')!, /alpha/);
});

test('a forgotten room that is saved again from its own menu is remembered as before', async () => {
  for (const kind of ['chat', 'whiteboard'] as const) {
    const lastView = () => JSON.parse(local.getItem('encrypt.click:chat-last-view')!);
    const { s, history, local, calls } = app({ vaultSessionKey: () => ({}) });
    s.enterRoom('alpha', kind, 'alpha', false);
    s.pushOverlayGuard();
    s.noteForgotten(kind, 'alpha');
    s.saveLastView();
    assert.equal(lastView().room, undefined);
    s.handlePopState({ state: { view: kind === 'chat' ? 'room' : 'board', roomId: 'alpha', kind } });
    const below = history.state;
    assert.equal(below.forgotten, true);

    s.pushOverlayGuard();
    calls.length = 0;
    s.loadRooms = async () => { calls.push('loadRooms'); s.rooms = [{ id: `${kind}:alpha`, kind, roomId: 'alpha' }]; };
    s.noteSavedAgain(kind, 'alpha');
    assert.ok(calls.includes('loadRooms'));
    assert.equal('forgotten' in history.state, false);
    assert.deepEqual([history.state.overlay, history.state.roomId], [true, 'alpha']);
    assert.equal(lastView().room, 'alpha');

    history.state = below;
    s.handlePopState({ state: below });
    assert.equal('forgotten' in history.state, false, 'nor does the entry under the menu send a reload to the list');
    assert.equal(s.leaveForgottenEntry(), null);

    s.noteRoomPassword(kind, 'alpha', STRONG);
    await settle();
    assert.ok(calls.includes('saveRoom'));
  }
  assert.match(template, /<ChatRoom\s[^]*?onRoomSaved=\{\(\) => noteSavedAgain\('chat', mountedRoomId\)\}/);
  assert.match(template, /<Whiteboard\s[^]*?onRoomSaved=\{\(\) => noteSavedAgain\('whiteboard', activeRoomId\)\}/);
});

test('saving one room leaves the mark of another forgotten one alone', () => {
  const { s, history } = app();
  s.enterRoom('alpha', 'chat', 'alpha', false);
  const open = history.state;
  s.noteSavedAgain('chat', 'alpha');
  assert.equal(history.state, open, 'a room that was never forgotten keeps its entry');
  s.noteForgotten('chat', 'alpha');
  s.noteSavedAgain('chat', 'beta');
  s.noteSavedAgain('whiteboard', 'alpha');
  assert.equal(history.state.forgotten, true);
  assert.equal(s.forgottenRooms.has('chat:alpha'), true);

  const reloaded = app();
  reloaded.history.state = history.state;
  reloaded.s.handlePopState({ state: history.state });
  assert.equal(reloaded.history.state.forgotten, true, 'a later page keeps the mark of a room that is not saved');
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

test('removing a chat ends its call and says so when its notifications could not be stopped', async () => {
  for (const [ended, expected] of [[true, ['app.row.removed']], [false, ['app.row.removed', 'app.row.removedPushLeft']]] as const) {
    const { s, calls, toasts } = app({
      actionTarget: { id: 'chat:alpha', kind: 'chat', roomId: 'alpha' }, callRoom: { id: 'alpha', label: 'alpha' },
      forgetRoom: async () => { assert.ok(calls.includes('hangup'), 'a mounted room would register again'); return { pushEnded: Promise.resolve(ended) }; },
    });
    s.pendingSecrets.set('chat:alpha', { kind: 'chat', roomId: 'alpha', password: STRONG });
    await s.confirmDelete();
    await settle();
    assert.deepEqual(toasts, expected);
    assert.equal(s.callRoom, null);
    assert.equal(s.pendingSecrets.size, 0);
  }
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

function wipedElsewhere(overrides: Sandbox = {}) {
  let boards = 0;
  const state = app({
    activeView: 'room', activeRoomId: 'alpha', activeRoomLabel: 'Alpha', rooms: [{ id: 'chat:alpha' }], keysSheetOpen: true,
    suppressLocalBoards: () => {}, lockVaultSession: () => {}, forgetLocalBoards: async () => { boards++; },
    clearLock: () => state.local.removeItem('encrypt-app-lock'), resetRememberPasswords: () => state.local.removeItem('encrypt-app-remember'),
    ...overrides,
  });
  state.s.wipeRoomStorage = (local: Storage | null, session: Storage) => wipeRoomStorage(local, session);
  for (const key of ['encrypt-app-lock', 'encrypt-app-remember', 'encrypt.click:chat-trust:new', 'encrypt.click:nick:new']) state.local.setItem(key, 'x');
  state.session.setItem('chat-pw:alpha', 'secret');
  return { ...state, boards: () => boards };
}

test('a window that had a room open while another one wiped the device reloads without that room', async () => {
  for (const stage of ['running', 'finished']) {
    const { s, history, session, calls } = wipedElsewhere();
    await s.onWipedElsewhere(stage);
    s.saveLastView();
    assert.equal(history.url, '?tab=chats', stage);
    assert.doesNotMatch(JSON.stringify(history.state), /alpha/);
    assert.equal(s.activeView, 'hub');
    assert.equal(s.rooms.length, 0);
    assert.deepEqual(keys(session), []);
    assert.equal(s.localStorage.getItem('encrypt.click:chat-last-view'), null);
    assert.ok(!calls.includes('back'), 'no pending history step can bring the room back');
  }
});

test('shared storage is cleared while the wipe runs, and left alone once it has finished', async () => {
  const running = wipedElsewhere({ locked: true });
  running.local.setItem(PANIC_FLAG, String(Date.now()));
  await running.s.onWipedElsewhere('running');
  assert.deepEqual(keys(running.local), [PANIC_FLAG], 'the flag belongs to the window that wipes');
  assert.equal(running.boards(), 1);

  const late = wipedElsewhere({ locked: true });
  await late.s.onWipedElsewhere('finished');
  assert.equal(late.local.length, 4);
  assert.equal(late.boards(), 0);
  assert.equal(late.s.locked, true, 'the app lock still covers the page until it reloads');
});

test('the last open room is not noted down during a wipe', () => {
  const { s, local } = app({ activeView: 'room', activeRoomId: 'alpha' });
  local.setItem(PANIC_FLAG, String(Date.now()));
  s.saveLastView();
  assert.deepEqual(keys(local), [PANIC_FLAG]);
  local.clear();
  s.saveLastView();
  assert.equal(local.length, 1);
});

test('the app leaves the flag of another window alone when it starts', () => {
  assert.equal([...script.matchAll(/removeItem\(PANIC_FLAG\)/g)].length, 1);
  assert.match(block('handlePanic'), /removeItem\(PANIC_FLAG\)/);
});
