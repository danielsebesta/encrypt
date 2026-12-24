import { fetchNoRedirect, readLimited } from '../lib/httpLimits';

// The browser verifies every beacon against the chain's public key, so any public relay can answer.
export const DRAND_RELAYS = ['https://drand.cloudflare.com', 'https://api2.drand.sh', 'https://api3.drand.sh', 'https://api.drand.sh'] as const;
const RELAY_TIMEOUT_MS = 2500;
const MAX_ANSWER_BYTES = 8192;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type DrandAnswer = { status: number; body: string; cacheControl: string };

/**
 * The first usable answer. A round that is not out yet is one too. An outage is not, and neither is the empty 200
 * a relay may serve for a fresh round and mark as cacheable for a week.
 */
export async function fromDrand(path: string, get: Fetch = fetchNoRedirect): Promise<DrandAnswer | null> {
  for (const relay of DRAND_RELAYS) {
    try {
      const res = await get(`${relay}/${path}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
      if (res.status === 404 || res.status === 425) {
        await res.body?.cancel();
        return { status: res.status, body: '', cacheControl: 'no-store' };
      }
      if (!res.ok) {
        await res.body?.cancel();
        continue;
      }
      const body = new TextDecoder().decode(await readLimited(res, MAX_ANSWER_BYTES));
      const value: unknown = JSON.parse(body);
      if (value && typeof value === 'object') return { status: 200, body, cacheControl: res.headers.get('Cache-Control') ?? 'public, max-age=2' };
    } catch {}
  }
  return null;
}
