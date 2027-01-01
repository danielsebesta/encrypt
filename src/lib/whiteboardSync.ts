import * as Y from 'yjs';
import type { ShapeRecord } from '@quickdrawjs/core';
import { b64ToBytes, bytesToB64, openLocalBoard, sealLocalBoard } from './whiteboardCrypto';
import {
  validShapeRecord, validAssetRecord, validBoardChatItem, validBoardId, assetBytes, BOARD_ASSET_BYTES, BOARD_CHAT_KEEP,
  type BoardAsset, type BoardChatItem,
} from './whiteboardRecords';
import { verifyBoardItem } from './whiteboardProtocol';
import { clearLocalBoard, loadLocalBoard, saveLocalBoard } from './whiteboardLocalStore';
import { getWipeEpoch, wipedSince } from './appWipe';
import { SYNC_BACKUP_SLOTS } from './whiteboardSyncElection';

// Doc updates travel encrypted and double base64 encoded (about 1.8x), so 360 kB parts stay under the relay's 720k-character cap.
export const DOC_PART_BYTES = 360_000;
export const MAX_DOC_PARTS = 72;
/** What a full sync and an export can carry. */
export const BOARD_SYNC_MAX_BYTES = MAX_DOC_PARTS * DOC_PART_BYTES;
/** How far the others can fill the document. The rest up to a full sync stays free for what this member draws on a full board. */
export const BOARD_DOC_MAX_BYTES = 64 * DOC_PART_BYTES;
/** What a member who has just joined accepts, because the others may have drawn on a full board. It must stay below a full sync by what that member may want to draw. */
export const BOARD_JOIN_MAX_BYTES = 68 * DOC_PART_BYTES;
const HEADER = 13;
const VERSION = 1;
const MAX_ASSEMBLIES = 8;
// A picture may arrive while the board of the same sender is still on its way.
const MAX_SENDER_ASSEMBLIES = 2;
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

  constructor(private maxBytes = BOARD_SYNC_MAX_BYTES, private now = () => Date.now()) {}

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
      const own = this.keysOf(from);
      const full = this.assemblies.size >= MAX_ASSEMBLIES;
      if (own.length >= MAX_SENDER_ASSEMBLIES || (own.length && full)) this.dropStalest(own);
      else if (full) this.dropStalest([...this.assemblies.keys()]);
      a = { parts: new Array(total), got: 0, bytes: 0, at: now };
      this.assemblies.set(key, a);
    }
    if (a.parts.length !== total || a.parts[index]) return null;
    const data = part.slice(HEADER);
    if (this.keysOf(from).reduce((sum, k) => sum + this.assemblies.get(k)!.bytes, data.length) > this.maxBytes) {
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
    for (const k of this.keysOf(from)) this.assemblies.delete(k);
  }

  private keysOf(from: string): string[] {
    return [...this.assemblies.keys()].filter((k) => k.startsWith(`${from}:`));
  }

  private dropStalest(keys: string[]) {
    this.assemblies.delete(keys.reduce((a, b) => (this.assemblies.get(b)!.at < this.assemblies.get(a)!.at ? b : a)));
  }
}

export const BOARD_BACKUP_FORMAT = 'encrypt-click-board';
export const BOARD_BACKUP_VERSION = 1;
export const BOARD_BACKUP_MAX_BYTES = BOARD_SYNC_MAX_BYTES;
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

type Struct = ReturnType<typeof Y.decodeUpdate>['structs'][number];
type DeleteSet = Pick<ReturnType<typeof Y.decodeUpdate>['ds'], 'clients'>;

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
  const kept = structs.map((struct) => {
    if (!(struct instanceof Y.Item) || admittedPlace(struct)) return struct;
    refused = true;
    return new Y.GC(struct.id, struct.length);
  });
  return { update: refused ? encodeUpdate(kept, ds) : update, adds };
}

