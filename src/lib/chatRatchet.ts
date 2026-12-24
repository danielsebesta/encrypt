import { createCallKeyPair, isCallPublicKey, type CallKeyPair } from './callCrypto';
import { arrayToB64url, b64urlToArray } from './chatCrypto';
import { overflow } from './roomAccess';
import { createKemKeyPair, kemOpen, kemSeal, validKemCiphertext, validKemKey, type KemKeyPair, type KemSeal } from './hybridKem';

// Forward secrecy for rooms without server history. Every member holds ephemeral P-256 and ML-KEM-768 key pairs for the
// session only and a sender chain: each message key is HKDF(chain key, "message"), the next chain key HKDF(chain key, "chain"),
// and used keys are wiped. A chain key reaches each member separately, wrapped under a key made from the ECDH shared secret,
// the room secret and a fresh ML-KEM secret, bound to both identities and the key id, inside the normal signed room channel.

export type EphemeralKeyPair = CallKeyPair & { kem: KemKeyPair };
export type FsMember = { clientId: string; pk: string; pub: string; kem: string };
export type FsSealed = { type: 'fs'; k: string; n: number; c: string };
export type FsGrant = { to: string; n: number; w: string; e: string };
export type FsGrantPayload = { type: 'fs-key'; clientId: string; fs: string; kem: string; k: string; keys: FsGrant[] };
export type FsSyncPayload = { type: 'chat-sync'; clientId: string; fs: string; to: string; k: string; e: string; c: string };

export const ROTATE_AFTER_MESSAGES = 100;
export const ROTATE_AFTER_MS = 10 * 60_000;
export const ORIGIN_WINDOW_MS = 5_000;
// A sender starts a new chain after this many messages, so no honest gap is longer.
export const MAX_SKIP = ROTATE_AFTER_MESSAGES;
export const MAX_SKIPPED_KEYS_PER_SENDER = 1000;
export const SKIPPED_KEY_TTL_MS = 10 * 60_000;
export const RETIRED_CHAIN_MS = 30_000;
export const PENDING_TTL_MS = 60_000;
export const PENDING_LIMITS = { perSender: 256, total: 1024 };
export const MAX_SYNC_ITEMS = 500;
export const MAX_FS_MEMBERS = 64;

const MAX_CHAINS_PER_STREAM = 4;
const MAX_STREAMS_PER_SENDER = 8;
const MAX_DEPARTED = 256;
const MAX_PAIR_BASES = 128;
const MAX_WAITING_CHAINS = 32;
const REGRANT_INTERVAL_MS = 2_000;
const MAX_INDEX = 2 ** 31 - 1;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID_RE = /^[A-Za-z0-9_-]{16}$/;
const WRAPPED_RE = /^[A-Za-z0-9_-]{80}$/;
const SEALED_RE = /^[A-Za-z0-9_-]+$/;
const LABEL = 'encrypt.click/chat/fs/v2';
const EMPTY = new Uint8Array(0);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const PENDING = Symbol('pending');
export const validEphemeralKey = isCallPublicKey;

export async function createEphemeralKeyPair(): Promise<EphemeralKeyPair> {
  return { ...await createCallKeyPair(), kem: createKemKeyPair() };
}

export function validKeyId(value: unknown): value is string {
  return typeof value === 'string' && KEY_ID_RE.test(value);
}

export function validIndex(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_INDEX;
}

export function newKeyId(): string {
  return arrayToB64url(crypto.getRandomValues(new Uint8Array(12)));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

class Serial {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => T | Promise<T>): Promise<T> {
    const next = this.tail.then(task);
    this.tail = next.catch(() => {});
    return next;
  }
}

export async function chainStep(chainKey: Uint8Array): Promise<{ messageKey: Uint8Array; next: Uint8Array }> {
  if (chainKey.length !== KEY_BYTES) throw new Error('Invalid chain key');
  const base = await crypto.subtle.importKey('raw', chainKey as BufferSource, 'HKDF', false, ['deriveBits']);
  const derive = async (label: string) => new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: EMPTY, info: encoder.encode(`${LABEL}/${label}`) },
    base,
    KEY_BYTES * 8,
  ));
  return { messageKey: await derive('message'), next: await derive('chain') };
}

async function aesKey(raw: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, [usage]);
}

