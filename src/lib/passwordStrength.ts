import { MIN_PASSWORD_BITS, passwordBits } from './chatRoomSettings';

export const STRENGTH_LEVELS = 6;
const FROM_BITS = [0.35, 0.7, 1, 1.25, 1.6].map((share) => share * MIN_PASSWORD_BITS);

/** 1 to 6. A password the form would refuse never gets past 3, however random it looks. */
export function strengthLevel(password: string, refused: boolean): number {
  const bits = passwordBits(password);
  const level = 1 + FROM_BITS.filter((from) => bits >= from).length;
  return refused ? Math.min(3, level) : level;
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
