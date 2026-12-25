import { MIN_PASSWORD_BITS, MIN_PASSWORD_LENGTH, checkRoomPassword, passwordBits } from './chatRoomSettings';

export const STRENGTH_LEVELS = 6;
const FROM_BITS = [0.35, 0.7, 1, 1.25, 1.6].map((share) => share * MIN_PASSWORD_BITS);

/** 1 to 6. A password the form would refuse never gets past 3, however random it looks. */
export function strengthLevel(password: string, refused: boolean): number {
  const bits = passwordBits(password);
  const level = 1 + FROM_BITS.filter((from) => bits >= from).length;
  return refused ? Math.min(3, level) : level;
}

const BITS_PER_WORD = 12;
const KINDS = [['number', /\p{N}/u], ['upper', /\p{Lu}/u], ['lower', /\p{Ll}/u], ['symbol', /[^\p{L}\p{N}\s]/u]] as const;

export type StrengthStep = { kind: 'chars' | 'words'; n: number } | { kind: (typeof KINDS)[number][0] };

/** The one thing that would raise the strength next, or null when there is nothing left worth asking for. */
export function strengthStep(password: string): StrengthStep | null {
  const value = password.trim();
  if (value.length < MIN_PASSWORD_LENGTH) return { kind: 'chars', n: MIN_PASSWORD_LENGTH - value.length };
  const missing = KINDS.find(([, re]) => !re.test(value));
  if (!checkRoomPassword(value, '').variety && missing) return { kind: missing[0] };
  const short = FROM_BITS[3] - passwordBits(value);
  return short > 0 ? { kind: 'words', n: Math.ceil(short / BITS_PER_WORD) } : null;
}

const KEY = 'encrypt-ignore-password-rules';

export function rulesIgnored(): boolean {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
}

export function ignoreRules(on: boolean): void {
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {}
}
