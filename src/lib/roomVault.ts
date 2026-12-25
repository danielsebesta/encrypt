import { hkdfAesKey, hkdfKey } from './kdf';
import { normalizeChatMode } from './chatRoomSettings';
import { sealPassword, openPassword } from './passwordEnvelope';
import { deleteIdbDatabase, type IdbDeleteResult } from './idbDelete';
import { dropWithdrawal, forgetPushRooms, forgetPushSubscriptionForRoom, withdrawPush } from './pushClient';
import { trimTrailing } from './trailing';
import { dropRoomRecords, getWipeEpoch, isWipeInProgress, wipedSince } from './appWipe';
import { roomSecret } from './roomAccess';
import { clearLocalBoard } from './whiteboardLocalStore';
import { forgetRoomIdentity } from './roomForgotten';

export type RoomKind = 'chat' | 'whiteboard';
export type RoomSecret = { type: 'password'; value: string };
export type WrappedSecret = { iv: Uint8Array; ciphertext: Uint8Array };
export type RoomEntry = {
  id: string;
  kind: RoomKind;
  roomId: string;
  mode: string;
  label: string;
  createdAt: number;
  lastSeen: number;
  pinned?: boolean;
  secret?: WrappedSecret;
};
export type PasskeyRef = { credentialId: Uint8Array; salt: Uint8Array; createdAt: number };
export type VaultState = 'names' | 'new' | 'locked' | 'unlocked';
export type OpenResult = 'opened' | 'locked' | 'gone';
export type SaveResult = 'saved' | 'saved-name' | 'no-prf' | 'cancelled' | 'failed';

export const VAULT_LABEL = 'encrypt.click/room-vault/v1';
export const PRF_BYTES = 32;
export const LABEL_MAX = 64;
const PASSWORD_MAX = 1024;
const PAD_BLOCK = 128;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const CIPHERTEXT_MAX = 4096;
const ROOM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const DB_NAME = 'encrypt.click:room-vault';
const ROOMS = 'rooms';
const META = 'meta';
const PASSKEY = 'passkey';
const NAMES_ONLY = 'names-only';
const FORGOTTEN = 'forgotten';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function entryId(kind: RoomKind, roomId: string): string {
  return `${kind}:${roomId}`;
}

export function validRoomId(value: unknown): value is string {
  return typeof value === 'string' && ROOM_ID_RE.test(value);
}

export function validMode(kind: RoomKind, mode: unknown): mode is string {
  if (typeof mode !== 'string') return false;
  return kind === 'chat' ? normalizeChatMode(mode) === mode : mode === 'live';
}

export function validSecret(secret: unknown): secret is RoomSecret {
  if (!secret || typeof secret !== 'object') return false;
  const { type, value } = secret as Record<string, unknown>;
  if (typeof value !== 'string') return false;
  return type === 'password' && value.length > 0 && value.length <= PASSWORD_MAX && value === value.trim();
}

export function cleanLabel(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim() : '';
  return [...(text || fallback)].slice(0, LABEL_MAX).join('');
}

const validTime = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function validWrapped(value: unknown): value is WrappedSecret {
  if (!value || typeof value !== 'object') return false;
  const { iv, ciphertext } = value as Record<string, unknown>;
  return iv instanceof Uint8Array && iv.length === IV_BYTES
    && ciphertext instanceof Uint8Array && ciphertext.length > TAG_BYTES && ciphertext.length <= CIPHERTEXT_MAX;
}

export function validEntry(value: unknown): RoomEntry | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.kind !== 'chat' && v.kind !== 'whiteboard') return null;
  const kind = v.kind;
  if (!validRoomId(v.roomId) || v.id !== entryId(kind, v.roomId) || !validMode(kind, v.mode)) return null;
  if (typeof v.label !== 'string' || v.label !== cleanLabel(v.label, v.roomId)) return null;
  if (!validTime(v.createdAt) || !validTime(v.lastSeen)) return null;
  if (v.pinned !== undefined && v.pinned !== true && v.pinned !== false) return null;
  if (v.secret !== undefined && !validWrapped(v.secret)) return null;
  const entry: RoomEntry = { id: v.id, kind, roomId: v.roomId, mode: v.mode, label: v.label, createdAt: v.createdAt, lastSeen: v.lastSeen };
  if (v.pinned === true) entry.pinned = true;
  if (v.secret) entry.secret = { iv: (v.secret as WrappedSecret).iv, ciphertext: (v.secret as WrappedSecret).ciphertext };
  return entry;
}

