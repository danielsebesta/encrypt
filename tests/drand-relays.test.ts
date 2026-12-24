import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRAND_CHAIN, DRAND_RELAY_HEADER, lockTimeSecret, roundAt, roundTime, unlockTimeSecret } from '../src/lib/timelock';
import { DRAND_RELAYS, fromDrand } from '../src/server/drand';
import { GET } from '../src/pages/api/drand/[...path]';

const ROUND = 1000;
const SIGNATURE = 'b44679b9a59af2ec876b1a6b1ad52ea9b1615fc3982b19576350f93447cb1125e342b73a8dd2bacbe47e4b6b63ed5e39';
const RANDOMNESS = 'fe290beca10872ef2fb164d2aa4442de4566183ec51c56ff3cd603d930e54fdd';
const OTHER_SIGNATURE = 'b75c69d0b72a5d906e854e808ba7e2accb1542ac355ae486d591aa9d43765482e26cd02df835d3546d23c4b13e0dfc92';
const GOOD = { round: ROUND, randomness: RANDOMNESS, signature: SIGNATURE };

type Answer = () => Promise<Response>;
const json = (value: unknown): Answer => async () => new Response(JSON.stringify(value), { headers: { 'Cache-Control': 'public, max-age=604800, immutable' } });
const status = (code: number): Answer => async () => new Response('', { status: code });

const relays = (...answers: Answer[]) => {
  const asked: string[] = [];
  const get = async (url: string) => {
    asked.push(url);
    return (answers[DRAND_RELAYS.indexOf(new URL(url).origin as typeof DRAND_RELAYS[number])] ?? json(GOOD))();
  };
  return { asked, get };
};

const plausible = (relay: number) => ({ status: 200, body: JSON.stringify(GOOD), relay });

test('an outage of one drand relay moves on to the next one', async () => {
  const { asked, get } = relays(async () => { throw new Error('timeout'); }, status(525));
  assert.deepEqual(await fromDrand(ROUND, 0, get), plausible(2));
  assert.deepEqual(asked, DRAND_RELAYS.slice(0, 3).map(origin => `${origin}/${DRAND_CHAIN.chainHash}/public/${ROUND}`));
});

test('a refusal of a round that is already due moves on, and is reported when nobody has it', async () => {
  for (const code of [404, 425]) {
    const { asked, get } = relays(status(code));
    assert.deepEqual(await fromDrand(ROUND, 0, get), plausible(1));
    assert.equal(asked.length, 2);
  }
  const { asked, get } = relays(status(404), status(404), status(500), status(404));
  assert.deepEqual(await fromDrand(ROUND, 0, get), { status: 404 });
  assert.equal(asked.length, 4);
});

test('a refusal of a round that is not due yet is final', async () => {
  const { asked, get } = relays(status(404));
  assert.deepEqual(await fromDrand(roundAt(Date.now()) + 100, 0, get), { status: 404 });
  assert.equal(asked.length, 1);
});

test('an answer that is not the beacon of the round counts as an outage', async () => {
  for (const body of ['', '<html>', '{}', '[]', 'null', JSON.stringify({ ...GOOD, round: 123 }), JSON.stringify({ ...GOOD, signature: undefined }), JSON.stringify({ ...GOOD, signature: 'zz' }), JSON.stringify({ round: ROUND, public_key: 'x' })]) {
    const { get } = relays(async () => new Response(body));
    assert.deepEqual(await fromDrand(ROUND, 0, get), plausible(1), body);
  }
});

test('only the round, its signature and the randomness made from it are passed on', async () => {
  for (const extra of [{ randomness: undefined }, { randomness: 'ab' }, { previous_signature: OTHER_SIGNATURE }]) {
    const { get } = relays(json({ ...GOOD, ...extra }));
    assert.deepEqual(await fromDrand(ROUND, 0, get), plausible(0));
  }
});

test('no relay at all is reported, not thrown', async () => {
  const get = async () => { throw new Error('offline'); };
  assert.equal(await fromDrand(ROUND, 0, get), null);
  assert.equal(await fromDrand(ROUND, DRAND_RELAYS.length, relays().get), null);
});

async function throughProxy<T>(answers: Answer[], run: (asked: string[], requested: string[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const { asked, get } = relays(...answers);
  const requested: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const address = String(input);
    if (!address.startsWith('/')) return get(address);
    requested.push(address);
    const url = new URL(address, 'https://self.example');
    return GET({ params: { path: url.pathname.slice('/api/drand/'.length) }, url } as any);
  }) as typeof fetch;
  try { return await run(asked, requested); } finally { globalThis.fetch = original; }
}

test('the proxy serves numbered rounds of the one chain and nothing else', async () => {
  const chain = DRAND_CHAIN.chainHash;
  await throughProxy([], async (asked) => {
    for (const path of [`${chain}/info`, `${chain}/public/latest`, `${chain}/public/0`, `${chain}/public/1/x`, 'public/1000', 'info', '', `${'a'.repeat(64)}/public/1000`, `${chain}/public/1000?from=5`, `${chain}/public/1000?from=-1`]) {
      assert.equal((await fetch(`/api/drand/${path}`)).status, 400, path);
    }
    assert.equal(asked.length, 0);
    const res = await fetch(`/api/drand/${chain}/public/1000?from=2`);
    assert.deepEqual([res.status, res.headers.get('Cache-Control'), res.headers.get(DRAND_RELAY_HEADER), await res.json()], [200, 'no-store', '2', GOOD]);
  });
});

test('a time lock opens as long as one relay is honest', async () => {
  const forged = json({ ...GOOD, signature: OTHER_SIGNATURE });
  await throughProxy([forged, status(404), forged], async (asked, requested) => {
    const { secret, lock } = await lockTimeSecret(roundTime(ROUND));
    assert.equal(lock.round, ROUND);
    assert.equal(requested.length, 0, 'locking needs nothing from a relay');
    assert.deepEqual(await unlockTimeSecret(lock), secret);
    assert.deepEqual(requested.map(url => url.slice(url.indexOf('?'))), ['?from=0', '?from=1', '?from=3']);
    assert.equal(asked.length, 4);
  });
  for (const answers of [[forged, forged, forged, forged], [forged, status(404), status(404), status(404)]]) {
    await throughProxy(answers, async (asked) => {
      const { lock } = await lockTimeSecret(roundTime(ROUND));
      await assert.rejects(unlockTimeSecret(lock), /beacon/);
      assert.equal(asked.length, 4);
    });
  }
});
