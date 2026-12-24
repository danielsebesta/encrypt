import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRAND_RELAYS, fromDrand } from '../src/server/drand';

const relay = (answers: Record<string, () => Promise<Response>>) => {
  const asked: string[] = [];
  const get = async (url: string) => {
    const { origin } = new URL(url);
    asked.push(origin);
    return answers[origin]?.() ?? new Response('{"round":1}');
  };
  return { asked, get };
};

test('an outage of one drand relay moves on to the next one', async () => {
  const [first, second, third] = DRAND_RELAYS;
  const { asked, get } = relay({ [first]: async () => { throw new Error('timeout'); }, [second]: async () => new Response('origin down', { status: 525 }) });
  assert.equal((await fromDrand('abc/public/1', get))?.status, 200);
  assert.deepEqual(asked, [first, second, third]);
});

test('an empty or broken 200 counts as an outage and is never cached', async () => {
  const immutable = { headers: { 'Cache-Control': 'public, max-age=604800, immutable' } };
  const { asked, get } = relay({ [DRAND_RELAYS[0]]: async () => new Response('', immutable), [DRAND_RELAYS[1]]: async () => new Response('<html>', immutable) });
  assert.deepEqual(await fromDrand('abc/public/1', get), { status: 200, body: '{"round":1}', cacheControl: 'public, max-age=2' });
  assert.equal(asked.length, 3);
});

test('a round that is not out yet is passed on without asking everyone', async () => {
  const { asked, get } = relay({ [DRAND_RELAYS[0]]: async () => new Response('', { status: 404 }) });
  assert.equal((await fromDrand('abc/public/9', get))?.status, 404);
  assert.equal(asked.length, 1);
});

test('no relay at all is reported, not thrown', async () => {
  const get = async () => { throw new Error('offline'); };
  assert.equal(await fromDrand('abc/info', get), null);
});
