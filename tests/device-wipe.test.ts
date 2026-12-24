import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { transformSync } from 'esbuild';
import { DEVICE_MARK, PANIC_FLAG, endWipeEpoch, isWipeInProgress, renewDeviceMark, sweepSessionOnWipe, watchDeviceWipe, wipeRoomStorage, type WipeStage } from '../src/lib/appWipe';
import { addContact, deleteContact, exportContacts, importContacts, listContacts, updateContact } from '../src/lib/contacts';
import { forgetIdentityKeys, type Card } from '../src/lib/identity';
import {
  createPasswordIdentity, dropIdentityCache, exportBackup, forgetIdentity, identityState, importBackup, renameStoredIdentity, unlockIdentity, warmIdentity,
} from '../src/lib/identityVault';
import {
  createPasskey, forgetEverything, forgetRoom, getRoom, importVaultRows, listRooms, lockVaultSession, openRoom, renameRoom, revealSecret, saveRoom,
  setRoomMode, setRoomPinned, touchRoom, vaultSessionKey, vaultState,
} from '../src/lib/roomVault';

const VAULT = 'encrypt.click:room-vault';
const IDENTITY = 'encrypt.click:identity';
const CONTACTS = 'encrypt.click:contacts';
const PASSWORD = 'correct horse battery staple';

type Store = { keyPath?: string; rows: Map<string, any> };
const databases = new Map<string, Map<string, Store>>();
let failDeletion = false;
let beforeOpen: (() => void) | null = null;

function request(run: (req: any) => void) {
  const req: any = {};
  queueMicrotask(() => run(req));
  return req;
}

const indexedDBFake = {
  databases: async () => [...databases.keys()].map((name) => ({ name })),
  deleteDatabase: (name: string) => request((req) => {
    if (failDeletion) { req.onerror?.(); return; }
    databases.delete(name);
    req.onsuccess?.();
  }),
  open: (name: string) => request((req) => {
    beforeOpen?.();
    const fresh = !databases.has(name);
    const stores = databases.get(name) ?? new Map<string, Store>();
    databases.set(name, stores);
    req.result = {
      close() {},
      createObjectStore: (store: string, options?: { keyPath?: string }) => void stores.set(store, { keyPath: options?.keyPath, rows: new Map() }),
      transaction(storeName: string) {
        const { rows, keyPath } = stores.get(storeName)!;
        const tx: any = {};
        let pending = 0;
        const op = (action: () => unknown) => {
          pending++;
          return request((r) => {
            r.result = action();
            r.onsuccess?.();
            queueMicrotask(() => { if (--pending === 0) tx.oncomplete?.(); });
          });
        };
        const put = (value: any, key?: string) => op(() => void rows.set(keyPath ? value[keyPath] : key!, structuredClone(value)));
        tx.objectStore = () => ({
          get: (key: string) => op(() => structuredClone(rows.get(key))),
          getAll: () => op(() => structuredClone([...rows.values()])),
          put, add: put,
          delete: (key: string) => op(() => void rows.delete(key)),
        });
        return tx;
      },
    };
    if (fresh) req.onupgradeneeded?.();
    req.onsuccess?.();
  }),
};

function memoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size; },
  };
}

let reloads = 0;
let opened: string[] = [];
let stops: (() => void)[] = [];

function install(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

beforeEach(() => {
  databases.clear();
  failDeletion = false;
  beforeOpen = null;
  reloads = 0;
  opened = [];
  install('indexedDB', indexedDBFake);
  install('localStorage', memoryStorage());
  install('sessionStorage', memoryStorage());
  install('window', Object.assign(new EventTarget(), { isSecureContext: true }));
  install('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));
  install('location', { hostname: 'localhost', reload: () => { reloads++; }, assign: (href: string) => { opened.push(href); } });
  install('PublicKeyCredential', class {});
  install('navigator', {
    credentials: {
      create: async () => ({
        rawId: new ArrayBuffer(32),
        getClientExtensionResults: () => ({ prf: { enabled: true, results: { first: new ArrayBuffer(32) } } }),
      }),
    },
  });
});

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  if (isWipeInProgress()) endWipeEpoch();
  lockVaultSession();
  dropIdentityCache();
});

