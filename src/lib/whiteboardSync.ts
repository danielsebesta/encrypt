import * as Y from 'yjs';
import type { ShapeRecord } from '@quickdrawjs/core';
import { b64ToBytes, bytesToB64, openLocalBoard, sealLocalBoard } from './whiteboardCrypto';
import {
  validShapeRecord, validAssetRecord, validBoardChatItem, validBoardId, assetBytes, BOARD_ASSET_BYTES, BOARD_CHAT_KEEP,
  type BoardAsset, type BoardChatItem,
} from './whiteboardRecords';
import { validEdition, verifyBoardItem } from './whiteboardProtocol';
import { clearLocalBoard, loadLocalBoard, saveLocalBoard } from './whiteboardLocalStore';
import { getWipeEpoch, wipedSince } from './appWipe';

// Doc updates travel encrypted and double base64 encoded (about 1.8x), so 360 kB parts stay under the relay's 720k-character cap.
export const DOC_PART_BYTES = 360_000;
export const MAX_DOC_PARTS = 64;
/** One limit for the live document, the copy on this device and exports: what a full sync can still carry. */
export const BOARD_DOC_MAX_BYTES = MAX_DOC_PARTS * DOC_PART_BYTES;
const HEADER = 13;
const VERSION = 1;
const MAX_ASSEMBLIES = 8;
const ASSEMBLY_TTL_MS = 120_000;

export function splitDocUpdate(update: Uint8Array, partBytes = DOC_PART_BYTES): Uint8Array[] | null {
  const total = Math.ceil(update.length / partBytes);
  if (total < 2 || total > MAX_DOC_PARTS) return null;
  const syncId = crypto.getRandomValues(new Uint8Array(8));
  const parts: Uint8Array[] = [];
  for (let i = 0; i < total; i++) {
    const slice = update.subarray(i * partBytes, (i + 1) * partBytes);
    const part = new Uint8Array(HEADER + slice.length);
    const view = new DataView(part.buffer);
    part[0] = VERSION;
    part.set(syncId, 1);
    view.setUint16(9, i);
    view.setUint16(11, total);
    part.set(slice, HEADER);
    parts.push(part);
  }
  return parts;
}

type Assembly = { parts: (Uint8Array | undefined)[]; got: number; bytes: number; at: number };

export class DocPartAssembler {
  private assemblies = new Map<string, Assembly>();

  constructor(private maxBytes = BOARD_DOC_MAX_BYTES, private now = () => Date.now()) {}

  accept(from: string, part: Uint8Array): { update?: Uint8Array; received: number; total: number } | null {
    if (part.length <= HEADER || part[0] !== VERSION) return null;
    const view = new DataView(part.buffer, part.byteOffset, part.byteLength);
    const index = view.getUint16(9);
    const total = view.getUint16(11);
    if (total < 2 || total > MAX_DOC_PARTS || index >= total) return null;
    const key = `${from}:${Array.from(part.subarray(1, 9), b => b.toString(16).padStart(2, '0')).join('')}`;
    const now = this.now();
    for (const [k, a] of this.assemblies) if (now - a.at > ASSEMBLY_TTL_MS) this.assemblies.delete(k);

    let a = this.assemblies.get(key);
    if (!a) {
      this.drop(from);
      if (this.assemblies.size >= MAX_ASSEMBLIES) {
        let stalest: string | null = null;
        for (const [k, other] of this.assemblies) if (!stalest || other.at < this.assemblies.get(stalest)!.at) stalest = k;
        if (stalest) this.assemblies.delete(stalest);
      }
      a = { parts: new Array(total), got: 0, bytes: 0, at: now };
      this.assemblies.set(key, a);
    }
    if (a.parts.length !== total || a.parts[index]) return null;
    const data = part.slice(HEADER);
    if (a.bytes + data.length > this.maxBytes) {
      this.assemblies.delete(key);
      return null;
    }
    a.parts[index] = data;
    a.got++;
    a.bytes += data.length;
    a.at = now;
    if (a.got < total) return { received: a.got, total };

    this.assemblies.delete(key);
    const update = new Uint8Array(a.bytes);
    let offset = 0;
    for (const p of a.parts) { update.set(p!, offset); offset += p!.length; }
    return { update, received: total, total };
  }