export function buildEntry(
  input: { kind: RoomKind; roomId: string; mode: string; label?: string },
  now: number,
  existing: RoomEntry | null = null,
): RoomEntry | null {
  if (!validRoomId(input.roomId) || !validMode(input.kind, input.mode)) return null;
  const entry: RoomEntry = {
    id: entryId(input.kind, input.roomId),
    kind: input.kind,
    roomId: input.roomId,
    mode: input.mode,
    label: cleanLabel(input.label ?? existing?.label, input.roomId),
    createdAt: existing?.createdAt ?? now,
    lastSeen: now,
  };
  if (existing?.pinned) entry.pinned = true;
  return entry;
}

export function compareRooms(a: RoomEntry, b: RoomEntry): number {
  return Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.lastSeen - a.lastSeen;
}

/** The wrapping key: HKDF-SHA256 over the 32-byte PRF output, as a non-extractable AES-256-GCM key. */
export async function deriveVaultKey(prfOutput: Uint8Array): Promise<CryptoKey> {
  if (!(prfOutput instanceof Uint8Array) || prfOutput.length !== PRF_BYTES) throw new Error('Invalid PRF output');
  return hkdfAesKey(await hkdfKey(prfOutput), VAULT_LABEL);
}

// Padding to whole blocks keeps the stored ciphertext from giving away the length of the password.
function encodeSecret(secret: RoomSecret): Uint8Array {
  const json = encoder.encode(JSON.stringify({ t: secret.type, v: secret.value }));
  const out = new Uint8Array(Math.ceil((json.length + 1) / PAD_BLOCK) * PAD_BLOCK).fill(0x20);
  out.set(json);
  return out;
}

export async function wrapSecret(key: CryptoKey, id: string, secret: RoomSecret): Promise<WrappedSecret> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: encoder.encode(id) as BufferSource }, key, encodeSecret(secret) as BufferSource);
  return { iv, ciphertext: new Uint8Array(sealed) };
}

export async function unwrapSecret(key: CryptoKey, entry: Pick<RoomEntry, 'id' | 'mode' | 'secret'>): Promise<RoomSecret | null> {
  if (!validWrapped(entry.secret)) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: entry.secret.iv as BufferSource, additionalData: encoder.encode(entry.id) as BufferSource },
      key,
      entry.secret.ciphertext as BufferSource,
    );
    const parsed = JSON.parse(decoder.decode(plain)) as { t?: unknown; v?: unknown };
    const secret = { type: parsed.t, value: parsed.v };
    return validSecret(secret) ? secret : null;
  } catch {
    return null;
  }
}

/** Without a vault key the entry keeps names, times and pin only: a secret is never stored unwrapped. */
export async function sealEntry(entry: RoomEntry, secret: RoomSecret | null, key: CryptoKey | null): Promise<RoomEntry> {
  const plain: RoomEntry = { ...entry };
  delete plain.secret;
  if (!plain.pinned) delete plain.pinned;
  if (!key || !secret || !validSecret(secret)) return plain;
  return { ...plain, secret: await wrapSecret(key, entry.id, secret) };
}

export function vaultStateFor(input: { webauthn: boolean; namesOnly: boolean; ref: PasskeyRef | null; unlocked: boolean }): VaultState {
  if (!input.webauthn || input.namesOnly) return 'names';
  if (!input.ref) return 'new';
  return input.unlocked ? 'unlocked' : 'locked';
}

/** Never carries the password, which `handOffPassword` passes on outside the address bar. */
export function roomPath(kind: RoomKind, roomId: string): string {
  return `/${kind}/${encodeURIComponent(roomId)}`;
}

type TabStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const passwordKey = (kind: RoomKind, roomId: string) => `${kind === 'chat' ? 'chat-pw' : 'wb-pw'}:${roomId}`;
const linkMark = (kind: RoomKind, roomId: string) => `room-link:${entryId(kind, roomId)}`;
// Under the prefix that the app lock and a wipe clear along with the passwords.
const keptMark = (kind: RoomKind, roomId: string) => `room-link:kept:${entryId(kind, roomId)}`;

/** Leaves a password the user chose, typed or saved for the room of this name that opens next in the tab. */
export function handOffPassword(kind: RoomKind, roomId: string, password: string, storage: TabStorage = sessionStorage): void {
  storage.setItem(passwordKey(kind, roomId), password);
  vouchForPassword(kind, roomId, storage);
}

