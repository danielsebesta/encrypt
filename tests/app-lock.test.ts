import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LOCK_AFTER_MS, clearLock, fromBase64Url, isAppLocked, prepareLockScreen, shouldLock, toBase64Url, unlock } from '../src/lib/appLock';
import { createPasskey, vaultSessionKey } from '../src/lib/roomVault';

describe('app lock', () => {
  it('locks only after the background grace period', () => {
    assert.equal(shouldLock(0, 1_000_000), false);
    assert.equal(shouldLock(1000, 1000 + LOCK_AFTER_MS - 1), false);
    assert.equal(shouldLock(1000, 1000 + LOCK_AFTER_MS), true);
  });

  it('locks immediately when the timeout is zero', () => {
    assert.equal(shouldLock(1000, 1001, 0), true);
    assert.equal(shouldLock(0, 1001, 0), false);
  });

  it('honours a custom grace period', () => {
    assert.equal(shouldLock(1000, 1000 + 59_999, 60_000), false);
    assert.equal(shouldLock(1000, 1000 + 60_000, 60_000), true);
  });

  it('round-trips credential ids', () => {
    const bytes = Uint8Array.from([0, 1, 250, 251, 252, 253, 254, 255, 62, 63]);
    const text = toBase64Url(bytes);
    assert.match(text, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(Array.from(fromBase64Url(text)), Array.from(bytes));
  });
});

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

const installed: string[] = [];
function install(name: string, value: unknown) {
  installed.push(name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

async function unlockedVault() {
  install('indexedDB', {
    open() {
      const open = {} as { result: unknown; onsuccess?: () => void };
      queueMicrotask(() => {
        open.result = {
          close() {},
          transaction() {
            const tx = { objectStore: () => ({ put: () => ({}) }), oncomplete: null as null | (() => void) };
            queueMicrotask(() => tx.oncomplete?.());
            return tx;
          },
        };
        open.onsuccess?.();
      });
      return open;
    },
  });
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
  assert.ok(vaultSessionKey());
}

describe('engaging the app lock', () => {
  afterEach(() => {
    clearLock();
    for (const name of installed.splice(0)) Reflect.deleteProperty(globalThis, name);
  });

  for (const [mode, mark] of [['vault', 'vault'], ['credential-id', 'A'.repeat(43)]]) {
    it(`drops the vault key and every room password handoff (${mode} lock)`, async () => {
      await unlockedVault();
      const session = memoryStorage({
        'chat-pw:alpha': 'secret',
        'wb-pw:board': 'secret',
        'chat-password': 'secret',
        'chat-share-password': 'secret',
        'whiteboard-password': 'secret',
        'whiteboard-share-password': 'secret',
        'encrypt.click:chat-outbox:v1:alpha:main': 'sealed',
        'encrypt-app-redirect': 'install',
      });
      install('sessionStorage', session);
      install('localStorage', memoryStorage({ 'encrypt-app-lock': mark }));
      assert.equal(isAppLocked(), false);
      prepareLockScreen();
      assert.equal(isAppLocked(), true);
      assert.equal(vaultSessionKey(), null);
      assert.deepEqual(
        Array.from({ length: session.length }, (_, i) => session.key(i)),
        ['encrypt.click:chat-outbox:v1:alpha:main', 'encrypt-app-redirect'],
      );
    });
  }

  it('stays locked until the passkey check succeeds', async () => {
    let assertion: object | null = null;
    install('localStorage', memoryStorage({ 'encrypt-app-lock': 'A'.repeat(43) }));
    install('location', { hostname: 'localhost' });
    install('navigator', { credentials: { get: async () => assertion } });
    prepareLockScreen();
    assert.equal(await unlock(), false);
    assert.equal(isAppLocked(), true);
    assertion = {};
    const aborted = new AbortController();
    aborted.abort();
    await unlock({ signal: aborted.signal });
    assert.equal(isAppLocked(), true);
    assert.equal(await unlock(), true);
    assert.equal(isAppLocked(), false);
  });
});
