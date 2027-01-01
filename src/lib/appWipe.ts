const PASSWORD_SS_PREFIXES: readonly string[] = ['chat-pw:', 'wb-pw:', 'room-link:'];
const PASSWORD_SS_KEYS: readonly string[] = ['whiteboard-share'];

export const WIPE_LS_PREFIXES: readonly string[] = ['encrypt.click:chat-', 'encrypt.click:alias:', 'encrypt.click:nick:', 'encrypt:joined:'];
export const WIPE_SS_PREFIXES: readonly string[] = [...PASSWORD_SS_PREFIXES, 'encrypt-click:once:', 'encrypt.click:chat-', 'wb-weak-ok:', 'room-lock:'];
export const WIPE_SS_KEYS: readonly string[] = [...PASSWORD_SS_KEYS, 'whiteboard-invite-copied', 'whiteboard-separate', 'chat-room-config'];
export const PANIC_FLAG = 'encrypt.click:panic-wipe';
export const DEVICE_MARK = 'encrypt.click:device-mark';
const STALE_FLAG_MS = 60_000;
const CLEANUP_TIMEOUT_MS = 3000;

let wipeEpoch = 0;
let activeWiping = false;
let deviceMark: string | null = null;
let leaving = false;
let stopListening: (() => void) | null = null;
let flagTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Why a cleanup runs. `running`: another tab is wiping right now, so the cleanup may clear shared storage as well
 * (localStorage, IndexedDB, caches). `finished`: the wipe is over, maybe for hours, and what shared storage holds now was
 * stored after it, so the cleanup may drop only this page's memory and its sessionStorage.
 */
export type WipeStage = 'running' | 'finished';
type WipeCleanup = (stage: WipeStage) => unknown;
const wipeCleanups = new Set<WipeCleanup>();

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

// A flag older than any wipe was left behind by a tab that never finished one, and must not block this page.
function flagIsLive(raw: string | null | undefined): boolean {
  return Boolean(raw) && Math.abs(Date.now() - Number(raw)) <= STALE_FLAG_MS;
}

function flagged(read: () => Storage | null | undefined): boolean {
  try {
    return flagIsLive(read()?.getItem(PANIC_FLAG));
  } catch {
    return false;
  }
}

function takeDeviceMark(create: boolean): void {
  if (!wipeCleanups.size || deviceMark !== null) return;
  try {
    let mark = localStorage.getItem(DEVICE_MARK);
    if (!mark && create) {
      mark = crypto.getRandomValues(new Uint32Array(4)).join('-');
      localStorage.setItem(DEVICE_MARK, mark);
    }
    deviceMark = mark || null;
    if (deviceMark) settleSession(deviceMark);
  } catch {}
}

function sweepSession(): void {
  sweep(sessionStorage, (key) => matches(key, WIPE_SS_KEYS, WIPE_SS_PREFIXES));
}

// A tab keeps its sessionStorage while it shows a page that watches nothing, so it notes the mark its passwords were stored under.
function settleSession(mark: string): void {
  const seen = sessionStorage.getItem(DEVICE_MARK);
  if (seen === mark) return;
  if (seen) sweepSession();
  sessionStorage.setItem(DEVICE_MARK, mark);
}

// Two tabs that both find no mark must end up with the same one, or the loser would take the difference for a wipe.
function adoptDeviceMark(): void {
  takeDeviceMark(false);
  if (deviceMark !== null) return;
  const locks = globalThis.navigator?.locks;
  if (!locks) return takeDeviceMark(true);
  locks.request(DEVICE_MARK, async () => {
    takeDeviceMark(true);
  }).catch(() => takeDeviceMark(true));
}

