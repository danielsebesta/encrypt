import { deleteIdbDatabase, type IdbDeleteResult } from './idbDelete';
import { PANIC_FLAG, getWipeEpoch, wipedSince } from './appWipe';

const DB_NAME = 'encrypt.click:board-local';
const STORE = 'docs';
const RECORD_VERSION = 1;

export type LocalBoardRecord = { v: 1; sealed: string; at: number };

let suppressed = false;
let writeChain: Promise<void> = Promise.resolve();

export function suppressLocalBoards() {
  suppressed = true;
}

export function allowLocalBoards() {
  suppressed = false;
}

function panicActive(): boolean {
  try {
    return typeof localStorage !== 'undefined' && Boolean(localStorage.getItem(PANIC_FLAG));
  } catch {
    return false;
  }
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = writeChain.then(task, task);
  writeChain = next.then(() => undefined, () => undefined);
  return next;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('blocked'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function validRecord(value: unknown): value is LocalBoardRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { v, sealed, at } = value as Record<string, unknown>;
  return v === RECORD_VERSION && typeof sealed === 'string' && sealed.length > 0 && typeof at === 'number' && Number.isFinite(at);
}

export async function loadLocalBoard(channelId: string): Promise<LocalBoardRecord | null> {
  if (!channelId || typeof indexedDB === 'undefined') return null;
  try {
    const db = await openDb();
    try {
      const value = await requestResult(db.transaction(STORE, 'readonly').objectStore(STORE).get(channelId));
      return validRecord(value) ? value : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Pass the `getWipeEpoch()` read before sealing, so a snapshot that predates a wipe is dropped. */
export async function saveLocalBoard(channelId: string, sealed: string, expectedEpoch = getWipeEpoch()): Promise<void> {
  const blocked = () => {
    if (panicActive()) suppressed = true;
    return suppressed || wipedSince(expectedEpoch);
  };
  if (blocked() || !channelId || !sealed || typeof indexedDB === 'undefined') return;
  await enqueue(async () => {
    if (blocked()) return;
    try {
      const db = await openDb();
      try {
        if (blocked()) return;
        const record: LocalBoardRecord = { v: RECORD_VERSION, sealed, at: Date.now() };
        await requestResult(db.transaction(STORE, 'readwrite').objectStore(STORE).put(record, channelId));
      } finally {
        db.close();
      }
    } catch {}
  });
}

export async function clearLocalBoard(channelId: string): Promise<void> {
  if (!channelId || typeof indexedDB === 'undefined') return;
  await enqueue(async () => {
    try {
      const db = await openDb();
      try {
        await requestResult(db.transaction(STORE, 'readwrite').objectStore(STORE).delete(channelId));
      } finally {
        db.close();
      }
    } catch {}
  });
}

export function forgetLocalBoards(): Promise<IdbDeleteResult> {
  suppressed = true;
  return enqueue(() => deleteIdbDatabase(DB_NAME));
}
