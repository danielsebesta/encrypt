import { fetchNoRedirect, readLimited } from '../lib/httpLimits';
import { DRAND_CHAIN, roundTime } from '../lib/timelock';

export const DRAND_RELAYS = ['https://drand.cloudflare.com', 'https://api2.drand.sh', 'https://api3.drand.sh', 'https://api.drand.sh'] as const;
const RELAY_TIMEOUT_MS = 2500;
const MAX_ANSWER_BYTES = 8192;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type DrandAnswer = { status: 200; body: string; relay: number } | { status: 404 | 425 };

async function beaconOf(value: any, round: number): Promise<string | null> {
  if (value?.round !== round || typeof value.signature !== 'string' || !/^[0-9a-f]{96}$/.test(value.signature)) return null;
  const signature = Uint8Array.from(value.signature.match(/../g)!, (byte: string) => parseInt(byte, 16));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', signature));
  const randomness = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return JSON.stringify({ round, randomness, signature: value.signature });
}

/**
 * The first plausible beacon from the relays at `from` and after it. The pairing check would cost every request
 * tens of milliseconds of CPU, so the browser does it and asks again past `relay` when the signature is wrong.
 * A refusal is final only for a round that is not due yet.
 */
export async function fromDrand(round: number, from = 0, get: Fetch = fetchNoRedirect): Promise<DrandAnswer | null> {
  let refused: DrandAnswer | null = null;
  for (let relay = from; relay < DRAND_RELAYS.length; relay++) {
    try {
      const res = await get(`${DRAND_RELAYS[relay]}/${DRAND_CHAIN.chainHash}/public/${round}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(RELAY_TIMEOUT_MS) });
      if (!res.ok) {
        void res.body?.cancel().catch(() => {});
        if (res.status !== 404 && res.status !== 425) continue;
        refused = { status: res.status };
        if (roundTime(round) > Date.now()) return refused;
        continue;
      }
      const body = await beaconOf(JSON.parse(new TextDecoder().decode(await readLimited(res, MAX_ANSWER_BYTES))), round);
      if (body) return { status: 200, body, relay };
    } catch {}
  }
  return refused;
}
