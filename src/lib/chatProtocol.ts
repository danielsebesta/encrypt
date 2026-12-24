import { NICKNAME_RE } from './alias';
import { ownsId, validSignerId, verifyPayload } from './roomSignature';
import { MAX_SYNC_ITEMS, type FsMember } from './chatRatchet';
import { MAX_SINGLE_UPLOAD_BYTES } from './httpLimits';
import { PAD_MIN_BYTES, validPad } from './padding';
import { validMessageRef, validReactionEmoji } from './chatReactions';
import { validVoiceDuration, validVoicePeaks } from './voiceMessage';
import { overflow, type SenderLimits } from './roomAccess';

const LIVE_TYPES = new Set(['typing', 'verify', 'verify-ack', 'chat-sync', 'call-signal', 'whiteboard-invite', 'rename', 'presence', 'fs-key']);
const LIVE_MAX_AGE_MS = 60_000;
export const MESSAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const CLOCK_SKEW_MS = 30_000;
export const MAX_OVERRIDE_TTL_SECONDS = 3600;
export const MAX_FILE_NAME_CHARS = 1024;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MEMBER_TYPES = new Set(['verify', 'verify-ack', 'presence', 'fs-key', 'chat-sync', 'call-signal']);
const CONTENT_TYPES = new Set(['chat-message', 'whiteboard-invite', 'reaction', 'message-burn', 'member-event']);
const MEMBER_EVENT_KINDS = new Set(['joined', 'left', 'renamed']);
const BURN_FIELDS = new Set(['type', 'id', 'target', 'alias', 'nick', 'createdAt', '_room', '_sentAt', '_id', '_pad', '_pk', '_pq', '_sig', '_pqsig']);

const b64url = (value: unknown, max: number, exact = false) =>
  typeof value === 'string' && B64URL_RE.test(value) && (exact ? value.length === max : value.length <= max);

export function isContent(value: any): boolean {
  return CONTENT_TYPES.has(value?.type);
}

/** Frames that speak for a client id. Each names the connection it was sent on, so another one cannot replay it. */
export function speaksForClient(value: any): boolean {
  return MEMBER_TYPES.has(value?.type);
}

export function claimedClient(value: any): unknown {
  return value.type === 'call-signal' ? value.from : value.clientId;
}

export function relayedContentOk(value: any, forwardSecrecy: boolean, fromChain: boolean): boolean {
  return !forwardSecrecy || fromChain || !isContent(value);
}

export function stampPayload(text: string, room: string): string {
  const value = JSON.parse(text);
  return JSON.stringify({ ...value, _room: room, _sentAt: Date.now(), _id: crypto.randomUUID() });
}

/** The last moment a live payload still passes its age check, or null for payloads that may arrive much later. */
export function liveExpiry(value: any): number | null {
  return LIVE_TYPES.has(value?.type) ? value._sentAt + LIVE_MAX_AGE_MS : null;
}

export function validMessageTime(value: unknown, now = Date.now()): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= now + CLOCK_SKEW_MS;
}

/** The time expiry counts from, which a sender must never be able to push into the future. */
export function messageTime(createdAt: unknown, now = Date.now()): number {
  return validMessageTime(createdAt, now) && createdAt > 0 ? Math.min(createdAt, now) : now;
}

/** A sender may shorten or briefly lengthen one message's lifetime, never switch off the room's. */
export function messageTtl(value: unknown, roomTtl: number): number {
  const ttl = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  if (ttl && ttl <= MAX_OVERRIDE_TTL_SECONDS) return ttl;
  if (roomTtl > 0) return roomTtl;
  return ttl ? MAX_OVERRIDE_TTL_SECONDS : 0;
}

function validMemberEvent(value: any): boolean {
  // A nickname, or the numbers of a random name.
  const label = (v: unknown) => typeof v === 'string' && NICKNAME_RE.test(v);
  if (!MEMBER_EVENT_KINDS.has(value.kind)) return false;
  if (value.kind === 'renamed') return label(value.from) && label(value.to);
  return value.kind === 'joined' ? true : validSignerId(value.name);
}

// Burns are kept by everyone and passed on to newcomers, so one carries what it needs and nothing else.
function validBurn(value: any): boolean {
  return validMessageRef(value.target) && Object.keys(value).every((key) => BURN_FIELDS.has(key)) && (value._pad?.length ?? 0) <= PAD_MIN_BYTES;
}

/** The signature covers the fields, not the text around them, so spaces could make a burn that is passed on any size. */
export function signedTextOk(value: any, signed: string): boolean {
  return value.type !== 'message-burn' || signed.length <= PAD_MIN_BYTES;
}

