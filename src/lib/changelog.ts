import { linkedParts } from './aboutLinks';

type Change = { date: string; id: string; href?: string };

/** `href` leads to the thing an entry announces; its label is `changelog.<id>.link`. */
export const CHANGELOG: readonly Change[] = [
  { date: '2026-12-23', id: 'friendlier', href: '/chat' },
  { date: '2026-12-03', id: 'signatures', href: '/security#chat' },
  { date: '2026-11-28', id: 'contacts', href: '/keys' },
  { date: '2026-11-21', id: 'look' },
  { date: '2026-11-05', id: 'offline', href: '/install' },
  { date: '2026-10-31', id: 'links', href: '/share' },
  { date: '2026-10-24', id: 'selfhost', href: linkedParts('[docs](selfhost)')[0].href },
];

export function formatChangeDate(date: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
}