function encodeUpdate(structs: Struct[], ds: DeleteSet): Uint8Array {
  const runs: Struct[][] = [];
  let next = -1;
  for (const struct of structs) {
    if (!runs.length || runs.at(-1)![0].id.client !== struct.id.client || struct.id.clock !== next) runs.push([]);
    runs.at(-1)!.push(struct);
    next = struct.id.clock + struct.length;
  }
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
  return encoder.toUint8Array();
}

/**
 * The part of a board that fits into `room` bytes. Entries of one client build on each other, so each client is taken whole or not
 * at all: those with something to show first, then the smaller ones. All deletions stay in. `left` is the size of the rest,
 * `least` that of the smallest client in it.
 */
function fittingPart(update: Uint8Array, room: number): { update: Uint8Array; left: number; least: number } {
  const { structs, ds } = Y.decodeUpdate(update);
  const clients = new Map<number, { structs: Struct[]; shows: boolean; bytes: number }>();
  for (const struct of structs) {
    const { client } = struct.id;
    if (!clients.has(client)) clients.set(client, { structs: [], shows: false, bytes: 0 });
    const entry = clients.get(client)!;
    entry.structs.push(struct);
    entry.shows ||= struct instanceof Y.Item && !(struct.content instanceof Y.ContentDeleted) && !Y.isDeleted(ds, struct.id);
  }
  const none: DeleteSet = { clients: new Map() };
  for (const entry of clients.values()) entry.bytes = encodeUpdate(entry.structs, none).length;
  const taken: Struct[] = [];
  let left = 0;
  let least = Infinity;
  for (const entry of [...clients.values()].sort((a, b) => Number(b.shows) - Number(a.shows) || a.bytes - b.bytes)) {
    if (entry.bytes > room) {
      left += entry.bytes;
      least = Math.min(least, entry.bytes);
      continue;
    }
    room -= entry.bytes;
    for (const struct of entry.structs) taken.push(struct);
  }
  return { update: encodeUpdate(taken, ds), left, least: left ? least : 0 };
}

// Updates that refer to something not received yet wait inside the document, where neither the guard nor clearing the board reaches them.
const WAITING_MAX_BYTES = BOARD_DOC_MAX_BYTES / 4;

// Measuring encodes the whole document on the main thread, so after a short burst it may take only this share of the time.
const MEASURE_BURST_MS = 1000;
const MEASURE_SHARE = 0.05;

/** Merges remote updates only while the document stays within what can be sent in full. */
export class BoardDocLimit {
  private bound = 0;
  private exact = false;
  private load = 0;
  private loadAt = 0;
  /** The size of what the last `apply` left out. */
  refused = 0;
  /** The room without which fetching that again would bring nothing, 0 when it is not known. */
  refusedLeast = 0;

  constructor(private doc: Y.Doc, readonly maxBytes = BOARD_DOC_MAX_BYTES, private maxWaiting = WAITING_MAX_BYTES, private now = () => performance.now()) {
    doc.on('update', (update: Uint8Array) => this.grew(update.length));
  }

  private grew(bytes: number) {
    this.bound += bytes;
    this.exact = false;
  }

  /** The size of the document, or an upper bound of it until it is settled. */
  get size(): number {
    return this.bound;
  }

  /** Milliseconds until the size may be measured, 0 when it is known or can be measured now. */
  get settlesIn(): number {
    if (this.exact) return 0;
    return Math.max(0, (this.load - MEASURE_BURST_MS) / MEASURE_SHARE - (this.now() - this.loadAt));
  }

  /** Measures the document if it changed since the last time. False when that has to wait. */
  settle(): boolean {
    if (this.settlesIn > 0) return false;
    if (!this.exact) this.encode();
    return true;
  }

  /** Whether that many more bytes fit. The size is measured only when the bound would refuse. */
  fits(bytes: number, maxBytes = this.maxBytes): boolean {
    return this.bound + bytes <= maxBytes || (this.settle() && this.bound + bytes <= maxBytes);
  }