function validKeyFields(value: any): boolean {
  if (value.fs !== undefined && !b64url(value.fs, 87, true)) return false;
  if (value.kem !== undefined && !b64url(value.kem, 1579, true)) return false;
  if (value.e !== undefined && !b64url(value.e, 1451, true)) return false;
  if (value.clientId !== undefined && !(typeof value.clientId === 'string' && CLIENT_ID_RE.test(value.clientId))) return false;
  if (value.to !== undefined && !(typeof value.to === 'string' && CLIENT_ID_RE.test(value.to))) return false;
  if (value.conn !== undefined && !(typeof value.conn === 'string' && CLIENT_ID_RE.test(value.conn))) return false;
  if (value.challenge !== undefined && !(typeof value.challenge === 'string' && CLIENT_ID_RE.test(value.challenge))) return false;
  if (value.k !== undefined && !b64url(value.k, 16, true)) return false;
  if (value.n !== undefined && !(Number.isInteger(value.n) && value.n >= 0 && value.n < 2 ** 31)) return false;
  if (value.c !== undefined && !b64url(value.c, 720_000)) return false;
  if (value.keys !== undefined && !(Array.isArray(value.keys) && value.keys.length <= 64)) return false;
  if (value.want !== undefined && !(Array.isArray(value.want) && value.want.length <= 64 && value.want.every(validSignerId))) return false;
  return true;
}

function validFile(file: any): boolean {
  if (typeof file !== 'object') return false;
  if (typeof file.name !== 'string' || file.name.length > MAX_FILE_NAME_CHARS) return false;
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_SINGLE_UPLOAD_BYTES) return false;
  if (!Array.isArray(file.urls) || file.urls.length > 8 || file.urls.some((u: unknown) => typeof u !== 'string' || u.length > 4096)) return false;
  if (new Set(file.urls).size !== file.urls.length) return false;
  if (!b64url(file.key, 43, true)) return false;
  if (file.voice === undefined) return file.peaks === undefined;
  return file.voice === true && validVoiceDuration(file.duration) && (file.peaks === undefined || validVoicePeaks(file.peaks));
}

