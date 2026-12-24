import { ARGON2_V3, argon2id, hkdfBytes, hkdfKey, labelSalt } from './kdf';

export type RoomScope = 'chat' | 'whiteboard';
export type RoomSecret = { token: string; channel: string; base: CryptoKey };

/**
 * One Argon2id run per join, with a salt fixed by scope and room name, then HKDF splits the result into the
 * access token the server checks and a base the message keys come from, which never leaves the browser.
 */
export async function roomSecret(password: string, name: string, scope: RoomScope): Promise<RoomSecret> {
  const base = await hkdfKey(await argon2id(password, await labelSalt(`encrypt.click:${scope}:v3:${name}`), ARGON2_V3));
  const token = hex(await hkdfBytes(base, `encrypt.click/${scope}/v3/access`));
  return { token, channel: await accessChannel(token), base };
}

function hex(bytes: Uint8Array) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }

export async function accessChannel(token: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`room-access-v2:${token}`))));
}

export function safeColor(value: unknown): string {
  return typeof value === 'string' && /^(#[0-9a-fA-F]{3,8}|(?:hsl|rgb|oklch)\([\d.,% /-]+\))$/.test(value)
    ? value : 'hsl(160, 65%, 55%)';
}

const LIVE_SWEEP_MS = 5_000;

// Oldest entries are evicted instead of refusing everything once full; by then chat messages are past their age limit anyway.
// A flood can outrun that within a minute, so live control ids belong in acceptControl, which only forgets expired ones.
export class ReplayWindow {
  private seen = new Set<string>();
  private live = new Map<string, number>();
  private sweepAt = 0;
  constructor(private capacity = 50_000) {}
  accept(value: string) {
    if (this.seen.has(value)) return false;
    if (this.seen.size >= this.capacity) this.seen.delete(this.seen.values().next().value!);
    this.seen.add(value);
    return true;
  }
  /** `expiresAt` is the last moment the message still passes its age check. */
  acceptControl(id: string, expiresAt: number, now = Date.now()) {
    if (now >= this.sweepAt) {
      for (const [key, until] of this.live) if (until < now) this.live.delete(key);
      this.sweepAt = now + LIVE_SWEEP_MS;
    }
    if (!(expiresAt >= now) || this.seen.has(id) || (this.live.get(id) ?? -Infinity) >= now) return false;
    this.live.set(id, expiresAt);
    return true;
  }
}

/** A set that forgets its oldest entries past `capacity`, for per-room bookkeeping that other members can make grow. */
export class CappedSet<T> extends Set<T> {
  constructor(private readonly capacity: number) {
    super();
  }

  override add(value: T): this {
    super.add(value);
    if (this.size > this.capacity) this.delete(this.values().next().value as T);
    return this;
  }
}

export type SenderLimits = { perSender: number; total: number };

/** The most each of `costs` may keep when `room` is split evenly and whoever needs less leaves the rest to the others. */
function evenShare(costs: number[], room: number): number {
  const rising = [...costs].sort((a, b) => a - b);
  for (const [i, cost] of rising.entries()) {
    const share = room / (rising.length - i);
    if (cost > share) return share;
    room -= cost;
  }
  return Infinity;
}

const SHARED_EVENLY = 3 / 4;

/**
 * What has to go, oldest first, to bring every sender within its own limit and all of them within the total. Past the
 * total whoever holds the most gives way, so a member who floods a room cannot push out what others sent. Each sender that
 * is present has a place of its own. All others share two, because anyone can leave behind any number of them: one for
 * those who stayed for some time, which takes a connection held open for each, and one for the rest. Within a place most
 * of the room is split evenly, so senders from before a member arrived cannot take its share. Above that share the senders
 * first heard last give way first, so keys made up during a flood go before a member who was here earlier.
 */
export function overflow<T>(
  entries: Iterable<T>,
  senderOf: (entry: T) => string,
  costOf: (entry: T) => number,
  limits: SenderLimits,
  present: (sender: string) => boolean = () => true,
  firstHeard: (sender: string) => number = () => 0,
  stayed: (sender: string) => boolean = () => false,
): Set<T> {
  type Held = { cost: number; next: number; entries: T[]; since: number };
  type Place = { cost: number; senders: Held[]; share: number; at: number };
  const senders = new Map<string, Held>();
  const dropped = new Set<T>();
  let total = 0;
  for (const entry of entries) {
    const held = senders.get(senderOf(entry)) ?? { cost: 0, next: 0, entries: [], since: 0 };
    senders.set(senderOf(entry), held);
    held.entries.push(entry);
    held.cost += costOf(entry);
    total += costOf(entry);
  }
  const dropOldest = (held: Held) => {
    const entry = held.entries[held.next++];
    held.cost -= costOf(entry);
    total -= costOf(entry);
    dropped.add(entry);
  };
  for (const held of senders.values()) while (held.cost > limits.perSender) dropOldest(held);
  if (total <= limits.total) return dropped;
  const place = (): Place => ({ cost: 0, senders: [], share: 0, at: 0 });
  const brief = place();
  const known = place();
  const places = [brief, known];
  for (const [sender, held] of senders) {
    let shared: Place;
    if (present(sender)) places.push(shared = place());
    else {
      held.since = firstHeard(sender);
      shared = stayed(sender) ? known : brief;
    }
    shared.senders.push(held);
    shared.cost += held.cost;
  }
  const room = evenShare(places.map(({ cost }) => cost), limits.total);
  for (const shared of places) {
    if (shared.cost <= room) continue;
    shared.share = evenShare(shared.senders.map(({ cost }) => cost), room * SHARED_EVENLY);
    shared.senders.sort((a, b) => (a.since === b.since ? b.cost - a.cost : b.since - a.since));
  }
  while (total > limits.total) {
    const heaviest = places.reduce((most, item) => (item.cost > most.cost ? item : most));
    while (heaviest.senders[heaviest.at].cost <= heaviest.share) heaviest.at++;
    const held = heaviest.senders[heaviest.at];
    heaviest.cost -= held.cost;
    dropOldest(held);
    heaviest.cost += held.cost;
  }
  return dropped;
}