  get pending(): number {
    const now = this.now();
    let count = 0;
    for (const a of this.assemblies.values()) if (now - a.at <= ASSEMBLY_TTL_MS) count++;
    return count;
  }

  drop(from: string) {
    for (const k of this.assemblies.keys()) if (k.startsWith(`${from}:`)) this.assemblies.delete(k);
  }
}

export const BOARD_BACKUP_FORMAT = 'encrypt-click-board';
export const BOARD_BACKUP_VERSION = 1;
export const BOARD_BACKUP_MAX_BYTES = BOARD_DOC_MAX_BYTES;
const BACKUP_MAX_CHARS = Math.ceil(BOARD_BACKUP_MAX_BYTES / 3) * 4 + 1024;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export function encodeBoardBackup(update: Uint8Array): string {
  return JSON.stringify({ format: BOARD_BACKUP_FORMAT, v: BOARD_BACKUP_VERSION, update: bytesToB64(update) });
}

export type BackupResult = { update: Uint8Array } | { error: 'invalid' | 'too-large' };

export function parseBoardBackup(text: string): BackupResult {
  if (text.length > BACKUP_MAX_CHARS) return { error: 'too-large' };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { error: 'invalid' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'invalid' };
  const { format, v, update } = value as Record<string, unknown>;
  if (format !== BOARD_BACKUP_FORMAT || v !== BOARD_BACKUP_VERSION || typeof update !== 'string' || update.length < 4 || update.length % 4 || !B64_RE.test(update)) {
    return { error: 'invalid' };
  }
  const bytes = b64ToBytes(update);
  if (bytes.length > BOARD_BACKUP_MAX_BYTES) return { error: 'too-large' };
  return { update: bytes };
}

// Shapes and pictures share the editor's store, so an id outside its own namespace could replace the other kind.
export function admittedShape(value: unknown, key: string): value is ShapeRecord {
  return key.startsWith('shape:') && validShapeRecord(value, key);
}

export function admittedAsset(value: unknown, key: string): value is BoardAsset {
  return key.startsWith('asset:') && validAssetRecord(value, key);
}