export function validPayload(value: any, room: string, history = false): boolean {
  if (!value || typeof value !== 'object' || value._room !== room || typeof value._id !== 'string' ||
    value._id.length > 64 || typeof value._sentAt !== 'number' || !Number.isFinite(value._sentAt)) return false;
  const now = Date.now();
  if (value._sentAt > now + CLOCK_SKEW_MS || !validPad(value._pad)) return false;
  if (LIVE_TYPES.has(value.type) && (history || now - value._sentAt > LIVE_MAX_AGE_MS)) return false;
  if (!LIVE_TYPES.has(value.type) && !history && now - value._sentAt > MESSAGE_MAX_AGE_MS) return false;
  if (value.id !== undefined && !validMessageRef(value.id)) return false;
  if (value.createdAt !== undefined && !validMessageTime(value.createdAt, now)) return false;
  if (typeof value.text !== 'undefined' && (typeof value.text !== 'string' || value.text.length > 200000)) return false;
  if (typeof value.sender !== 'undefined' && (typeof value.sender !== 'string' || value.sender.length > 128)) return false;
  if (value.alias !== undefined && !(Array.isArray(value.alias) && value.alias.length === 3 && value.alias.every((n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 360))) return false;
  if (value.nick !== undefined && !(typeof value.nick === 'string' && NICKNAME_RE.test(value.nick))) return false;
  if (value.fromNick !== undefined && !(typeof value.fromNick === 'string' && NICKNAME_RE.test(value.fromNick))) return false;
  if (value.prev !== undefined && (typeof value.prev !== 'string' || value.prev.length > 64)) return false;
  if (value.ttl !== undefined && (!Number.isFinite(value.ttl) || value.ttl < 0 || value.ttl > 86400)) return false;
  if (value.file && !validFile(value.file)) return false;
  if (value.replyTo !== undefined && !validMessageRef(value.replyTo)) return false;
  if (value.once !== undefined && !(value.type === 'chat-message' && value.once === true)) return false;
  if (value.type === 'reaction' && !(validMessageRef(value.target) && validReactionEmoji(value.emoji) && (value.remove === undefined || value.remove === true))) return false;
  if (value.type === 'message-burn' && !validBurn(value)) return false;
  if (value.type === 'member-event' && !validMemberEvent(value)) return false;
  return validKeyFields(value);
}

export const KNOWN_AFTER_MS = 60_000;

/**
 * The relay tags each connection, and one connection speaks for one client id. The same id may move to a new one.
 *
 * It also speaks for one signer, the first whose fresh frame came over it, and that is what every budget between members
 * counts. A member can make any number of signing keys, but the relay admits few connections. Rows and previews are charged
 * to whoever signed them once a connection has spoken for that signer, and to the member who passed them on otherwise, as
 * burns always are. A signer with an open connection has a share of its own. The others share one with those who had a
 * connection for longer than KNOWN_AFTER_MS, or not, as they did, since only so many can be open at once. The relay could
 * lie about its tags, but it can refuse service anyway, so they decide fairness and nothing about who wrote what.
 */
export class ConnectionClients {
  private byTag = new Map<string, string>();
  private byClient = new Map<string, string>();
  private signers = new Map<string, { signer: string; order: number; since: number }>();
  private here = new Map<string, number>();
  private past = new Map<string, { order: number; stayed: number }>();
  private count = 0;

  constructor(private readonly capacity = 256, private readonly remembered = 10_000, private readonly now: () => number = Date.now) {}

  hears(tag: string, signer: string): boolean {
    const current = this.signers.get(tag)?.signer;
    return current === undefined || current === signer;
  }

  heard(tag: string, signer: string) {
    if (this.signers.has(tag)) return;
    if (this.signers.size >= this.capacity) this.close(this.signers.keys().next().value as string);
    const order = this.firstHeard(signer);
    this.signers.set(tag, { signer, order: order === Infinity ? this.count++ : order, since: this.now() });
    this.noteHere();
  }

  private noteHere() {
    this.here = new Map([...this.signers.values()].map(({ signer, order }) => [signer, order]));
  }

  // Full, it forgets whoever stayed the shortest and came last, so a flood of keys cannot take the place of members.
  private close(tag: string) {
    const gone = this.signers.get(tag);
    if (!gone) return;
    this.signers.delete(tag);
    this.noteHere();
    const known = this.past.get(gone.signer);
    this.past.set(gone.signer, { order: gone.order, stayed: (known?.stayed ?? 0) + Math.max(0, this.now() - gone.since) });
    if (this.past.size <= this.remembered) return;
    const [least] = [...this.past].reduce((a, b) => (b[1].stayed < a[1].stayed || (b[1].stayed === a[1].stayed && b[1].order > a[1].order) ? b : a));
    this.past.delete(least);
  }

  present(signer: string): boolean {
    return this.here.has(signer);
  }

  /** Whether any connection spoke for this signer since the page opened. Outlives the connection, and this member's own. */
  knows(signer: string): boolean {
    return this.here.has(signer) || this.past.has(signer);
  }

  /** Whether this signer had a connection for some time, all of its connections together. */
  stayed(signer: string): boolean {
    return (this.past.get(signer)?.stayed ?? 0) >= KNOWN_AFTER_MS;
  }

  /** Rises in the order signers were first heard, past everyone for one that never was. */
  firstHeard(signer: string): number {
    return this.here.get(signer) ?? this.past.get(signer)?.order ?? Infinity;
  }

  allows(tag: string, id: string): boolean {
    const current = this.byTag.get(tag);
    return current === undefined || current === id;
  }

  bind(tag: string, id: string): boolean {
    if (!this.allows(tag, id)) return false;
    const previous = this.byClient.get(id);
    if (previous === tag) return true;
    if (previous !== undefined) this.byTag.delete(previous);
    if (this.byTag.size >= this.capacity) {
      const [oldest, client] = this.byTag.entries().next().value as [string, string];
      this.byTag.delete(oldest);
      this.byClient.delete(client);
    }
    this.byTag.set(tag, id);
    this.byClient.set(id, tag);
    return true;
  }

  depart(tag: string): string | undefined {
    this.close(tag);
    const id = this.byTag.get(tag);
    this.byTag.delete(tag);
    if (id === undefined || this.byClient.get(id) !== tag) return undefined;
    this.byClient.delete(id);
    return id;
  }

  clear() {
    this.byTag.clear();
    this.byClient.clear();
    for (const tag of [...this.signers.keys()]) this.close(tag);
  }
}

/** The challenge a join sends. Echoing it confirms the password; it says nothing about when the echoing member arrived. */
export class JoinChallenge {
  private value = '';

  issue(): string {
    this.value = crypto.randomUUID();
    return this.value;
  }

  matches(answer: unknown): boolean {
    return this.value !== '' && answer === this.value;
  }
}

export const LIVE_SYNC_MESSAGES = 200;
export const LIVE_SYNC_BURNS = 100;
// Counted as encoded: two layers of base64 and the padding turn a full batch into 1.9 characters a byte at most.
export const LIVE_SYNC_BATCH_BYTES = 300_000;
// A larger item travels alone. This is the most whose sealed frame, padding included, still fits the relay's 720,000 characters.
export const LIVE_SYNC_ITEM_BYTES = 387_000;
export const LIVE_SYNC_MAX_ITEMS = 700;
// Every signed item carries about 5 KB of hybrid signatures, so 700 short items take about 4.5 MB.
export const LIVE_SYNC_MAX_BYTES = 4_500_000;
export const LIVE_SYNC_MIN_GAP_MS = 60_000;
export const LIVE_SYNC_RETURN_GAP_MS = 5_000;
export const MAX_SYNC_INVALID = 3;
const SYNC_CHUNK = 25;
// Half of what the relay lets one connection send, so a sync leaves room for messages and calls.
const SYNC_WIRE_CHARS_PER_MS = 150;
const MAX_SYNC_PEERS = 256;
const MAX_SYNC_QUEUE = 64;
const SYNC_TYPES = new Set(['chat-message', 'reaction', 'member-event', 'message-burn']);

const MAX_BURN_SOURCES = 4;
const BURN_SOURCE_CHARS = 12;

/**
 * Ids of deleted messages with the members each was heard from. A burn may be signed by a key made up for it, so what is
 * counted is who passed it on: past a limit the oldest burns of whoever sent the most go first. A burn heard from
 * several members counts for the one who sent the fewest, so nobody can take it down with a flood of their own.
 * Burns of messages this browser had and burns of ids it never saw each keep half of a list, so made-up ids cannot
 * take the place of real ones.
 */
export class BurnedIds {
  private sources = new Map<string, string[]>();
  private counts = new Map<string, number>();
  private held = new Set<string>();

  constructor(private readonly capacity = 10_000) {}

  get size(): number {
    return this.sources.size;
  }

  has(id: string): boolean {
    return this.sources.has(id);
  }

  sourcesOf(id: string): string[] {
    return this.sources.get(id) ?? [];
  }

  /** Whether this browser had the message. */
  wasHeld(id: string): boolean {
    return this.held.has(id);
  }

  /** Returns whether this source was new for the id. */
  add(id: string, source: string, held = false): boolean {
    if (held) this.held.add(id);
    const name = source.slice(0, BURN_SOURCE_CHARS);
    const known = this.sourcesOf(id);
    if (known.includes(name)) return false;
    let next = [...known, name];
    if (next.length > MAX_BURN_SOURCES) {
      const heaviest = next.reduce((most, item) => (this.count(item) > this.count(most) ? item : most));
      if (heaviest === name) return false;
      next = next.filter((item) => item !== heaviest);
      this.uncount(heaviest);
    }
    this.counts.set(name, this.count(name) + 1);
    this.sources.set(id, next);
    if (this.sources.size > this.capacity) this.forgetHeaviest();
    return true;
  }

  /** Counts only what is in the list, and again after each entry that goes, so the heaviest source is cut down and not out. */
  trim<T>(entries: T[], idOf: (entry: T) => string, max: number, sourcesOf = (entry: T) => this.sourcesOf(idOf(entry))): T[] {
    if (entries.length <= max) return entries;
    const halves = [true, false].map((held) => entries.filter((entry) => this.held.has(idOf(entry)) === held));
    const dropped = new Set<T>();
    while (entries.length - dropped.size > max) {
      const half = halves[1].length > max / 2 ? halves[1] : halves[0];
      const counts = new Map<string, number>();
      for (const entry of half) for (const name of sourcesOf(entry)) counts.set(name, (counts.get(name) ?? 0) + 1);
      const weights = half.map((entry) => Math.min(...sourcesOf(entry).map((name) => counts.get(name)!)));
      const most = Math.max(...weights);
      dropped.add(half.splice(weights.indexOf(most), 1)[0]);
    }
    return entries.filter((entry) => !dropped.has(entry));
  }

  private count(name: string): number {
    return this.counts.get(name) ?? 0;
  }

  private uncount(name: string) {
    const left = this.count(name) - 1;
    if (left > 0) this.counts.set(name, left);
    else this.counts.delete(name);
  }

  private weight(sources: string[]): number {
    return Math.min(...sources.map((name) => this.count(name)));
  }

  private forgetHeaviest() {
    let heaviest = '';
    let most = -1;
    const held = this.sources.size - this.held.size <= this.capacity / 2;
    for (const [id, sources] of this.sources) {
      if (this.held.has(id) !== held) continue;
      const weight = this.weight(sources);
      if (weight > most) [heaviest, most] = [id, weight];
    }
    for (const name of this.sourcesOf(heaviest)) this.uncount(name);
    this.sources.delete(heaviest);
    this.held.delete(heaviest);
  }
}

/** How long to wait after a sync frame of this many characters. */
export function syncPauseMs(wireChars: number): number {
  return Math.ceil(wireChars / SYNC_WIRE_CHARS_PER_MS);
}

// The relay closes a connection above 150 messages or 3 MiB in 10 seconds. What is left over is for frames that do not wait.
const RELAY_WINDOW_MS = 11_000;
export const RELAY_BUDGET = { frames: 110, chars: 2_400_000 };
export type RelayLane = 'first' | 'presence' | 'keys' | 'own' | 'answer';
// Answers others can ask for without end stop first. Each lane leaves room for the ones above it: history, chain grants,
// without which messages stay closed, the presence such a grant waits for, and new media keys.
const LANE_BUDGETS = {
  first: RELAY_BUDGET,
  presence: { frames: 90, chars: 2_350_000 },
  keys: { frames: 80, chars: 2_300_000 },
  own: { frames: 70, chars: 2_200_000 },
  answer: { frames: 60, chars: 2_000_000 },
} satisfies Record<RelayLane, typeof RELAY_BUDGET>;
// Everyone answers a departure at about the same time. One frame carries all chain grants that gather in the pause, and the
// longer pause spreads what is left for them over the window while a flood of answers takes up the rest. Presence never waits
// for them, since a chain can be granted from its start only for a few seconds, and only keeps a pause of its own.
const PRESENCE_PAUSE_MS = 250;
const KEYS_PAUSE_MS = 250;
const KEYS_PAUSE_BUSY_MS = 1_000;

/** What this connection has lately sent to the relay, so that answers other members ask for never get it closed. */
export class RelayBudget {
  private sent: { at: number; chars: number }[] = [];
  private keysAt = -Infinity;
  private presenceAt = -Infinity;

  constructor(private readonly now: () => number = () => performance.now()) {}

  note(chars: number) {
    this.sent.push({ at: this.now(), chars });
  }

  noteKeys() {
    this.keysAt = this.now();
  }

  notePresence() {
    this.presenceAt = this.now();
  }

  /** Milliseconds until a frame of this size fits, 0 when it does now. */
  wait(chars: number, lane: RelayLane = 'first'): number {
    if (lane === 'keys') {
      const pause = this.keysAt + (this.wait(chars, 'answer') > 0 ? KEYS_PAUSE_BUSY_MS : KEYS_PAUSE_MS) - this.now();
      if (pause > 0) return Math.ceil(pause);
    }
    if (lane === 'presence') {
      const pause = this.presenceAt + PRESENCE_PAUSE_MS - this.now();
      if (pause > 0) return Math.ceil(pause);
    }
    const limit = LANE_BUDGETS[lane];
    const now = this.now();
    this.sent = this.sent.filter(({ at }) => now - at < RELAY_WINDOW_MS);
    let frames = this.sent.length;
    let total = this.sent.reduce((sum, frame) => sum + frame.chars, 0);
    if (frames < limit.frames && total + chars <= limit.chars) return 0;
    for (const frame of this.sent) {
      frames--;
      total -= frame.chars;
      if (frames < limit.frames && total + chars <= limit.chars) return Math.ceil(frame.at + RELAY_WINDOW_MS - now);
    }
    return 0;
  }

  clear() {
    this.sent = [];
    this.keysAt = -Infinity;
    this.presenceAt = -Infinity;
  }
}

export type AnswerLane = Exclude<RelayLane, 'own'>;
type Answer<T> = { key: string; to: string; lane: AnswerLane; value: T };
export const ANSWER_LIMITS: SenderLimits = { perSender: 32, total: 400 };

/**
 * What waits to be sent because another member did something. Handling what comes in never waits for this: an answer takes
 * a place here and is sent when the relay budget allows. There is one place for each kind and recipient, and the newest
 * takes it over, so each recipient gets its turn however much another one asks for. Whatever the newest does not make
 * useless to its recipient has to be of another kind.
 */
export class AnswerQueue<T> {
  private answers = new Map<string, Answer<T>>();

  get size(): number {
    return this.answers.size;
  }

  put(kind: string, to: string, value: T, lane: AnswerLane = 'answer') {
    const key = `${kind}\n${to}`;
    this.answers.set(key, { key, to, value, lane: this.answers.get(key)?.lane === 'first' ? 'first' : lane });
    for (const dropped of overflow(this.answers.values(), (answer) => answer.to, () => 1, ANSWER_LIMITS)) this.answers.delete(dropped.key);
  }

  waiting(lane: AnswerLane): boolean {
    for (const answer of this.answers.values()) if (answer.lane === lane) return true;
    return false;
  }

  take(lane: AnswerLane): T | undefined {
    for (const [key, answer] of this.answers) {
      if (answer.lane !== lane) continue;
      this.answers.delete(key);
      return answer.value;
    }
    return undefined;
  }

  /** Without a recipient, everyone's. `kind` is the start of the kinds that go. */
  drop(to?: string, kind = '') {
    for (const [key, answer] of this.answers) if ((to === undefined || answer.to === to) && key.startsWith(kind)) this.answers.delete(key);
  }
}

const encodedBytes = (item: string) => new TextEncoder().encode(JSON.stringify(item)).length + 1;

/** Splits what a member is sent into batches, a large item alone in one, keeping the newest items when everything would exceed the limits. */
export function planSyncBatches(items: string[]): string[][] {
  const kept: { item: string; bytes: number }[] = [];
  let total = 0;
  for (let i = items.length - 1; i >= 0 && kept.length < LIVE_SYNC_MAX_ITEMS; i--) {
    const item = items[i];
    const bytes = encodedBytes(item);
    if (bytes > LIVE_SYNC_ITEM_BYTES) continue;
    if (total + bytes > LIVE_SYNC_MAX_BYTES) break;
    total += bytes;
    kept.push({ item, bytes });
  }
  const batches: string[][] = [];
  let batch: string[] = [];
  let size = 0;
  for (const { item, bytes } of kept.reverse()) {
    if (batch.length && (size + bytes > LIVE_SYNC_BATCH_BYTES || batch.length >= MAX_SYNC_ITEMS)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(item);
    size += bytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

type Served = { at: number; clients: Set<string>; returned: boolean };

/**
 * Sends history to one member at a time. A client that got it is sent it again only after leaving and returning, and a
 * further one under the same signing key once the cadence allows, so repeated announcements cost nothing.
 */
export class LiveSyncScheduler {
  private served = new Map<string, Served>();
  private queue = new Map<string, FsMember>();
  private running = false;

  constructor(private readonly send: (member: FsMember) => Promise<void>, private readonly now: () => number = Date.now) {}

  request(member: FsMember): boolean {
    if (this.queue.has(member.pk)) {
      this.queue.set(member.pk, member);
      return false;
    }
    const last = this.served.get(member.pk);
    if (last) {
      const wait = last.returned ? LIVE_SYNC_RETURN_GAP_MS : LIVE_SYNC_MIN_GAP_MS;
      if (last.clients.has(member.clientId) || this.now() - last.at < wait) return false;
    }
    if (this.queue.size >= MAX_SYNC_QUEUE) return false;
    this.queue.set(member.pk, member);
    void this.drain();
    return true;
  }

  left(pk: string, clientId: string) {
    if (this.queue.get(pk)?.clientId === clientId) this.queue.delete(pk);
    const last = this.served.get(pk);
    if (last?.clients.delete(clientId)) last.returned = true;
  }

  /** After this session rejoins, anyone may have missed something. */
  rejoined() {
    for (const last of this.served.values()) {
      last.clients.clear();
      last.returned = true;
    }
  }

  clear() {
    this.queue.clear();
    this.served.clear();
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      for (const [pk, member] of this.queue) {
        const clients = new Set(this.served.get(pk)?.clients).add(member.clientId);
        this.queue.delete(pk);
        this.served.delete(pk);
        this.served.set(pk, { at: this.now(), clients, returned: false });
        if (this.served.size > MAX_SYNC_PEERS) this.served.delete(this.served.keys().next().value as string);
        await this.send(member).catch(() => {});
      }
    } finally {
      this.running = false;
    }
  }
}

export const SYNC_EXPECT_MS = 10 * 60_000;
const SYNC_BUDGET_WINDOW_MS = 60_000;
type SyncBudget = { start: number; batches: number; items: number; chars: number };
export type SyncLimits = { batches: number; items: number; chars: number };
const SIGNER_LIMITS: SyncLimits = { batches: 32, items: 2 * LIVE_SYNC_MAX_ITEMS, chars: 18_000_000 };
const TOTAL_LIMITS: SyncLimits = { batches: 320, items: 8_000, chars: 90_000_000 };

/**
 * History is accepted only from a member this session has just exchanged a join with, and within budgets of its own,
 * since one relayed envelope can carry hundreds of signed items.
 */
export class LiveSyncInbox {
  private expected = new Map<string, { until: number; budget: SyncBudget }>();
  private total: SyncBudget = { start: 0, batches: 0, items: 0, chars: 0 };

  constructor(
    private readonly now: () => number = Date.now,
    private readonly perSigner: SyncLimits = SIGNER_LIMITS,
    private readonly overall: SyncLimits = TOTAL_LIMITS,
  ) {}

  expect(pk: string) {
    const entry = this.expected.get(pk);
    if (entry) {
      entry.until = this.now() + SYNC_EXPECT_MS;
      return;
    }
    if (this.expected.size >= MAX_SYNC_PEERS) this.expected.delete(this.expected.keys().next().value as string);
    this.expected.set(pk, { until: this.now() + SYNC_EXPECT_MS, budget: { start: this.now(), batches: 0, items: 0, chars: 0 } });
  }

  /** Called before a batch is decrypted. */
  admit(pk: string, sealedChars: number): boolean {
    return this.spend(pk, { batches: 1, items: 0, chars: sealedChars });
  }

  /** Called before the items of a decrypted batch are verified. */
  take(pk: string, items: number): boolean {
    return this.spend(pk, { batches: 0, items, chars: 0 });
  }

  /** Nothing more is taken from this member until another join exchange. */
  reject(pk: string) {
    const entry = this.expected.get(pk);
    if (entry) entry.until = 0;
  }

  private spend(pk: string, cost: SyncLimits): boolean {
    const now = this.now();
    const entry = this.expected.get(pk);
    if (!entry || now >= entry.until) return false;
    for (const budget of [entry.budget, this.total]) {
      if (now - budget.start >= SYNC_BUDGET_WINDOW_MS) Object.assign(budget, { start: now, batches: 0, items: 0, chars: 0 });
    }
    const fits = (used: SyncBudget, limit: SyncLimits) =>
      used.batches + cost.batches <= limit.batches && used.items + cost.items <= limit.items && used.chars + cost.chars <= limit.chars;
    if (!fits(entry.budget, this.perSigner) || !fits(this.total, this.overall)) return false;
    for (const budget of [entry.budget, this.total]) {
      budget.batches += cost.batches;
      budget.items += cost.items;
      budget.chars += cost.chars;
    }
    return true;
  }
}

export type SyncItem = { value: any; signer: string; signed: string };

/**
 * Checks a whole history batch before any of it is applied, in chunks so the page stays responsive. A batch with more
 * than a few malformed or unsigned items is refused as a whole. An item from a clock that runs ahead is only left out,
 * since whoever passes it on may have taken it moments ago.
 */
export async function screenSyncItems(
  items: string[],
  room: string,
  known: (value: any) => boolean = () => false,
  pause: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0)),
): Promise<SyncItem[] | null> {
  const accepted: SyncItem[] = [];
  let invalid = 0;
  for (let i = 0; i < items.length; i++) {
    if (invalid > MAX_SYNC_INVALID) return null;
    if (i && i % SYNC_CHUNK === 0) await pause();
    const signed = items[i];
    let value: any = null;
    try {
      if (signed.length <= LIVE_SYNC_ITEM_BYTES) value = JSON.parse(signed);
    } catch {}
    if (value && [value._sentAt, value.createdAt].some((time) => Number.isFinite(time) && time > Date.now() + CLOCK_SKEW_MS)) continue;
    if (!value || !SYNC_TYPES.has(value.type) || value.ttl || !validPayload(value, room, true) || !signedTextOk(value, signed)) {
      invalid++;
      continue;
    }
    if (known(value)) continue;
    const signer = await verifyPayload(value);
    if (signer && (value.type !== 'message-burn' || ownsId(signer, value.target))) accepted.push({ value, signer, signed });
    else invalid++;
  }
  return invalid > MAX_SYNC_INVALID ? null : accepted;
}

export const MAX_AUTO_PREVIEW_BYTES = 8 * 1024 * 1024;
// Room for the file envelope and the Send layer around an attachment of the largest previewed size.
export const AUTO_PREVIEW_DOWNLOAD_BYTES = MAX_AUTO_PREVIEW_BYTES + 256 * 1024;
export const MAX_PREVIEW_SIDE = 16_384;
export const MAX_PREVIEW_PIXELS = 50_000_000;
export const MAX_PREVIEW_FRAMES = 1000;
export const MAX_PREVIEW_ANIMATION_PIXELS = 200_000_000;

/** Larger attachments wait for the download button, whatever their name says they are. */
export function autoPreviewAllowed(size: unknown): boolean {
  return Number.isSafeInteger(size) && (size as number) >= 0 && (size as number) <= MAX_AUTO_PREVIEW_BYTES;
}

export const PREVIEW_WINDOW_MS = 60_000;
export type PreviewLimits = { requests: number; bytes: number };
type PreviewSpend = PreviewLimits;
// A member can upload 20 files a minute. All previews together stay at half of the 120 downloads and 30 Send fetches this
// browser gets in the same time, so its own clicks still go through.
const PREVIEWS_PER_SENDER: PreviewLimits = { requests: 20, bytes: 96 * 1024 * 1024 };
const PREVIEWS_TOTAL: PreviewLimits = { requests: 60, bytes: 192 * 1024 * 1024 };
export const SEND_PREVIEW_REQUESTS = 4;
// The last part of the total is only for the first preview or two of a present member, so a few busy ones cannot use it all.
const PREVIEWS_KEPT: PreviewLimits = { requests: 16, bytes: 32 * 1024 * 1024 };
const FIRST_PREVIEWS: PreviewLimits = { requests: 2 * SEND_PREVIEW_REQUESTS, bytes: AUTO_PREVIEW_DOWNLOAD_BYTES };
// How far back a chat is worked through, a few minutes' worth, once a window that was used up has passed.
export const PREVIEW_BACKLOG = 60;

/** What a preview may transfer. Padding adds at most an eighth, so a file larger than its message says is cut off. */
export function previewTransferBytes(size: number): number {
  return Math.min(AUTO_PREVIEW_DOWNLOAD_BYTES, Math.ceil(size * 1.125) + 256 * 1024);
}

/** Counts the downloads that start without a click, for each member they came from and for the room, in one-minute windows. */
export class PreviewBudget {
  private senders = new Map<string, PreviewSpend>();
  private total: PreviewSpend = { requests: 0, bytes: 0 };
  private start = 0;
  private served = new Map<string, number>();
  private serial = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly perSender: PreviewLimits = PREVIEWS_PER_SENDER,
    private readonly overall: PreviewLimits = PREVIEWS_TOTAL,
  ) {}

  /** An empty sender stands for everyone who is not present. */
  take(sender: string, requests: number, bytes: number): boolean {
    const now = this.now();
    if (now - this.start >= PREVIEW_WINDOW_MS) {
      this.start = now;
      this.total = { requests: 0, bytes: 0 };
      this.senders.clear();
    }
    const own = this.senders.get(sender) ?? { requests: 0, bytes: 0 };
    const fits = (spent: PreviewSpend, limit: PreviewLimits) => spent.requests + requests <= limit.requests && spent.bytes + bytes <= limit.bytes;
    if (!fits(own, this.perSender)) return false;
    const kept = sender && fits(own, FIRST_PREVIEWS) ? { requests: 0, bytes: 0 } : PREVIEWS_KEPT;
    if (!fits(this.total, { requests: this.overall.requests - kept.requests, bytes: this.overall.bytes - kept.bytes })) return false;
    for (const spent of [own, this.total]) {
      spent.requests += requests;
      spent.bytes += bytes;
    }
    this.senders.set(sender, own);
    this.served.delete(sender);
    this.served.set(sender, ++this.serial);
    if (this.served.size > MAX_SYNC_PEERS) this.served.delete(this.served.keys().next().value as string);
    return true;
  }

  /** Milliseconds until the window closes and there is a budget again. */
  wait(): number {
    return Math.max(0, this.start + PREVIEW_WINDOW_MS - this.now());
  }

  /** Rises with each preview, so whoever has waited longest has the lowest. */
  lastServed(sender: string): number {
    return this.served.get(sender) ?? 0;
  }
}