const watch = (cleanup: (stage: WipeStage) => unknown = () => {}) => { stops.push(watchDeviceWipe(cleanup)); };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function storageEvent(key: string | null, newValue: string | null) {
  window.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
}

/** What another tab leaves behind: no databases, no panic flag any more, and a new mark. No event reaches this page. */
function wipeInAnotherTab() {
  databases.clear();
  localStorage.setItem(DEVICE_MARK, crypto.randomUUID());
}

async function savedRooms() {
  assert.equal(await createPasskey('test'), 'ok');
  const row = { kind: 'chat' as const, mode: 'live', label: 'Team' };
  assert.equal(await importVaultRows([{ ...row, roomId: 'sealed', secret: 'room-password' }, { ...row, roomId: 'named', secret: null }]), 2);
  return { sealed: (await getRoom('chat', 'sealed'))!, named: (await getRoom('chat', 'named'))! };
}

async function savedContact(): Promise<Card> {
  const card = await createPasswordIdentity('Ann', PASSWORD);
  assert.equal((await addContact(card, 'Ann')).status, 'added');
  return card;
}

test('the panic flag of another tab clears the page once and reloads it after every cleanup', async () => {
  const done: string[] = [];
  watch(() => { throw new Error('one cleanup failing does not stop the rest'); });
  watch(async () => { await settle(); done.push('slow'); });
  storageEvent(PANIC_FLAG, null);
  assert.equal(isWipeInProgress(), false, 'the end of a wipe is not a wipe');
  storageEvent(PANIC_FLAG, '1');
  storageEvent(PANIC_FLAG, '2');
  assert.equal(isWipeInProgress(), true);
  assert.equal(reloads, 0);
  await settle();
  await settle();
  assert.deepEqual(done, ['slow']);
  assert.equal(reloads, 1);
  assert.equal(isWipeInProgress(), true, 'writes stay blocked until the page is gone');
});

test('a page that slept through a wipe notices it when it is shown again', async () => {
  for (const wake of [() => window.dispatchEvent(new Event('pageshow')), () => document.dispatchEvent(new Event('visibilitychange')), () => storageEvent(DEVICE_MARK, null)]) {
    reloads = 0;
    let cleaned = 0;
    watch(() => { cleaned++; });
    wake();
    assert.equal(cleaned, 0);
    wipeInAnotherTab();
    assert.equal(isWipeInProgress(), true, 'writes are blocked even before any event arrives');
    wake();
    await settle();
    assert.deepEqual([cleaned, reloads], [1, 1]);
    stops.splice(0).forEach((stop) => stop());
    endWipeEpoch();
  }
});

test('a cleanup is told whether shared storage may still be cleared', async () => {
  const stages: string[] = [];
  const again = () => { stops.splice(0).forEach((stop) => stop()); endWipeEpoch(); watch((stage) => { stages.push(stage); }); };
  again();
  localStorage.setItem(PANIC_FLAG, String(Date.now()));
  storageEvent(PANIC_FLAG, localStorage.getItem(PANIC_FLAG));
  await settle();
  localStorage.removeItem(PANIC_FLAG);

  again();
  wipeInAnotherTab();
  window.dispatchEvent(new Event('pageshow'));
  await settle();

  again();
  storageEvent(PANIC_FLAG, String(Date.now()));
  await settle();
  assert.deepEqual(stages, ['running', 'finished', 'finished'], 'a late event of a flag that is gone is not a running wipe');
  assert.equal(reloads, 3);
});

test('two pages opened together without a mark agree on one, whatever their order', async () => {
  const waiting: (() => unknown)[] = [];
  Object.assign(navigator, { locks: { request: (_: string, run: () => unknown) => new Promise((resolve) => { waiting.push(async () => resolve(await run())); }) } });
  watch();
  assert.equal(localStorage.getItem(DEVICE_MARK), null, 'nothing is created outside the lock');
  assert.equal(isWipeInProgress(), false);
  localStorage.setItem(DEVICE_MARK, 'made-by-the-other-page');
  storageEvent(DEVICE_MARK, 'made-by-the-other-page');
  await waiting.shift()!();
  assert.equal(localStorage.getItem(DEVICE_MARK), 'made-by-the-other-page');
  assert.equal(isWipeInProgress(), false);
  await settle();
  assert.equal(reloads, 0);

  renewDeviceMark();
  await waiting.shift()!();
  assert.match(localStorage.getItem(DEVICE_MARK) ?? '', /^\d+(-\d+){3}$/);
  localStorage.setItem(DEVICE_MARK, 'after a real wipe');
  assert.equal(isWipeInProgress(), true);
});