/** A wipe replaces the mark, so a page that slept through the short-lived panic flag still finds out later. */
export function renewDeviceMark(): void {
  deviceMark = null;
  try {
    localStorage.removeItem(DEVICE_MARK);
    sessionStorage.removeItem(DEVICE_MARK);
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

function expirePanicFlag(): void {
  clearTimeout(flagTimer);
  try {
    const raw = localStorage.getItem(PANIC_FLAG);
    if (raw === null) return;
    if (flagIsLive(raw)) flagTimer = setTimeout(expirePanicFlag, Number(raw) + STALE_FLAG_MS - Date.now() + 1);
    else localStorage.removeItem(PANIC_FLAG);
  } catch {}
}

function leaveWipedPage(): void {
  if (leaving) return;
  leaving = true;
  // Stays in progress until the reload, so nothing closing now can write anything back.
  beginWipeEpoch();
  // Asked from storage, because the event of a flag that is long gone also reaches a page that was asleep.
  const stage: WipeStage = flagged(() => localStorage) ? 'running' : 'finished';
  const cleanups = Promise.allSettled([...wipeCleanups].map(async (cleanup) => cleanup(stage)));
  const timeout = new Promise((resolve) => setTimeout(resolve, CLEANUP_TIMEOUT_MS));
  void Promise.race([cleanups, timeout]).then(() => location.reload());
}

function listenForWipe(): () => void {
  const check = () => {
    expirePanicFlag();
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
 * copies, writes stay blocked through `wipedSince`, and the page reloads. `cleanup` is told the `WipeStage` and must leave
 * shared storage alone once the wipe has `finished`. If the page's URL or stored state would reopen a room, `cleanup` also
 * has to change that before the reload. Returns the function that stops watching.
 */
export function watchDeviceWipe(cleanup: WipeCleanup): () => void {
  const entry: WipeCleanup = (stage) => cleanup(stage);
  const first = !wipeCleanups.size;
  wipeCleanups.add(entry);
  if (first) {
    expirePanicFlag();
    adoptDeviceMark();
    stopListening = listenForWipe();
  }
  return () => {
    if (!wipeCleanups.delete(entry) || wipeCleanups.size) return;
    stopListening?.();
    stopListening = null;
    clearTimeout(flagTimer);
    deviceMark = null;
    leaving = false;
  };
}

/**
 * For every page of the site. A tab that moved on from a room still holds its password in sessionStorage, so this drops it
 * when another tab wipes the device, or as soon as the tab wakes up after that. It never reloads and never creates a mark.
 */
export function sweepSessionOnWipe(): () => void {
  let known: string | null = null;
  const check = () => {
    try {
      const mark = localStorage.getItem(DEVICE_MARK);
      const noted = sessionStorage.getItem(DEVICE_MARK);
      const seen = noted ?? known;
      if (flagged(() => localStorage) || (seen !== null && seen !== mark)) sweepSession();
      if (noted !== null && noted !== mark) {
        if (mark) sessionStorage.setItem(DEVICE_MARK, mark);
        else sessionStorage.removeItem(DEVICE_MARK);
      }
      known = mark;
    } catch {}
  };
  const onStorage = (event: StorageEvent) => {
    // Only a reason to look: a page back from the browser's cache gets the events of a wipe that ended long ago.
    if (event.key === PANIC_FLAG || event.key === DEVICE_MARK || event.key === null) check();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') check();
  };
  check();
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', check);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', check);
    document.removeEventListener('visibilitychange', onVisible);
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

const LAST_VIEW_KEY = 'encrypt.click:chat-last-view';

function names(raw: string | null, field: string, roomId: string): boolean {
  try {
    return JSON.parse(raw ?? 'null')?.[field] === roomId;
  } catch {
    return false;
  }
}

/** Drops what this device keeps under the name of one room, and under the channels its known passwords lead to. */
export function dropRoomRecords(kind: 'chat' | 'whiteboard', roomId: string, channels: readonly string[], local: Storage, session: Storage): void {
  const chat = kind === 'chat';
  const scopes = channels.map((channel) => `${kind}:${channel}`);
  const under = (key: string, prefixes: readonly string[], values: readonly string[]) => prefixes.some((p) => key.startsWith(p) && values.includes(key.slice(p.length)));
  const ofRoom = (key: string, prefix: string) => key.startsWith(`${prefix}${roomId}:`);
  try {
    sweep(local, (key) => under(key, ['encrypt.click:chat-trust:', 'encrypt.click:chat-verified:', 'encrypt.click:chat-burned:', 'encrypt.click:alias:', 'encrypt.click:nick:'], scopes)
      || (key === LAST_VIEW_KEY && names(local.getItem(key), 'room', roomId))
      || (chat && (key === `encrypt:joined:${roomId}` || ofRoom(key, 'encrypt.click:chat-history:v3:') || under(key, ['encrypt.click:chat-mode:'], channels))));
  } catch {}
  try {
    sweep(session, (key) => under(key, [chat ? 'chat-pw:' : 'wb-pw:', `room-link:${kind}:`, 'encrypt.click:chat-alias:', 'encrypt.click:chat-nick:'], [roomId])
      || under(key, ['room-lock:'], channels)
      || (chat
        ? ofRoom(key, 'encrypt.click:chat-outbox:v1:') || ofRoom(key, 'encrypt.click:chat-schedule:v1:') || (key === 'chat-room-config' && names(session.getItem(key), 'room', roomId))
        : key === `wb-weak-ok:${roomId}`));
  } catch {}
}

// The tab noted the current mark, so what a wipe had to take from its session is gone and the rest was stored later.
function sessionSettled(session: Storage): boolean {
  try {
    const mark = globalThis.localStorage.getItem(DEVICE_MARK);
    return Boolean(mark) && session.getItem(DEVICE_MARK) === mark;
  } catch {
    return false;
  }
}

/** Pass null for `local` when the wipe has `finished`, see `WipeStage`. */
export function wipeRoomStorage(local: Storage | null, session: Storage) {
  wipeEpoch++;
  try {
    if (local) sweep(local, (key) => WIPE_LS_PREFIXES.some((p) => key.startsWith(p)));
  } catch {}
  try {
    if (!local && sessionSettled(session)) return;
    sweep(session, (key) => matches(key, WIPE_SS_KEYS, WIPE_SS_PREFIXES));
  } catch {}
}
