const PASSWORD_SS_PREFIXES: readonly string[] = ['chat-pw:', 'wb-pw:'];
const PASSWORD_SS_KEYS: readonly string[] = ['chat-password', 'chat-share-password', 'whiteboard-password', 'whiteboard-share-password'];

export const WIPE_LS_PREFIXES: readonly string[] = ['encrypt.click:chat-', 'encrypt.click:alias:', 'encrypt.click:nick:', 'encrypt:joined:'];
export const WIPE_SS_PREFIXES: readonly string[] = [...PASSWORD_SS_PREFIXES, 'encrypt-click:once:', 'encrypt.click:chat-', 'wb-weak-ok:', 'room-lock:'];
export const WIPE_SS_KEYS: readonly string[] = [...PASSWORD_SS_KEYS, 'chat-room-config'];
export const PANIC_FLAG = 'encrypt.click:panic-wipe';

let wipeEpoch = 0;
let activeWiping = false;

export function getWipeEpoch(): number {
  return wipeEpoch;
}

export function beginWipeEpoch(): number {
  activeWiping = true;
  return ++wipeEpoch;
}

// Moves the epoch again so that a write which captured it during the wipe cannot land afterwards.
export function endWipeEpoch(): void {
  activeWiping = false;
  wipeEpoch++;
}

function flagged(read: () => Storage | null | undefined): boolean {
  try {
    return Boolean(read()?.getItem(PANIC_FLAG));
  } catch {
    return false;
  }
}

export function isWipeInProgress(storage?: Storage | null): boolean {
  return activeWiping || flagged(() => storage) || flagged(() => globalThis.localStorage) || flagged(() => globalThis.sessionStorage);
}

export function wipedSince(epoch: number, storage?: Storage | null): boolean {
  return epoch !== wipeEpoch || isWipeInProgress(storage);
}

function sweep(storage: Storage, drop: (key: string) => boolean) {
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) if (key !== null && drop(key)) storage.removeItem(key);
}

const matches = (key: string, keys: readonly string[], prefixes: readonly string[]) => keys.includes(key) || prefixes.some((p) => key.startsWith(p));

export function clearRoomPasswordHandoffs(storage?: Storage | null): void {
  try {
    const target = storage === undefined ? globalThis.sessionStorage : storage;
    if (target) sweep(target, (key) => matches(key, PASSWORD_SS_KEYS, PASSWORD_SS_PREFIXES));
  } catch {}
}

export function wipeRoomStorage(local: Storage, session: Storage) {
  wipeEpoch++;
  try {
    sweep(local, (key) => WIPE_LS_PREFIXES.some((p) => key.startsWith(p)));
  } catch {}
  try {
    sweep(session, (key) => matches(key, WIPE_SS_KEYS, WIPE_SS_PREFIXES));
  } catch {}
}