test('the wiping page stays usable and leaves nothing that dates the wipe', () => {
  watch();
  const before = localStorage.getItem(DEVICE_MARK);
  assert.ok(before);
  renewDeviceMark();
  const after = localStorage.getItem(DEVICE_MARK);
  assert.ok(after && after !== before);
  assert.match(after, /^\d+(-\d+){3}$/);
  assert.equal(isWipeInProgress(), false);
  stops.splice(0).forEach((stop) => stop());
  renewDeviceMark();
  assert.equal(localStorage.length, 0);
});

test('a panic flag left by a crashed wipe is dropped, a current one is not', () => {
  localStorage.setItem(PANIC_FLAG, String(Date.now() - 10 * 60_000));
  watch();
  assert.equal(localStorage.getItem(PANIC_FLAG), null);
  stops.splice(0).forEach((stop) => stop());
  localStorage.setItem(PANIC_FLAG, String(Date.now()));
  watch();
  assert.equal(isWipeInProgress(), true);
});

test('a flag whose wipe was cut off stops blocking an open page and is removed when it expires', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  for (const wake of [() => {}, () => window.dispatchEvent(new Event('pageshow')), () => document.dispatchEvent(new Event('visibilitychange'))]) {
    localStorage.setItem(PANIC_FLAG, String(Date.now() - 10_000));
    watch();
    t.mock.timers.tick(49_000);
    wake();
    assert.equal(isWipeInProgress(), true);
    t.mock.timers.tick(1_002);
    assert.equal(isWipeInProgress(), false);
    assert.equal(localStorage.getItem(PANIC_FLAG), null);
    stops.splice(0).forEach((stop) => stop());
  }
  localStorage.setItem(PANIC_FLAG, String(Date.now()));
  t.mock.timers.setTime(Date.now() + 3_600_000);
  assert.equal(isWipeInProgress(), false, 'the age counts even before any timer runs');
});

test('changing a room that is no longer saved does not save it again', async () => {
  const { sealed, named } = await savedRooms();
  databases.delete(VAULT);
  for (const entry of [sealed, named]) {
    assert.equal(await setRoomPinned(entry, true), null);
    assert.equal(await renameRoom(entry, 'Back'), null);
    assert.equal(await setRoomMode(entry, 'ttl-60'), null);
    assert.equal(await touchRoom('chat', entry.roomId), null);
    await forgetRoom(entry);
  }
  assert.equal(databases.has(VAULT), false);

  const again = await savedRooms();
  await forgetRoom(again.named);
  assert.equal(await setRoomPinned(again.named, true), null);
  assert.deepEqual((await listRooms()).map((r) => r.roomId), ['sealed']);
  assert.equal((await setRoomPinned(again.sealed, true))?.pinned, true);
  assert.equal((await renameRoom(again.sealed, 'New name'))?.pinned, true);
});

test('an unlocked list opens saved rooms, but none that was removed in another tab', async () => {
  const { sealed, named } = await savedRooms();
  assert.equal(await openRoom(sealed), 'opened');
  assert.equal(sessionStorage.getItem('chat-pw:sealed'), 'room-password');
  sessionStorage.clear();
  opened = [];
  databases.delete(VAULT);
  assert.ok(vaultSessionKey(), 'this page is still unlocked');
  assert.equal(await revealSecret(sealed), null);
  assert.equal(await openRoom(sealed), 'gone');
  assert.equal(await openRoom(named), 'gone');
  assert.equal(sessionStorage.length, 0);
  assert.deepEqual(opened, []);
  assert.notEqual(await vaultState(), 'unlocked');
  assert.equal(vaultSessionKey(), null, 'the key of an erased vault is dropped');
});