/** An entry no editor writes into the records map, as opposed to a shape this build merely cannot draw. */
export function foreignRecord(value: unknown, key: string): boolean {
  if (!key.startsWith('shape:') || !value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return true;
  const record = value as Record<string, unknown>;
  return record.id !== key || record.typeName !== 'shape';
}

function pictureBytes(assets: Y.Map<unknown>, skip: Set<string> = new Set()): number {
  let total = 0;
  for (const [key, value] of assets) if (!skip.has(key) && admittedAsset(value, key)) total += assetBytes(value.data);
  return total;
}

/** Keys among `changed` that do not hold a picture, or would carry the board past its picture budget. */
export function refusedAssets(assets: Y.Map<unknown>, changed: Iterable<string>): string[] {
  const fresh = new Set(changed);
  let total = pictureBytes(assets, fresh);
  const refused: string[] = [];
  for (const key of fresh) {
    if (!assets.has(key)) continue;
    const value = assets.get(key);
    if (admittedAsset(value, key) && total + assetBytes(value.data) <= BOARD_ASSET_BYTES) total += assetBytes(value.data);
    else refused.push(key);
  }
  return refused;
}

const SAVED_CHAT_FIELDS = ['id', 'text', 'alias', 'nick', 'at', '_pk', '_pq', '_sig', '_pqsig'];

/** Saved messages never burn and carry nothing beyond what their author signs for display. */
export function validSavedChatItem(value: unknown): value is BoardChatItem {
  return validBoardChatItem(value) && Object.keys(value).every((key) => SAVED_CHAT_FIELDS.includes(key));
}

export function removeBoardChat(chat: Y.Array<unknown>, entries: readonly unknown[]) {
  if (!entries.length) return;
  const stale = new Set(entries);
  const items = chat.toArray();
  let end = items.length;
  for (let i = items.length - 1; i >= -1; i--) {
    if (i >= 0 && stale.has(items[i])) continue;
    if (end - i > 1) chat.delete(i + 1, end - i - 1);
    end = i;
  }
}

/** Entries that sit in the document where the board never reads: under another root, or in the wrong shape under its own. */
function strayItems(type: Y.AbstractType<any>, kind: 'map' | 'list' | null): Y.Item[] {
  const stray: Y.Item[] = [];
  if (kind !== 'map') for (const item of type._map.values()) stray.push(item);
  if (kind !== 'list') for (let item = type._start; item; item = item.right) stray.push(item);
  else for (let item = type._start; item; item = item.right) if (!item.countable) stray.push(item);
  return stray.filter((item) => !item.deleted);
}

/**
 * Drops what an applied update added but the board does not admit, before anything else reads it, so register it
 * ahead of other observers. The removal is not sent on: every client applies the same rules to what it receives.
 */
export function guardBoardDoc(doc: Y.Doc, origins: { local: unknown; prune: unknown }) {
  const records = doc.getMap<unknown>('records');
  const assets = doc.getMap<unknown>('assets');
  const chat = doc.getArray<unknown>('chat');
  const own = (origin: unknown) => origin === origins.local || origin === origins.prune;
  const written = (event: Y.YMapEvent<unknown>) => [...event.changes.keys].filter(([, change]) => change.action !== 'delete').map(([key]) => key);
  const drop = (map: Y.Map<unknown>, keys: string[]) => {
    if (keys.length) doc.transact(() => keys.forEach((key) => map.delete(key)), origins.prune);
  };
  records.observe((event, tr) => {
    if (!own(tr.origin)) drop(records, written(event).filter((key) => foreignRecord(records.get(key), key)));
  });
  assets.observe((event, tr) => {
    if (!own(tr.origin)) drop(assets, refusedAssets(assets, written(event)));
  });
  chat.observe((event, tr) => {
    if (own(tr.origin)) return;
    // Only the last BOARD_CHAT_KEEP messages of one update can stay, so the rest never reach a signature check.
    const excess = event.changes.delta.flatMap((change) => (Array.isArray(change.insert) ? change.insert : [])).slice(0, -BOARD_CHAT_KEEP);
    if (excess.length) doc.transact(() => removeBoardChat(chat, excess), origins.prune);
  });
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (own(tr.origin)) return;
    const stray: Y.Item[] = [];
    for (const type of tr.changed.keys()) {
      if (type._item) continue;
      const root: unknown = type;
      stray.push(...strayItems(type, root === records || root === assets ? 'map' : root === chat ? 'list' : null));
    }
    if (stray.length) doc.transact((prune) => stray.forEach((item) => item.delete(prune)), origins.prune);
  });
}

const ROOT_KEYS: Record<string, string> = { records: 'shape:', assets: 'asset:' };

function admittedPlace(item: Y.Item): boolean {
  const parent: unknown = item.parent;
  // An item that names its neighbours takes its place from them.
  if (parent === null) return true;
  if (typeof parent !== 'string') return false;
  if (item.parentSub === null) return parent === 'chat';
  return Object.hasOwn(ROOT_KEYS, parent) && item.parentSub.startsWith(ROOT_KEYS[parent]) && validBoardId(item.parentSub);
}

/**
 * Yjs keeps the root name and key of an entry even after it is deleted, so an entry in a place the board does not use must
 * never be merged. It becomes a gap of the same length: whatever builds on it turns into a gap too, on every client alike,
 * and the rest of the update stays usable.
 */
