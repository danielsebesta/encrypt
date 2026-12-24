import { aliasKey, parseAlias, parseNickname, type Alias } from './alias';
import { stableStringify } from './chatCrypto';
import { signPayload, verifyPayload, type SignatureFields, type SigningIdentity } from './roomSignature';
import { padPayload, validPad } from './padding';
import { openBoardMessage, sealBoardMessage } from './whiteboardCrypto';
import { bindLabel, labelSettled, noteLabel, type TrustTable } from './chatIdentity';
import type { ReplayWindow } from './roomAccess';

export const WHITEBOARD_KINDS = ['doc', 'doc-part', 'chat', 'cursor', 'verify', 'verify-ack'] as const;
export type WhiteboardKind = typeof WHITEBOARD_KINDS[number];

// Everything on a live board is relayed and never stored, so nothing legitimate is older than this.
export const LIVE_MAX_AGE_MS = 60_000;
export const FUTURE_SKEW_MS = 30_000;
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
const ALIAS_KINDS = new Set<string>(['cursor', 'verify', 'verify-ack']);

// Clearing a board can start its document over. The later edition wins, and it sorts as text: creation time, then a random tie-breaker.
const EDITION_RE = /^[0-9a-z]{9}-[0-9a-f]{16}$/;

const editionTime = (edition: string) => (edition ? parseInt(edition.slice(0, 9), 36) : 0);

/** The edition a board starts with is the empty string. */
export function validEdition(value: unknown): value is string {
  return value === '' || (typeof value === 'string' && EDITION_RE.test(value));
}

