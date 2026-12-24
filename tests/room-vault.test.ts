import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_LABEL, buildEntry, cleanLabel, compareRooms, deriveVaultKey, entryId, roomPath, relativeTime, sealEntry, unwrapSecret,
  validEntry, validSecret, vaultState, vaultStateFor, wrapSecret, createPasskey, forgetEverything, forgetRoom, getRoom, importVaultRows, saveRoom, watchRoomForgotten, noteKeptPassword, dropForgottenPassword,
  handOffPassword, lockVaultSession, notePasswordFromLink, passwordFromLink, dropPasswordFromLink, openRoom, revealSecret, type RoomEntry, type RoomSecret,
} from '../src/lib/roomVault';
import {
  PUSH_ROOMS_CACHE, forgetPushSubscriptionForRoom, loadPushRevocationInfo, pushTagFor, rememberPushRoom, revokeAllPushSubscriptions,
  storePushRevocationInfo,
} from '../src/lib/pushClient';
import { loadNotifyPref, saveNotifyPref } from '../src/lib/chatAttention';
import { forgetRoomIdentity } from '../src/lib/roomForgotten';
import { beginWipeEpoch, clearRoomPasswordHandoffs, endWipeEpoch, wipeRoomStorage } from '../src/lib/appWipe';
import { roomSecret } from '../src/lib/roomAccess';

const KEY = 'A'.repeat(43);
const prf = () => crypto.getRandomValues(new Uint8Array(32));

