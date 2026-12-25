import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PANIC_FLAG, WIPE_LS_PREFIXES, WIPE_SS_KEYS, WIPE_SS_PREFIXES, beginWipeEpoch, clearRoomPasswordHandoffs, endWipeEpoch, getWipeEpoch,
  isWipeInProgress, wipeRoomStorage, wipedSince,
} from '../src/lib/appWipe';
import { deleteIdbDatabase, unconfirmedIdbDeletions } from '../src/lib/idbDelete';
import { forgetChatIdentity, loadRoomIdentity } from '../src/lib/chatIdentity';
import { generateSigningIdentity } from '../src/lib/roomSignature';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

const NOT_STORAGE = new Set(['encrypt.click:', 'encrypt.click:safety-v5:']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(astro|svelte|ts)$/.test(name)) out.push(full);
  }
  return out;
}

function memoryStorage(entries: Record<string, string>): Storage {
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

const keys = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i)!).sort();
const covered = (prefix: string) => [...WIPE_LS_PREFIXES, ...WIPE_SS_PREFIXES].some((p) => prefix.startsWith(p));

test('every room-scoped storage key prefix in src is on the panic wipe list', () => {
  const prefixes = new Set<string>();
  for (const file of walk(SRC)) {
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/['"`](encrypt[\w.-]*:(?:[\w.-]+:)*)(?=['"`]|\$\{)/g)) prefixes.add(m[1]);
    for (const m of text.matchAll(/(?:local|session)Storage\.(?:setItem|getItem)\(\s*`([^`$]+)\$\{/g)) prefixes.add(m[1]);
  }
  assert.ok(prefixes.has('encrypt:joined:'), 'scanner finds the join stamp prefix');
  const missing = [...prefixes].filter((p) => !NOT_STORAGE.has(p) && !covered(p));
  assert.deepEqual(missing, [], 'add these to WIPE_LS_PREFIXES / WIPE_SS_PREFIXES in src/lib/appWipe.ts or to NOT_STORAGE here');
});

test('wipeRoomStorage removes room traces and keeps app preferences', () => {
  const local = memoryStorage({
    'encrypt:joined:alpha-room': '1767225600000',
    'encrypt.click:chat-trust:alpha-room': '{}',
    'encrypt.click:chat-history:v3:alpha-room:main': '[]',
    'encrypt.click:chat-last-view': '{}',
    'encrypt.click:alias:alpha-room': '{}',
    'encrypt.click:nick:alpha-room': 'ann',
    'encrypt-app-platform': 'ios',
    'encrypt-app-seed': '#5b6472',
    'chat-blur-when-away': '1',
    [PANIC_FLAG]: '1',
  });
  const session = memoryStorage({
    'chat-pw:alpha-room': 'secret',
    'wb-pw:board': 'secret',
    'encrypt-click:once:abc': '1',
    'wb-weak-ok:board': '1',
    'encrypt.click:chat-draft:alpha': 'x',
    ...Object.fromEntries(WIPE_SS_KEYS.map((k) => [k, 'secret'])),
    'encrypt-app-redirect': 'install',
  });
  assert.ok(WIPE_SS_KEYS.includes('whiteboard-invite-copied'), 'the name of a board is a trace too');
  wipeRoomStorage(local, session);
  assert.deepEqual(keys(local), ['chat-blur-when-away', 'encrypt-app-platform', 'encrypt-app-seed', PANIC_FLAG].sort());
  assert.deepEqual(keys(session), ['encrypt-app-redirect']);

  const kept = memoryStorage({ 'encrypt.click:chat-trust:new-room': '{}' });
  const tab = memoryStorage({ 'chat-pw:alpha-room': 'secret' });
  wipeRoomStorage(null, tab);
  assert.deepEqual([keys(kept).length, tab.length], [1, 0]);
});

test('the wipe and the lock know every handoff a room leaves in the session', () => {
  for (const key of ['chat-pw:a', 'wb-pw:a', 'room-link:chat:a', 'whiteboard-share']) {
    const [wiped, locked] = [memoryStorage({ [key]: 'x' }), memoryStorage({ [key]: 'x' })];
    wipeRoomStorage(null, wiped);
    clearRoomPasswordHandoffs(locked);
    assert.deepEqual([wiped.length, locked.length], [0, 0], key);
  }
});

test('the wipe epoch only moves forward and marks earlier captures stale', () => {
  const before = getWipeEpoch();
  assert.equal(wipedSince(before), false);
  const during = beginWipeEpoch();
  assert.ok(during > before);
  assert.equal(isWipeInProgress(), true);
  assert.equal(wipedSince(during), true);
  endWipeEpoch();
  assert.equal(isWipeInProgress(), false);
  assert.ok(getWipeEpoch() > during);
  assert.equal(wipedSince(during), true);
  const swept = getWipeEpoch();
  wipeRoomStorage(memoryStorage({}), memoryStorage({}));
  assert.equal(wipedSince(swept), true);
});

test('a current panic flag in any storage counts as a wipe in progress', () => {
  const now = String(Date.now());
  assert.equal(isWipeInProgress(memoryStorage({})), false);
  assert.equal(isWipeInProgress(memoryStorage({ [PANIC_FLAG]: now })), true);
  for (const old of ['1', 'x', String(Date.now() - 61_000)]) assert.equal(isWipeInProgress(memoryStorage({ [PANIC_FLAG]: old })), false, old);
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(globalThis, name, { value: memoryStorage({ [PANIC_FLAG]: now }), configurable: true });
    assert.equal(isWipeInProgress(), true, name);
    Reflect.deleteProperty(globalThis, name);
  }
  assert.equal(isWipeInProgress(null), false);
});

