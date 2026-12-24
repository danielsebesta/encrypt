import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LOCK_TIMEOUT_MS,
  clearAppCaches,
  loadDefaultRoomMode,
  loadHapticsMode,
  loadKeepAwake,
  loadLockTimeoutMs,
  loadReduceMotion,
  loadReduceTransparency,
  saveDefaultRoomMode,
  saveHapticsMode,
  saveKeepAwake,
  saveLockTimeoutMs,
  saveReduceMotion,
  saveReduceTransparency,
} from '../src/lib/appPrefs';

function stubLocalStorage() {
  const store = new Map<string, string>();
  const ls = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  return store;
}

describe('app prefs', () => {
  it('clears cached files but keeps the worker that receives shares, shared items and notifications', async () => {
    const names = new Set(['encrypt-shell-v1', 'encrypt-shell-v2', 'encrypt-push-rooms', 'push-text', 'share-target-inbox', 'other']);
    const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    let unregistered = 0;
    const registration = { unregister: async () => { unregistered++; return true; } };
    Object.defineProperty(globalThis, 'navigator', {
      value: { serviceWorker: { getRegistration: async () => registration, getRegistrations: async () => [registration] } }, configurable: true,
    });
    Object.defineProperty(globalThis, 'caches', { value: { keys: async () => [...names], delete: async (name: string) => names.delete(name) }, configurable: true });
    try {
      assert.equal(await clearAppCaches(), true);
      assert.deepEqual([...names], ['encrypt-push-rooms', 'push-text', 'share-target-inbox', 'other']);
      assert.equal(unregistered, 0);
      Object.defineProperty(globalThis, 'caches', { value: { keys: async () => { throw new Error('denied'); } }, configurable: true });
      assert.equal(await clearAppCaches(), false);
    } finally {
      Reflect.deleteProperty(globalThis, 'caches');
      if (before) Object.defineProperty(globalThis, 'navigator', before);
    }
  });

  it('migrates the legacy haptics toggle', () => {
    const store = stubLocalStorage();
    store.set('encrypt-app-haptics', '0');
    assert.equal(loadHapticsMode(), 'off');
    store.set('encrypt-app-haptics', '1');
    assert.equal(loadHapticsMode(), 'all');
    saveHapticsMode('essential');
    assert.equal(loadHapticsMode(), 'essential');
    assert.equal(store.get('encrypt-app-haptics'), '1');
  });

  it('defaults and persists lock timeout, keep-awake, room mode and motion', () => {
    stubLocalStorage();
    assert.equal(loadLockTimeoutMs(), DEFAULT_LOCK_TIMEOUT_MS);
    assert.equal(loadKeepAwake(), true);
    assert.equal(loadDefaultRoomMode(), 'live');
    assert.equal(loadReduceMotion(), false);

    saveLockTimeoutMs(300_000);
    saveKeepAwake(false);
    saveDefaultRoomMode('ttl');
    saveReduceMotion(true);

    assert.equal(loadLockTimeoutMs(), 300_000);
    assert.equal(loadKeepAwake(), false);
    assert.equal(loadDefaultRoomMode(), 'ttl');
    assert.equal(loadReduceMotion(), true);
  });

  it('reduce transparency follows the system until the user picks a value', () => {
    stubLocalStorage();
    assert.equal(loadReduceTransparency(), null);
    saveReduceTransparency(true);
    assert.equal(loadReduceTransparency(), true);
    saveReduceTransparency(false);
    assert.equal(loadReduceTransparency(), false);
  });
});
