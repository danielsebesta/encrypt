const PASSWORD_SS_PREFIXES: readonly string[] = ['chat-pw:', 'wb-pw:'];
const PASSWORD_SS_KEYS: readonly string[] = ['chat-password', 'chat-share-password', 'whiteboard-password', 'whiteboard-share-password'];

export const WIPE_LS_PREFIXES: readonly string[] = ['encrypt.click:chat-', 'encrypt.click:alias:', 'encrypt.click:nick:', 'encrypt:joined:'];
export const WIPE_SS_PREFIXES: readonly string[] = [...PASSWORD_SS_PREFIXES, 'encrypt-click:once:', 'encrypt.click:chat-', 'wb-weak-ok:', 'room-lock:'];
export const WIPE_SS_KEYS: readonly string[] = [...PASSWORD_SS_KEYS, 'chat-room-config'];
export const PANIC_FLAG = 'encrypt.click:panic-wipe';
export const DEVICE_MARK = 'encrypt.click:device-mark';
const STALE_FLAG_MS = 60_000;
const CLEANUP_TIMEOUT_MS = 3000;

let wipeEpoch = 0;
let activeWiping = false;
let deviceMark: string | null = null;
let leaving = false;
let stopListening: (() => void) | null = null;
const wipeCleanups = new Set<() => unknown>();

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

function adoptDeviceMark(): void {
  try {
    let mark = localStorage.getItem(DEVICE_MARK);
    if (!mark) {
      mark = crypto.getRandomValues(new Uint32Array(4)).join('-');
      localStorage.setItem(DEVICE_MARK, mark);
    }
    deviceMark = mark;
  } catch {
    deviceMark = null;
  }
}

/** A wipe replaces the mark, so a page that slept through the short-lived panic flag still finds out later. */
export function renewDeviceMark(): void {
  deviceMark = null;
  try {
    localStorage.removeItem(DEVICE_MARK);
  } catch {}
  if (wipeCleanups.size) adoptDeviceMark();
}

function wipedElsewhere(): boolean {
  if (deviceMark === null) return false;
  try {
    return localStorage.getItem(DEVICE_MARK) !== deviceMark;
  } catch {
    return false;
  }
}

function dropStalePanicFlag(): void {
  try {
    const raw = localStorage.getItem(PANIC_FLAG);
    if (raw && Math.abs(Date.now() - Number(raw)) > STALE_FLAG_MS) localStorage.removeItem(PANIC_FLAG);
  } catch {}
}

function leaveWipedPage(): void {
  if (leaving) return;
  leaving = true;
  // Stays in progress until the reload, so nothing closing now can write anything back.
  beginWipeEpoch();
  const cleanups = Promise.allSettled([...wipeCleanups].map(async (cleanup) => cleanup()));
  const timeout = new Promise((resolve) => setTimeout(resolve, CLEANUP_TIMEOUT_MS));
  void Promise.race([cleanups, timeout]).then(() => location.reload());
}

function listenForWipe(): () => void {
  const check = () => {
    if (wipedElsewhere()) leaveWipedPage();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === PANIC_FLAG && event.newValue) leaveWipedPage();
    else if (event.key === DEVICE_MARK || event.key === null) check();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') check();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', check);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

/**
 * For every page that holds device data in memory. When another tab wipes the device, `cleanup` drops the page's
 * copies, writes stay blocked through `wipedSince`, and the page reloads. Returns the function that stops watching.
 */
export function watchDeviceWipe(cleanup: () => unknown): () => void {
  const entry = () => cleanup();
  if (!wipeCleanups.size) {
    dropStalePanicFlag();
    adoptDeviceMark();
    stopListening = listenForWipe();
  }
  wipeCleanups.add(entry);
  return () => {
    if (!wipeCleanups.delete(entry) || wipeCleanups.size) return;
    stopListening?.();
    stopListening = null;
    deviceMark = null;
    leaving = false;
  };
}

export function isWipeInProgress(storage?: Storage | null): boolean {
  return activeWiping || wipedElsewhere() || flagged(() => storage) || flagged(() => globalThis.localStorage) || flagged(() => globalThis.sessionStorage);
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
