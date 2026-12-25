/** Reads `key.one`, `.few`, `.many` or `.other`, whichever the language uses for this number. */
export function plural(dict: Record<string, string>, locale: string, key: string, n: number): string {
  const text = dict[`${key}.${new Intl.PluralRules(locale).select(n)}`] ?? dict[`${key}.other`] ?? key;
  return text.replace('{n}', new Intl.NumberFormat(locale).format(n));
}

/** The language of the page a component runs on, for the few places that are not handed one. */
export function pageLocale(): string {
  return (typeof document !== 'undefined' && document.documentElement.lang) || 'en';
}
