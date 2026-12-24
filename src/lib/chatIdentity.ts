import { generateSigningIdentity, validPqSeed, validSignerId, type SigningIdentity } from './roomSignature';
import { deleteIdbDatabase, type IdbDeleteResult } from './idbDelete';
import { lookalike } from './alias';
import { getWipeEpoch, isWipeInProgress, wipedSince } from './appWipe';
import { IDENTITY_DB, IDENTITY_STORE } from './roomForgotten';

const TRUST_PREFIX = 'encrypt.click:chat-trust:';

export type TrustTable = Record<string, string[]>;

export const MAX_TRUST_LABELS = 512;
export const MAX_LABELS_PER_KEY = 32;
export const MAX_EXTRA_LABELS = 256;
const LABELS_BEFORE_EXTRA = 8;
const LABEL_SETTLE_MS = 1000;

/** Trusts `pk` for a label without any limit: only for the user's own label and for a key the user accepted by hand. */
export function bindLabel(table: TrustTable, label: string, pk: string): void {
  if (!table[label]?.includes(pk)) table[label] = [...(table[label] || []), pk];
}

/**
 * Whether a label may still be trusted on sight. Labels past the first few of a key draw on a separate allowance,
 * so members who change names often do not use up the room that newcomers need.
 */
function hasRoomFor(table: TrustTable, pk: string): boolean {
  const held = new Map<string, number>();
  for (const key of Object.values(table).flat()) held.set(key, (held.get(key) ?? 0) + 1);
  const own = held.get(pk) ?? 0;
  if (own >= MAX_LABELS_PER_KEY) return false;
  let first = 0;
  let extra = 0;
  for (const count of held.values()) {
    first += Math.min(count, LABELS_BEFORE_EXTRA);
    extra += Math.max(0, count - LABELS_BEFORE_EXTRA);
  }
  return own < LABELS_BEFORE_EXTRA ? first < MAX_TRUST_LABELS : extra < MAX_EXTRA_LABELS;
}

type Labelled = { pk: string; key: string; name: string };

/**
 * The first key a label shows up with is trusted on sight; later keys, and names that look like a known one, are not.
 * At a limit nothing new is trusted. Never drop an entry instead: its name would be free for another key to take unnoticed.
 */
export function noteLabel(table: TrustTable, who: Labelled, known: Labelled[], labelName: (label: string) => string, save: (table: TrustTable) => void): boolean {
  if (!table[who.key]?.length) {
    if (!hasRoomFor(table, who.pk)) return false;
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
    const request = indexedDB.open(IDENTITY_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(IDENTITY_STORE);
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
  const value = await requestResult(db.transaction(IDENTITY_STORE, 'readonly').objectStore(IDENTITY_STORE).get(room)) as Partial<SigningIdentity> | undefined;
  // An identity stored before signatures became hybrid has no ML-DSA seed and is replaced by a fresh one.
  return value && validSignerId(value.publicKey) && value.privateKey instanceof CryptoKey && validPqSeed(value.pqSeed)
    ? { publicKey: value.publicKey, privateKey: value.privateKey, pqSeed: value.pqSeed }
    : null;
}

async function writeIdentity(db: IDBDatabase, room: string, identity: SigningIdentity): Promise<void> {
  await requestResult(db.transaction(IDENTITY_STORE, 'readwrite').objectStore(IDENTITY_STORE).put(identity, room));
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

/** Stores the identity of an open room again, so that a reload does not turn this member into a stranger. */
export async function keepRoomIdentity(room: string, identity: SigningIdentity): Promise<void> {
  const epoch = getWipeEpoch();
  if (isWipeInProgress()) return;
  const db = await openDb();
  try {
    if (!wipedSince(epoch)) await writeIdentity(db, room, identity);
  } finally {
    db.close();
  }
}

/** Read back whole: the limits apply when a label is added, and cutting here would lose keys the user accepted. */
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
  return deleteIdbDatabase(IDENTITY_DB);
}