export function admitBoardUpdate(update: Uint8Array): { update: Uint8Array; adds: boolean } {
  const { structs, ds } = Y.decodeUpdate(update);
  const adds = structs.length > 0;
  let refused = false;
  const runs: (typeof structs)[] = [];
  let next = -1;
  for (const struct of structs) {
    const admitted = !(struct instanceof Y.Item) || admittedPlace(struct);
    if (!admitted) refused = true;
    if (!runs.length || runs.at(-1)![0].id.client !== struct.id.client || struct.id.clock !== next) runs.push([]);
    runs.at(-1)!.push(admitted ? struct : new Y.GC(struct.id, struct.length));
    next = struct.id.clock + struct.length;
  }
  if (!refused) return { update, adds };
  const encoder = new Y.UpdateEncoderV1();
  encoder.writeLen(runs.length);
  for (const run of runs) {
    encoder.writeLen(run.length);
    encoder.writeClient(run[0].id.client);
    encoder.writeLen(run[0].id.clock);
    for (const struct of run) (struct as Y.Item).write(encoder, 0);
  }
  encoder.writeLen(ds.clients.size);
  for (const [client, items] of ds.clients) {
    encoder.writeLen(client);
    encoder.writeLen(items.length);
    for (const { clock, len } of items) {
      encoder.writeDsClock(clock);
      encoder.writeDsLen(len);
    }
  }
  return { update: encoder.toUint8Array(), adds };
}

// Updates that refer to something not received yet wait inside the document, where neither the guard nor clearing the board reaches them.
const WAITING_MAX_BYTES = BOARD_DOC_MAX_BYTES / 4;

/** Merges remote updates only while the document stays within what can be saved and sent in full. */
export class BoardDocLimit {
  private bound = 0;
  private applying = false;
  /** The size of what the last `apply` left out. */
  refused = 0;

  constructor(private doc: Y.Doc, readonly maxBytes = BOARD_DOC_MAX_BYTES, private maxWaiting = WAITING_MAX_BYTES) {
    doc.on('update', (update: Uint8Array) => { if (!this.applying) this.bound += update.length; });
  }

  /** Whether that many more bytes fit. The size is kept as an upper bound and measured only when the bound would refuse. */
  fits(bytes: number): boolean {
    return this.bound + bytes <= this.maxBytes || this.measure() + bytes <= this.maxBytes;
  }

  measure(): number {
    this.bound = Y.encodeStateAsUpdate(this.doc).length;
    return this.bound;
  }

  /** False when some of the update was left out. Deletions always pass, or a full board could not be emptied. */
  apply(update: Uint8Array, origin: unknown): boolean {
    const { update: fresh, adds } = admitBoardUpdate(Y.diffUpdate(update, Y.encodeStateVector(this.doc)));
    this.refused = 0;
    if (adds && !this.fits(fresh.length)) {
      this.refused = fresh.length;
      return false;
    }
    this.applying = true;
    try {
      Y.applyUpdate(this.doc, fresh, origin);
    } finally {
      this.applying = false;
      this.bound += fresh.length;
    }
    const { store } = this.doc;
    const waiting = (store.pendingStructs?.update.length ?? 0) + (store.pendingDs?.length ?? 0);
    if (waiting <= this.maxWaiting) return true;
    this.refused = waiting;
    store.pendingStructs = null;
    store.pendingDs = null;
    return false;
  }
}

const REFETCH_FIRST_MS = 800;
const REFETCH_RETRY_MS = 10_000;
const REFETCH_MAX_MS = 300_000;

/**
 * Later edits build on the ones left out and wait unseen, so the board has to be fetched whole once there is room again.
 * Each fetch moves the whole board, so repeated ones are spaced out.
 */
export class BoardRefetch {
  private missed: number | null = null;
  private last = -Infinity;
  private retry = REFETCH_RETRY_MS;

  get pending(): boolean {
    return this.missed !== null;
  }

  miss(bytes: number) {
    this.missed = (this.missed ?? 0) + bytes;
  }

  /** Milliseconds until the next fetch, or null while nothing is missing or there is no useful room for it. */
  due(limit: BoardDocLimit, now = Date.now()): number | null {
    if (this.missed === null || !limit.fits(Math.min(this.missed, limit.maxBytes / 10))) return null;
    return Math.max(REFETCH_FIRST_MS, this.last + this.retry - now);
  }

