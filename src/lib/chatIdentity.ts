import { generateSigningIdentity, validPqSeed, validSignerId, type SigningIdentity } from './roomSignature';
import { deleteIdbDatabase, type IdbDeleteResult } from './idbDelete';
import { getWipeEpoch, isWipeInProgress, wipedSince } from './appWipe';

const DB_NAME = 'encrypt.click:chat-identity';
const STORE = 'rooms';
const TRUST_PREFIX = 'encrypt.click:chat-trust:';

export type TrustTable = Record<string, string[]>;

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

async function readIdentity(db: IDBDatabase, room: string): Promise<SigningIdentity | null> {
  const value = await requestResult(db.transaction(STORE, 'readonly').objectStore(STORE).get(room)) as Partial<SigningIdentity> | undefined;
  // An identity stored before signatures became hybrid has no ML-DSA seed and is replaced by a fresh one.
  return value && validSignerId(value.publicKey) && value.privateKey instanceof CryptoKey && validPqSeed(value.pqSeed)
    ? { publicKey: value.publicKey, privateKey: value.privateKey, pqSeed: value.pqSeed }
    : null;
}

async function writeIdentity(db: IDBDatabase, room: string, identity: SigningIdentity): Promise<void> {
  await requestResult(db.transaction(STORE, 'readwrite').objectStore(STORE).put(identity, room));
}

export async function loadRoomIdentity(room: string): Promise<SigningIdentity> {
  const epoch = getWipeEpoch();
  let db: IDBDatabase | null = null;
  let readable = false;
  try {
    if (!isWipeInProgress()) {
      try {
        db = await openDb();
        const existing = await readIdentity(db, room);
        if (existing) return existing;
        readable = true;
      } catch {}
    }
    const fresh = await generateSigningIdentity();
    if (db && readable && !wipedSince(epoch)) {
      try { await writeIdentity(db, room, fresh); } catch {}
    }
    return fresh;
  } finally {
    db?.close();
  }
}

export function loadTrustTable(room: string): TrustTable {
  try {
    const parsed = JSON.parse(localStorage.getItem(`${TRUST_PREFIX}${room}`) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const table: TrustTable = {};
    for (const [name, keys] of Object.entries(parsed)) {
      if (Array.isArray(keys)) table[name] = keys.filter(validSignerId);
    }
    return table;
  } catch {
    return {};
  }
}

export function saveTrustTable(room: string, table: TrustTable) {
  try { localStorage.setItem(`${TRUST_PREFIX}${room}`, JSON.stringify(table)); } catch {}
}

export function forgetChatIdentity(): Promise<IdbDeleteResult> {
  return deleteIdbDatabase(DB_NAME);
}