export async function sealWith(raw: Uint8Array, plaintext: Uint8Array, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(context) },
    await aesKey(raw, 'encrypt'),
    plaintext as BufferSource,
  ));
  return arrayToB64url(concat(iv, sealed));
}

export async function openWith(raw: Uint8Array, sealed: unknown, context: string): Promise<Uint8Array | null> {
  if (typeof sealed !== 'string' || !SEALED_RE.test(sealed)) return null;
  try {
    const bytes = b64urlToArray(sealed);
    if (bytes.length < IV_BYTES + TAG_BYTES) return null;
    return new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(0, IV_BYTES) as BufferSource, additionalData: encoder.encode(context) },
      await aesKey(raw, 'decrypt'),
      bytes.subarray(IV_BYTES) as BufferSource,
    ));
  } catch {
    return null;
  }
}

export function messageContext(channel: string, sender: string, keyId: string, index: number): string {
  return `${LABEL}/message\n${channel}\n${sender}\n${keyId}\n${index}`;
}

const grantContext = (keyId: string, index: number) => `${LABEL}/grant\n${keyId}\n${index}`;
const syncContext = (id: string) => `${LABEL}/sync\n${id}`;

export type PairEnd = { pk: string; pub: string };
export type PairPurpose = 'chain' | 'sync';

export function pairContext(purpose: PairPurpose, channel: string, from: PairEnd, to: PairEnd, id: string): string {
  return `${LABEL}/pair/${purpose}\n${channel}\n${from.pk}\n${from.pub}\n${to.pk}\n${to.pub}\n${id}`;
}

export class PairKeys {
  private bases = new Map<string, Promise<CryptoKey>>();
  private readonly secret: Uint8Array;

  constructor(private readonly keyPair: EphemeralKeyPair, secret: Uint8Array) {
    if (secret.length !== KEY_BYTES) throw new Error('Invalid room secret');
    this.secret = secret.slice();
  }

  private base(peerPub: string): Promise<CryptoKey> {
    const cached = this.bases.get(peerPub);
    if (cached) return cached;
    const base = (async () => {
      if (!validEphemeralKey(peerPub) || peerPub === this.keyPair.publicKey) throw new Error('Invalid peer key');
      const peer = await crypto.subtle.importKey('raw', b64urlToArray(peerPub) as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, this.keyPair.privateKey, 256));
      const ikm = concat(shared, this.secret);
      try {
        return await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
      } finally {
        shared.fill(0);
        ikm.fill(0);
      }
    })();
    base.catch(() => { if (this.bases.get(peerPub) === base) this.bases.delete(peerPub); });
    if (this.bases.size >= MAX_PAIR_BASES) this.bases.delete(this.bases.keys().next().value as string);
    this.bases.set(peerPub, base);
    return base;
  }

  async derive(purpose: PairPurpose, channel: string, from: PairEnd, to: PairEnd, id: string, kemSecret: Uint8Array): Promise<Uint8Array> {
    const mine = this.keyPair.publicKey;
    if ((from.pub === mine) === (to.pub === mine)) throw new Error('Not a pair of this session');
    if (kemSecret.length !== KEY_BYTES) throw new Error('Invalid KEM secret');
    const base = await this.base(from.pub === mine ? to.pub : from.pub);
    const info = encoder.encode(pairContext(purpose, channel, from, to, id));
    const classical = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: EMPTY, info }, base, KEY_BYTES * 8));
    const ikm = concat(classical, kemSecret);
    try {
      const hybrid = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
      return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: EMPTY, info }, hybrid, KEY_BYTES * 8));
    } finally {
      classical.fill(0);
      ikm.fill(0);
    }
  }

  clear() {
    this.bases.clear();
    this.secret.fill(0);
  }
}

export async function wrapChainKey(wrapKey: Uint8Array, chainKey: Uint8Array, keyId: string, index: number): Promise<string> {
  if (chainKey.length !== KEY_BYTES) throw new Error('Invalid chain key');
  return sealWith(wrapKey, chainKey, grantContext(keyId, index));
}

export async function unwrapChainKey(wrapKey: Uint8Array, wrapped: unknown, keyId: string, index: number): Promise<Uint8Array | null> {
  if (typeof wrapped !== 'string' || !WRAPPED_RE.test(wrapped)) return null;
  const raw = await openWith(wrapKey, wrapped, grantContext(keyId, index));
  return raw?.length === KEY_BYTES ? raw : null;
}