  start(now = Date.now()) {
    this.retry = now - this.last > REFETCH_MAX_MS * 2 ? REFETCH_RETRY_MS : Math.min(this.retry * 4, REFETCH_MAX_MS);
    this.last = now;
    this.missed = null;
  }

  forget() {
    this.missed = null;
  }
}

/** What deleted entries may still take up after a board is cleared before its document is started over. */
export const BOARD_RESIDUE_BYTES = 1024 * 1024;

/** The live content as a document of its own, without what Yjs keeps of deleted entries. Null when that would free little. */
export function rebuiltBoard(doc: Y.Doc, force = false): Uint8Array | null {
  const probe = new Y.Doc();
  try {
    probe.transact(() => {
      for (const root of ['records', 'assets']) for (const [key, value] of doc.getMap<unknown>(root)) probe.getMap(root).set(key, value);
      probe.getArray('chat').push(doc.getArray<unknown>('chat').toArray());
    });
    const update = Y.encodeStateAsUpdate(probe);
    return force || Y.encodeStateAsUpdate(doc).length - update.length > BOARD_RESIDUE_BYTES ? update : null;
  } finally {
    probe.destroy();
  }
}

/** What this client added to the document itself and nobody has deleted yet, to take along into a document that was started over. */
export function ownBoardContent(doc: Y.Doc): BoardImport {
  const own = (item: Y.Item | null | undefined) => !!item && !item.deleted && item.id.client === doc.clientID;
  const records: ShapeRecord[] = [];
  const assets = new Map<string, BoardAsset>();
  const pictures = doc.getMap<unknown>('assets');
  const shapes = doc.getMap<unknown>('records');
  for (const [key, value] of shapes) {
    if (!own(shapes._map.get(key)) || !admittedShape(value, key)) continue;
    records.push(value);
    const assetId = (value.props as { assetId?: string }).assetId ?? '';
    const asset = pictures.get(assetId);
    if (admittedAsset(asset, assetId)) assets.set(assetId, asset);
  }
  const chat: BoardChatItem[] = [];
  for (let item = doc.getArray<unknown>('chat')._start; item; item = item.right) {
    if (own(item)) chat.push(...item.content.getContent().filter(validSavedChatItem));
  }
  return { records, assets: [...assets], chat };
}

export type SignedChat = { item: BoardChatItem; signer: string };

/** The saved chat to show: verified, one per id, the newest BOARD_CHAT_KEEP. Everything else leaves the document. */
export async function admitBoardChat(chat: Y.Array<unknown>, verify: (item: BoardChatItem) => Promise<string | null>, prune: unknown): Promise<SignedChat[]> {
  const checked = new Map<unknown, string | null>();
  await Promise.all(chat.toArray().map(async (item) => {
    checked.set(item, validSavedChatItem(item) ? await verify(item) : null);
  }));
  // Messages that arrived while signatures were checked are left for their own pass.
  const ids = new Set<string>();
  const kept: SignedChat[] = [];
  const dropped: unknown[] = [];
  for (const entry of chat.toArray()) {
    if (!checked.has(entry)) continue;
    const signer = checked.get(entry);
    const item = entry as BoardChatItem;
    if (!signer || ids.has(item.id)) {
      dropped.push(entry);
      continue;
    }
    ids.add(item.id);
    kept.push({ item, signer });
  }
  dropped.push(...kept.splice(0, Math.max(0, kept.length - BOARD_CHAT_KEEP)).map((k) => k.item));
  if (dropped.length) chat.doc?.transact(() => removeBoardChat(chat, dropped), prune);
  return kept;
}

export type BoardImport = { records: ShapeRecord[]; assets: [string, BoardAsset][]; chat: BoardChatItem[] };