export function vouchForPassword(kind: RoomKind, roomId: string, storage: TabStorage = sessionStorage): void {
  try {
    storage.removeItem(linkMark(kind, roomId));
    storage.removeItem(keptMark(kind, roomId));
  } catch {}
}

/**
 * Call before a password from a link or an invite is stored. Name and password together are the room, so one that meets a
 * saved room of the same name may lead to another group. It is marked then, and opening the saved room does not use it.
 */
export async function notePasswordFromLink(kind: RoomKind, roomId: string, password: string, storage: TabStorage = sessionStorage): Promise<void> {
  try {
    storage.removeItem(keptMark(kind, roomId));
    if (isWipeInProgress() || storage.getItem(passwordKey(kind, roomId)) === password) return;
    storage.setItem(linkMark(kind, roomId), '1');
    if (!(await getRoom(kind, roomId))) storage.removeItem(linkMark(kind, roomId));
  } catch {}
}

export function passwordFromLink(kind: RoomKind, roomId: string, storage: TabStorage = sessionStorage): boolean {
  try { return storage.getItem(linkMark(kind, roomId)) !== null; } catch { return false; }
}

export function dropPasswordFromLink(kind: RoomKind, roomId: string, storage: TabStorage = sessionStorage): void {
  if (!passwordFromLink(kind, roomId, storage)) return;
  try {
    storage.removeItem(passwordKey(kind, roomId));
    storage.removeItem(linkMark(kind, roomId));
    storage.removeItem(keptMark(kind, roomId));
  } catch {}
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];

export function relativeTime(then: number, now: number): { value: number; unit: Intl.RelativeTimeFormatUnit } {
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  const found = UNITS.find(([, size]) => seconds >= size);
  return found ? { value: -Math.floor(seconds / found[1]), unit: found[0] } : { value: 0, unit: 'second' };
}

let sessionKey: CryptoKey | null = null;
/** Cached so a lock-screen tap can call credentials.get() without an IndexedDB await that drops the user gesture. */
let cachedRef: PasskeyRef | null = null;

export function vaultSessionKey(): CryptoKey | null {
  return sessionKey;
}

export function lockVaultSession(): void {
  sessionKey = null;
}

/** The vault passkey's id as last read, without touching IndexedDB, so a caller can still prompt from a user gesture. */
export function cachedPasskeyId(): Uint8Array | null {
  return cachedRef?.credentialId ?? null;
}

export async function warmPasskeyRef(): Promise<PasskeyRef | null> {
  cachedRef = await readRef().catch(() => null);
  return cachedRef;
}

function webauthnAvailable(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof PublicKeyCredential === 'function'
    && typeof navigator.credentials?.create === 'function';
}

async function prfMaybe(): Promise<boolean> {
  if (!webauthnAvailable()) return false;
  const capabilities = (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> }).getClientCapabilities;
  if (typeof capabilities !== 'function') return true;
  try {
    return (await capabilities.call(PublicKeyCredential))['extension:prf'] !== false;
  } catch {
    return true;
  }
}

async function prfSupported(): Promise<boolean> {
  if (!webauthnAvailable()) return false;
  const capabilities = (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> }).getClientCapabilities;
  if (typeof capabilities !== 'function') return false;
  try {
    return (await capabilities.call(PublicKeyCredential))['extension:prf'] === true;
  } catch {
    return false;
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ROOMS, { keyPath: 'id' });
      request.result.createObjectStore(META);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('blocked'));
  });
}

