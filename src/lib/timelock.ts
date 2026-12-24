// drand quicknet through this site's /api/drand proxy. Every parameter is fixed here and never fetched, because tlock
// picks its encryption variant from the chain info, and the browser verifies each beacon against the public key.
export const DRAND_CHAIN = {
  period: 3,
  genesis: 1692803367,
  publicKey: '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a',
  chainHash: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971',
  groupHash: 'f477d5c89f21a17c863a7f937c6a6d15859414d2be09cd448d4279af331c5d3e',
  schemeID: 'bls-unchained-g1-rfc9380',
} as const;

const PROXY_CHAIN_URL = `/api/drand/${DRAND_CHAIN.chainHash}`;
/** Which relay an answer came from, so a forged beacon can be skipped. */
export const DRAND_RELAY_HEADER = 'X-Drand-Relay';
export const TIME_SECRET_BYTES = 32;

export function roundAt(timeMs: number): number {
  return Math.floor((timeMs - DRAND_CHAIN.genesis * 1000) / (DRAND_CHAIN.period * 1000)) + 1;
}

export function roundTime(round: number): number {
  return (DRAND_CHAIN.genesis + (round - 1) * DRAND_CHAIN.period) * 1000;
}

type ChainClient = import('drand-client').ChainClient;
type RandomnessBeacon = import('drand-client').RandomnessBeacon;
type FetchBeacon = typeof import('drand-client').fetchBeacon;

type TlockApi = {
  timelockEncrypt: typeof import('tlock-js').timelockEncrypt;
  timelockDecrypt: typeof import('tlock-js').timelockDecrypt;
  Buffer: typeof import('tlock-js').Buffer;
  client: ChainClient;
};

const CHAIN_INFO = {
  public_key: DRAND_CHAIN.publicKey, period: DRAND_CHAIN.period, genesis_time: DRAND_CHAIN.genesis, hash: DRAND_CHAIN.chainHash,
  groupHash: DRAND_CHAIN.groupHash, schemeID: DRAND_CHAIN.schemeID, metadata: { beaconID: 'quicknet' },
};

const chainClient = (get: ChainClient['get']): ChainClient => ({
  options: { disableBeaconVerification: false, noCache: false },
  latest: () => Promise.reject(new Error('Unsupported')),
  get,
  chain: () => ({ baseUrl: PROXY_CHAIN_URL, info: async () => CHAIN_INFO }),
});

async function verifiedBeacon(round: number, fetchBeacon: FetchBeacon): Promise<RandomnessBeacon> {
  for (let from = 0; ;) {
    const res = await fetch(`${PROXY_CHAIN_URL}/public/${round}?from=${from}`);
    if (!res.ok) throw new Error(`No beacon for round ${round}`);
    const beacon = await res.json() as RandomnessBeacon;
    try {
      return await fetchBeacon(chainClient(async () => beacon), round);
    } catch {
      const next = Number(res.headers.get(DRAND_RELAY_HEADER)) + 1;
      if (!(next > from)) throw new Error(`No genuine beacon for round ${round}`);
      from = next;
    }
  }
}

let tlockApi: Promise<TlockApi> | null = null;

function tlock(): Promise<TlockApi> {
  tlockApi ??= Promise.all([import('tlock-js'), import('drand-client')]).then(([{ timelockEncrypt, timelockDecrypt, Buffer }, { fetchBeacon }]) => (
    { timelockEncrypt, timelockDecrypt, Buffer, client: chainClient(round => verifiedBeacon(round, fetchBeacon)) }
  )).catch(error => { tlockApi = null; throw error; });
  return tlockApi;
}

export type TimeLock = { round: number; ciphertext: Uint8Array };

/**
 * A fresh random secret, sealed with tlock to the round of `unlockMs`. The binary age file is kept without its
 * armor, which only adds base64 and header lines.
 */
export async function lockTimeSecret(unlockMs: number): Promise<{ secret: Uint8Array; lock: TimeLock }> {
  const round = roundAt(unlockMs);
  if (round < 1) throw new Error('Unlock time before drand genesis');
  const { timelockEncrypt, Buffer, client } = await tlock();
  const secret = crypto.getRandomValues(new Uint8Array(TIME_SECRET_BYTES));
  const armored = await timelockEncrypt(round, Buffer.from(secret), client);
  const body = armored.replace(/-----(BEGIN|END) AGE ENCRYPTED FILE-----/g, '').replace(/\s+/g, '');
  return { secret, lock: { round, ciphertext: Uint8Array.from(atob(body), c => c.charCodeAt(0)) } };
}

export async function unlockTimeSecret(lock: TimeLock): Promise<Uint8Array> {
  const { timelockDecrypt, client } = await tlock();
  let binary = '';
  for (const byte of lock.ciphertext) binary += String.fromCharCode(byte);
  const secret = new Uint8Array(await timelockDecrypt(binary, client));
  if (secret.length !== TIME_SECRET_BYTES) throw new Error('Invalid time lock');
  return secret;
}
