export const MAX_TRANSFER_BYTES = 50 * 1024 * 1024;
export const MAX_SINGLE_UPLOAD_BYTES = 128 * 1024 * 1024;
export const MAX_LEGACY_CHUNKED_PLAIN_BYTES = 512 * 1024 * 1024;
export const CHUNK_PLAIN_BYTES = 4 * 1024 * 1024;
export const CHUNK_CIPHER_OVERHEAD = 12 + 16;
export const MAX_FIRST_PARTY_BYTES = MAX_SINGLE_UPLOAD_BYTES + 1024 * 1024;
export const FIRST_PARTY_ENVELOPE_LIMIT = MAX_FIRST_PARTY_BYTES - 4;
export const SEND_ENVELOPE_LIMIT = MAX_TRANSFER_BYTES - 64 * 1024;
export const SLOW_TRANSFER_TIMEOUT_MS = 120_000;

const AMBIGUOUS_PATH = /[\x00-\x1f\x7f\\]|\/\.{1,2}(?:\/|$)/;

// One IPv6 host usually owns a whole /64, so per-address budgets would let it rotate addresses freely.
export function clientPrefix(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// Astro routes on the repeatedly decoded path, so the guards must see the same path or /%61pi/ would slip past them.
// Writing a decoded path back into a URL turns backslashes into slashes, drops tabs and newlines and resolves dot
// segments, so a path holding any of those, or still encoded after ten rounds, is refused instead of guessed.
export function routingPath(pathname: string): string | null {
  let path = pathname;
  for (let i = 0; i < 10; i++) {
    let decoded: string;
    try { decoded = decodeURI(path); } catch { return null; }
    if (decoded === path) return AMBIGUOUS_PATH.test(path) ? null : path.replace(/\/{2,}/g, '/');
    path = decoded;
  }
  return null;
}

export async function readLimited(source: Request | Response, limit: number, timeoutMs = 30_000): Promise<Uint8Array> {
  const declared = Number(source.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await source.body?.cancel();
    throw new Error('Body too large');
  }
  if (!source.body) return new Uint8Array();
  const reader = source.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let expired = false;
  const timer = setTimeout(() => { expired = true; void reader.cancel(); }, timeoutMs);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (expired) throw new Error('Body timeout');
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error('Body too large');
      chunks.push(value);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    return result;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { clearTimeout(timer); reader.releaseLock(); }
}

const BODY_BLOCK_BYTES = 256 * 1024;

/** `graceMs` bounds each stall, `holdMs` is how long the bytes received so far may take, `timeoutMs` bounds the whole body. */
export type BodyPace = { timeoutMs: number; graceMs: number; holdMs: number; minBytesPerMs: number };

/**
 * Collects a body of at most `size` bytes in blocks that are allocated as it arrives, so it never exists twice.
 * The pace asked for grows with what is already held, and a fast start saves up no more than `graceMs`: whoever keeps
 * memory taken has to go on sending in proportion to it, while a small body may be slow.
 * `onChunk` runs before each chunk is stored, with the bytes that have to be allocated for it, and may wait or throw.
 */
export async function readBlocks(source: Request, size: number, pace: BodyPace, onChunk: (newBytes: number) => Promise<void>): Promise<Uint8Array[]> {
  if (!source.body) return [];
  const reader = source.body.getReader();
  const blocks: Uint8Array[] = [];
  let received = 0;
  let allocated = 0;
  let expired = false;
  const expire = () => { expired = true; void reader.cancel().catch(() => {}); };
  const timer = setTimeout(expire, pace.timeoutMs);
  let stall: ReturnType<typeof setTimeout> | undefined;
  let due = Date.now() + pace.graceMs;
  try {
    for (;;) {
      stall = setTimeout(expire, Math.max(0, due - Date.now()));
      const { done, value } = await reader.read();
      clearTimeout(stall);
      if (expired) throw new Error('Body timeout');
      if (done) break;
      if (received + value.length > size) throw new Error('Body too large');
      const missing = received + value.length - allocated;
      const grown = missing > 0 ? Math.min(size - allocated, Math.ceil(missing / BODY_BLOCK_BYTES) * BODY_BLOCK_BYTES) : 0;
      const arrived = Date.now();
      due = Math.min(arrived + pace.graceMs, due + value.length / Math.max(pace.minBytesPerMs, (received + value.length) / pace.holdMs));
      await onChunk(grown);
      due += Date.now() - arrived;
      for (let left = grown; left > 0; left -= BODY_BLOCK_BYTES) blocks.push(new Uint8Array(Math.min(left, BODY_BLOCK_BYTES)));
      allocated += grown;
      for (let offset = 0; offset < value.length;) {
        const at = received % BODY_BLOCK_BYTES;
        const part = value.subarray(offset, offset + BODY_BLOCK_BYTES - at);
        blocks[Math.floor(received / BODY_BLOCK_BYTES)].set(part, at);
        offset += part.length;
        received += part.length;
      }
    }
    const full = Math.floor(received / BODY_BLOCK_BYTES);
    return blocks.slice(0, Math.ceil(received / BODY_BLOCK_BYTES)).map((block, i) => i < full ? block : block.subarray(0, received % BODY_BLOCK_BYTES));
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { clearTimeout(timer); clearTimeout(stall); reader.releaseLock(); }
}

export async function readJsonLimited(source: Request | Response, limit = 16384): Promise<any> {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await readLimited(source, limit, 10_000)));
}

export async function fetchNoRedirect(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(input, { ...init, redirect: 'manual' });
  if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {});
    throw new TypeError('Unexpected redirect');
  }
  return res;
}