/** Writes pass the `getWipeEpoch()` their data was read at, so nothing older than a wipe is stored. */
async function withStore<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>, epoch?: number): Promise<T> {
  const db = await openDb();
  try {
    if (epoch !== undefined && wipedSince(epoch)) throw new Error('wiped');
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = run(tx.objectStore(store));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function vaultExists(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases !== 'function') return true;
  try {
    return (await indexedDB.databases()).some((db) => db.name === DB_NAME);
  } catch {
    return true;
  }
}

function validRef(value: unknown): PasskeyRef | null {
  if (!value || typeof value !== 'object') return null;
  const { credentialId, salt, createdAt } = value as Record<string, unknown>;
  if (!(credentialId instanceof Uint8Array) || credentialId.length < 16 || credentialId.length > 1023) return null;
  if (!(salt instanceof Uint8Array) || salt.length !== PRF_BYTES || !validTime(createdAt)) return null;
  return { credentialId, salt, createdAt };
}

async function readRef(): Promise<PasskeyRef | null> {
  return validRef(await withStore(META, 'readonly', (s) => s.get(PASSKEY)));
}

export async function vaultState(): Promise<VaultState> {
  let namesOnly = false;
  let ref: PasskeyRef | null = null;
  let known = true;
  const epoch = getWipeEpoch();
  const key = sessionKey;
  const heldRef = cachedRef;
  if (await vaultExists()) {
    try {
      namesOnly = (await withStore(META, 'readonly', (s) => s.get(NAMES_ONLY))) === true;
      ref = await readRef();
    } catch {
      known = false;
    }
  }
  // The vault was erased from another tab, so what this one still holds must not seal or open anything.
  if (known && !ref) {
    if (sessionKey === key) sessionKey = null;
    if (cachedRef === heldRef) cachedRef = null;
  }
  // A single no-prf attempt (e.g. a passkey created on a non-PRF authenticator)
  // must not brick the passkey path forever: when the platform now
  // authoritatively reports PRF support, let the next save try a passkey again.
  if (namesOnly && (await prfSupported())) {
    namesOnly = false;
    try {
      await withStore(META, 'readwrite', (s) => s.put(false, NAMES_ONLY), epoch);
    } catch {}
  }
  return vaultStateFor({ webauthn: await prfMaybe(), namesOnly, ref, unlocked: Boolean(sessionKey) });
}

export async function listRooms(): Promise<RoomEntry[]> {
  if (!(await vaultExists())) return [];
  try {
    const all = await withStore(ROOMS, 'readonly', (s) => s.getAll());
    return all.map(validEntry).filter((e): e is RoomEntry => e !== null).sort(compareRooms);
  } catch {
    return [];
  }
}

async function readRoom(kind: RoomKind, roomId: string): Promise<RoomEntry | null> {
  if (!validRoomId(roomId) || !(await vaultExists())) return null;
  return validEntry(await withStore(ROOMS, 'readonly', (s) => s.get(entryId(kind, roomId))));
}

export async function getRoom(kind: RoomKind, roomId: string): Promise<RoomEntry | null> {
  return readRoom(kind, roomId).catch(() => null);
}

/** When the newest of the rooms forgotten so far had been saved. Says nothing about which rooms they were. */
async function lastForgotten(): Promise<number> {
  const at = (await vaultExists()) ? await withStore(META, 'readonly', (s) => s.get(FORGOTTEN)) : 0;
  return typeof at === 'number' ? at : 0;
}

/**
 * Call when a room opens with a password this tab keeps, and when it is saved. A page that is discarded or left hears nothing
 * of a room being forgotten, so the tab notes which saved entry its password belonged to, for `dropForgottenPassword`.
 */
export async function noteKeptPassword(kind: RoomKind, roomId: string): Promise<void> {
  const epoch = getWipeEpoch();
  const entry = await getRoom(kind, roomId);
  try {
    if (wipedSince(epoch) || sessionStorage.getItem(passwordKey(kind, roomId)) === null) return;
    sessionStorage.setItem(keptMark(kind, roomId), String(entry?.createdAt ?? 0));
  } catch {}
}

/** Call before a room opens with the password this tab kept. Drops the password, and returns it, when the saved room was forgotten since. */
export async function dropForgottenPassword(kind: RoomKind, roomId: string): Promise<string> {
  try {
    const password = sessionStorage.getItem(passwordKey(kind, roomId));
    const mark = sessionStorage.getItem(keptMark(kind, roomId));
    if (!password || !mark) return '';
    const saved = Number(mark);
    // This tab may hold the only copy of the password of a room that was not saved, and nothing tells whether that one was forgotten.
    if (!saved) return '';
    const entry = await readRoom(kind, roomId);
    if (entry?.createdAt === saved) return '';
    const forgotten = await lastForgotten();
    if (sessionStorage.getItem(passwordKey(kind, roomId)) !== password || sessionStorage.getItem(keptMark(kind, roomId)) !== mark) return '';
    sessionStorage.removeItem(passwordKey(kind, roomId));
    sessionStorage.removeItem(keptMark(kind, roomId));
    if (!entry && forgotten >= saved) await dropChannelRecords({ kind, roomId }, [password]);
    return password;
  } catch {
    return '';
  }
}

async function mutateRoom(id: string, change: (entry: RoomEntry) => RoomEntry, epoch: number, fallback?: RoomEntry): Promise<RoomEntry | null> {
  if (!fallback && !(await vaultExists())) return null;
  const db = await openDb();
  try {
    if (wipedSince(epoch)) throw new Error('wiped');
    return await new Promise<RoomEntry | null>((resolve, reject) => {
      const tx = db.transaction(ROOMS, 'readwrite');
      const store = tx.objectStore(ROOMS);
      let result: RoomEntry | null = null;
      const read = store.get(id);
      read.onsuccess = () => {
        const base = validEntry(read.result) ?? fallback;
        if (!base) return;
        result = change(base);
        store.put(result);
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function touchRoom(kind: RoomKind, roomId: string): Promise<RoomEntry | null> {
  if (!validRoomId(roomId)) return null;
  try {
    return await mutateRoom(entryId(kind, roomId), (e) => ({ ...e, lastSeen: Date.now() }), getWipeEpoch());
  } catch {
    return null;
  }
}

/** Like the other changes to a stored room, resolves with null when the room is no longer saved, and never saves it again. */
export async function renameRoom(entry: RoomEntry, label: string): Promise<RoomEntry | null> {
  const renamed = await mutateRoom(entry.id, (e) => ({ ...e, label: cleanLabel(label, e.roomId) }), getWipeEpoch());
  if (renamed) announce({ kind: entry.kind, roomId: entry.roomId, saved: true });
  return renamed;
}

/** The secret is sealed to the entry id only, so the mode can follow what the room reports. */
export async function setRoomMode(entry: RoomEntry, mode: string): Promise<RoomEntry | null> {
  if (entry.mode === mode || !validMode(entry.kind, mode)) return entry;
  return mutateRoom(entry.id, (e) => ({ ...e, mode }), getWipeEpoch());
}

export async function setRoomPinned(entry: RoomEntry, pinned: boolean): Promise<RoomEntry | null> {
  return mutateRoom(entry.id, (e) => {
    const next: RoomEntry = { ...e };
    if (pinned) next.pinned = true;
    else delete next.pinned;
    return next;
  }, getWipeEpoch());
}

async function knownPasswords(entry: RoomEntry, given: string): Promise<string[]> {
  const saved = await revealSecret(entry).catch(() => null);
  let joined: string | null = null;
  try { joined = sessionStorage.getItem(passwordKey(entry.kind, entry.roomId)); } catch {}
  return [given, saved?.value, joined].filter((value): value is string => Boolean(value));
}

const FORGOTTEN_CHANNEL = 'encrypt.click:room-forgotten';

function announce(message: { kind: RoomKind; roomId: string; saved?: true }): void {
  try {
    const channel = new BroadcastChannel(FORGOTTEN_CHANNEL);
    channel.postMessage(message);
    channel.close();
  } catch {}
}

/**
 * For a page that has the room open: `onForgotten` runs when the room is forgotten anywhere else in this browser. A page that
 * was asleep hears it late, so a room that is saved again by then is left alone. `onSaved` runs when the room is saved, also
 * by this page. One finishes before the next starts. Returns the function that stops watching.
 */
export function watchRoomForgotten(kind: RoomKind, roomId: string, onForgotten: () => unknown, onSaved?: () => unknown): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const channel = new BroadcastChannel(FORGOTTEN_CHANNEL);
  let watching = true;
  let handled: Promise<unknown> = Promise.resolve();
  channel.onmessage = ({ data }: MessageEvent) => {
    if (data?.kind !== kind || data.roomId !== roomId) return;
    handled = handled.then(async () => {
      const saved = Boolean(await getRoom(kind, roomId));
      if (watching && saved === (data.saved === true)) await (saved ? onSaved?.() : onForgotten());
    }).catch(() => {});
  };
  return () => {
    watching = false;
    channel.close();
  };
}

function dropRecords(kind: RoomKind, roomId: string, channels: string[] = []): void {
  try {
    dropRoomRecords(kind, roomId, channels, localStorage, sessionStorage);
    sessionStorage.removeItem(keptMark(kind, roomId));
  } catch {}
}

/** Drops what this device keeps for a room under its name and under the channels given. */
export async function dropRecordsOf(kind: RoomKind, roomId: string, channels: string[]): Promise<void> {
  dropRecords(kind, roomId, channels);
  for (const channel of channels) {
    await forgetRoomIdentity(entryId(kind, channel)).catch(() => {});
    if (kind === 'whiteboard') await clearLocalBoard(channel);
  }
}

/** What a room keeps under its password-derived channel can be found only while a password for it is known. */
async function dropChannelRecords(entry: Pick<RoomEntry, 'kind' | 'roomId'>, passwords: string[]): Promise<void> {
  const epoch = getWipeEpoch();
  const channels: string[] = [];
  for (const password of new Set(passwords)) {
    try { channels.push((await roomSecret(password, entry.roomId, entry.kind)).channel); } catch {}
  }
  if (wipedSince(epoch)) return;
  await dropRecordsOf(entry.kind, entry.roomId, channels);
}

/**
 * Removes a room from this device's list, with the password this tab holds for it and its local records, which are gone
 * once `cleared` settles. Withdrawing its notifications can take the relay a while, so `pushEnded` settles later, with false
 * when the room may still send some to this device: callers have to say so.
 */
export async function forgetRoom(entry: RoomEntry, password = ''): Promise<{ pushEnded: Promise<boolean>; cleared: Promise<void> }> {
  const passwords = await knownPasswords(entry, password);
  if (await vaultExists()) {
    await withStore(ROOMS, 'readwrite', (s) => s.delete(entry.id));
    try {
      if (entry.createdAt > await lastForgotten()) await withStore(META, 'readwrite', (s) => s.put(entry.createdAt, FORGOTTEN));
    } catch {}
  }
  announce({ kind: entry.kind, roomId: entry.roomId });
  dropRecords(entry.kind, entry.roomId);
  const cleared = dropChannelRecords(entry, passwords);
  if (entry.kind !== 'chat') return { pushEnded: Promise.resolve(true), cleared };
  return { ...(await endPush(entry, passwords)), cleared };
}

async function endPush(entry: RoomEntry, passwords: string[]): Promise<{ pushEnded: Promise<boolean> }> {
  try {
    const { info, unsubscribed } = await forgetPushSubscriptionForRoom(entry.roomId);
    if (!info) return { pushEnded: Promise.resolve(true) };
    const withdrawn = withdrawPush(entry.roomId, info, passwords).catch(() => false);
    if (!unsubscribed) return { pushEnded: withdrawn };
    // The browser subscription is gone, so whatever the relay still holds is dead.
    void withdrawn.then(() => dropWithdrawal(entry.roomId, info));
    return { pushEnded: Promise.resolve(true) };
  } catch {
    return { pushEnded: Promise.resolve(false) };
  }
}

export async function forgetEverything(): Promise<IdbDeleteResult & { pushRevoked: boolean }> {
  sessionKey = null;
  cachedRef = null;
  const [result, pushRevoked] = await Promise.all([deleteIdbDatabase(DB_NAME), forgetPushRooms().catch(() => false)]);
  return { ...result, pushRevoked };
}

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));

function prfBytes(results: AuthenticationExtensionsPRFOutputs | undefined): Uint8Array | null {
  const first = results?.results?.first;
  if (!first) return null;
  const view = first instanceof ArrayBuffer ? new Uint8Array(first) : new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
  return view.length === PRF_BYTES ? new Uint8Array(view) : null;
}

async function keyFromPrf(bytes: Uint8Array): Promise<CryptoKey> {
  try {
    return await deriveVaultKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

function cancelled(error: unknown): boolean {
  return error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError');
}

let passkeyError = '';

export function lastPasskeyError(): string {
  return passkeyError;
}

export async function createPasskey(userName: string, onCreated?: (rawId: ArrayBuffer) => void): Promise<'ok' | 'no-prf' | 'cancelled' | 'failed'> {
  const epoch = getWipeEpoch();
  const salt = random(PRF_BYTES);
  let credential: PublicKeyCredential | null;
  try {
    credential = await navigator.credentials.create({
      publicKey: {
        rp: { id: location.hostname, name: location.hostname },
        user: { id: random(16), name: userName, displayName: userName },
        challenge: random(32),
        pubKeyCredParams: [{ type: 'public-key', alg: -8 }, { type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        attestation: 'none',
        timeout: 120_000,
        extensions: { prf: { eval: { first: salt } } },
      },
    }) as PublicKeyCredential | null;
  } catch (error) {
    passkeyError = error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 120) : 'unknown';
    return cancelled(error) ? 'cancelled' : 'failed';
  }
  if (!credential) return 'cancelled';
  onCreated?.(credential.rawId);
  if (wipedSince(epoch)) return 'failed';
  const prf = credential.getClientExtensionResults().prf;
  const first = prfBytes(prf);
  if (!prf?.enabled && !first) {
    await withStore(META, 'readwrite', (s) => s.put(true, NAMES_ONLY), epoch);
    return 'no-prf';
  }
  const ref: PasskeyRef = { credentialId: new Uint8Array(credential.rawId), salt, createdAt: Date.now() };
  await withStore(META, 'readwrite', (s) => s.put(ref, PASSKEY), epoch);
  const key = first ? await keyFromPrf(first) : null;
  if (wipedSince(epoch)) return 'failed';
  cachedRef = ref;
  if (key) sessionKey = key;
  return 'ok';
}

export type UnlockVaultOptions = { signal?: AbortSignal; force?: boolean };

export async function unlockVault(options: UnlockVaultOptions = {}): Promise<boolean> {
  if (isWipeInProgress()) return false;
  const epoch = getWipeEpoch();
  if (sessionKey && !options.force) return true;
  if (options.force) sessionKey = null;
  const ref = cachedRef ?? await readRef().catch(() => null);
  if (!ref || !webauthnAvailable() || wipedSince(epoch)) return false;
  cachedRef = ref;
  try {
    const assertion = await navigator.credentials.get({
      publicKey: {
        rpId: location.hostname,
        challenge: random(32),
        allowCredentials: [{ type: 'public-key', id: ref.credentialId as BufferSource }],
        userVerification: 'required',
        timeout: 120_000,
        extensions: { prf: { eval: { first: ref.salt as BufferSource } } },
      },
      signal: options.signal,
    }) as PublicKeyCredential | null;
    const first = prfBytes(assertion?.getClientExtensionResults().prf);
    if (!first) return false;
    const key = await keyFromPrf(first);
    if (wipedSince(epoch)) return false;
    sessionKey = key;
    return true;
  } catch {
    return false;
  }
}

/** Opens the secret as stored right now, so an entry that was removed elsewhere gives up nothing. */
export async function revealSecret(entry: RoomEntry): Promise<RoomSecret | null> {
  if (!entry.secret || !sessionKey) return null;
  const epoch = getWipeEpoch();
  const stored = await getRoom(entry.kind, entry.roomId);
  if (!stored?.secret || !sessionKey) return null;
  const secret = await unwrapSecret(sessionKey, stored);
  return wipedSince(epoch) ? null : secret;
}

export async function openRoom(entry: RoomEntry): Promise<OpenResult> {
  const epoch = getWipeEpoch();
  if (isWipeInProgress()) return 'gone';
  // The passkey prompt comes before the storage read, while the user's tap still counts.
  if (entry.secret && !(await unlockVault())) return 'locked';
  const stored = await getRoom(entry.kind, entry.roomId);
  if (!stored) return 'gone';
  let secret: RoomSecret | null = null;
  if (stored.secret) {
    if (!(await unlockVault())) return 'locked';
    secret = await revealSecret(stored);
    if (!secret) return 'locked';
  }
  if (wipedSince(epoch)) return 'gone';
  try {
    if (secret) handOffPassword(entry.kind, entry.roomId, secret.value);
    else dropPasswordFromLink(entry.kind, entry.roomId);
  } catch {}
  location.assign(roomPath(entry.kind, entry.roomId));
  return 'opened';
}

export async function saveRoom(
  input: { kind: RoomKind; roomId: string; mode: string; label: string },
  secret: RoomSecret | null,
  options: { withSecret: boolean; passkeyName: string; preserveSecret?: boolean },
): Promise<SaveResult> {
  const epoch = getWipeEpoch();
  try {
    const existing = await getRoom(input.kind, input.roomId);
    const entry = buildEntry(input, Date.now(), existing);
    if (!entry) return 'failed';
    let result: SaveResult = 'saved-name';
    if (options.withSecret && secret && validSecret(secret)) {
      const state = await vaultState();
      if (state === 'new') {
        const created = await createPasskey(options.passkeyName);
        if (created === 'cancelled' || created === 'failed') return created;
        if (created === 'no-prf') result = 'no-prf';
      }
      if (result !== 'no-prf' && state !== 'names') {
        if (!(await unlockVault())) return 'cancelled';
        result = 'saved';
      }
    }
    const stored = await sealEntry(entry, result === 'saved' ? secret : null, sessionKey);
    const keepSecret = !stored.secret && options.preserveSecret !== false;
    await mutateRoom(stored.id, (current) => (keepSecret && current.secret ? { ...stored, secret: current.secret } : stored), epoch, stored);
    announce({ kind: stored.kind, roomId: stored.roomId, saved: true });
    void globalThis.navigator?.storage?.persist?.().catch(() => false);
    return result;
  } catch {
    return 'failed';
  }
}

export const VAULT_BACKUP_FORMAT = 'encrypt-click-vault-backup';
export const VAULT_BACKUP_VERSION = 1;
export const VAULT_BACKUP_MAX_CHARS = 1 << 21;

export type VaultBackupRow = {
  kind: RoomKind;
  roomId: string;
  mode: string;
  label: string;
  pinned?: boolean;
  secret: string | null;
};

const B64URL_RE = /^[A-Za-z0-9_-]+$/;

function toB64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return trimTrailing(btoa(bin).replace(/\+/g, '-').replace(/\//g, '_'), '=');
}

function fromB64Url(text: string): Uint8Array | null {
  if (!B64URL_RE.test(text) || text.length % 4 === 1) return null;
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '='));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export async function exportVaultRows(): Promise<VaultBackupRow[]> {
  const key = vaultSessionKey();
  const rows: VaultBackupRow[] = [];
  for (const entry of await listRooms()) {
    let secret: string | null = null;
    if (entry.secret && key) {
      const revealed = await unwrapSecret(key, entry);
      if (revealed?.type === 'password') secret = revealed.value;
    }
    const row: VaultBackupRow = { kind: entry.kind, roomId: entry.roomId, mode: entry.mode, label: entry.label, secret };
    if (entry.pinned) row.pinned = true;
    rows.push(row);
  }
  return rows;
}

export async function encodeVaultBackup(password: string): Promise<string> {
  if (!password) throw new Error('password-required');
  const rows = await exportVaultRows();
  const sealed = await sealPassword(encoder.encode(JSON.stringify({ v: VAULT_BACKUP_VERSION, rooms: rows })), password);
  return JSON.stringify({ format: VAULT_BACKUP_FORMAT, v: VAULT_BACKUP_VERSION, envelope: toB64Url(sealed) });
}

function validBackupRow(value: unknown): VaultBackupRow | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const kind = row.kind === 'chat' || row.kind === 'whiteboard' ? row.kind : null;
  if (!kind || !validRoomId(row.roomId) || !validMode(kind, row.mode)) return null;
  const secret = typeof row.secret === 'string' && row.secret.length > 0 && row.secret.length <= PASSWORD_MAX ? row.secret : null;
  const out: VaultBackupRow = { kind, roomId: row.roomId, mode: row.mode as string, label: cleanLabel(row.label, row.roomId), secret };
  if (row.pinned === true) out.pinned = true;
  return out;
}

export async function decodeVaultBackup(text: string, password: string): Promise<VaultBackupRow[]> {
  if (!password) throw new Error('password-required');
  if (text.length > VAULT_BACKUP_MAX_CHARS) throw new Error('too-large');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('invalid'); }
  const { format, v, envelope } = (value ?? {}) as Record<string, unknown>;
  if (format !== VAULT_BACKUP_FORMAT || v !== VAULT_BACKUP_VERSION || typeof envelope !== 'string') throw new Error('invalid');
  const sealed = fromB64Url(envelope);
  if (!sealed) throw new Error('invalid');
  const opened = await openPassword(sealed, password);
  let payload: { rooms?: unknown };
  try { payload = JSON.parse(decoder.decode(opened)); } catch { throw new Error('invalid'); }
  if (!Array.isArray(payload.rooms)) throw new Error('invalid');
  return payload.rooms.map(validBackupRow).filter((r): r is VaultBackupRow => r !== null);
}

export async function importVaultRows(rows: VaultBackupRow[]): Promise<number> {
  const key = vaultSessionKey();
  const epoch = getWipeEpoch();
  const now = Date.now();
  let stored = 0;
  for (const row of rows) {
    try {
      const existing = await getRoom(row.kind, row.roomId);
      const entry = buildEntry({ kind: row.kind, roomId: row.roomId, mode: row.mode, label: row.label }, now, existing);
      if (!entry) continue;
      if (row.pinned) entry.pinned = true;
      const secret: RoomSecret | null = row.secret ? { type: 'password', value: row.secret } : null;
      const sealed = await sealEntry(entry, secret, key);
      // A backup may add a secret but never replace one, checked in the same transaction as the write.
      await mutateRoom(entry.id, (current) => (current.secret ? { ...sealed, secret: current.secret } : sealed), epoch, sealed);
      announce({ kind: entry.kind, roomId: entry.roomId, saved: true });
      stored++;
    } catch {}
  }
  return stored;
}