/**
 * This member's sending chain. A chain started at a join or after someone left keeps its first state for a few seconds,
 * so members who were already in the room and answer late can still read from its first message; newcomers never get it.
 * That holds for a chain replaced within those seconds too: closed, it seals nothing more, but still opens what it sealed.
 */
export class SenderChain {
  readonly keyId = newKeyId();
  readonly given = new Set<string>();
  readonly newcomers = new Set<string>();
  private index = 0;
  private key: Uint8Array | null;
  private origin: { key: Uint8Array; until: number } | null;
  private serial = new Serial();

  constructor(readonly createdAt: number, keepOrigin: boolean, readonly order = 0) {
    this.key = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
    this.origin = keepOrigin ? { key: this.key.slice(), until: createdAt + ORIGIN_WINDOW_MS } : null;
  }

  get used(): number {
    return this.index;
  }

  next(): Promise<{ index: number; messageKey: Uint8Array }> {
    return this.serial.run(async () => {
      if (!this.key || this.index >= MAX_INDEX) throw new Error('Chain closed');
      const { messageKey, next } = await chainStep(this.key);
      this.key.fill(0);
      this.key = next;
      return { index: this.index++, messageKey };
    });
  }

  grant(fromOrigin: boolean, now: number): Promise<{ index: number; key: Uint8Array }> {
    return this.serial.run(() => {
      if (this.origin && now >= this.origin.until) this.dropOrigin();
      if (fromOrigin && this.origin) return { index: 0, key: this.origin.key.slice() };
      if (!this.key) throw new Error('Chain closed');
      return { index: this.index, key: this.key.slice() };
    });
  }

  dropOrigin() {
    this.origin?.key.fill(0);
    this.origin = null;
  }

  opensFromStart(now: number): boolean {
    return Boolean(this.origin && now < this.origin.until);
  }

  close(): Promise<void> {
    return this.serial.run(() => {
      this.key?.fill(0);
      this.key = null;
    });
  }

  wipe(): Promise<void> {
    return this.serial.run(() => {
      this.dropOrigin();
      this.key?.fill(0);
      this.key = null;
    });
  }
}

type ReceiveChain = {
  id: number;
  sender: string;
  index: number;
  key: Uint8Array | null;
  retireAt: number;
  skipped: Map<number, { key: Uint8Array; expires: number }>;
  serial: Serial;
};

export type ReceiveLimits = { maxSkip: number; maxSkipped: number; skippedTtlMs: number; retiredMs: number };