test('clearing password handoffs leaves sealed drafts and room config alone', () => {
  const session = memoryStorage({
    'chat-pw:alpha': 'x', 'wb-pw:board': 'x', 'room-link:chat:alpha': '1', 'whiteboard-share': 'board',
    'chat-room-config': '{}', 'encrypt.click:chat-schedule:v1:alpha:main': 'sealed',
  });
  clearRoomPasswordHandoffs(session);
  assert.deepEqual(keys(session), ['chat-room-config', 'encrypt.click:chat-schedule:v1:alpha:main']);
  clearRoomPasswordHandoffs(null);
  clearRoomPasswordHandoffs();
});

type Outcome = 'success' | 'error' | 'blocked' | 'hang' | 'blocked-then-success';

function installDeleteOnly(outcome: Outcome) {
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      deleteDatabase() {
        const request: Record<string, (() => void) | undefined> = {};
        queueMicrotask(() => {
          if (outcome.startsWith('blocked')) request.onblocked?.();
          if (outcome.endsWith('success')) request.onsuccess?.();
          if (outcome === 'error') request.onerror?.();
        });
        return request;
      },
    },
  });
}

test('database deletion reports success only when the browser confirms it', async () => {
  const cases: [Outcome, { ok: boolean; blocked: boolean; timedOut: boolean }][] = [
    ['success', { ok: true, blocked: false, timedOut: false }],
    ['error', { ok: false, blocked: false, timedOut: false }],
    ['hang', { ok: false, blocked: false, timedOut: true }],
    ['blocked', { ok: false, blocked: true, timedOut: true }],
    ['blocked-then-success', { ok: true, blocked: true, timedOut: false }],
  ];
  try {
    for (const [outcome, expected] of cases) {
      installDeleteOnly(outcome);
      assert.deepEqual(await deleteIdbDatabase(`db-${outcome}`, 20), expected, outcome);
    }
    assert.deepEqual(unconfirmedIdbDeletions(), ['db-error', 'db-hang', 'db-blocked']);
    installDeleteOnly('success');
    for (const name of unconfirmedIdbDeletions()) await deleteIdbDatabase(name, 20);
    assert.deepEqual(unconfirmedIdbDeletions(), []);
    installDeleteOnly('error');
    assert.equal((await forgetChatIdentity()).ok, false);
    assert.deepEqual(unconfirmedIdbDeletions(), ['encrypt.click:chat-identity']);
  } finally {
    Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

function installIdentityIdb({ failRead = false, stored = {} as Record<string, unknown> } = {}) {
  const log = { opened: 0, closed: 0, writes: 0 };
  const data = new Map<string, unknown>(Object.entries(stored));
  const answer = (result: unknown, fail = false) => {
    const request: { result: unknown; error: Error; onsuccess?: () => void; onerror?: () => void } = { result, error: new Error('read') };
    queueMicrotask(() => (fail ? request.onerror?.() : request.onsuccess?.()));
    return request;
  };
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open() {
        log.opened++;
        return answer({
          close: () => { log.closed++; },
          transaction: () => ({
            objectStore: () => ({
              get: (key: string) => answer(data.get(key), failRead),
              put: (value: unknown, key: string) => { log.writes++; data.set(key, value); return answer(key); },
            }),
          }),
        });
      },
    },
  });
  return log;
}

test('loading a room identity closes its database connection', async () => {
  try {
    const log = installIdentityIdb();
    const created = await loadRoomIdentity('alpha');
    assert.equal((await loadRoomIdentity('alpha')).publicKey, created.publicKey);
    assert.deepEqual(log, { opened: 2, closed: 2, writes: 1 });
    const broken = installIdentityIdb({ failRead: true });
    await loadRoomIdentity('alpha');
    assert.deepEqual(broken, { opened: 1, closed: 1, writes: 0 });
  } finally {
    Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('a stored identity without an ML-DSA seed is replaced by a fresh hybrid one', async () => {
  try {
    const old = await generateSigningIdentity();
    const log = installIdentityIdb({ stored: { alpha: { publicKey: old.publicKey.split('.')[0], privateKey: old.privateKey } } });
    const fresh = await loadRoomIdentity('alpha');
    assert.notEqual(fresh.publicKey, old.publicKey);
    assert.match(fresh.publicKey, /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    assert.equal(fresh.pqSeed.length, 32);
    assert.equal(log.writes, 1);
    assert.equal((await loadRoomIdentity('alpha')).publicKey, fresh.publicKey);
  } finally {
    Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});

test('a room identity is not stored across a wipe', async () => {
  try {
    const log = installIdentityIdb();
    const pending = loadRoomIdentity('alpha');
    wipeRoomStorage(memoryStorage({}), memoryStorage({}));
    await pending;
    assert.deepEqual(log, { opened: 1, closed: 1, writes: 0 });
    beginWipeEpoch();
    await loadRoomIdentity('beta');
    assert.equal(log.opened, 1);
  } finally {
    endWipeEpoch();
    Reflect.deleteProperty(globalThis, 'indexedDB');
  }
});