test('nothing read before a wipe is stored, opened or unlocked after it', async () => {
  watch();
  const { sealed } = await savedRooms();
  const card = await savedContact();
  const [contact] = await listContacts();
  const vault = databases.get(VAULT)!;
  wipeInAnotherTab();
  databases.set(VAULT, vault);
  assert.equal(await openRoom(sealed), 'gone');
  await assert.rejects(setRoomPinned(sealed, true));
  assert.equal(await saveRoom({ kind: 'chat', roomId: 'new', mode: 'live', label: 'New' }, null, { withSecret: false, passkeyName: '' }), 'failed');
  assert.equal(await importVaultRows([{ kind: 'chat', roomId: 'new', mode: 'live', label: 'New', secret: null }]), 0);
  assert.equal(await createPasskey('test'), 'failed');
  await assert.rejects(addContact(card, 'Ann'));
  assert.equal(await updateContact(contact, { verified: true }), null);
  await assert.rejects(createPasswordIdentity('Ann', PASSWORD));
  assert.deepEqual([...vault.get('rooms')!.rows.keys()], ['chat:sealed', 'chat:named']);
  assert.equal(vault.get('rooms')!.rows.get('chat:sealed').pinned, undefined);
  assert.equal(databases.get(CONTACTS)?.get('contacts')!.rows.size ?? 0, 0);
  assert.equal(databases.get(IDENTITY)?.get('identity')!.rows.size ?? 0, 0);
});

test('a wipe that lands while the database is being opened still stops the write', async () => {
  watch();
  const { named } = await savedRooms();
  beforeOpen = () => localStorage.setItem(DEVICE_MARK, 'made-by-another-tab');
  await assert.rejects(renameRoom(named, 'Late'));
  assert.equal(databases.get(VAULT)!.get('rooms')!.rows.get('chat:named').label, 'Team');
});

test('an erased key can be neither exported, unlocked nor renamed from a page that had loaded it', async () => {
  const card = await createPasswordIdentity('Ann', PASSWORD);
  await warmIdentity();
  const file = await exportBackup();
  assert.ok(file instanceof Uint8Array);
  databases.delete(IDENTITY);
  assert.deepEqual(await exportBackup(), { error: 'none' });
  await importBackup(file, PASSWORD);
  databases.delete(IDENTITY);
  assert.deepEqual(await unlockIdentity(PASSWORD), { error: 'none' });
  await importBackup(file, PASSWORD);
  databases.delete(IDENTITY);
  assert.equal(await renameStoredIdentity(card.bytes), false);
  assert.equal(databases.has(IDENTITY), false);
  assert.deepEqual(await identityState(), { state: 'none' });
});

test('a rename does not overwrite a key that replaced the unlocked one', async () => {
  const card = await createPasswordIdentity('Ann', PASSWORD);
  const rows = databases.get(IDENTITY)!.get('identity')!.rows;
  const other = { ...rows.get('self'), createdAt: 1, card: new Uint8Array([1, 2, 3]) };
  rows.set('self', other);
  assert.equal(await renameStoredIdentity(card.bytes), false);
  assert.deepEqual(rows.get('self'), other);
});

test('a stored key still unlocks, exports and renames', async () => {
  const card = await createPasswordIdentity('Ann', PASSWORD);
  const unlocked = await unlockIdentity(PASSWORD);
  assert.ok('identity' in unlocked);
  forgetIdentityKeys(unlocked.identity);
  assert.deepEqual(await unlockIdentity('wrong'), { error: 'wrong-password' });
  assert.equal(await renameStoredIdentity(card.bytes), true);
  assert.ok((await exportBackup()) instanceof Uint8Array);
  failDeletion = true;
  assert.equal((await forgetIdentity()).ok, false);
  assert.equal((await identityState()).state, 'ready', 'a failed deletion does not pose as an empty device');
});

test('an erased contact does not come back when a page that still lists it changes it', async () => {
  await savedContact();
  const [contact] = await listContacts();
  const file = await exportContacts(PASSWORD);
  databases.delete(CONTACTS);
  assert.equal(await updateContact(contact, { verified: true }), null);
  assert.equal(await updateContact(contact, { name: 'Back' }), null);
  await deleteContact(contact);
  assert.equal(databases.has(CONTACTS), false);

  assert.deepEqual(await importContacts(file, PASSWORD), { added: 1, skipped: 0 });
  await updateContact(contact, { name: 'Renamed' });
  assert.equal((await updateContact(contact, { verified: true }))?.name, 'Renamed', 'the stored name wins over the one on the page');
  await deleteContact(contact);
  assert.equal(await updateContact(contact, { verified: false }), null);
  assert.deepEqual(await listContacts(), []);
});

