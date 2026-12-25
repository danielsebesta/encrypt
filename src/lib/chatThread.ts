/** Rows of one person belong together until this much time has passed. */
export const GROUP_GAP_MS = 5 * 60_000;
const NOTICE_NAMES = 8;

export interface ThreadRow {
  id: string;
  sender: string;
  mine: boolean;
  time: number;
  pk?: string;
  notice?: { kind: string; who: string; key: string };
  about?: { name: string };
}

export interface ThreadSpot<T> {
  /** Not worth a line of its own: it tells people about themselves, or stands in an earlier line. */
  hidden: boolean;
  /** The first row of another day, once the thread spans more than today. */
  day: boolean;
  /** The first row that came while nobody was looking. */
  fresh: boolean;
  start: boolean;
  end: boolean;
  /** Rows this notice speaks for, itself included. */
  notices: T[];
}

export interface ThreadOptions<T> {
  me: string;
  freshFrom?: string;
  now?: number;
  /** A notice that carries a warning stands alone. */
  alone?: (row: T) => boolean;
}

const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);

const aboutMe = ({ notice }: ThreadRow, me: string) => Boolean(me && notice?.who === me && (notice.kind === 'joined' || notice.kind === 'left'));

export function layoutThread<T extends ThreadRow>(rows: T[], { me, freshFrom = '', now = Date.now(), alone = () => false }: ThreadOptions<T>): ThreadSpot<T>[] {
  const today = dayOf(now);
  const spots: ThreadSpot<T>[] = [];
  let last: { row: T; spot: ThreadSpot<T>; day: number } | undefined;
  let owed = false;
  for (const row of rows) {
    const spot: ThreadSpot<T> = { hidden: false, day: false, fresh: false, start: true, end: true, notices: row.sender ? [] : [row] };
    spots.push(spot);
    if (row.id === freshFrom) owed = true;
    if (aboutMe(row, me)) { spot.hidden = true; continue; }
    const day = dayOf(row.time);
    spot.day = last ? day !== last.day : day !== today;
    spot.fresh = owed;
    owed = false;
    if (last && !spot.day && !spot.fresh) {
      const kind = row.notice?.kind;
      if (kind && (kind === 'joined' || kind === 'left') && kind === last.row.notice?.kind && last.spot.notices.length < NOTICE_NAMES && !alone(row) && !alone(last.row)) {
        spot.hidden = true;
        if (!last.spot.notices.some((other) => other.notice?.who === row.notice!.who)) last.spot.notices.push(row);
        continue;
      }
      if (row.sender && row.sender === last.row.sender && row.pk === last.row.pk && row.mine === last.row.mine && Math.abs(row.time - last.row.time) < GROUP_GAP_MS) {
        spot.start = false;
        last.spot.end = false;
      }
    }
    last = { row, spot, day };
  }
  return spots;
}

/** Whether names are needed to tell who is talking. */
export function needsNames(rows: ThreadRow[], me: string, online: Iterable<string>, count: number): boolean {
  if (count > 2) return true;
  const others = new Set<string>();
  for (const row of rows) if (row.sender && !row.mine) others.add(row.pk || row.sender);
  for (const pk of online) if (pk !== me) others.add(pk);
  return others.size > 1;
}

export interface TimeLeft {
  /** At most three characters. */
  label: string;
  /** Seconds, rounded to what the label shows. */
  seconds: number;
  /** The last minute, when the digits roll. */
  running: boolean;
}

/** The largest unit only, because nobody reads 3574 as a time. */
export function timeLeft(remaining: number): TimeLeft {
  const seconds = Math.max(0, Math.ceil(remaining));
  if (seconds < 60) return { label: String(seconds), seconds, running: true };
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 60) return { label: `${minutes}m`, seconds: minutes * 60, running: false };
  const hours = Math.round(minutes / 60);
  return { label: `${hours}h`, seconds: hours * 3600, running: false };
}

export type SendState = 'sent' | 'sending' | 'waiting' | 'failed';

/** Written while the connection is known to be gone, a message waits from its first moment. */
export function sendState(msg: { pending?: boolean; unacked?: boolean; slow?: boolean; failed?: boolean }, linked: boolean): SendState {
  if (msg.failed) return 'failed';
  if (msg.pending || (msg.unacked && (msg.slow || !linked))) return 'waiting';
  return msg.unacked ? 'sending' : 'sent';
}

const clocks = new Map<string, Intl.DateTimeFormat>();

/** "14:02" the way the language of the page writes it. */
export function clockOf(at: number, locale: string): string {
  let format = clocks.get(locale);
  if (!format) clocks.set(locale, format = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }));
  return format.format(at);
}

/** "Today", "Yesterday", "Friday 18 December". */
export function dayLabel(at: number, locale: string, now = Date.now()): string {
  const days = Math.round((dayOf(now) - dayOf(at)) / 86_400_000);
  if (days === 0 || days === 1) {
    const [first = '', ...rest] = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day');
    return first.toLocaleUpperCase(locale) + rest.join('');
  }
  const date = new Date(at);
  const year = date.getFullYear() === new Date(now).getFullYear() ? undefined : ('numeric' as const);
  return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year }).format(date);
}

/** "Quick Crow, Calm Otter and Radka" */
export function nameList(names: string[], locale: string): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}
