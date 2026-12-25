import { REPO_URL } from './repo';
import { siteHello } from './siteBrand';

export type LinkedPart = { text: string; href?: string; code?: true };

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

/** Folders and files of the source that a text names, opened in the repository. */
const SOURCES: Record<string, string> = {
  'workers/shortener': `${REPO_URL}/tree/main/workers/shortener`,
  'package.json': `${REPO_URL}/blob/main/package.json`,
};

const PIECE = /\[([^\]]+)\]\((\w+)\)|`([^`]+)`|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Splits copy into parts: `[label](name)` and mail addresses are links, a name without a link stays plain text, `code` is code. */
export function linkedParts(copy: string): LinkedPart[] {
  const parts: LinkedPart[] = [];
  let from = 0;
  for (const match of copy.matchAll(PIECE)) {
    const [whole, label, name, code] = match;
    if (match.index > from) parts.push({ text: copy.slice(from, match.index) });
    if (label) parts.push({ text: label, href: LINKS[name]?.() });
    else if (code) parts.push({ text: code, href: SOURCES[code], code: true });
    else parts.push({ text: whole, href: `mailto:${whole}` });
    from = match.index + whole.length;
  }
  if (from < copy.length) parts.push({ text: copy.slice(from) });
  return parts;
}
