import { REPO_URL } from './repo';
import { siteHello } from './siteBrand';

export type LinkedPart = { text: string; href?: string };

const LINKS: Record<string, () => string> = {
  author: () => 'https://sebesta.dev',
  source: () => REPO_URL,
  selfhost: () => `${REPO_URL}/blob/main/docs/self-hosting.md`,
  security: () => '/security',
  licenses: () => '/licenses',
  translate: () => `${REPO_URL}/tree/main/src/locales`,
  issues: () => `${REPO_URL}/issues`,
  discussions: () => `${REPO_URL}/discussions`,
  contact: () => `mailto:${siteHello()}`,
  maros: () => 'https://github.com/maros-o',
};

/** Splits copy written as `text [label](name)` into parts; a name without a link stays plain text. */
export function linkedParts(copy: string): LinkedPart[] {
  const parts: LinkedPart[] = [];
  let from = 0;
  for (const match of copy.matchAll(/\[([^\]]+)\]\((\w+)\)/g)) {
    if (match.index > from) parts.push({ text: copy.slice(from, match.index) });
    parts.push({ text: match[1], href: LINKS[match[2]]?.() });
    from = match.index + match[0].length;
  }
  if (from < copy.length) parts.push({ text: copy.slice(from) });
  return parts;
}
