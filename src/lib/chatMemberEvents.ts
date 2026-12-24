export const MEMBER_LEAVE_GRACE_MS = 2 * 60 * 1000;

export const MEMBER_JOIN_SUPPRESS_MS = MEMBER_LEAVE_GRACE_MS + 1000;

export function memberEventBucket(at: number, grace = MEMBER_LEAVE_GRACE_MS): number {
  return Math.floor(at / grace);
}

export async function memberEventId(
  roomId: string,
  kind: 'joined' | 'left' | 'renamed',
  subject: string,
  at = Date.now(),
  grace = MEMBER_LEAVE_GRACE_MS,
): Promise<string> {
  const bytes = new TextEncoder().encode(`${roomId}:${kind}:${subject}:${memberEventBucket(at, grace)}`);
  const dig = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(dig).slice(0, 8), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function shouldSuppressJoin(lastJoinedAt: number, now = Date.now(), windowMs = MEMBER_JOIN_SUPPRESS_MS): boolean {
  return lastJoinedAt > 0 && now - lastJoinedAt < windowMs;
}

export function isDuplicateMemberNotice(
  existing: { kind?: string; subject?: string; time: number },
  kind: string,
  subject: string,
  at: number,
  grace = MEMBER_LEAVE_GRACE_MS,
): boolean {
  if (!subject || existing.kind !== kind || existing.subject !== subject) return false;
  return memberEventBucket(existing.time, grace) === memberEventBucket(at, grace);
}

/** `who` is the key of the member a notice is about and `key` the label it names them by. */
export type MemberNotice = { kind: string; who: string; key: string };

export function stillAnnounced(notices: MemberNotice[], pk: string): boolean {
  const last = notices.findLast(({ kind, who }) => who === pk && (kind === 'joined' || kind === 'left'));
  return last?.kind === 'joined';
}

/** Whether the last word about `pk` is that they left. */
export function announcedGone(notices: MemberNotice[], pk: string): boolean {
  const last = notices.findLast(({ kind, who }) => who === pk && (kind === 'joined' || kind === 'left'));
  return last?.kind === 'left';
}

/** After joining, the others need a moment to say that they are here. */
export const PRESENCE_ROUND_MS = 5000;
const LEAVE_TOLERANCE_MS = 5000;
/** How long a member who came back may take to announce it, which tells a real absence from a short disconnect. */
export const RETURN_WORD_MS = 15_000;

/**
 * Judges "left" notices by when this browser lost sight of a member itself. Anyone in the room can sign such a notice, and
 * somebody who comes back within the grace period announces nothing, so nobody else would ever correct a false one.
 */
export class Absences {
  /** `exact` when the relay reported the departure, not when this browser lost its own connection. */
  private since = new Map<string, { at: number; exact: boolean }>();
  private unrecorded = new Set<string>();
  private seen = new Map<string, number>();
  private back = new Map<string, number>();
  private unsettled = new Map<string, { id: string; until: number }[]>();
  private joinedAt = 0;

  joined(now = Date.now()) {
    this.joinedAt = now;
  }

  gone(pk: string, now = Date.now()) {
    this.since.set(pk, { at: now, exact: true });
    this.seen.set(pk, now);
    this.unrecorded.add(pk);
  }

  /** This browser lost its own connection, so the member may have left earlier or still be there. */
  lost(pk: string, now = Date.now()) {
    this.since.set(pk, { at: now, exact: false });
    this.unrecorded.add(pk);
  }

  /** Members this browser lost sight of whose departure has not been recorded yet. */
  missing(): string[] {
    return [...this.unrecorded];
  }

  recorded(pk: string) {
    this.unrecorded.delete(pk);
  }

  clear() {
    for (const kept of [this.since, this.unrecorded, this.seen, this.back, this.unsettled]) kept.clear();
    this.joinedAt = 0;
  }

  /** How long the members who are here may still be unknown, 0 once they had the time to say so. */
  settling(now = Date.now()): number {
    return Math.max(0, this.joinedAt + PRESENCE_ROUND_MS - now);
  }

  /** How long it takes until a notice about the member can be believed. */
  unsureFor(pk: string, now = Date.now()): number {
    const since = this.since.get(pk);
    return Math.max(this.settling(now), since ? since.at + MEMBER_LEAVE_GRACE_MS - LEAVE_TOLERANCE_MS - now : 0);
  }

  /** How long until this browser may say itself that the member left, undefined when it has nothing to say about them. */
  provenIn(pk: string, now = Date.now()): number | undefined {
    const since = this.since.get(pk);
    if (!since || !this.unrecorded.has(pk)) return undefined;
    const from = since.exact ? since.at : Math.max(since.at, this.joinedAt);
    return Math.max(this.settling(now), from + MEMBER_LEAVE_GRACE_MS - now, 0);
  }

  /** True while the member may still return without a word. A notice from the history that predates this connection cannot be checked. */
  mayReturn(pk: string, at: number, fromHistory: boolean, now = Date.now()): boolean {
    return !(fromHistory && at < this.joinedAt) && this.unsureFor(pk, now) > 0;
  }

  /** Whether the notice was signed when nobody could have missed the member for long enough. */
  premature(pk: string, at: number, fromHistory: boolean): boolean {
    const since = this.since.get(pk);
    return !(fromHistory && at < this.joinedAt) && Boolean(since?.exact) && at < since!.at + MEMBER_LEAVE_GRACE_MS / 2;
  }

  /** Whether the member came back a moment ago from an absence that may have been a long one. */
  mayHaveLeft(pk: string, now = Date.now()): boolean {
    return now - (this.back.get(pk) ?? -Infinity) < RETURN_WORD_MS;
  }

  seenBetween(pk: string, from: number, to: number): boolean {
    const seen = this.seen.get(pk);
    return seen !== undefined && seen > from && seen < to;
  }

  /** Remembers an accepted notice for as long as the member's return would prove it wrong. */
  noted(pk: string, id: string, at: number, now = Date.now()) {
    const until = (this.joinedAt ? Math.max(this.joinedAt, this.since.get(pk)?.at ?? 0) : at) + MEMBER_LEAVE_GRACE_MS;
    if (until > now) this.unsettled.set(pk, [...(this.unsettled.get(pk) ?? []), { id, until }]);
  }

  /**
   * Call when the member shows up. `wrong` are the notices to take back at once, `doubtful` those that stand only if the
   * member announces the return. `brief` when the member was certainly not gone long enough to have left.
   */
  returned(pk: string, now = Date.now()): { wrong: string[]; doubtful: string[]; brief: boolean } {
    const ids = (this.unsettled.get(pk) ?? []).filter(({ until }) => now < until).map(({ id }) => id);
    const since = this.since.get(pk);
    const soon = since !== undefined && now - since.at < MEMBER_LEAVE_GRACE_MS;
    const brief = Boolean(since?.exact) && now - since!.at < MEMBER_LEAVE_GRACE_MS - LEAVE_TOLERANCE_MS;
    if (brief) this.back.delete(pk);
    else if (since) this.back.set(pk, now);
    this.unsettled.delete(pk);
    this.since.delete(pk);
    this.unrecorded.delete(pk);
    this.seen.set(pk, now);
    return { wrong: soon ? ids : [], doubtful: soon ? [] : ids, brief };
  }
}