export class ReceiveChains {
  private senders = new Map<string, Map<string, Map<string, ReceiveChain>>>();
  private byKey = new Map<string, ReceiveChain>();
  private order = new Map<string, Map<string, { chain: ReceiveChain; index: number }>>();
  private ids = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly limits: ReceiveLimits = { maxSkip: MAX_SKIP, maxSkipped: MAX_SKIPPED_KEYS_PER_SENDER, skippedTtlMs: SKIPPED_KEY_TTL_MS, retiredMs: RETIRED_CHAIN_MS },
  ) {}

  get skippedCount(): number {
    return [...this.order.values()].reduce((sum, keys) => sum + keys.size, 0);
  }

  has(sender: string, keyId: string): boolean {
    return this.byKey.has(`${sender}
${keyId}`);
  }

  add(sender: string, stream: string, keyId: string, index: number, key: Uint8Array): boolean {
    const id = `${sender}
${keyId}`;
    if (this.byKey.has(id) || !validIndex(index) || key.length !== KEY_BYTES) {
      key.fill(0);
      return false;
    }
    let streams = this.senders.get(sender);
    if (!streams) {
      streams = new Map();
      this.senders.set(sender, streams);
    }
    const chains = streams.get(stream) ?? new Map<string, ReceiveChain>();
    streams.delete(stream);
    streams.set(stream, chains);
    while (streams.size > MAX_STREAMS_PER_SENDER) this.dropStream(streams.keys().next().value as string, sender);
    const now = this.now();
    for (const chain of chains.values()) chain.retireAt = Math.min(chain.retireAt, now + this.limits.retiredMs);
    const chain: ReceiveChain = { id: ++this.ids, sender, index, key, retireAt: Infinity, skipped: new Map(), serial: new Serial() };
    chains.set(keyId, chain);
    this.byKey.set(id, chain);
    while (chains.size > MAX_CHAINS_PER_STREAM) {
      const [oldest, dropped] = chains.entries().next().value as [string, ReceiveChain];
      this.wipeChain(dropped);
      chains.delete(oldest);
      this.byKey.delete(`${sender}
${oldest}`);
    }
    return true;
  }

  /** The key for one message, used once: a second request for the same index finds nothing. */
  messageKey(sender: string, keyId: string, index: number): Promise<Uint8Array | null> {
    const chain = this.byKey.get(`${sender}
${keyId}`);
    if (!chain || !validIndex(index)) return Promise.resolve(null);
    return chain.serial.run(async () => {
      const now = this.now();
      this.expire(now);
      if (index < chain.index) {
        const hit = chain.skipped.get(index);
        if (!hit) return null;
        chain.skipped.delete(index);
        this.forget(chain, index);
        return hit.key;
      }
      if (now >= chain.retireAt) {
        chain.key?.fill(0);
        chain.key = null;
      }
      if (!chain.key || index - chain.index > this.limits.maxSkip) return null;
      while (chain.index < index) {
        const skipped = await this.step(chain);
        if (!skipped) return null;
        this.remember(chain, chain.index - 1, skipped, now);
      }
      return this.step(chain);
    });
  }

  private async step(chain: ReceiveChain): Promise<Uint8Array | null> {
    const key = chain.key;
    if (!key) return null;
    const { messageKey, next } = await chainStep(key);
    if (chain.key !== key) {
      messageKey.fill(0);
      next.fill(0);
      return null;
    }
    key.fill(0);
    chain.key = next;
    chain.index++;
    return messageKey;
  }

  private remember(chain: ReceiveChain, index: number, key: Uint8Array, now: number) {
    chain.skipped.set(index, { key, expires: now + this.limits.skippedTtlMs });
    const keys = this.order.get(chain.sender) ?? new Map<string, { chain: ReceiveChain; index: number }>();
    this.order.set(chain.sender, keys);
    keys.set(`${chain.id}:${index}`, { chain, index });
    while (keys.size > this.limits.maxSkipped) {
      const oldest = keys.values().next().value as { chain: ReceiveChain; index: number };
      oldest.chain.skipped.get(oldest.index)?.key.fill(0);
      oldest.chain.skipped.delete(oldest.index);
      this.forget(oldest.chain, oldest.index);
    }
  }

  private forget(chain: ReceiveChain, index: number) {
    const keys = this.order.get(chain.sender);
    keys?.delete(`${chain.id}:${index}`);
    if (!keys?.size) this.order.delete(chain.sender);
  }

  private expire(now: number) {
    for (const keys of this.order.values()) {
      for (const entry of keys.values()) {
        const hit = entry.chain.skipped.get(entry.index);
        if (hit && hit.expires > now) break;
        hit?.key.fill(0);
        entry.chain.skipped.delete(entry.index);
        this.forget(entry.chain, entry.index);
      }
    }
  }

  private wipeChain(chain: ReceiveChain) {
    chain.key?.fill(0);
    chain.key = null;
    for (const [index, hit] of chain.skipped) {
      hit.key.fill(0);
      this.forget(chain, index);
    }
    chain.skipped.clear();
  }

  dropStream(stream: string, sender?: string) {
    for (const [pk, streams] of this.senders) {
      if (sender !== undefined && pk !== sender) continue;
      const chains = streams.get(stream);
      if (!chains) continue;
      for (const [keyId, chain] of chains) {
        this.wipeChain(chain);
        this.byKey.delete(`${pk}
${keyId}`);
      }
      streams.delete(stream);
      if (!streams.size) this.senders.delete(pk);
    }
  }

  dropSender(sender: string) {
    for (const stream of [...this.senders.get(sender)?.keys() ?? []]) this.dropStream(stream, sender);
  }

  clear() {
    for (const sender of [...this.senders.keys()]) this.dropSender(sender);
  }
}

type RosterEntry = FsMember & { confirmed: boolean; regrantAt: number; rekeyAt: number };
type Pending = { sender: string; outer: FsSealed; expires: number };