/** A backup is untrusted: only what this board admits is read out of it, and the update itself is never merged. */
export async function readBoardImport(update: Uint8Array, room: string): Promise<BoardImport | null> {
  const probe = new Y.Doc();
  try {
    Y.applyUpdate(probe, update);
    const records: ShapeRecord[] = [];
    const assets = new Map<string, BoardAsset>();
    const pictures = probe.getMap<unknown>('assets');
    for (const [key, value] of probe.getMap<unknown>('records')) {
      if (!admittedShape(value, key)) continue;
      const { id, typeName, type, x, y, rot, z, props } = value;
      records.push({ id, typeName, type, x, y, rot, z, props } as ShapeRecord);
      if (type !== 'image') continue;
      const assetId = (props as { assetId: string }).assetId;
      const asset = pictures.get(assetId);
      if (admittedAsset(asset, assetId)) assets.set(assetId, asset);
    }
    const chat: BoardChatItem[] = [];
    for (const item of probe.getArray<unknown>('chat').toArray().filter(validSavedChatItem).slice(-BOARD_CHAT_KEEP)) {
      if (await verifyBoardItem(item, room) && !chat.some((other) => other.id === item.id)) chat.push(item);
    }
    return { records, assets: [...assets], chat };
  } catch {
    return null;
  } finally {
    probe.destroy();
  }
}

function freshImport(doc: Y.Doc, content: BoardImport) {
  const records = doc.getMap<unknown>('records');
  const assets = doc.getMap<unknown>('assets');
  const fresh = content.records.filter((record) => !records.has(record.id));
  const used = new Set([...records.values(), ...fresh].map((record) => (record as ShapeRecord | null)?.props?.assetId));
  return { fresh, pictures: content.assets.filter(([key]) => used.has(key) && !assets.has(key)) };
}

/** What merging this import would add to the document, in bytes. */
export function boardImportBytes(doc: Y.Doc, content: BoardImport): number {
  const { fresh, pictures } = freshImport(doc, content);
  const probe = new Y.Doc();
  try {
    probe.transact(() => {
      for (const record of fresh) probe.getMap('records').set(record.id, record);
      for (const [key, asset] of pictures) probe.getMap('assets').set(key, asset);
      probe.getArray('chat').push(content.chat);
    });
    return Y.encodeStateAsUpdate(probe).length;
  } finally {
    probe.destroy();
  }
}

/** Adds what the board does not hold yet and overwrites nothing. False when the pictures would not fit. */
export function mergeBoardImport(doc: Y.Doc, content: BoardImport, origin: unknown): boolean {
  const records = doc.getMap<unknown>('records');
  const assets = doc.getMap<unknown>('assets');
  const chat = doc.getArray<unknown>('chat');
  const { fresh, pictures } = freshImport(doc, content);
  const added = pictures.reduce((sum, [, asset]) => sum + assetBytes(asset.data), 0);
  if (pictureBytes(assets) + added > BOARD_ASSET_BYTES) return false;
  doc.transact(() => {
    for (const [key, asset] of pictures) assets.set(key, asset);
    for (const record of fresh) records.set(record.id, record);
    const ids = new Set(chat.toArray().map((item) => (item as BoardChatItem | null)?.id));
    const free = BOARD_CHAT_KEEP - chat.length;
    const messages = free > 0 ? content.chat.filter((item) => !ids.has(item.id)).slice(-free) : [];
    if (messages.length) chat.push(messages);
  }, origin);
  return true;
}

/**
 * The password a board opens with, or an empty string to ask for it. Handoffs that do not name a room are used at
 * most once and never in /app, and nothing stored is read while the app lock is engaged.
 */
export function takeBoardPassword(
  storage: Pick<Storage, 'getItem' | 'removeItem'>,
  room: string,
  from: { given: string; appMode: boolean; locked: boolean; linkKey: () => string | null },
): { password: string; share: string } {
  const take = (key: 'whiteboard-password' | 'whiteboard-share-password') => {
    const value = storage.getItem(key) ?? '';
    storage.removeItem(key);
    return value;
  };
  if (from.given) {
    take('whiteboard-password');
    take('whiteboard-share-password');
    return { password: from.given, share: '' };
  }
  const handed = from.locked ? '' : take('whiteboard-password');
  const share = from.locked ? '' : take('whiteboard-share-password');
  const password = (from.appMode ? '' : handed) || from.linkKey() || (from.locked ? '' : storage.getItem(`wb-pw:${room}`)) || '';
  // The invite card only ever shows the password this board is opened with.
  return { password, share: share === password ? share : '' };
}

