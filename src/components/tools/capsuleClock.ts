const UNITS = [['day', 86_400], ['hour', 3600], ['minute', 60], ['second', 1]] as const;

export interface ClockPart {
  unit: (typeof UNITS)[number][0];
  digits: string;
  /** "days", "dny", "dní": the word this number takes in the language of the page. */
  word: string;
}

/** Whole seconds as four columns. A column never drops out, so the row stays as wide as it was. */
export function clockParts(seconds: number, locale: string): ClockPart[] {
  let rest = Math.max(0, Math.floor(seconds));
  return UNITS.map(([unit, length]) => {
    const n = Math.floor(rest / length);
    rest %= length;
    const word = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).formatToParts(n).find((part) => part.type === 'unit')?.value.trim() ?? '';
    return { unit, digits: unit === 'day' ? String(n) : String(n).padStart(2, '0'), word };
  });
}

/** The two largest units, short enough for a browser tab: "1d 4h". Seconds only in the last minute. */
export function clockShort(seconds: number, locale: string): string {
  let rest = Math.max(0, Math.floor(seconds));
  const parts: string[] = [];
  for (const [unit, length] of UNITS) {
    const n = Math.floor(rest / length);
    rest %= length;
    if (!parts.length && !n && unit !== 'second') continue;
    parts.push(new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(n));
    if (parts.length === 2 || unit === 'minute') break;
  }
  return parts.join(' ');
}

export type Mood = 'week' | 'night' | 'walk' | 'kettle' | 'soon';

export function waitingMood(seconds: number): Mood {
  if (seconds >= 7 * 86_400) return 'week';
  if (seconds >= 8 * 3600) return 'night';
  if (seconds >= 40 * 60) return 'walk';
  return seconds > 30 ? 'kettle' : 'soon';
}

const stamp = (at: number) => new Date(at).toISOString().replace(/[-:]|\.\d+/g, '');

/** Calendars are synced and shared, so the entry says when, and nothing about the link or the password. */
export function calendarEntry(at: number, title: string, now = Date.now(), id: string = crypto.randomUUID()): string {
  const text = title.replace(/[\\;,]/g, '\\$&').replace(/\s+/g, ' ');
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Time capsule//EN', 'BEGIN:VEVENT', `UID:${id}`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(at)}`, 'DURATION:PT15M', `SUMMARY:${text}`,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:PT0M', `DESCRIPTION:${text}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
}
