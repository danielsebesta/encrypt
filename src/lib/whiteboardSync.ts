import * as Y from 'yjs';
import type { ShapeRecord } from '@quickdrawjs/core';
import { b64ToBytes, bytesToB64, openLocalBoard, sealLocalBoard } from './whiteboardCrypto';
import {
  validShapeRecord, validAssetRecord, validBoardChatItem, assetBytes, BOARD_ASSET_BYTES, BOARD_CHAT_KEEP,
  type BoardAsset, type BoardChatItem,
} from './whiteboardRecords';
import { verifyBoardItem } from './whiteboardProtocol';
import { clearLocalBoard, loadLocalBoard, saveLocalBoard } from './whiteboardLocalStore';
import { getWipeEpoch, wipedSince } from './appWipe';

// Doc updates travel encrypted and double base64 encoded (about 1.8x), so 360 kB parts stay under the relay's 720k-character cap.
export const DOC_PART_BYTES = 360_000;
export const MAX_DOC_PARTS = 64;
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

  constructor(private maxBytes = MAX_DOC_PARTS * DOC_PART_BYTES, private now = () => Date.now()) {}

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
export const BOARD_BACKUP_MAX_BYTES = 16 * 1024 * 1024;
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

/** Adds what the board does not hold yet and overwrites nothing. False when the pictures would not fit. */
export function mergeBoardImport(doc: Y.Doc, content: BoardImport, origin: unknown): boolean {
  const records = doc.getMap<unknown>('records');
  const assets = doc.getMap<unknown>('assets');
  const chat = doc.getArray<unknown>('chat');
  const fresh = content.records.filter((record) => !records.has(record.id));
  const used = new Set([...records.values(), ...fresh].map((record) => (record as ShapeRecord | null)?.props?.assetId));
  const pictures = content.assets.filter(([key]) => used.has(key) && !assets.has(key));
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
      const update = record ? await openLocalBoard(this.key, this.channel, record.sealed) : null;
      return update && update.length <= BOARD_BACKUP_MAX_BYTES ? update : null;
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

  async save(update: Uint8Array): Promise<void> {
    const revision = ++this.revision;
    const wipeEpoch = getWipeEpoch();
    const stale = () => revision !== this.revision || wipedSince(wipeEpoch);
    if (stale()) return;
    const sealed = await sealLocalBoard(this.key, this.channel, update);
    if (!stale()) await saveLocalBoard(this.channel, sealed, wipeEpoch);
  }
}