export const PREVIEW_MEMORY: SenderLimits = { perSender: 128 * 1024 * 1024, total: 512 * 1024 * 1024 };

// Characters kept for the rows of an open room, with a fixed share for the page elements of each. One member keeps about
// 1700 short messages, more than the 1000 a reload brings back for the whole room.
export const ROW_MEMORY: SenderLimits = { perSender: 16_000_000, total: 48_000_000 };
const ROW_BASE_CHARS = 4000;

export function rowCost(row: { text: string; signed?: string; whiteboard?: { roomId: string; password: string } }): number {
  return ROW_BASE_CHARS + row.text.length + (row.signed?.length ?? 0) + (row.whiteboard ? row.whiteboard.roomId.length + row.whiteboard.password.length : 0);
}

type ImageShape = { width: number; height: number; frames: number };

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  at + text.length <= bytes.length && [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));
const PNG_MAGIC = '\x89PNG\r\n\x1a\n';

function pngShape(view: DataView, bytes: Uint8Array, start: number): ImageShape | null {
  if (!ascii(bytes, start + 12, 'IHDR') || start + 24 > bytes.length) return null;
  let frames = 1;
  for (let at = start + 8; at + 8 <= bytes.length; at += view.getUint32(at) + 12) {
    if (ascii(bytes, at + 4, 'IDAT')) break;
    if (ascii(bytes, at + 4, 'acTL') && at + 12 <= bytes.length) frames = Math.max(frames, view.getUint32(at + 8));
  }
  return { width: view.getUint32(start + 16), height: view.getUint32(start + 20), frames };
}