async function hkdfWith(prfOutput: Uint8Array, info: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', prfOutput as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(info) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

function entry(overrides: Partial<RoomEntry> = {}): RoomEntry {
  return { ...buildEntry({ kind: 'chat', roomId: 'team-room', mode: 'live', label: 'Team' }, 1000)!, ...overrides };
}

test('a wrapped secret opens with the same PRF output and only for its own entry', async () => {
  const output = prf();
  const key = await deriveVaultKey(output);
  assert.equal(key.extractable, false);
  const room = entry();
  const secret: RoomSecret = { type: 'password', value: 'Correct-Horse-42-Battery-Staple' };
  const wrapped = await wrapSecret(key, room.id, secret);
  assert.equal(wrapped.iv.length, 12);
  assert.equal(wrapped.ciphertext.length % 128, 16);
  assert.ok(!new TextDecoder().decode(wrapped.ciphertext).includes(secret.value));
  assert.deepEqual(await unwrapSecret(await deriveVaultKey(new Uint8Array(output)), { ...room, secret: wrapped }), secret);
  assert.equal(await unwrapSecret(key, { ...room, id: entryId('whiteboard', 'team-room'), secret: wrapped }), null);
  assert.equal(await unwrapSecret(await deriveVaultKey(prf()), { ...room, secret: wrapped }), null);
  const tampered = new Uint8Array(wrapped.ciphertext);
  tampered[0] ^= 1;
  assert.equal(await unwrapSecret(key, { ...room, secret: { iv: wrapped.iv, ciphertext: tampered } }), null);
});

test('short and long passwords give ciphertexts of the same size', async () => {
  const key = await deriveVaultKey(prf());
  const a = await wrapSecret(key, 'chat:x', { type: 'password', value: 'a'.repeat(16) });
  const b = await wrapSecret(key, 'chat:x', { type: 'password', value: 'b'.repeat(80) });
  assert.equal(a.ciphertext.length, b.ciphertext.length);
});

test('the wrapping key is HKDF-SHA256 under the vault label and no other', async () => {
  const output = prf();
  const room = entry({ mode: 'ttl-60', roomId: 'abc', id: 'chat:abc' });
  const secret: RoomSecret = { type: 'password', value: KEY };
  const wrapped = await wrapSecret(await deriveVaultKey(output), room.id, secret);
  assert.deepEqual(await unwrapSecret(await hkdfWith(output, VAULT_LABEL), { ...room, secret: wrapped }), secret);
  for (const other of ['encrypt.click/room-vault/v2', 'encrypt.click/chat/local', '']) {
    assert.equal(await unwrapSecret(await hkdfWith(output, other), { ...room, secret: wrapped }), null, other);
  }
});

test('the PRF output must be exactly 32 bytes', async () => {
  await assert.rejects(deriveVaultKey(new Uint8Array(16)));
  await assert.rejects(deriveVaultKey(new Uint8Array(64)));
});

test('only a non-empty trimmed password can be a vault secret', () => {
  assert.ok(validSecret({ type: 'password', value: 'x'.repeat(20) }));
  assert.ok(!validSecret({ type: 'key', value: KEY }));
  assert.ok(!validSecret({ type: 'password', value: '' }));
  assert.ok(!validSecret({ type: 'password', value: ' padded ' }));
  assert.ok(!validSecret({ type: 'token', value: 'x' }));
});

test('a wrapped blob that does not hold a password is not handed out', async () => {
  const key = await deriveVaultKey(prf());
  const room = entry();
  const wrapped = await wrapSecret(key, room.id, { type: 'key', value: KEY } as unknown as RoomSecret);
  assert.equal(await unwrapSecret(key, { ...room, secret: wrapped }), null);
});

test('entries are validated when read back', async () => {
  const good = entry();
  assert.deepEqual(validEntry(good), good);
  const sealed = await sealEntry(good, { type: 'password', value: 'y'.repeat(20) }, await deriveVaultKey(prf()));
  assert.deepEqual(validEntry(sealed), sealed);
  assert.deepEqual(validEntry({ ...good, pinned: true }), { ...good, pinned: true });
  assert.deepEqual(validEntry({ ...good, pinned: false }), good);
  assert.equal(validEntry({ ...good, pinned: 'yes' }), null);
  assert.equal(validEntry(null), null);
  assert.equal(validEntry({ ...good, kind: 'files' }), null);
  assert.equal(validEntry({ ...good, id: 'whiteboard:team-room' }), null);
  assert.equal(validEntry({ ...good, roomId: '../x', id: 'chat:../x' }), null);
  assert.equal(validEntry({ ...good, mode: 'ttl-7' }), null);
  assert.equal(validEntry({ ...good, kind: 'whiteboard', id: 'whiteboard:team-room', mode: 'ttl-60' }), null);
  assert.equal(validEntry({ ...good, label: 'x'.repeat(65) }), null);
  assert.equal(validEntry({ ...good, label: 'a\u0000b' }), null);
  assert.equal(validEntry({ ...good, lastSeen: -1 }), null);
  assert.equal(validEntry({ ...good, secret: { iv: new Uint8Array(8), ciphertext: new Uint8Array(32) } }), null);
  assert.equal(validEntry({ ...good, secret: 'plain-password' }), null);
  assert.equal(validEntry({ ...good, extra: 'dropped' })?.hasOwnProperty('extra'), false);
});

test('pin metadata is plaintext and preserved across rebuild/seal', async () => {
  const pinned = entry({ pinned: true, lastSeen: 1000 });
  const updated = buildEntry({ kind: 'chat', roomId: 'team-room', mode: 'live' }, 5000, pinned);
  assert.equal(updated?.pinned, true);
  assert.equal(updated?.lastSeen, 5000);
  const sealed = await sealEntry(pinned, { type: 'password', value: 'y'.repeat(20) }, await deriveVaultKey(prf()));
  assert.equal(sealed.pinned, true);
  assert.ok(sealed.secret);
  const namesOnly = await sealEntry(pinned, { type: 'password', value: 'y'.repeat(20) }, null);
  assert.equal(namesOnly.pinned, true);
  assert.equal(namesOnly.secret, undefined);
  const newer = entry({ lastSeen: 9000 });
  assert.ok(compareRooms(pinned, newer) < 0);
  assert.ok(compareRooms(newer, pinned) > 0);
  assert.ok(compareRooms(entry({ lastSeen: 2 }), entry({ lastSeen: 1 })) < 0);
});

test('labels are cleaned and fall back to the room name', () => {
  assert.equal(cleanLabel('  Team \n  room ', 'x'), 'Team room');
  assert.equal(cleanLabel('‮', 'fallback'), 'fallback');
  assert.equal([...cleanLabel('ž'.repeat(100), 'x')].length, 64);
  const updated = buildEntry({ kind: 'chat', roomId: 'team-room', mode: 'live' }, 5000, entry());
  assert.equal(updated?.label, 'Team');
  assert.equal(updated?.createdAt, 1000);
  assert.equal(updated?.lastSeen, 5000);
  assert.equal(buildEntry({ kind: 'chat', roomId: 'team room', mode: 'live' }, 1), null);
});

test('without a vault key only names are stored', async () => {
  const secret: RoomSecret = { type: 'password', value: 'Never-Stored-In-Clear-123' };
  const plain = await sealEntry(entry(), secret, null);
  assert.equal(plain.secret, undefined);
  const withOld = await sealEntry({ ...entry(), secret: { iv: new Uint8Array(12), ciphertext: new Uint8Array(32) } }, secret, null);
  assert.equal(withOld.secret, undefined);
  assert.ok(!JSON.stringify(plain).includes(secret.value));
});

test('the vault falls back to names only without WebAuthn or PRF', async () => {
  const ref = { credentialId: new Uint8Array(32), salt: new Uint8Array(32), createdAt: 1 };
  assert.equal(vaultStateFor({ webauthn: false, namesOnly: false, ref, unlocked: false }), 'names');
  assert.equal(vaultStateFor({ webauthn: true, namesOnly: true, ref: null, unlocked: false }), 'names');
  assert.equal(vaultStateFor({ webauthn: true, namesOnly: false, ref: null, unlocked: false }), 'new');
  assert.equal(vaultStateFor({ webauthn: true, namesOnly: false, ref, unlocked: false }), 'locked');
  assert.equal(vaultStateFor({ webauthn: true, namesOnly: false, ref, unlocked: true }), 'unlocked');
  assert.equal(await vaultState(), 'names');
});

test('opening hands secrets over outside the address bar', () => {
  assert.deepEqual([roomPath('chat', 'team-room'), roomPath('whiteboard', 'b1')], ['/chat/team-room', '/whiteboard/b1']);
  const tab = memoryStorage();
  handOffPassword('chat', 'team-room', 'pw', tab);
  handOffPassword('whiteboard', 'b1', 'pw', tab);
  assert.deepEqual([tab.getItem('chat-pw:team-room'), tab.getItem('wb-pw:b1'), tab.length], ['pw', 'pw', 2]);
});

test('relative visit times pick the largest whole unit', () => {
  assert.deepEqual(relativeTime(0, 30_000), { value: 0, unit: 'second' });
  assert.deepEqual(relativeTime(0, 5 * 60_000), { value: -5, unit: 'minute' });
  assert.deepEqual(relativeTime(0, 3 * 86_400_000), { value: -3, unit: 'day' });
  assert.deepEqual(relativeTime(10, 0), { value: 0, unit: 'second' });
});

const installed: string[] = [];
function install(name: string, value: unknown) {
  installed.push(name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
function uninstall() {
  lockVaultSession();
  for (const name of installed.splice(0)) Reflect.deleteProperty(globalThis, name);
}

function installVaultIdb() {
  const stores = new Map([['rooms', new Map<string, unknown>()], ['meta', new Map<string, unknown>()], ['docs', new Map<string, unknown>()]]);
  const open = () => {
    const request = {} as { result: unknown; onsuccess?: () => void };
    queueMicrotask(() => {
      request.result = {
        close() {},
        transaction(name: string) {
          const data = stores.get(name)!;
          let pending = 0;
          const run = (result: () => unknown) => {
            const op = {} as { result: unknown; onsuccess?: () => void };
            pending++;
            queueMicrotask(() => {
              op.result = result();
              op.onsuccess?.();
              if (--pending === 0) queueMicrotask(() => tx.oncomplete?.());
            });
            return op;
          };
          const store = {
            get: (key: string) => run(() => structuredClone(data.get(key))),
            getAll: () => run(() => structuredClone([...data.values()])),
            put: (value: { id?: string }, key?: string) => run(() => void data.set(key ?? value.id!, structuredClone(value))),
            delete: (key: string) => run(() => void data.delete(key)),
          };
          const tx = { oncomplete: null as null | (() => void), objectStore: () => store };
          return tx;
        },
      };
      request.onsuccess?.();
    });
    return request;
  };
  install('indexedDB', {
    open,
    databases: async () => [{ name: 'encrypt.click:room-vault' }],
    deleteDatabase: () => {
      const request = {} as { onsuccess?: () => void };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    },
  });
  return stores;
}

function memoryStorage(): Storage {
  const store = new Map<string, string>();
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

function installPush() {
  const state = { subscribed: true, unsubscribes: 0 };
  const cached = new Map<string, string>();
  const cache = {
    put: async (url: string, response: Response) => void cached.set(url, await response.text()),
    keys: async () => [...cached.keys()],
    match: async (url: string) => (cached.has(url) ? new Response(cached.get(url)) : undefined),
    delete: async (url: string) => cached.delete(url),
  };
  install('caches', {
    open: async () => cache,
    delete: async (name: string) => { if (name === PUSH_ROOMS_CACHE) cached.clear(); return true; },
  });
  const subscription = { unsubscribe: async () => { state.unsubscribes++; state.subscribed = false; return true; } };
  install('navigator', {
    serviceWorker: {
      getRegistrations: async () => [{ pushManager: { getSubscription: async () => (state.subscribed ? subscription : null) } }],
    },
  });
  const storage = memoryStorage();
  install('localStorage', storage);
  const enable = async (roomId: string) => {
    const tag = pushTagFor(roomId, storage);
    saveNotifyPref(storage, roomId, true);
    storePushRevocationInfo(roomId, { endpoint: 'https://fcm.googleapis.com/x', tag }, storage);
    await rememberPushRoom(tag, { roomId, label: roomId, kind: 'chat' });
    return tag;
  };
  return { state, cached, storage, enable };
}

test('importing a backup never replaces a stored secret but fills a missing one', async () => {
  try {
    installVaultIdb();
    install('location', { hostname: 'localhost' });
    install('navigator', {
      credentials: {
        create: async () => ({
          rawId: new ArrayBuffer(32),
          getClientExtensionResults: () => ({ prf: { enabled: true, results: { first: new ArrayBuffer(32) } } }),
        }),
      },
    });
    assert.equal(await createPasskey('test'), 'ok');
    const row = { kind: 'chat' as const, roomId: 'team-room', mode: 'live', label: 'Team', secret: 'original-password' };
    assert.equal(await importVaultRows([row, { ...row, roomId: 'named', secret: null as unknown as string }]), 2);
    const before = (await getRoom('chat', 'team-room'))!.secret!;

    assert.equal(await importVaultRows([{ ...row, label: 'Renamed', secret: 'attacker-password' }]), 1);
    const after = (await getRoom('chat', 'team-room'))!;
    assert.deepEqual(after.secret, before);
    assert.equal(after.label, 'Renamed');
    assert.equal((await revealSecret(after))?.value, 'original-password');

    await importVaultRows([{ ...row, secret: null as unknown as string }]);
    assert.deepEqual((await getRoom('chat', 'team-room'))!.secret, before);
    await importVaultRows([{ ...row, roomId: 'named', secret: 'added-password' }]);
    assert.equal((await revealSecret((await getRoom('chat', 'named'))!))?.value, 'added-password');
  } finally {
    uninstall();
  }
});

test('forgetting a room drops its push traces and keeps the subscription other rooms use', async () => {
  try {
    const push = installPush();
    await push.enable('alpha');
    const beta = await push.enable('beta');
    const first = await forgetPushSubscriptionForRoom('alpha', push.storage);
    assert.equal(first.info?.endpoint, 'https://fcm.googleapis.com/x');
    assert.equal(first.unsubscribed, false);
    assert.equal(push.state.unsubscribes, 0);
    assert.deepEqual([...push.cached.keys()], [`/push-room/${beta}`]);
    assert.equal(loadNotifyPref(push.storage, 'alpha'), false);
    assert.equal(loadPushRevocationInfo('alpha', push.storage), null);
    assert.equal(push.storage.getItem('encrypt.click:chat-push-tag:alpha'), null);

    await push.enable('gamma');
    push.cached.clear();
    assert.equal((await forgetPushSubscriptionForRoom('gamma', push.storage)).unsubscribed, false);
    assert.equal((await forgetPushSubscriptionForRoom('beta', push.storage)).unsubscribed, true);
    assert.equal(push.state.unsubscribes, 1);
  } finally {
    uninstall();
  }
});

test('a link password that meets a saved room of the same name is not used to open that room', async () => {
  try {
    installVaultIdb();
    const opened: string[] = [];
    install('location', { hostname: 'localhost', assign: (href: string) => { opened.push(href); } });
    const tab = memoryStorage();
    install('sessionStorage', tab);
    const visit = async (password: string) => {
      const noted = notePasswordFromLink('chat', 'team-room', password);
      tab.setItem('chat-pw:team-room', password);
      await noted;
    };
    await visit('mine');
    assert.equal(passwordFromLink('chat', 'team-room'), false, 'no room of that name is saved yet');
    assert.equal(await importVaultRows([{ kind: 'chat', roomId: 'team-room', mode: 'live', label: 'Team', secret: null }]), 1);
    const saved = (await getRoom('chat', 'team-room'))!;
    await visit('mine');
    assert.equal(passwordFromLink('chat', 'team-room'), false, 'the password already in use says nothing new');
    await openRoom(saved);
    assert.equal(tab.getItem('chat-pw:team-room'), 'mine');

    await visit('of somebody else');
    assert.equal(passwordFromLink('chat', 'team-room'), true);
    await openRoom(saved);
    assert.equal(tab.length, 0, 'the page asks for the password');
    assert.deepEqual(opened, ['/chat/team-room', '/chat/team-room']);

    await visit('of somebody else');
    handOffPassword('chat', 'team-room', 'typed');
    dropPasswordFromLink('chat', 'team-room');
    assert.equal(tab.getItem('chat-pw:team-room'), 'typed');
  } finally {
    uninstall();
  }
});

test('forgetting a room removes its password and records and leaves other rooms alone', async () => {
  try {
    const stores = installVaultIdb();
    const boards = stores.get('docs')!;
    const identities = stores.get('rooms')!;
    installPush();
    for (const kind of ['chat', 'whiteboard'] as const) {
      const local = memoryStorage();
      const tab = memoryStorage();
      install('localStorage', local);
      install('sessionStorage', tab);
      const channels = await Promise.all(['alpha', 'alpha-2'].map(async (roomId) => (await roomSecret('pw', roomId, kind)).channel));
      const fill = (roomId: string, channel: string) => {
        for (const name of ['chat-trust', 'chat-verified', 'chat-burned', 'alias', 'nick']) local.setItem(`encrypt.click:${name}:${kind}:${channel}`, 'x');
        tab.setItem(`${kind === 'chat' ? 'chat-pw' : 'wb-pw'}:${roomId}`, 'pw');
        tab.setItem(`room-link:${kind}:${roomId}`, '1');
        tab.setItem(`room-lock:${channel}`, 'x');
        if (kind === 'whiteboard') return void tab.setItem(`wb-weak-ok:${roomId}`, '1');
        local.setItem(`encrypt:joined:${roomId}`, '1');
        local.setItem(`encrypt.click:chat-mode:${channel}`, 'x');
        local.setItem(`encrypt.click:chat-history:v3:${roomId}:${channel}`, '[]');
        for (const name of ['outbox', 'schedule']) tab.setItem(`encrypt.click:chat-${name}:v1:${roomId}:${channel}`, 'x');
      };
      fill('alpha-2', channels[1]);
      const others = [local.length, tab.length];
      fill('alpha', channels[0]);
      boards.clear();
      for (const channel of channels) {
        boards.set(channel, {});
        identities.set(`${kind}:${channel}`, {});
      }
      local.setItem('encrypt.click:chat-last-view', JSON.stringify({ room: 'alpha', kind }));
      if (kind === 'chat') tab.setItem('chat-room-config', JSON.stringify({ room: 'alpha' }));
      const pending = forgetRoom(entry({ roomId: 'alpha', id: `${kind}:alpha`, kind }));
      const { cleared } = await pending;
      assert.equal([...Array(tab.length)].some((_, i) => /-pw:alpha$/.test(tab.key(i)!)), false, 'the password goes first');
      await cleared;
      assert.deepEqual([local.length, tab.length], others, kind);
      assert.deepEqual([...identities.keys()].filter((key) => key.startsWith(`${kind}:`)), [`${kind}:${channels[1]}`], 'its signing identity goes too');
      assert.deepEqual([...boards.keys()], kind === 'whiteboard' ? [channels[1]] : channels, 'the sealed copy of a board goes when its password is known');
      assert.equal(tab.getItem(`${kind === 'chat' ? 'chat-pw' : 'wb-pw'}:alpha-2`), 'pw');
    }
  } finally {
    uninstall();
  }
});

test('forgetting an identity creates no database where there was none', async () => {
  try {
    const log: string[] = [];
    install('indexedDB', {
      open: () => {
        const request: any = { transaction: { abort: () => { log.push('abort'); queueMicrotask(() => request.onerror()); } } };
        queueMicrotask(() => request.onupgradeneeded());
        return request;
      },
    });
    await forgetRoomIdentity('chat:x');
    assert.deepEqual(log, ['abort']);
  } finally {
    uninstall();
  }
});

test('forgetting a room is announced to the pages that have it open, and to nobody else', async () => {
  const stops: (() => void)[] = [];
  const seen: unknown[] = [];
  const wire = new BroadcastChannel('encrypt.click:room-forgotten');
  wire.onmessage = ({ data }: any) => { seen.push(data); };
  const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5)); };
  try {
    installVaultIdb();
    installPush();
    install('sessionStorage', memoryStorage());
    const heard: string[] = [];
    for (const [kind, roomId] of [['chat', 'alpha'], ['whiteboard', 'alpha'], ['chat', 'beta']] as const) stops.push(watchRoomForgotten(kind, roomId, () => { heard.push(`${kind} ${roomId}`); }));
    await importVaultRows([{ kind: 'chat', roomId: 'alpha', mode: 'live', label: 'Private name', secret: null }]);
    const saved = (await getRoom('chat', 'alpha'))!;
    await (await forgetRoom(saved, 'pw')).cleared;
    await until(() => heard.length > 0 && seen.length > 0);
    assert.deepEqual(heard, ['chat alpha']);
    assert.deepEqual(seen, [{ kind: 'chat', roomId: 'alpha', saved: true }, { kind: 'chat', roomId: 'alpha' }], 'nothing but the kind and the name');

    await importVaultRows([{ kind: 'chat', roomId: 'alpha', mode: 'live', label: 'Alpha', secret: null }]);
    for (const data of [{ kind: 'chat', roomId: 'alpha' }, null, 'chat', { kind: 'chat' }]) wire.postMessage(data);
    await (await forgetRoom(entry({ roomId: 'beta', id: 'chat:beta' }))).cleared;
    await until(() => heard.length > 1);
    assert.deepEqual(heard, ['chat alpha', 'chat beta'], 'a room that is saved again by then stays as it is');

    stops.pop()!();
    await (await forgetRoom(entry({ roomId: 'beta', id: 'chat:beta' }))).cleared;
    await until(() => seen.length > 4);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(heard.length, 2);
  } finally {
    stops.forEach((stop) => stop());
    wire.close();
    uninstall();
  }
});

test('saving a room is announced as well, and one announcement is dealt with before the next', async () => {
  const heard: string[] = [];
  const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5)); };
  let release = () => {};
  const stop = watchRoomForgotten('chat', 'alpha', async () => {
    heard.push('forgotten');
    await new Promise<void>((resolve) => { release = resolve; });
    heard.push('cleaned');
  }, () => { heard.push('saved'); });
  try {
    installVaultIdb();
    installPush();
    install('sessionStorage', memoryStorage());
    const save = () => saveRoom({ kind: 'chat', roomId: 'alpha', mode: 'live', label: 'Alpha' }, null, { withSecret: false, passkeyName: '' });
    assert.equal(await save(), 'saved-name');
    await until(() => heard.length > 0);
    await (await forgetRoom((await getRoom('chat', 'alpha'))!, 'pw')).cleared;
    await until(() => heard.length > 1);
    await save();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(heard, ['saved', 'forgotten']);
    release();
    await until(() => heard.length > 3);
    assert.deepEqual(heard, ['saved', 'forgotten', 'cleaned', 'saved']);
  } finally {
    stop();
    uninstall();
  }
});