export type FsSessionOptions = {
  channel: string;
  self: { pk: string; clientId: string };
  secret: Uint8Array;
  keyPair: EphemeralKeyPair;
  send: (payload: FsGrantPayload) => Promise<void> | void;
  /** Called when grants that answer other members wait in `takeGrants`. Without it they are sent at once, a frame for each. */
  grantsReady?: () => void;
  /** Whether this signer has an open connection. Signers without one share one place among the messages waiting for a key. */
  present?: (signer: string) => boolean;
  /** Rises in the order signers were first heard, which decides who keeps that place. */
  firstHeard?: (signer: string) => number;
  /** Whether a signer without a connection had one for some time. Those who had not share another place. */
  stayed?: (signer: string) => boolean;
  now?: () => number;
};

export class ForwardSecrecySession {
  readonly publicKey: string;
  readonly kemPublicKey: string;
  private readonly startedAt: number;
  private readonly pairs: PairKeys;
  private readonly receive: ReceiveChains;
  private readonly roster = new Map<string, RosterEntry>();
  private readonly known = new Map<string, string>();
  private readonly departed = new Map<string, string>();
  private pending: Pending[] = [];
  private readonly waiting = new Map<string, { order: number; grants: Map<string, FsGrant> }>();
  private readonly lock = new Serial();
  private readonly now: () => number;
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private chain: SenderChain | null = null;
  /** Replaced chains with messages that members whose presence is still on its way have to be able to read. */
  private replaced: SenderChain[] = [];
  private chains = 0;
  private closed = false;

  static async create(options: Omit<FsSessionOptions, 'keyPair'>): Promise<ForwardSecrecySession> {
    return new ForwardSecrecySession({ ...options, keyPair: await createEphemeralKeyPair() });
  }

  constructor(private readonly options: FsSessionOptions) {
    this.publicKey = options.keyPair.publicKey;
    this.kemPublicKey = options.keyPair.kem.publicKey;
    this.now = options.now ?? Date.now;
    this.startedAt = this.now();
    this.pairs = new PairKeys(options.keyPair, options.secret);
    this.receive = new ReceiveChains(this.now);
  }

  get chainKeyId(): string | null {
    return this.chain?.keyId ?? null;
  }

  private get me(): PairEnd {
    return { pk: this.options.self.pk, pub: this.publicKey };
  }