test('forgetting everything reports the deletion and the push revocation separately', async () => {
  await savedRooms();
  assert.deepEqual(await forgetEverything(), { ok: true, blocked: false, timedOut: false, pushRevoked: true });
  await savedRooms();
  failDeletion = true;
  assert.equal((await forgetEverything()).ok, false);
  failDeletion = false;
  Object.assign(navigator, { serviceWorker: { getRegistrations: async () => { throw new Error('no push service'); } } });
  const result = await forgetEverything();
  assert.deepEqual([result.ok, result.pushRevoked], [true, false]);
});

function component(path: string) {
  const text = readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  return {
    text,
    fn(name: string) {
      const found = new RegExp(`^  (?:async )?function ${name}\\([\\s\\S]*?^  \\}$`, 'm').exec(text);
      assert.ok(found, `${path} has no ${name}`);
      return found[0];
    },
  };
}

function roomList(overrides: Record<string, unknown>) {
  const { fn } = component('../src/components/tools/MyRooms.svelte');
  const code = ['open', 'dropMissing', 'togglePin', 'finishRename', 'forgetAll', 'dropRooms'].map(fn).join('\n');
  const room = { id: 'chat:a', roomId: 'a', kind: 'chat' };
  const state: Record<string, any> = {
    dict: {}, t: (_: unknown, key: string) => key, tick: async () => {}, headingEl: null, document: { getElementById: () => null },
    rooms: [room], query: 'a', vault: 'unlocked', error: 'old', notice: 'old', busy: false, opening: null, confirmAll: true, renaming: null, renameValue: 'x',
    vaultState: async () => 'new', compareRooms: () => 0, lockVaultSession: () => { state.locked = true; },
    ...overrides,
  };
  runInContext(transformSync(code, { loader: 'ts' }).code, createContext(state));
  return { state, room };
}

test('the room list claims to be empty only after a confirmed deletion', async () => {
  const ok = { ok: true, blocked: false, timedOut: false, pushRevoked: true };
  const cases: [object, number, string, string][] = [
    [ok, 0, 'rooms.forgotAll', ''],
    [{ ...ok, pushRevoked: false }, 0, '', 'rooms.forgetPushIncomplete'],
    [{ ...ok, ok: false }, 1, '', 'rooms.forgetIncomplete'],
    [{ ...ok, ok: false, pushRevoked: false }, 1, '', 'rooms.forgetIncomplete'],
  ];
  for (const [result, left, notice, error] of cases) {
    const { state } = roomList({ forgetEverything: async () => result });
    await state.forgetAll();
    assert.deepEqual([state.rooms.length, state.notice, state.error], [left, notice, error]);
    assert.equal(state.confirmAll, false);
    assert.notEqual(state.vault, 'unlocked');
  }
});

test('the room list drops a row whose room was removed elsewhere, and everything on a wipe', async () => {
  const { state, room } = roomList({ openRoom: async () => 'gone', setRoomPinned: async () => null, renameRoom: async () => null });
  for (const act of [() => state.open(room), () => state.togglePin(room), () => state.finishRename(room, 0, true)]) {
    state.rooms = [room];
    await act();
    assert.deepEqual([state.rooms.length, state.error], [0, 'rooms.gone']);
  }
  state.rooms = [room];
  state.dropRooms();
  assert.deepEqual([state.rooms.length, state.renameValue, state.locked], [0, '', true]);
});

test('a tab that showed another page during a wipe does not bring its room password back', () => {
  const visit = (work: () => void) => { watch(); work(); stops.splice(0).forEach((stop) => stop()); };
  visit(() => sessionStorage.setItem('chat-pw:team', 'secret'));
  visit(() => assert.equal(sessionStorage.getItem('chat-pw:team'), 'secret'));
  sessionStorage.setItem('unrelated', 'x');
  localStorage.setItem(DEVICE_MARK, 'made-by-another-tab');
  visit(() => assert.equal(sessionStorage.getItem('chat-pw:team'), null, 'gone before the page reads it'));
  assert.equal(sessionStorage.getItem('unrelated'), 'x');
  visit(() => sessionStorage.setItem('chat-pw:new', 'secret'));
  visit(() => assert.equal(sessionStorage.getItem('chat-pw:new'), 'secret'));

  watch();
  renewDeviceMark();
  sessionStorage.setItem('chat-pw:after', 'secret');
  stops.splice(0).forEach((stop) => stop());
  visit(() => assert.equal(sessionStorage.getItem('chat-pw:after'), 'secret', 'the page that wiped keeps what comes later'));
});

