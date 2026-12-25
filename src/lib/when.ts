const STEPS = [['day', 86_400], ['hour', 3600], ['minute', 60], ['second', 1]] as const;

/** "Saturday 26 December, 8:00" in the language of the page. The year is written only when it is another one. The short one never breaks across lines. */
export function formatMoment(at: number, locale: string, now = Date.now(), style: 'long' | 'short' = 'long'): string {
  const date = new Date(at);
  const year = date.getFullYear() === new Date(now).getFullYear() ? undefined : ('numeric' as const);
  const text = new Intl.DateTimeFormat(locale, {
    ...(style === 'long' ? { weekday: 'long', month: 'long' } : { month: 'short' }),
    day: 'numeric',
    year,
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
  return style === 'short' ? text.replaceAll(' ', '\u00a0') : text;
}

/** "in 1 day 4 hours". Anything past keeps one unit, because "ago" stands after the number in some languages. */
export function formatDistance(at: number, locale: string, now = Date.now()): string {
  const seconds = Math.round((at - now) / 1000);
  const size = Math.abs(seconds);
  const index = Math.max(0, STEPS.findIndex(([, length]) => size >= length));
  const [unit, length] = size ? STEPS[index] : STEPS[3];
  const whole = Math.floor(size / length);
  const first = new Intl.RelativeTimeFormat(locale, { numeric: 'always' }).format(seconds < 0 ? -whole : whole, unit);
  const next = STEPS[index + 1];
  const rest = seconds > 0 && next && next[0] !== 'second' ? Math.floor((size % length) / next[1]) : 0;
  return rest ? `${first} ${new Intl.NumberFormat(locale, { style: 'unit', unit: next[0], unitDisplay: 'long' }).format(rest)}` : first;
}