test('a tab that missed a room being forgotten drops the password it kept', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const later = () => context.mock.timers.tick(1000);
  const row = (roomId: string, kind: 'chat' | 'whiteboard' = 'chat') => ({ kind, roomId, mode: 'live', label: roomId, secret: null });
  try {
    const stores = installVaultIdb();
    installPush();
    for (const kind of ['chat', 'whiteboard'] as const) {
      const key = `${kind === 'chat' ? 'chat-pw' : 'wb-pw'}:alpha`;
      const tab = memoryStorage();
      const other = memoryStorage();
      const inOther = async (run: () => Promise<unknown>) => {
        install('sessionStorage', other);
        try { await run(); } finally { install('sessionStorage', tab); }
      };
      const forget = async (roomId: string) => { await (await forgetRoom((await getRoom(kind, roomId))!, 'pw')).cleared; };
      const enter = async () => { later(); tab.setItem(key, 'pw'); await noteKeptPassword(kind, 'alpha'); later(); };
      install('sessionStorage', tab);

      await importVaultRows([row('alpha', kind), row('beta', kind)]);
      await enter();
      assert.equal(await dropForgottenPassword(kind, 'alpha'), '', 'still saved');
      await inOther(() => forget('beta'));
      assert.equal(await dropForgottenPassword(kind, 'alpha'), '', 'another room was forgotten');
      const { channel } = await roomSecret('pw', 'alpha', kind);
      tab.setItem(`room-lock:${channel}`, 'pass');
      await inOther(() => forget('alpha'));
      assert.equal(await dropForgottenPassword(kind, 'alpha'), 'pw');
      assert.equal(tab.length, 0, 'with everything else this tab kept for the room');

      await enter();
      assert.equal(await dropForgottenPassword(kind, 'alpha'), '', 'opened again on purpose, without saving it');
      await inOther(async () => { await importVaultRows([row('alpha', kind)]); });
      assert.equal(await dropForgottenPassword(kind, 'alpha'), '', 'saved elsewhere since');
      await inOther(() => forget('alpha'));
      assert.equal(await dropForgottenPassword(kind, 'alpha'), '', 'this tab had never opened it as a saved room');

      await importVaultRows([row('alpha', kind)]);
      await enter();
      await inOther(async () => { await forget('alpha'); later(); await importVaultRows([row('alpha', kind)]); });
      assert.equal(await dropForgottenPassword(kind, 'alpha'), 'pw', 'an entry made after it was forgotten does not bring the password back');

      await enter();
      await inOther(() => forget('alpha'));
      later();
      handOffPassword(kind, 'alpha', 'pw', tab as unknown as Storage);
      assert.equal(await dropForgottenPassword(kind, 'alpha'), '', 'typed again for this visit');
      await enter();
      await notePasswordFromLink(kind, 'alpha', 'pw', tab as unknown as Storage);
      assert.equal([...Array(tab.length)].some((_, i) => tab.key(i)!.includes('kept')), false, 'a link opens the room by choice');
      tab.removeItem(key);
      await noteKeptPassword(kind, 'alpha');
      assert.equal(tab.length, 0, 'nothing is noted without a password');
    }
    assert.deepEqual([...stores.get('rooms')!.keys()], []);
    assert.equal(typeof stores.get('meta')!.get('forgotten'), 'number', 'what stays names no room');
    assert.equal(stores.get('meta')!.size, 1);
  } finally {
    uninstall();
  }
});

