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

/**
 * Judges "left" notices by when this browser lost sight of a member itself. Anyone in the room can sign such a notice, and
 * somebody who comes back within the grace period announces nothing, so nobody else would ever correct a false one.
 */
export class Absences {
  private since = new Map<string, number>();
  private unsettled = new Map<string, { id: string; until: number }[]>();
  private joinedAt = 0;

  joined(now = Date.now()) {
    this.joinedAt = now;
  }

  gone(pk: string, now = Date.now()) {
    this.since.set(pk, now);
  }

  /** How long the members who are here may still be unknown, 0 once they had the time to say so. */
  settling(now = Date.now()): number {
    return Math.max(0, this.joinedAt + PRESENCE_ROUND_MS - now);
  }

  /** True while the member may still return without a word. A notice from the history that predates this connection cannot be checked. */
  mayReturn(pk: string, at: number, fromHistory: boolean, now = Date.now()): boolean {
    if (fromHistory && at < this.joinedAt) return false;
    const since = this.since.get(pk);
    return this.settling(now) > 0 || (since !== undefined && now - since < MEMBER_LEAVE_GRACE_MS - LEAVE_TOLERANCE_MS);
  }

  /** Remembers an accepted notice for as long as the member's return would prove it wrong. */
  noted(pk: string, id: string, at: number, now = Date.now()) {
    const until = (this.joinedAt ? Math.max(this.joinedAt, this.since.get(pk) ?? 0) : at) + MEMBER_LEAVE_GRACE_MS;
    if (until > now) this.unsettled.set(pk, [...(this.unsettled.get(pk) ?? []), { id, until }]);
  }

  /** Call when the member shows up. Returns the ids of the notices to take back. */
  returned(pk: string, now = Date.now()): string[] {
    const wrong = (this.unsettled.get(pk) ?? []).filter(({ until }) => now < until).map(({ id }) => id);
    this.unsettled.delete(pk);
    this.since.delete(pk);
    return wrong;
  }
}