test('a tab that moved from a room to another page loses the room password in a wipe, without a reload', async () => {
  const room = () => {
    stops.splice(0).forEach((stop) => stop());
    sessionStorage.clear();
    const stop = watchDeviceWipe(() => {});
    for (const key of ['chat-pw:team', 'wb-pw:team', 'whiteboard-share', 'chat-room-config']) sessionStorage.setItem(key, 'secret');
    sessionStorage.setItem('unrelated', 'x');
    stop();
  };
  const left = () => Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)).filter((key) => key !== DEVICE_MARK);
  const sweeper = () => { stops.push(sweepSessionOnWipe()); };

  room();
  sweeper();
  for (const event of ['pageshow', 'storage']) window.dispatchEvent(new Event(event));
  storageEvent(PANIC_FLAG, null);
  assert.equal(left().length, 5, 'nothing happens without a wipe');
  localStorage.setItem(PANIC_FLAG, String(Date.now()));
  storageEvent(PANIC_FLAG, localStorage.getItem(PANIC_FLAG));
  assert.deepEqual(left(), ['unrelated']);
  localStorage.removeItem(PANIC_FLAG);

  for (const wake of [() => window.dispatchEvent(new Event('pageshow')), () => document.dispatchEvent(new Event('visibilitychange')), () => storageEvent(DEVICE_MARK, 'x'), () => storageEvent(null, null)]) {
    room();
    sweeper();
    wipeInAnotherTab();
    wake();
    assert.deepEqual(left(), ['unrelated']);
    sessionStorage.setItem('chat-pw:new', 'secret');
    wake();
    assert.equal(sessionStorage.getItem('chat-pw:new'), 'secret', 'what is stored after the wipe stays');
    stops.push(watchDeviceWipe(() => {}));
    assert.equal(sessionStorage.getItem('chat-pw:new'), 'secret', 'also on the room page that follows');
  }

  room();
  wipeInAnotherTab();
  sweeper();
  assert.deepEqual(left(), ['unrelated'], 'a tab restored after the wipe is swept as it loads');

  room();
  sessionStorage.removeItem(DEVICE_MARK);
  localStorage.setItem(PANIC_FLAG, String(Date.now()));
  sweeper();
  assert.deepEqual(left(), ['unrelated'], 'a page that loads during the wipe has no event to wait for');
  await settle();
  assert.equal(reloads, 0);
});

test('a page back from the browser cache leaves alone what the tab stored after the wipe', async () => {
  const visit = (work: () => void) => { const stop = watchDeviceWipe(() => {}); work(); stop(); };
  const wipeAndOpenRoom = () => {
    wipeInAnotherTab();
    visit(() => {
      assert.equal(sessionStorage.getItem('chat-pw:old'), null);
      for (const key of ['chat-pw:new', 'encrypt.click:chat-outbox:v1:new:x']) sessionStorage.setItem(key, 'secret');
    });
  };
  const lateEvents = () => {
    window.dispatchEvent(new Event('pageshow'));
    storageEvent(PANIC_FLAG, String(Date.now()));
    storageEvent(DEVICE_MARK, localStorage.getItem(DEVICE_MARK));
    storageEvent(PANIC_FLAG, null);
  };
  const kept = () => ['chat-pw:new', 'encrypt.click:chat-outbox:v1:new:x'].map((key) => sessionStorage.getItem(key));

  stops.push(sweepSessionOnWipe());
  visit(() => sessionStorage.setItem('chat-pw:old', 'secret'));
  wipeAndOpenRoom();
  lateEvents();
  assert.deepEqual(kept(), ['secret', 'secret'], 'an ordinary page');
  assert.equal(reloads, 0);
  stops.splice(0).forEach((stop) => stop());

  for (const [path, drop] of ROOM_PAGES) {
    sessionStorage.setItem('chat-pw:old', 'secret');
    const page = roomPage(path, drop);
    watch((stage) => page.run(stage));
    // The room opened after the wipe runs in a document of its own, so only the storage it leaves behind is played here.
    wipeInAnotherTab();
    sessionStorage.removeItem('chat-pw:old');
    sessionStorage.setItem(DEVICE_MARK, localStorage.getItem(DEVICE_MARK)!);
    lateEvents();
    await settle();
    assert.deepEqual(kept(), ['secret', 'secret'], path);
    assert.equal(page.state.cryptoKey, null);
    assert.equal(reloads, 1, 'a page with the old room in memory still goes');
    reloads = 0;
    stops.splice(0).forEach((stop) => stop());
    endWipeEpoch();
  }
});