function gifShape(view: DataView, bytes: Uint8Array): ImageShape | null {
  if (bytes.length < 13) return null;
  const table = (flags: number) => (flags & 0x80 ? 3 * (2 << (flags & 7)) : 0);
  let width = view.getUint16(6, true);
  let height = view.getUint16(8, true);
  let frames = 0;
  let at = 13 + table(bytes[10]);
  const skipBlocks = () => {
    while (at < bytes.length && bytes[at]) at += bytes[at] + 1;
    at++;
  };
  while (at < bytes.length) {
    const block = bytes[at];
    if (block === 0x21) {
      at += 2;
      skipBlocks();
    } else if (block === 0x2c && at + 10 <= bytes.length) {
      width = Math.max(width, view.getUint16(at + 1, true) + view.getUint16(at + 5, true));
      height = Math.max(height, view.getUint16(at + 3, true) + view.getUint16(at + 7, true));
      frames++;
      at += 11 + table(bytes[at + 9]);
      skipBlocks();
    } else break;
  }
  return { width, height, frames: Math.max(1, frames) };
}

function jpegShape(view: DataView, bytes: Uint8Array): ImageShape | null {
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) { at++; continue; }
    const marker = bytes[at + 1];
    if (marker === 0xff) { at++; continue; }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { at += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return at + 9 <= bytes.length ? { width: view.getUint16(at + 7), height: view.getUint16(at + 5), frames: 1 } : null;
    }
    at += 2 + view.getUint16(at + 2);
  }
  return null;
}