test('forgetting a room does not take the password of another one that was never saved', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    installVaultIdb();
    installPush();
    for (const [kind, key, other] of [['chat', 'chat-pw:mine', 'whiteboard'], ['whiteboard', 'wb-pw:mine', 'chat']] as const) {
      const tab = memoryStorage();
      install('sessionStorage', tab);
      tab.setItem(key, 'generated');
      await noteKeptPassword(kind, 'mine');
      context.mock.timers.tick(1000);
      install('sessionStorage', memoryStorage());
      await importVaultRows([{ kind: other, roomId: 'unrelated', mode: 'live', label: 'Unrelated', secret: null }]);
      context.mock.timers.tick(1000);
      await (await forgetRoom((await getRoom(other, 'unrelated'))!, 'pw')).cleared;
      install('sessionStorage', tab);
      for (let reload = 0; reload < 2; reload++) {
        assert.equal(await dropForgottenPassword(kind, 'mine'), '');
        assert.equal(tab.getItem(key), 'generated');
        await noteKeptPassword(kind, 'mine');
      }
    }
  } finally {
    uninstall();
  }
});

test('the note about a kept password goes with the password when the app locks or the device is wiped', async () => {
  try {
    installVaultIdb();
    for (const clear of [clearRoomPasswordHandoffs, (tab: Storage) => wipeRoomStorage(null, tab)]) {
      const tab = memoryStorage() as unknown as Storage;
      install('sessionStorage', tab);
      tab.setItem('chat-pw:alpha', 'pw');
      await noteKeptPassword('chat', 'alpha');
      assert.equal(tab.length, 2);
      clear(tab);
      assert.equal(tab.length, 0);
    }
  } finally {
    uninstall();
  }
});

