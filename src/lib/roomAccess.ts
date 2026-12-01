import { ARGON2_V3, argon2id, hkdfBytes, hkdfKey, labelSalt } from './kdf';

export type RoomScope = 'chat' | 'whiteboard';
export type RoomSecret = { token: string; channel: string; base: CryptoKey };

/**
 * One Argon2id run per join, with a salt fixed by scope and room name, then HKDF splits the result into the
 * access token the server checks and a base the message keys come from, which never leaves the browser.
 */
export async function roomSecret(password: string, name: string, scope: RoomScope): Promise<RoomSecret> {
  const base = await hkdfKey(await argon2id(password, await labelSalt(`encrypt.click:${scope}:v3:${name}`), ARGON2_V3));
  const token = hex(await hkdfBytes(base, `encrypt.click/${scope}/v3/access`));
  return { token, channel: await accessChannel(token), base };
}

function hex(bytes: Uint8Array) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }

export async function accessChannel(token: string) {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`room-access-v2:${token}`))));
}

export function safeColor(value: unknown): string {
  return typeof value === 'string' && /^(#[0-9a-fA-F]{3,8}|(?:hsl|rgb|oklch)\([\d.,% /-]+\))$/.test(value)
    ? value : 'hsl(160, 65%, 55%)';
}

const LIVE_SWEEP_MS = 5_000;

// Oldest entries are evicted instead of refusing everything once full; by then chat messages are past their age limit anyway.
// A flood can outrun that within a minute, so live control ids belong in acceptControl, which only forgets expired ones.
export class ReplayWindow {
  private seen = new Set<string>();
  private live = new Map<string, number>();
  private sweepAt = 0;
  constructor(private capacity = 50_000) {}
  accept(value: string) {
    if (this.seen.has(value)) return false;
    if (this.seen.size >= this.capacity) this.seen.delete(this.seen.values().next().value!);
    this.seen.add(value);
    return true;
  }
  /** `expiresAt` is the last moment the message still passes its age check. */
  acceptControl(id: string, expiresAt: number, now = Date.now()) {
    if (now >= this.sweepAt) {
      for (const [key, until] of this.live) if (until < now) this.live.delete(key);
      this.sweepAt = now + LIVE_SWEEP_MS;
    }
    if (!(expiresAt >= now) || this.seen.has(id) || (this.live.get(id) ?? -Infinity) >= now) return false;
    this.live.set(id, expiresAt);
    return true;
  }
}
