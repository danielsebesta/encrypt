import { generateSigningIdentity, validPqSeed, validSignerId, type SigningIdentity } from './roomSignature';
import { deleteIdbDatabase, type IdbDeleteResult } from './idbDelete';
import { lookalike } from './alias';
import { getWipeEpoch, isWipeInProgress, wipedSince } from './appWipe';

const DB_NAME = 'encrypt.click:chat-identity';
const STORE = 'rooms';
const TRUST_PREFIX = 'encrypt.click:chat-trust:';

export type TrustTable = Record<string, string[]>;

export const MAX_TRUST_LABELS = 512;
export const MAX_LABELS_PER_KEY = 8;
const LABEL_SETTLE_MS = 1000;

/** Trusts `pk` for a label. One key keeps only its newest labels, so changing names cannot fill the table. */
export function bindLabel(table: TrustTable, label: string, pk: string): void {
  if (!table[label]?.includes(pk)) table[label] = [...(table[label] || []), pk];
  const older = Object.keys(table).filter((known) => known !== label && table[known].includes(pk));
  for (const known of older.slice(0, Math.max(0, older.length + 1 - MAX_LABELS_PER_KEY))) {
    table[known] = table[known].filter((key) => key !== pk);
    if (!table[known].length) delete table[known];
  }
}

type Labelled = { pk: string; key: string; name: string };

/**
 * The first key a label shows up with is trusted on sight; later keys, and names that look like a known one, are not.
 * A full table trusts nobody new: dropping old entries instead would let a member push out the names others hold.
 */
export function noteLabel(table: TrustTable, who: Labelled, known: Labelled[], labelName: (label: string) => string, save: (table: TrustTable) => void): boolean {
  if (!table[who.key]?.length) {
    if (Object.keys(table).length >= MAX_TRUST_LABELS) return false;
    const folded = lookalike(who.name);
    const clash = known.some((m) => m.pk !== who.pk && m.key !== who.key && lookalike(m.name) === folded)
      || Object.entries(table).some(([label, keys]) => label !== who.key && keys.length > 0 && !keys.includes(who.pk) && lookalike(labelName(label)) === folded);
    if (clash) return false;
    bindLabel(table, who.key, who.pk);
    save(table);
  }
  return table[who.key].includes(who.pk);
}

/** A click right after a member changed names was aimed at the earlier one, so it must not trust the new one. */
export function labelSettled(member: { renamedAt?: number }, now = Date.now()): boolean {
  return now - (member.renamedAt ?? 0) >= LABEL_SETTLE_MS;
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
      if (Object.keys(table).length >= MAX_TRUST_LABELS) break;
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