function webpShape(view: DataView, bytes: Uint8Array): ImageShape | null {
  const uint24 = (at: number) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  let width = 0;
  let height = 0;
  let frames = 0;
  const fit = (w: number, h: number) => {
    width = Math.max(width, w);
    height = Math.max(height, h);
  };
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true);
    const data = at + 8;
    if (ascii(bytes, at, 'VP8X') && data + 10 <= bytes.length) fit(uint24(data + 4) + 1, uint24(data + 7) + 1);
    else if (ascii(bytes, at, 'VP8 ') && data + 10 <= bytes.length) fit(view.getUint16(data + 6, true) & 0x3fff, view.getUint16(data + 8, true) & 0x3fff);
    else if (ascii(bytes, at, 'VP8L') && data + 5 <= bytes.length) {
      const bits = view.getUint32(data + 1, true);
      fit((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    } else if (ascii(bytes, at, 'ANMF') && data + 12 <= bytes.length) {
      fit(uint24(data + 6) + 1, uint24(data + 9) + 1);
      frames++;
    }
    at = data + size + (size & 1);
  }
  return width && height ? { width, height, frames: Math.max(1, frames) } : null;
}

function bmpShape(view: DataView, bytes: Uint8Array): ImageShape | null {
  if (bytes.length < 26) return null;
  const core = view.getUint32(14, true) === 12;
  return {
    width: core ? view.getUint16(18, true) : Math.abs(view.getInt32(18, true)),
    height: core ? view.getUint16(20, true) : Math.abs(view.getInt32(22, true)),
    frames: 1,
  };
}

