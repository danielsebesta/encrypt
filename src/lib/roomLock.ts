import { isWipeInProgress } from './appWipe';

// While a room is locked, everyone who was inside holds the same random pass and can come back after a dropped
// connection or a reload. It opens nothing on its own and is worthless once the room is unlocked.
const PREFIX = 'room-lock:';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function readLockPass(channel: string, storage?: Store): string | undefined {
  try { return (storage ?? sessionStorage).getItem(PREFIX + channel) ?? undefined; } catch { return undefined; }
}

export function saveLockPass(channel: string, pass: unknown, storage?: Store): void {
  try {
    if (typeof pass === 'string' && pass && !isWipeInProgress()) (storage ?? sessionStorage).setItem(PREFIX + channel, pass);
  } catch {}
}

export function dropLockPass(channel: string, storage?: Store): void {
  try { (storage ?? sessionStorage).removeItem(PREFIX + channel); } catch {}
}
