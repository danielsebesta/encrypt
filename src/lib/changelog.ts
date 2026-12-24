export const CHANGELOG = [
  { date: '2026-12-23', id: 'friendlier' },
  { date: '2026-12-03', id: 'signatures' },
  { date: '2026-11-28', id: 'contacts' },
  { date: '2026-11-21', id: 'look' },
  { date: '2026-11-05', id: 'offline' },
  { date: '2026-10-31', id: 'links' },
  { date: '2026-10-24', id: 'selfhost' },
] as const;

export function formatChangeDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