export function nextEdition(current: string, now = Date.now()): string {
  const at = Math.max(now, editionTime(current) + 1);
  const tie = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${at.toString(36).padStart(9, '0')}-${tie}`;
}

/** An edition from the future is refused, or one member could name an edition that no later clearing can follow. */
export function compareEdition(theirs: string, mine: string, now = Date.now()): 'same' | 'older' | 'newer' | 'early' {
  if (theirs === mine) return 'same';
  if (theirs < mine) return 'older';
  return editionTime(theirs) > now + FUTURE_SKEW_MS ? 'early' : 'newer';
}

export function stampEnvelope(kind: WhiteboardKind, body: Record<string, unknown>, room: string, now = Date.now()): Record<string, unknown> {
  return { ...body, _kind: kind, _room: room, _sentAt: now, _id: crypto.randomUUID() };
}

/** The stamp binds a payload to this room, to the kind the relay saw it under and to the last minute. */
export function validEnvelope(value: unknown, kind: unknown, room: string, now = Date.now()): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (typeof kind !== 'string' || !(WHITEBOARD_KINDS as readonly string[]).includes(kind) || v._kind !== kind) return false;
  if (!room || v._room !== room || typeof v._id !== 'string' || !ID_RE.test(v._id)) return false;
  if (typeof v._sentAt !== 'number' || !Number.isFinite(v._sentAt)) return false;
  const aged = now - v._sentAt > LIVE_MAX_AGE_MS;
  if (v._sentAt > now + FUTURE_SKEW_MS || aged || !validPad(v._pad)) return false;
  if (ALIAS_KINDS.has(kind) && (!parseAlias(v.alias) || (v.nick !== undefined && !parseNickname(v.nick)))) return false;
  if ((kind === 'doc' || kind === 'doc-part') && (typeof v.data !== 'string' || !validEdition(v.edition))) return false;
  if (kind === 'chat' && (!v.item || typeof v.item !== 'object')) return false;
  return true;
}

export async function sealEnvelope(key: CryptoKey, identity: SigningIdentity, kind: WhiteboardKind, body: Record<string, unknown>, room: string): Promise<string> {
  return sealBoardMessage(key, await signPayload(identity, padPayload(JSON.stringify(stampEnvelope(kind, body, room)))));
}

export type OpenedEnvelope = { body: Record<string, unknown>; signer: string };

export async function openEnvelope(key: CryptoKey, payload: string, kind: unknown, room: string, now = Date.now()): Promise<OpenedEnvelope | null> {
  let body: unknown;
  try {
    body = JSON.parse(await openBoardMessage(key, payload));
  } catch {
    return null;
  }
  if (!validEnvelope(body, kind, room, now)) return null;
  const signer = await verifyPayload(body);
  return signer ? { body, signer } : null;
}

/** Control frames are remembered until they age out; the rest share a sliding window that a flood can outrun. */
export function freshEnvelope(replay: ReplayWindow, kind: unknown, body: Record<string, unknown>, now = Date.now()): boolean {
  const id = body._id as string;
  return kind === 'verify' || kind === 'verify-ack'
    ? replay.acceptControl(id, (body._sentAt as number) + LIVE_MAX_AGE_MS, now)
    : replay.accept(id);
}

// A board chat item is signed with its room and a kind of its own, so no other signed payload can pass for one.
const ITEM_KIND = 'chat-item';

export async function signBoardItem<T extends Record<string, unknown>>(identity: SigningIdentity, item: T, room: string): Promise<T & SignatureFields> {
  const signed = JSON.parse(await signPayload(identity, JSON.stringify({ ...item, _room: room, _kind: ITEM_KIND })));
  delete signed._room;
  delete signed._kind;
  return signed;
}

export async function verifyBoardItem(item: unknown, room: string): Promise<string | null> {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const signer = await verifyPayload({ ...item, _room: room, _kind: ITEM_KIND });
  return signer && signer === (item as Record<string, unknown>)._pk ? signer : null;
}

/** Remembers each verdict under the exact signed content it was reached for, so a copied signature vouches for nothing else. */
export class BoardItemSigners {
  private verdicts = new Map<string, Promise<string | null>>();

  constructor(private capacity = 2000) {}

  of(item: Record<string, unknown>, room: string): Promise<string | null> {
    const signed = stableStringify({ ...item, _room: room });
    let signer = this.verdicts.get(signed);
    if (!signer) {
      if (this.verdicts.size >= this.capacity) this.verdicts.clear();
      signer = verifyBoardItem(item, room);
      this.verdicts.set(signed, signer);
    }
    return signer;
  }
}

/** Remembers the newest queued frame per sender, so older ones still in the queue can be skipped. */
export class LatestFrames {
  private latest = new Map<string, unknown>();

  queue(from: string, frame: unknown) {
    this.latest.set(from, frame);
  }

  /** True when this is still the newest frame from that sender; it is then no longer remembered. */
  take(from: string, frame: unknown): boolean {
    if (this.latest.get(from) !== frame) return false;
    this.latest.delete(from);
    return true;
  }
}

/** The other connections seen since this client last joined. Each sends one verify, and one that left stays gone. */
export class PeerSession {
  private greeted = new Set<string>();
  private gone = new Set<string>();

  greet(id: string): boolean {
    if (this.gone.has(id) || this.greeted.has(id)) return false;
    this.greeted.add(id);
    return true;
  }

  leave(id: string) {
    this.gone.add(id);
  }

  left(id: string): boolean {
    return this.gone.has(id);
  }
}

/** A relay connection id belongs to the first key that signs from it. */
export class ConnectionKeys {
  private keys = new Map<string, string>();

  bind(id: unknown, signer: string): boolean {
    if (typeof id !== 'string' || !id) return false;
    const bound = this.keys.get(id);
    if (bound) return bound === signer;
    this.keys.set(id, signer);
    return true;
  }

  get(id: string): string | undefined {
    return this.keys.get(id);
  }
}

export type BoardMember = { pk: string; key: string; name: string; alias?: Alias; trusted: boolean; renamedAt?: number };
type Self = { pk: string; key: string; name: string };

export class BoardTrust {
  readonly members = new Map<string, BoardMember>();

  constructor(private table: TrustTable, private self: Self, private save: (table: TrustTable) => void = () => {}, private onChange: () => void = () => {}, private labelName: (key: string) => string = (key) => key) {
    if (!table[self.key]?.includes(self.pk)) {
      bindLabel(table, self.key, self.pk);
      save(table);
    }
  }

  note(pk: string, key: string, name: string, alias?: Alias): boolean {
    if (pk === this.self.pk) return true;
    const known = [this.self, ...[...this.members.values()].filter((m) => m.trusted)];
    return this.record(pk, key, name, alias, noteLabel(this.table, { pk, key, name }, known, this.labelName, this.save));
  }

  accept(pk: string): boolean {
    const member = this.members.get(pk);
    if (!member || !labelSettled(member)) return false;
    bindLabel(this.table, member.key, pk);
    this.save(this.table);
    member.trusted = true;
    this.onChange();
    return true;
  }

  private record(pk: string, key: string, name: string, alias: Alias | undefined, trusted: boolean): boolean {
    const member = this.members.get(pk);
    if (!member) {
      this.members.set(pk, { pk, key, name, alias, trusted });
      this.onChange();
    } else if (member.trusted !== trusted || member.key !== key || member.name !== name || (member.alias && aliasKey(member.alias)) !== (alias && aliasKey(alias))) {
      Object.assign(member, { key, name, alias, trusted, ...(member.key !== key ? { renamedAt: Date.now() } : {}) });
      this.onChange();
    }
    return trusted;
  }
}
