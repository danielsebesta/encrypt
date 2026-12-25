export type MessagePart = { text: string; href?: string };

const MAX_URL = 2048;
const ADDRESS = /https?:\/\/[^\s<>"“”„«»]+/gi;
const TRAILING = '.,;:!?…\'’*_';
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** The end of a sentence is not part of the address, a bracket is only when it was opened inside it. */
function trimAddress(raw: string): string {
  const left: Record<string, number> = {};
  for (const char of raw) left[char] = (left[char] ?? 0) + 1;
  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1];
    const open = PAIRS[last];
    if (!TRAILING.includes(last) && !(open && left[last] > (left[open] ?? 0))) break;
    left[last]--;
    end--;
  }
  return raw.slice(0, end);
}

/** `https://bank.example@evil.example` shows one name and opens another, so an address with a user in it stays text. */
function safeHref(address: string): string | undefined {
  try {
    const url = new URL(address);
    return /^https?:$/.test(url.protocol) && url.hostname && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** Splits a message into words and web addresses. Joined together, the parts are exactly the message. */
export function splitLinks(message: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let at = 0;
  for (const match of message.matchAll(ADDRESS)) {
    if (match[0].length > MAX_URL) continue;
    const address = trimAddress(match[0]);
    const href = safeHref(address);
    if (!href) continue;
    if (match.index > at) parts.push({ text: message.slice(at, match.index) });
    parts.push({ text: address, href });
    at = match.index + address.length;
  }
  if (at < message.length) parts.push({ text: message.slice(at) });
  return parts;
}

/** A password, a key, a code: one piece without spaces that is not a plain word or an address. */
export function isSecretValue(message: string): boolean {
  const value = message.trim();
  let end = value.length;
  while (end && '.,!?…'.includes(value[end - 1])) end--;
  return value.length > 0 && !/\s/.test(value) && !/^https?:\/\//i.test(value) && /[^\p{L}\p{M}]/u.test(value.slice(0, end)) && /[\p{L}\p{N}]/u.test(value);
}
