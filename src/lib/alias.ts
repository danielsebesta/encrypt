import { t } from './t';
import { identiconBackground } from './identicon';

export type Alias = { a: number; n: number; h: number };

export const ALIAS_WORDS = 20;
const STORAGE_PREFIX = 'encrypt.click:alias:';

export function newAlias(): Alias {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return { a: bytes[0] % ALIAS_WORDS, n: bytes[1] % ALIAS_WORDS, h: ((bytes[2] << 8) | bytes[3]) % 360 };
}

export function parseAlias(value: unknown): Alias | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const [a, n, h] = value;
  if (![a, n, h].every((x) => Number.isInteger(x) && x >= 0)) return null;
  if (a >= ALIAS_WORDS || n >= ALIAS_WORDS || h >= 360) return null;
  return { a, n, h };
}

export function aliasWire(alias: Alias): [number, number, number] {
  return [alias.a, alias.n, alias.h];
}

export function aliasKey(alias: Alias): string {
  return `${alias.a}-${alias.n}-${alias.h}`;
}

export function aliasName(dict: Record<string, string>, alias: Alias): string {
  const animal = t(dict, `chat.alias.animal.${alias.n}`);
  const feminine = dict[`chat.alias.animal.${alias.n}.g`] === 'f';
  const adj = (feminine && dict[`chat.alias.adj.${alias.a}.f`]) || t(dict, `chat.alias.adj.${alias.a}`);
  return (dict['chat.alias.format'] || '{adj} {animal}').replace('{adj}', adj).replace('{animal}', animal);
}

export function aliasColor(alias: Alias): string {
  return `hsl(${alias.h}, 65%, 50%)`;
}

export function aliasGradient(alias: Alias, name: string): string {
  return gradientFor(alias, name);
}

export function gradientFor(alias: Alias | undefined, name: string): string {
  return identiconBackground(alias ? `${aliasKey(alias)}:${name}` : name);
}

export const NICKNAME_RE = /^[A-Za-z0-9_-]{1,24}$/;
const NICKNAME_PREFIX = 'encrypt.click:nick:';

export function parseNickname(value: unknown): string | null {
  return typeof value === 'string' && NICKNAME_RE.test(value) ? value : null;
}

const PLAIN: Record<string, string> = { ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ø: 'o', Ø: 'O', ß: 'ss', æ: 'ae', Æ: 'AE' };

function plainLetters(input: string): string {
  return input.replace(/[łŁđĐøØßæÆ]/g, (char) => PLAIN[char]).normalize('NFKD');
}

/** Turns what someone types into a valid nickname: accents go, spaces become hyphens. */
export function cleanNickname(input: string): string {
  return plainLetters(input).replace(/\s+/g, '-').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
}

/** Folds case, accents, spacing and the usual l/I/1, o/0, rn/m, vv/w swaps so a near-identical name cannot borrow someone's trust. */
export function lookalike(name: string): string {
  return plainLetters(name).replace(/[^\p{L}\p{N}|]/gu, '').toLowerCase()
    .replace(/[i1|]/g, 'l').replace(/0/g, 'o').replace(/5/g, 's').replace(/rn/g, 'm').replace(/w/g, 'vv');
}

/** Trust and presence are tracked per label; the prefix keeps a nickname such as 1-2-3 apart from an alias key. */
export function nicknameKey(nick: string): string {
  return `nick:${nick.toLowerCase()}`;
}

export type RoomLabel = { alias: Alias; nick: string | null };

function readLabel(storage: Storage, aliasKey: string, nickKey: string): RoomLabel | null {
  const alias = parseAlias(JSON.parse(storage.getItem(aliasKey) || 'null'));
  return alias && { alias, nick: parseNickname(storage.getItem(nickKey)) };
}

/** `scope` names the room by its password-derived channel: a room with the same name and another password is another group. */
export function saveLabel(scope: string, label: RoomLabel): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${scope}`, JSON.stringify(aliasWire(label.alias)));
    if (label.nick) localStorage.setItem(`${NICKNAME_PREFIX}${scope}`, label.nick);
    else localStorage.removeItem(`${NICKNAME_PREFIX}${scope}`);
  } catch {}
}

export function loadLabel(scope: string, chosen: RoomLabel | null = null): RoomLabel {
  if (!chosen) {
    try {
      const stored = readLabel(localStorage, `${STORAGE_PREFIX}${scope}`, `${NICKNAME_PREFIX}${scope}`);
      if (stored) return stored;
    } catch {}
  }
  const label = chosen ?? { alias: newAlias(), nick: null };
  saveLabel(scope, label);
  return label;
}

const CHOSEN_ALIAS_PREFIX = 'encrypt.click:chat-alias:';
const CHOSEN_NICKNAME_PREFIX = 'encrypt.click:chat-nick:';

/** A create form leaves the chosen label for the room it opens next, which takes it once and keeps it under its own channel. */
export function saveAlias(room: string, alias: Alias): void {
  try {
    sessionStorage.setItem(`${CHOSEN_ALIAS_PREFIX}${room}`, JSON.stringify(aliasWire(alias)));
  } catch {}
}

export function saveNickname(room: string, nick: string | null): void {
  try {
    if (nick) sessionStorage.setItem(`${CHOSEN_NICKNAME_PREFIX}${room}`, nick);
    else sessionStorage.removeItem(`${CHOSEN_NICKNAME_PREFIX}${room}`);
  } catch {}
}

export function takeChosenLabel(room: string): RoomLabel | null {
  try {
    const keys = [`${CHOSEN_ALIAS_PREFIX}${room}`, `${CHOSEN_NICKNAME_PREFIX}${room}`] as const;
    const label = readLabel(sessionStorage, ...keys);
    for (const key of keys) sessionStorage.removeItem(key);
    return label;
  } catch {
    return null;
  }
}