/** At most one waiting full-board send per target, encoded only when its turn comes. An empty target means everyone. */
export class BoardSyncQueue {
  private waiting = new Map<string, { timer?: ReturnType<typeof setTimeout> }>();

  constructor(private enqueue: (task: () => Promise<void>) => void, private send: (to: string) => Promise<void>) {}

  request(to: string, delay = 0): boolean {
    if (this.waiting.has(to)) return false;
    const ticket: { timer?: ReturnType<typeof setTimeout> } = {};
    this.waiting.set(to, ticket);
    const run = () => this.enqueue(async () => {
      if (this.waiting.get(to) !== ticket) return;
      this.waiting.delete(to);
      await this.send(to);
    });
    if (delay > 0) ticket.timer = setTimeout(run, delay);
    else run();
    return true;
  }

  cancel(to: string) {
    clearTimeout(this.waiting.get(to)?.timer);
    this.waiting.delete(to);
  }

  clear() {
    for (const to of [...this.waiting.keys()]) this.cancel(to);
  }
}

// No board update starts with a zero byte, because that would be one without content, so it can mark a copy that names its edition.
function packCopy(edition: string, update: Uint8Array): Uint8Array {
  if (!edition) return update;
  const name = new TextEncoder().encode(edition);
  const copy = new Uint8Array(2 + name.length + update.length);
  copy[1] = name.length;
  copy.set(name, 2);
  copy.set(update, 2 + name.length);
  return copy;
}

function unpackCopy(copy: Uint8Array): { edition: string; update: Uint8Array } | null {
  if (copy[0] !== 0) return { edition: '', update: copy };
  const end = 2 + copy[1];
  const edition = new TextDecoder().decode(copy.subarray(2, end));
  return validEdition(edition) ? { edition, update: copy.slice(end) } : null;
}

/** The sealed copy of one board on this device. Clearing, emptying or leaving moves it on, so an older write cannot land. */
export class BoardSnapshot {
  private revision = 0;
  private held = false;
  private loading = false;
  /** The edition the copy belongs to, known after `load` and kept up to date by the board. */
  edition = '';

  constructor(private key: CryptoKey, readonly channel: string) {}

  async load(): Promise<Uint8Array | null> {
    this.loading = true;
    try {
      const record = await loadLocalBoard(this.channel);
      const opened = record ? await openLocalBoard(this.key, this.channel, record.sealed) : null;
      const copy = opened && unpackCopy(opened);
      if (!copy || copy.update.length > BOARD_DOC_MAX_BYTES) return null;
      this.edition = copy.edition;
      return copy.update;
    } finally {
      this.loading = false;
    }
  }

  /** Call after the document changes. True when the board has just been emptied and the stored copy dropped. */
  follow(hasContent: boolean): boolean {
    if (hasContent) {
      this.held = true;
      return false;
    }
    // A board that has not held anything yet, for instance before its first sync, says nothing about the stored copy.
    if (!this.held || this.loading) return false;
    void this.clear();
    return true;
  }

  invalidate() {
    this.revision++;
  }

  clear(): Promise<void> {
    this.held = false;
    this.invalidate();
    return clearLocalBoard(this.channel);
  }

  /** False when the board is too large to keep. The older copy goes then, as it may hold what was deleted since. */
  async save(update: Uint8Array): Promise<boolean> {
    if (update.length > BOARD_DOC_MAX_BYTES) {
      await this.clear();
      return false;
    }
    const revision = ++this.revision;
    const wipeEpoch = getWipeEpoch();
    const stale = () => revision !== this.revision || wipedSince(wipeEpoch);
    if (stale()) return true;
    const sealed = await sealLocalBoard(this.key, this.channel, packCopy(this.edition, update));
    if (!stale()) await saveLocalBoard(this.channel, sealed, wipeEpoch);
    return true;
  }
}