  private later(ms: number, task: () => void) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      task();
    }, ms);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.timers.add(timer);
  }

  private upsert(member: FsMember): RosterEntry | null {
    if (this.closed || member.clientId === this.options.self.clientId || !validEphemeralKey(member.pub) || !validKemKey(member.kem) || member.pub === this.publicKey) return null;
    const existing = this.roster.get(member.clientId);
    if (existing && existing.pk !== member.pk) return null;
    if (!existing && this.roster.size >= MAX_FS_MEMBERS) return null;
    const entry = existing ?? { ...member, confirmed: true, regrantAt: 0, rekeyAt: 0 };
    if (entry.pub !== member.pub || entry.kem !== member.kem) {
      // Each new key is answered with a chain grant, so a member may not change keys with every message.
      const now = this.now();
      if (now < entry.rekeyAt) return null;
      entry.rekeyAt = now + REGRANT_INTERVAL_MS;
      entry.pub = member.pub;
      entry.kem = member.kem;
      for (const chain of this.openChains) chain.given.delete(member.clientId);
      this.withdraw(member.clientId);
    }
    entry.confirmed = true;
    this.roster.set(member.clientId, entry);
    this.known.set(member.clientId, member.pk);
    if (this.departed.delete(member.clientId)) this.markNewcomer(member.clientId);
    return entry;
  }

  private get openChains(): SenderChain[] {
    return this.chain ? [...this.replaced, this.chain] : this.replaced;
  }

  // Applies to replaced chains too, or someone who was away would be handed what was sent meanwhile.
  private markNewcomer(clientId: string) {
    for (const chain of this.openChains) chain.newcomers.add(clientId);
  }

  private wipeChains() {
    for (const chain of this.openChains) void chain.wipe();
    this.chain = null;
    this.replaced = [];
  }

  private async startChain(keepOrigin: boolean, distribute: boolean) {
    const previous = this.chain;
    const chain = new SenderChain(this.now(), keepOrigin, ++this.chains);
    for (const clientId of this.departed.keys()) chain.newcomers.add(clientId);
    this.chain = chain;
    if (previous) {
      this.dropUseless(previous);
      if (previous.used && previous.opensFromStart(this.now())) {
        void previous.close();
        this.replaced.push(previous);
        if (this.replaced.length > MAX_WAITING_CHAINS) void this.replaced.shift()!.wipe();
      } else {
        void previous.wipe();
      }
    }
    if (keepOrigin) {
      this.later(ORIGIN_WINDOW_MS, () => {
        chain.dropOrigin();
        this.replaced = this.replaced.filter((held) => held !== chain);
      });
    }
    if (distribute) await this.distribute([...this.roster.values()].filter((entry) => entry.confirmed));
  }

  private async catchUp(entry: RosterEntry) {
    for (const chain of [...this.replaced]) {
      if (chain.given.has(entry.clientId) || chain.newcomers.has(entry.clientId) || !chain.opensFromStart(this.now())) continue;
      await this.distribute([entry], true, chain);
    }
  }

  private async distribute(entries: RosterEntry[], answer = false, chain = this.chain) {
    if (!chain || !entries.length) return;
    const now = this.now();
    const keys: FsGrant[] = [];
    for (const entry of entries.slice(0, MAX_FS_MEMBERS)) {
      let wrapKey: Uint8Array | null = null;
      let grant: { index: number; key: Uint8Array } | null = null;
      let seal: KemSeal | null = null;
      try {
        grant = await chain.grant(!chain.newcomers.has(entry.clientId), now);
        seal = kemSeal(entry.kem);
        wrapKey = await this.pairs.derive('chain', this.options.channel, this.me, entry, chain.keyId, seal.secret);
        keys.push({ to: entry.clientId, n: grant.index, w: await wrapChainKey(wrapKey, grant.key, chain.keyId, grant.index), e: seal.ciphertext });
        chain.given.add(entry.clientId);
      } catch {
      } finally {
        grant?.key.fill(0);
        wrapKey?.fill(0);
        seal?.secret.fill(0);
      }
    }
    if (!keys.length || this.closed) return;
    // A member retires its older chains when it gets a new one, so nothing may overtake grants that still wait.
    if (this.options.grantsReady && (answer || this.grantsWaiting)) {
      this.queueGrants(chain, keys);
      this.options.grantsReady();
    } else {
      await this.options.send(this.grantPayload(chain.keyId, keys));
    }
  }

  private grantPayload(keyId: string, keys: FsGrant[]): FsGrantPayload {
    return { type: 'fs-key', clientId: this.options.self.clientId, fs: this.publicKey, kem: this.kemPublicKey, k: keyId, keys };
  }

  // A later grant of the same chain opens less of it, so the first one stays.
  private queueGrants({ keyId, order }: SenderChain, keys: FsGrant[]) {
    const { grants } = this.waiting.get(keyId) ?? { grants: new Map<string, FsGrant>() };
    this.waiting.set(keyId, { order, grants });
    for (const grant of keys) if (!(grant.n >= (grants.get(grant.to)?.n ?? Infinity))) grants.set(grant.to, grant);
    if (this.waiting.size > MAX_WAITING_CHAINS) this.waiting.delete(this.oldestWaiting()!);
  }

  private oldestWaiting(): string | undefined {
    let oldest: string | undefined;
    for (const [keyId, { order }] of this.waiting) if (oldest === undefined || order < this.waiting.get(oldest)!.order) oldest = keyId;
    return oldest;
  }

  /** Once a chain is replaced, only grants that open a message sent under it are worth sending. */
  private dropUseless(chain: SenderChain) {
    const grants = this.waiting.get(chain.keyId)?.grants;
    if (!grants) return;
    for (const [to, { n }] of grants) if (n >= chain.used) grants.delete(to);
    if (!grants.size) this.waiting.delete(chain.keyId);
  }

  private withdraw(clientId: string) {
    for (const [keyId, { grants }] of this.waiting) if (grants.delete(clientId) && !grants.size) this.waiting.delete(keyId);
  }

  get grantsWaiting(): boolean {
    return this.waiting.size > 0;
  }

  /** Everything that waits for the oldest chain, in one frame. */
  takeGrants(): FsGrantPayload | null {
    const keyId = this.oldestWaiting();
    if (keyId === undefined) return null;
    const { grants } = this.waiting.get(keyId)!;
    this.waiting.delete(keyId);
    return this.grantPayload(keyId, [...grants.values()]);
  }

  /** A verified newcomer gets the chain as it stands now, so nothing sent before it arrived can be read with it. */
  memberJoined(member: FsMember): Promise<void> {
    return this.lock.run(async () => {
      const entry = this.upsert(member);
      if (!entry || !this.chain) return;
      this.markNewcomer(entry.clientId);
      this.chain.given.delete(entry.clientId);
      this.withdraw(entry.clientId);
      await this.distribute([entry], true);
    });
  }

  /**
   * Once this session has settled, anyone it first hears of arrived after it, whatever message they announced themselves
   * with, so they get no chain from before that. An unknown member can have been here all along only in the first moments.
   * An echoed join challenge proves nothing here: a relay can hand an old one to someone who joined later. A new client id
   * under the key of a member who left has by definition been away.
   */
  private upsertSeen(member: FsMember): RosterEntry | null {
    const unknown = !this.known.has(member.clientId);
    const returned = unknown && [...this.departed.values()].includes(member.pk);
    const arrived = returned || (unknown && this.now() - this.startedAt >= ORIGIN_WINDOW_MS);
    const entry = this.upsert(member);
    if (entry && arrived) this.markNewcomer(entry.clientId);
    return entry;
  }

  memberSeen(member: FsMember): Promise<void> {
    return this.lock.run(async () => {
      const entry = this.upsertSeen(member);
      if (!entry || !this.chain) return;
      await this.catchUp(entry);
      if (this.chain.given.has(entry.clientId)) return;
      await this.distribute([entry], true);
    });
  }

  memberWants(member: FsMember): Promise<void> {
    return this.lock.run(async () => {
      const entry = this.upsertSeen(member);
      if (!entry || !this.chain) return;
      await this.catchUp(entry);
      const now = this.now();
      if (now < entry.regrantAt) return;
      entry.regrantAt = now + REGRANT_INTERVAL_MS;
      await this.distribute([entry], true);
    });
  }

  memberLeft(gone?: string): Promise<void> {
    return this.lock.run(async () => {
      if (gone !== undefined && gone !== this.options.self.clientId) {
        const pk = this.known.get(gone) ?? this.departed.get(gone) ?? '';
        this.roster.delete(gone);
        this.known.delete(gone);
        this.departed.delete(gone);
        this.departed.set(gone, pk);
        while (this.departed.size > MAX_DEPARTED) this.departed.delete(this.departed.keys().next().value as string);
        this.receive.dropStream(gone);
        this.withdraw(gone);
        this.markNewcomer(gone);
      }
      for (const [id, entry] of this.roster) {
        if (!entry.confirmed) this.roster.delete(id);
        else entry.confirmed = false;
      }
      if (this.chain) await this.startChain(true, false);
    });
  }

  reconnected(): Promise<void> {
    return this.lock.run(() => {
      this.wipeChains();
      this.waiting.clear();
      for (const entry of this.roster.values()) entry.confirmed = false;
    });
  }

  seal(inner: string): Promise<FsSealed> {
    return this.lock.run(async () => {
      if (this.closed) throw new Error('Session closed');
      const now = this.now();
      if (!this.chain) await this.startChain(true, true);
      else if (this.chain.used >= ROTATE_AFTER_MESSAGES || now - this.chain.createdAt >= ROTATE_AFTER_MS) await this.startChain(false, true);
      const chain = this.chain!;
      const { index, messageKey } = await chain.next();
      try {
        const c = await sealWith(messageKey, encoder.encode(inner), messageContext(this.options.channel, this.options.self.pk, chain.keyId, index));
        return { type: 'fs', k: chain.keyId, n: index, c };
      } finally {
        messageKey.fill(0);
      }
    });
  }

  async open(sender: string, outer: unknown): Promise<string | typeof PENDING | null> {
    if (this.closed || !outer || typeof outer !== 'object') return null;
    const { k, n, c } = outer as Record<string, unknown>;
    if (!validKeyId(k) || !validIndex(n) || typeof c !== 'string') return null;
    if (!this.receive.has(sender, k)) {
      this.hold({ sender, outer: { type: 'fs', k, n, c }, expires: this.now() + PENDING_TTL_MS });
      return PENDING;
    }
    const key = await this.receive.messageKey(sender, k, n);
    if (!key) return null;
    try {
      const plain = await openWith(key, c, messageContext(this.options.channel, sender, k, n));
      return plain ? decoder.decode(plain) : null;
    } finally {
      key.fill(0);
    }
  }

  private hold(item: Pending) {
    this.prunePending();
    this.pending.push(item);
    const dropped = overflow(this.pending, ({ sender }) => sender, () => 1, PENDING_LIMITS, this.options.present, this.options.firstHeard, this.options.stayed);
    if (dropped.size) this.pending = this.pending.filter((held) => !dropped.has(held));
  }

  private prunePending() {
    const now = this.now();
    this.pending = this.pending.filter((item) => item.expires > now);
  }

  wanted(): string[] {
    this.prunePending();
    const present = this.options.present ?? (() => true);
    return [...new Set(this.pending.map((item) => item.sender))].filter(present);
  }

  async acceptGrant(sender: string, payload: unknown): Promise<{ sender: string; outer: FsSealed }[]> {
    if (this.closed || !payload || typeof payload !== 'object') return [];
    const { fs, k, keys, clientId } = payload as Record<string, unknown>;
    if (!validEphemeralKey(fs) || fs === this.publicKey || !validKeyId(k) || !Array.isArray(keys) || keys.length > MAX_FS_MEMBERS) return [];
    const entry = keys.find((item): item is FsGrant => Boolean(item) && typeof item === 'object' && (item as FsGrant).to === this.options.self.clientId);
    if (!entry || !validIndex(entry.n) || !validKemCiphertext(entry.e) || this.receive.has(sender, k)) return [];
    const wrapKey = await this.openedPairKey('chain', { pk: sender, pub: fs }, k, entry.e);
    if (!wrapKey) return [];
    const chainKey = await unwrapChainKey(wrapKey, entry.w, k, entry.n);
    wrapKey.fill(0);
    if (!chainKey || !this.receive.add(sender, typeof clientId === 'string' ? clientId : fs, k, entry.n, chainKey)) return [];
    this.prunePending();
    const waiting = (item: Pending) => item.sender === sender && item.outer.k === k;
    const released = this.pending.filter(waiting).sort((a, b) => a.outer.n - b.outer.n);
    this.pending = this.pending.filter((item) => !waiting(item));
    return released.map(({ sender: from, outer }) => ({ sender: from, outer }));
  }

  private async openedPairKey(purpose: PairPurpose, from: PairEnd, id: string, ciphertext: string): Promise<Uint8Array | null> {
    let secret: Uint8Array | null = null;
    try {
      secret = kemOpen(this.options.keyPair.kem.secretKey, ciphertext);
      return await this.pairs.derive(purpose, this.options.channel, from, this.me, id, secret);
    } catch {
      return null;
    } finally {
      secret?.fill(0);
    }
  }

  async sealSync(to: FsMember, items: string[]): Promise<FsSyncPayload> {
    if (items.length > MAX_SYNC_ITEMS) throw new Error('Too many items');
    const k = newKeyId();
    const seal = kemSeal(to.kem);
    let key: Uint8Array | null = null;
    try {
      key = await this.pairs.derive('sync', this.options.channel, this.me, to, k, seal.secret);
      return { type: 'chat-sync', clientId: this.options.self.clientId, fs: this.publicKey, to: to.clientId, k, e: seal.ciphertext, c: await sealWith(key, encoder.encode(JSON.stringify(items)), syncContext(k)) };
    } finally {
      key?.fill(0);
      seal.secret.fill(0);
    }
  }

  async openSync(sender: string, payload: unknown): Promise<string[] | null> {
    if (this.closed || !payload || typeof payload !== 'object') return null;
    const { fs, to, k, e, c } = payload as Record<string, unknown>;
    if (to !== this.options.self.clientId || !validEphemeralKey(fs) || fs === this.publicKey || !validKeyId(k) || !validKemCiphertext(e)) return null;
    const key = await this.openedPairKey('sync', { pk: sender, pub: fs }, k, e);
    if (!key) return null;
    const plain = await openWith(key, c, syncContext(k));
    key.fill(0);
    if (!plain) return null;
    try {
      const items = JSON.parse(decoder.decode(plain));
      return Array.isArray(items) && items.length <= MAX_SYNC_ITEMS && items.every((item) => typeof item === 'string') ? items : null;
    } catch {
      return null;
    }
  }

  destroy() {
    this.closed = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.wipeChains();
    this.receive.clear();
    this.pairs.clear();
    this.options.keyPair.kem.secretKey.fill(0);
    this.roster.clear();
    this.departed.clear();
    this.waiting.clear();
    this.pending = [];
  }
}