// An icon file holds several images, and each may be far larger than its directory entry says.
function icoShapes(view: DataView, bytes: Uint8Array): ImageShape[] | null {
  const count = view.getUint16(4, true);
  if (!count || count > 64 || 6 + count * 16 > bytes.length) return null;
  const shapes: ImageShape[] = [];
  for (let i = 0; i < count; i++) {
    const at = view.getUint32(6 + i * 16 + 12, true);
    if (at + 24 > bytes.length) return null;
    const shape = ascii(bytes, at, PNG_MAGIC)
      ? pngShape(view, bytes, at)
      : { width: Math.abs(view.getInt32(at + 4, true)), height: Math.ceil(Math.abs(view.getInt32(at + 8, true)) / 2), frames: 1 };
    if (!shape) return null;
    shapes.push(shape);
  }
  return shapes;
}

/** Reads the dimensions and frame count from the file itself, before the browser is asked to decode it. */
export function previewableImage(bytes: Uint8Array): boolean {
  if (bytes.length < 10) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let shapes: (ImageShape | null)[] | null = null;
  if (ascii(bytes, 0, PNG_MAGIC)) shapes = [pngShape(view, bytes, 0)];
  else if (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a')) shapes = [gifShape(view, bytes)];
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) shapes = [jpegShape(view, bytes)];
  else if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')) shapes = [webpShape(view, bytes)];
  else if (ascii(bytes, 0, 'BM')) shapes = [bmpShape(view, bytes)];
  else if (view.getUint32(0, true) === 0x00010000) shapes = icoShapes(view, bytes);
  if (!shapes) return false;
  let total = 0;
  for (const shape of shapes) {
    if (!shape || !shape.width || !shape.height || shape.width > MAX_PREVIEW_SIDE || shape.height > MAX_PREVIEW_SIDE) return false;
    const pixels = shape.width * shape.height;
    if (pixels > MAX_PREVIEW_PIXELS || shape.frames > MAX_PREVIEW_FRAMES) return false;
    total += pixels * shape.frames;
  }
  return total <= MAX_PREVIEW_ANIMATION_PIXELS;
}