test('the sweep on ordinary pages stores nothing', () => {
  stops.push(sweepSessionOnWipe());
  for (const event of ['pageshow', 'storage']) window.dispatchEvent(new Event(event));
  assert.deepEqual([localStorage.length, sessionStorage.length], [0, 0]);
  localStorage.setItem(DEVICE_MARK, 'made-by-another-tab');
  sessionStorage.setItem('chat-pw:new', 'secret');
  storageEvent(DEVICE_MARK, 'made-by-another-tab');
  assert.deepEqual([sessionStorage.length, sessionStorage.getItem('chat-pw:new')], [1, 'secret'], 'the first mark of a device is not a wipe');
  localStorage.setItem(DEVICE_MARK, 'after a real wipe');
  storageEvent(DEVICE_MARK, 'after a real wipe');
  assert.equal(sessionStorage.length, 0);
  assert.equal(isWipeInProgress(), false);
  assert.equal(reloads, 0);
});

test('every page of the site runs the session sweep as a script the build can hash', () => {
  const layout = readFileSync(new URL('../src/layouts/Layout.astro', import.meta.url), 'utf8');
  assert.match(layout, /<script>\s+import \{ sweepSessionOnWipe \} from '\.\.\/lib\/appWipe';\s+sweepSessionOnWipe\(\);\s+<\/script>/);
});

/** Runs the wipe cleanup of an open room page. Whatever it touches and `known` leaves out does nothing. */
function roomPage(path: string, drop: string, known: Record<string, unknown> = {}) {
  const { text, fn } = component(path);
  const gone: string[] = [];
  const urls: string[] = [];
  let boards = 0;
  const quiet: any = new Proxy(function () {}, { get: (_, key) => (key === Symbol.iterator ? [][Symbol.iterator] : key === Symbol.toPrimitive ? () => '' : quiet), apply: () => quiet });
  const state: Record<string, any> = {
    window: { removeEventListener: (name: string) => gone.push(name) }, history: { replaceState: (_: unknown, __: string, url: string) => urls.push(url) },
    localStorage, sessionStorage, wipeRoomStorage, forgetLocalBoards: async () => { boards++; }, appMode: false,
    ws: { close: () => gone.push('socket') }, cryptoKey: {}, passwordInput: 'secret', sharePassword: 'secret', acceptedPassword: 'secret', accessToken: 'token', destroyed: false, dropped: false, verified: true,
    clearTimeout, Set, ...known,
  };
  const scope = new Proxy(state, { has: () => true, get: (target, key) => (key === Symbol.unscopables ? undefined : key in target ? target[key as string] : quiet) });
  const code = transformSync(fn(drop), { loader: 'ts' }).code;
  const run = new Function('scope', `with (scope) { return (${code.trim().replace(/;$/, '')}); }`)(scope) as (stage: WipeStage) => unknown;
  return { text, state, gone, urls, run, boards: () => boards };
}

const ROOM_PAGES = [['../src/components/tools/ChatRoom.svelte', 'dropRoom', '/chat'], ['../src/components/tools/Whiteboard.svelte', 'dropBoard', '/whiteboard']] as const;

