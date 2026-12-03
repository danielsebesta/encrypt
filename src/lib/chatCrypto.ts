import { hkdfAesKey, hkdfBytes } from './kdf';
import { trimTrailing } from './trailing';

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * The message key comes from the room secret's HKDF base with the room mode (live, or how long messages last) bound in,
 * so a server that reports a different mode only gets clients that cannot read the room, never a quiet downgrade.
 */
export function roomMessageKey(base: CryptoKey, mode: string): Promise<CryptoKey> {
  return hkdfAesKey(base, `encrypt.click/chat/v3/messages:${mode}`);
}

export function roomForwardSecret(base: CryptoKey, mode: string): Promise<Uint8Array> {
  return hkdfBytes(base, `encrypt.click/chat/v3/forward-secrecy:${mode}`);
}

export async function forwardLocalKey(secret: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', bytesToArrayBuffer(secret), 'HKDF', false, ['deriveKey']);
  return hkdfAesKey(base, 'encrypt.click/chat/local-history/v1');
}

const localContext = (id: string) => new TextEncoder().encode(`encrypt.click/chat/local-history/v1\n${id}`);

export async function sealLocal(key: CryptoKey, id: string, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: bytesToArrayBuffer(iv), additionalData: bytesToArrayBuffer(localContext(id)) }, key, bytesToArrayBuffer(new TextEncoder().encode(text)));
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(iv);
  out.set(new Uint8Array(sealed), 12);
  return arrayToB64url(out);
}

export async function openLocal(key: CryptoKey, id: string, sealed: string): Promise<string | null> {
  try {
    const data = b64urlToArray(sealed);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytesToArrayBuffer(data.slice(0, 12)), additionalData: bytesToArrayBuffer(localContext(id)) }, key, bytesToArrayBuffer(data.slice(12)));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

const SAFETY_EMOJI = [
  '🐶', '🐱', '🦁', '🦊', '🐸', '🐵', '🦄', '🐼',
  '🐨', '🐯', '🐷', '🐮', '🐔', '🐧', '🐦', '🐤',
  '🦆', '🦅', '🦉', '🦇', '🐺', '🐗', '🐴', '🐰',
  '🐝', '🐛', '🦋', '🐌', '🐞', '🐜', '🦗', '🕷',
  '🐢', '🐍', '🦎', '🦖', '🐙', '🦑', '🦐', '🦞',
  '🦀', '🐡', '🐠', '🐟', '🐬', '🐳', '🦈', '🐊',
  '🌹', '🌻', '🌈', '⭐', '🌙', '☀️', '⚡', '🔥',
  '🍎', '🍋', '🍇', '⚽', '🎸', '🎯', '🚀', '🔑',
] as const;

const KEY_EMOJI = 14;
const GROUP_EMOJI = 7;

// Each key gets its own 84-bit emoji fingerprint, so matching a safety number means finding a second preimage of both.
async function keyEmoji(publicKey: string): Promise<string[]> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', new TextEncoder().encode(`encrypt.click:safety-v5:${publicKey}`)));
  return Array.from(digest.subarray(0, KEY_EMOJI), (byte) => SAFETY_EMOJI[byte % SAFETY_EMOJI.length]!);
}

const groups = (emoji: string[]) => [emoji.slice(0, GROUP_EMOJI).join(''), emoji.slice(GROUP_EMOJI).join('')];

/** Both keys' fingerprints in sorted key order, so the two screens show the same four groups. */
export async function safetyNumber(a: string, b: string): Promise<string> {
  const codes = await Promise.all([a, b].sort().map(keyEmoji));
  return codes.flatMap(groups).join(' ');
}

/** The first group of a key's own fingerprint: a label that tells members apart, not a check of who they are. */
export async function keyCode(publicKey: string): Promise<string> {
  return (await keyEmoji(publicKey)).slice(0, GROUP_EMOJI).join('');
}

export async function importRoomKey(b64Key: string): Promise<CryptoKey> {
  const raw = b64urlToArray(b64Key);
  if (raw.length !== 32) throw new Error('Invalid room key');
  return crypto.subtle.importKey(
    'raw', bytesToArrayBuffer(raw), { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

export async function encryptMessage(key: CryptoKey, plaintext: string): Promise<string> {
  const enc = new TextEncoder();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: bytesToArrayBuffer(iv) },
    key,
    bytesToArrayBuffer(enc.encode(plaintext))
  );
  // [iv(12) | ciphertext]
  const combined = new Uint8Array(12 + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), 12);
  return arrayToB64url(combined);
}

export async function decryptMessage(key: CryptoKey, payload: string): Promise<string> {
  const data = b64urlToArray(payload);
  const iv = data.slice(0, 12);
  const ciphertext = data.slice(12);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytesToArrayBuffer(iv) },
    key,
    bytesToArrayBuffer(ciphertext)
  );
  return new TextDecoder().decode(plaintext);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;

  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(',')}}`;
}

export function arrayToB64url(arr: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < arr.length; i++) binary += String.fromCharCode(arr[i]);
  return trimTrailing(btoa(binary).replace(/\+/g, '-').replace(/\//g, '_'), '=');
}

export function b64urlToArray(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(str.length / 4) * 4, '=');
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