  /** The whole document as one update, which also tells its size. */
  encode(): Uint8Array {
    const start = this.now();
    const update = Y.encodeStateAsUpdate(this.doc);
    const end = this.now();
    // Saves and syncs encode as often as they need to. What they cost must not add up to a longer and longer wait.
    this.load = Math.min(MEASURE_BURST_MS, Math.max(0, this.load - (start - this.loadAt) * MEASURE_SHARE)) + end - start;
    this.loadAt = end;
    this.bound = update.length;
    this.exact = true;
    return update;
  }

  measure(): number {
    return this.exact ? this.bound : this.encode().length;
  }

  private waiting(): number {
    const { pendingStructs, pendingDs } = this.doc.store;
    return (pendingStructs?.update.length ?? 0) + (pendingDs?.length ?? 0);
  }

  /** Whether deleted entries alone fill the document. Yjs never lets go of them entirely, so clearing the board makes no room. */
  get spent(): boolean {
    return this.measure() - liveBoard(this.doc).length >= this.maxBytes * 0.9;
  }

  /**
   * False when some of the update was left out. Deletions always pass, or a full board could not be emptied. Of a `whole` board
   * that does not fit, the part that does is merged.
   */
  apply(update: Uint8Array, origin: unknown, maxBytes = this.maxBytes, whole = false): boolean {
    const admitted = admitBoardUpdate(Y.diffUpdate(update, Y.encodeStateVector(this.doc)));
    let fresh = admitted.update;
    this.refused = this.refusedLeast = 0;
    if (admitted.adds && !this.fits(fresh.length, maxBytes)) {
      this.refused = fresh.length;
      if (!whole) return false;
      ({ update: fresh, left: this.refused, least: this.refusedLeast } = fittingPart(fresh, maxBytes - this.bound));
    }
    const before = this.waiting();
    try {
      Y.applyUpdate(this.doc, fresh, origin);
    } finally {
      if (this.waiting() !== before) this.grew(Math.max(0, this.waiting() - before));
    }
    const waiting = this.waiting();
    if (waiting <= this.maxWaiting) return !this.refused;
    this.refused += waiting;
    this.doc.store.pendingStructs = null;
    this.doc.store.pendingDs = null;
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
  private least = 0;
  private last = -Infinity;
  private retry = REFETCH_RETRY_MS;

  get pending(): boolean {
    return this.missed !== null;
  }

  miss(bytes: number, least = 0) {
    this.least = this.missed === null ? least : Math.min(this.least, least);
    this.missed = (this.missed ?? 0) + bytes;
  }

  /** Milliseconds until the next fetch, or null while nothing is missing or there is no useful room for it. */
  due(limit: BoardDocLimit, now = Date.now()): number | null {
    if (this.missed === null || !limit.fits(Math.max(this.least, Math.min(this.missed, limit.maxBytes / 10)))) return null;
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

/** The content as a document of its own, without what Yjs keeps of deleted entries. */
export function liveBoard(doc: Y.Doc): Uint8Array {
  const probe = new Y.Doc();
  try {
    probe.transact(() => {
      for (const root of ['records', 'assets']) for (const [key, value] of doc.getMap<unknown>(root)) probe.getMap(root).set(key, value);
      probe.getArray('chat').push(doc.getArray<unknown>('chat').toArray().filter(validSavedChatItem));
    });
    return Y.encodeStateAsUpdate(probe);
  } finally {
    probe.destroy();
  }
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
 * The password a board opens with, or an empty string to ask for it. `share` is set once, for the board that was just
 * created in this tab. Nothing stored is read while the app lock is engaged.
 */
export function takeBoardPassword(
  storage: Pick<Storage, 'getItem' | 'removeItem'>,
  room: string,
  from: { given: string; appMode: boolean; locked: boolean; linkKey: () => string | null },
): { password: string; share: string } {
  const created = storage.getItem('whiteboard-share') === room;
  storage.removeItem('whiteboard-share');
  const chosen = from.given || from.linkKey();
  if (chosen) return { password: chosen, share: '' };
  const password = (!from.locked && storage.getItem(`wb-pw:${room}`)) || '';
  return { password, share: created && !from.appMode ? password : '' };
}

/** Whether the start screen has already put the invite of this board on the clipboard. Read once, like the password beside it. */
export function takeInviteCopied(storage: Pick<Storage, 'getItem' | 'removeItem'>, room: string): boolean {
  const copied = storage.getItem('whiteboard-invite-copied') === room;
  storage.removeItem('whiteboard-invite-copied');
  return copied;
}

/** Whether the creator asked to send the invite link and password separately. Read once on entry. */
export function takeBoardSeparate(storage: Pick<Storage, 'getItem' | 'removeItem'>, room: string): boolean {
  const separate = storage.getItem('whiteboard-separate') === room;
  storage.removeItem('whiteboard-separate');
  return separate;
}

/**
 * What the others have shown of their boards since this member entered with one of its own. Each speaks only for itself, and no more
 * are heard than answer a join.
 */
export class BoardOffer {
  private boards = new Map<string, { state: Map<number, number>; deleted: DeleteSet }>();

  get count(): number {
    return this.boards.size;
  }

  hear(from: string, board: Uint8Array) {
    if (!board.length || this.boards.has(from) || this.boards.size > SYNC_BACKUP_SLOTS) return;
    this.boards.set(from, { state: Y.decodeStateVector(Y.encodeStateVectorFromUpdate(board)), deleted: Y.decodeUpdate(board).ds });
  }

  forget(from: string) {
    this.boards.delete(from);
  }

  /** What at least one of them lacks, null when nobody lacks anything. */
  missing(doc: Y.Doc): Uint8Array | null {
    const known = Y.decodeStateVector(Y.encodeStateVector(doc));
    const deleted = Y.createDeleteSetFromStructStore(doc.store);
    let lacking = false;
    for (const theirs of this.boards.values()) {
      if (!holdsDeletions(theirs.deleted, deleted)) lacking = true;
      for (const [client, clock] of known) {
        const have = theirs.state.get(client) ?? 0;
        if (have >= clock) continue;
        lacking = true;
        known.set(client, have);
      }
    }
    return lacking ? Y.encodeStateAsUpdate(doc, Y.encodeStateVector(known)) : null;
  }
}

function holdsDeletions(all: DeleteSet, some: DeleteSet): boolean {
  for (const [client, ranges] of some.clients) {
    const theirs = all.clients.get(client) ?? [];
    let i = 0;
    for (const { clock, len } of ranges) {
      while (i < theirs.length && theirs[i].clock + theirs[i].len < clock + len) i++;
      if (i === theirs.length || theirs[i].clock > clock) return false;
    }
  }
  return true;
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

// No board update starts with a zero byte. A copy that does was written with a name in front of its update: its length, then the name.
function copyUpdate(copy: Uint8Array): Uint8Array {
  return copy[0] === 0 ? copy.slice(2 + copy[1]) : copy;
}

/** The sealed copy of one board on this device. Clearing, emptying or leaving moves it on, so an older write cannot land. */
export class BoardSnapshot {
  private revision = 0;
  private held = false;
  private loading = false;

  constructor(private key: CryptoKey, readonly channel: string) {}

  async load(): Promise<Uint8Array | null> {
    this.loading = true;
    try {
      const record = await loadLocalBoard(this.channel);
      const opened = record ? await openLocalBoard(this.key, this.channel, record.sealed) : null;
      return opened && copyUpdate(opened);
    } finally {
      this.loading = false;
    }
  }

  /** Call after the document changes. True when the board has just been emptied and the stored copy dropped, so the emptied document has to be saved in its place. */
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

  /** A copy has no size limit of its own: on a full board it may be all that is left of what this member drew. */
  async save(update: Uint8Array): Promise<void> {
    const revision = ++this.revision;
    const wipeEpoch = getWipeEpoch();
    const stale = () => revision !== this.revision || wipedSince(wipeEpoch);
    if (stale()) return;
    const sealed = await sealLocalBoard(this.key, this.channel, update);
    if (!stale()) await saveLocalBoard(this.channel, sealed, wipeEpoch);
  }
}