test('removing a saved room or the whole vault revokes the push subscription', async () => {
  try {
    installVaultIdb();
    const push = installPush();
    await push.enable('alpha');
    await forgetRoom(entry({ roomId: 'alpha', id: 'chat:alpha' }));
    assert.equal(push.cached.size, 0);
    assert.equal(push.state.unsubscribes, 1);

    push.state.subscribed = true;
    await push.enable('beta');
    assert.equal((await forgetEverything()).ok, true);
    assert.equal(push.cached.size, 0);
    assert.equal(push.state.unsubscribes, 2);
  } finally {
    uninstall();
  }
});

test('revoking push subscriptions reports failure instead of hanging', async () => {
  try {
    install('navigator', { serviceWorker: { getRegistrations: () => new Promise(() => {}) } });
    assert.equal(await revokeAllPushSubscriptions(10), false);
    install('navigator', { serviceWorker: { getRegistrations: async () => [{ pushManager: { getSubscription: async () => ({ unsubscribe: async () => false }) } }] } });
    assert.equal(await revokeAllPushSubscriptions(), false);
    install('navigator', {});
    assert.equal(await revokeAllPushSubscriptions(), true);
  } finally {
    uninstall();
  }
});

test('push room data is not written back during a wipe', async () => {
  try {
    const push = installPush();
    beginWipeEpoch();
    await rememberPushRoom('A'.repeat(22), { roomId: 'alpha', label: 'alpha', kind: 'chat' });
    storePushRevocationInfo('alpha', { endpoint: 'https://fcm.googleapis.com/x', tag: 'A'.repeat(22) }, push.storage);
    assert.equal(push.cached.size, 0);
    assert.equal(push.storage.length, 0);
  } finally {
    endWipeEpoch();
    uninstall();
  }
});
