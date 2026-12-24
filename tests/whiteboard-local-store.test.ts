import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  allowLocalBoards,
  clearLocalBoard,
  forgetLocalBoards,
  loadLocalBoard,
  saveLocalBoard,
  suppressLocalBoards,
} from '../src/lib/whiteboardLocalStore';
import { PANIC_FLAG, beginWipeEpoch, endWipeEpoch, getWipeEpoch, wipeRoomStorage } from '../src/lib/appWipe';

function installMemoryIdb() {
  const dbs = new Map<string, Map<string, unknown>>();

  class MemRequest<T> {
    result!: T;
    error: DOMException | null = null;
    onsuccess: ((ev: Event) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    onupgradeneeded: ((ev: Event) => void) | null = null;
    onblocked: ((ev: Event) => void) | null = null;
    _succeed(value: T) {
      queueMicrotask(() => {
        this.result = value;
        this.onsuccess?.(new Event('success'));
      });
    }
  }

  class MemStore {
    constructor(private data: Map<string, unknown>) {}
    get(key: string) {
      const req = new MemRequest<unknown>();
      req._succeed(this.data.has(key) ? this.data.get(key) : undefined);
      return req as unknown as IDBRequest;
    }
    put(value: unknown, key: string) {
      this.data.set(String(key), value);
      const req = new MemRequest<unknown>();
      req._succeed(value);
      return req as unknown as IDBRequest;
    }
    delete(key: string) {
      this.data.delete(String(key));
      const req = new MemRequest<undefined>();
      req._succeed(undefined);
      return req as unknown as IDBRequest;
    }
  }

  class MemTx {
    constructor(private data: Map<string, unknown>) {}
    objectStore() {
      return new MemStore(this.data);
    }
  }

  class MemDb {
    objectStoreNames = { contains: () => true };
    constructor(private data: Map<string, unknown>) {}
    transaction() {
      return new MemTx(this.data);
    }
    close() {}
    createObjectStore() {
      return new MemStore(this.data);
    }
  }

  const indexedDB = {
    open(name: string) {
      const req = new MemRequest<MemDb>();
      const created = !dbs.has(name);
      if (created) dbs.set(name, new Map());
      const db = new MemDb(dbs.get(name)!);
      queueMicrotask(() => {
        req.result = db;
        if (created) req.onupgradeneeded?.(new Event('upgradeneeded') as IDBVersionChangeEvent);
        req.onsuccess?.(new Event('success'));
      });
      return req as unknown as IDBOpenDBRequest;
    },
    deleteDatabase(name: string) {
      dbs.delete(name);
      const req = new MemRequest<undefined>();
      req._succeed(undefined);
      return req as unknown as IDBOpenDBRequest;
    },
  };

  Object.defineProperty(globalThis, 'indexedDB', { value: indexedDB, configurable: true });
  return indexedDB;
}

beforeEach(() => {
  allowLocalBoards();
  installMemoryIdb();
  try {
    localStorage.removeItem('encrypt.click:panic-wipe');
  } catch {}
});

test('sealed board snapshots round-trip in the local store', async () => {
  const channel = 'a'.repeat(64);
  await saveLocalBoard(channel, 'sealed-payload-one');
  const loaded = await loadLocalBoard(channel);
  assert.ok(loaded);
  assert.equal(loaded!.v, 1);
  assert.equal(loaded!.sealed, 'sealed-payload-one');
  assert.ok(Number.isFinite(loaded!.at));
});

test('clearing one channel leaves others alone', async () => {
  await saveLocalBoard('chan-a', 'aaa');
  await saveLocalBoard('chan-b', 'bbb');
  await clearLocalBoard('chan-a');
  assert.equal(await loadLocalBoard('chan-a'), null);
  assert.equal((await loadLocalBoard('chan-b'))?.sealed, 'bbb');
});

test('panic suppression blocks saves until allowLocalBoards', async () => {
  const channel = 'p'.repeat(64);
  await saveLocalBoard(channel, 'before');
  suppressLocalBoards();
  await saveLocalBoard(channel, 'during-panic');
  assert.equal((await loadLocalBoard(channel))?.sealed, 'before');
  allowLocalBoards();
  await saveLocalBoard(channel, 'after');
  assert.equal((await loadLocalBoard(channel))?.sealed, 'after');
});

test('forgetLocalBoards drops the database', async () => {
  await saveLocalBoard('x'.repeat(64), 'gone');
  await forgetLocalBoards();
  allowLocalBoards();
  assert.equal(await loadLocalBoard('x'.repeat(64)), null);
});

const emptyStorage = () => ({ length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} }) as Storage;

test('a snapshot sealed before a wipe finished is not written back afterwards', async () => {
  const channel = 'w'.repeat(64);
  const beforeWipe = getWipeEpoch();
  beginWipeEpoch();
  suppressLocalBoards();
  const duringWipe = getWipeEpoch();
  await forgetLocalBoards();
  endWipeEpoch();
  allowLocalBoards();
  await saveLocalBoard(channel, 'sealed-before', beforeWipe);
  await saveLocalBoard(channel, 'sealed-during', duringWipe);
  assert.equal(await loadLocalBoard(channel), null);
  await saveLocalBoard(channel, 'sealed-after', getWipeEpoch());
  assert.equal((await loadLocalBoard(channel))?.sealed, 'sealed-after');
});

test('sweeping room storage invalidates board saves that captured the earlier epoch', async () => {
  const epoch = getWipeEpoch();
  wipeRoomStorage(emptyStorage(), emptyStorage());
  await saveLocalBoard('s'.repeat(64), 'stale', epoch);
  assert.equal(await loadLocalBoard('s'.repeat(64)), null);
});

test('a wipe that starts while the database opens stops the write', async () => {
  const idb = installMemoryIdb();
  const open = idb.open;
  idb.open = (name: string) => {
    beginWipeEpoch();
    return open(name);
  };
  await saveLocalBoard('o'.repeat(64), 'late');
  idb.open = open;
  endWipeEpoch();
  assert.equal(await loadLocalBoard('o'.repeat(64)), null);
});

test('the panic flag of a running wipe blocks board saves, one left behind does not', async () => {
  const channel = 'f'.repeat(64);
  const flag = async (value: string, save: () => Promise<void>) => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: (key: string) => (key === PANIC_FLAG ? value : null), removeItem: () => {} },
      configurable: true,
    });
    try {
      await save();
    } finally {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  };
  await flag(String(Date.now()), () => saveLocalBoard(channel, 'flagged'));
  assert.equal(await loadLocalBoard(channel), null);
  await saveLocalBoard(channel, 'after');
  assert.equal((await loadLocalBoard(channel))?.sealed, 'after', 'the flag does not outlast the wipe');
  await flag(String(Date.now() - 120_000), () => saveLocalBoard(channel, 'beside an old flag'));
  assert.equal((await loadLocalBoard(channel))?.sealed, 'beside an old flag');
});

test('forgetLocalBoards reports a deletion the browser never confirms', async () => {
  const idb = installMemoryIdb();
  idb.deleteDatabase = () => ({}) as IDBOpenDBRequest;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const pending = forgetLocalBoards();
    await new Promise((resolve) => setImmediate(resolve));
    mock.timers.tick(2500);
    assert.deepEqual(await pending, { ok: false, blocked: false, timedOut: true });
  } finally {
    mock.timers.reset();
  }
});