test('an open chat or board tab forgets its room when another tab wipes the device, and reloads elsewhere', async () => {
  for (const [path, drop, start] of ROOM_PAGES) {
    for (const stage of ['running', 'finished'] as const) {
      localStorage.clear();
      sessionStorage.clear();
      reloads = 0;
      const page = roomPage(path, drop);
      watch((given) => page.run(given));
      for (const key of ['chat-pw:team', 'wb-pw:team', 'chat-room-config']) sessionStorage.setItem(key, 'secret');
      localStorage.setItem('encrypt.click:chat-trust:new', '{}');
      if (stage === 'running') {
        localStorage.setItem(PANIC_FLAG, String(Date.now()));
        storageEvent(PANIC_FLAG, localStorage.getItem(PANIC_FLAG));
      } else {
        wipeInAnotherTab();
        window.dispatchEvent(new Event('pageshow'));
      }
      await settle();
      assert.equal(reloads, 1);
      assert.deepEqual(page.urls, [start], 'the reload does not open the room again');
      for (const name of ['beforeunload', 'socket']) assert.ok(page.gone.includes(name), name);
      const { cryptoKey, passwordInput, sharePassword, acceptedPassword, accessToken, destroyed, dropped, verified } = page.state;
      assert.deepEqual([cryptoKey, passwordInput, sharePassword, acceptedPassword, accessToken, destroyed, dropped, verified], [null, '', '', '', '', true, true, false]);
      for (const key of ['chat-pw:team', 'wb-pw:team', 'chat-room-config']) assert.equal(sessionStorage.getItem(key), null);
      assert.equal(localStorage.getItem('encrypt.click:chat-trust:new'), stage === 'running' ? null : '{}', 'what was stored after the wipe stays');
      assert.equal(page.boards(), drop === 'dropBoard' && stage === 'running' ? 1 : 0);
      localStorage.removeItem(PANIC_FLAG);
      assert.equal(isWipeInProgress(), true, 'nothing can be written until the page is gone');
      stops.splice(0).forEach((stop) => stop());
      endWipeEpoch();
    }
    const inApp = roomPage(path, drop, { appMode: true });
    inApp.run('finished');
    assert.deepEqual(inApp.urls, [], 'the app shell owns the address');
  }
});

test('a room page asks for no confirmation on the reload and watches from before it reads a password', () => {
  for (const [path, drop] of ROOM_PAGES) {
    const { text } = component(path);
    assert.match(text, new RegExp(`stopWatchingWipe = watchDeviceWipe\\(${drop}\\);\\s+(?:void )?init(?:Chat|Room)\\(\\);`));
    assert.match(text, /onDestroy\(\(\) => \{\n    stopWatchingWipe\?\.\(\);/);
    assert.match(text, /if \((?:!dropped && \(verified \|\| uploading\)|verified && !dropped)\) window\.addEventListener\('beforeunload'/);
    assert.equal([...text.matchAll(/addEventListener\('beforeunload'/g)].length, 1);
  }
  assert.match(component(ROOM_PAGES[1][0]).text, /\(table\) => \{ if \(keepsRecords && !isWipeInProgress\(\)\) saveTrustTable\(room, table\); \}/);
  const chat = component(ROOM_PAGES[0][0]).text;
  assert.equal([...chat.matchAll(/saveTrustTable\(/g)].length, 1, 'only storeTrust writes the table');
  assert.match(chat, /if \(mayStore\(\)\) saveTrustTable\(/);
});

test('every page part that keeps device data in memory watches for a wipe', () => {
  assert.match(component('../src/components/tools/MyRooms.svelte').text, /watchDeviceWipe\(dropRooms\)/);
  const keys = component('../src/components/keys/KeysPanel.svelte');
  assert.match(keys.text, /watchDeviceWipe\(dropKeys\)/);
  assert.match(keys.fn('dropKeys'), /dropIdentityCache\(\);[\s\S]*wiped = true;/);
  assert.match(keys.text, /\{#if !wiped\}\s*<MyKey\b[^\n]*\s*<Contacts\b[^\n]*\s*\{\/if\}/);
  assert.match(component('../src/components/app/MobileApp.svelte').text, /watchDeviceWipe\(onWipedElsewhere\)/);
  for (const path of ['../src/components/share/RecipientPicker.svelte', '../src/components/tools/DecryptForm.svelte']) {
    const form = component(path);
    assert.match(form.text, /const stopWatching = watchDeviceWipe\(dropKeys\);/);
    assert.match(form.fn('dropKeys'), /dropIdentityCache\(\);[\s\S]*keyPassword = '';/);
  }
  assert.match(component('../src/components/tools/DecryptForm.svelte').fn('dropKeys'), /activeKemSecret\?\.fill\(0\);/);
  assert.match(component('../src/components/keys/MyKey.svelte').fn('deleteKey'), /if \(!\(await forgetIdentity\(\)\)\.ok\) \{\s*error = t\(dict, 'keys\.error\.deleteUnconfirmed'\);\s*return;/);
});
