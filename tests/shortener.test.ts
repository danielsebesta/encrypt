import { test } from 'node:test';
import assert from 'node:assert/strict';
import shortener, { SLUG_RE, MAX_TTL_SECONDS, generateSlug, isReceiveLink, type ShortenerEnv } from '../workers/shortener/src/index';
import { shortLinkTtl } from '../src/server/shortLink';
import { encodeShareKey, formatShareFragment } from '../src/lib/shareLink';
import { roundAt } from '../src/lib/timelock';

const ORIGIN = 'https://encrypt.click';
const LINK = `${ORIGIN}/u/?p=v%3D2%26x%3D1999999999%26p%3DAbc_-1`;

function fakeEnv(overrides: Partial<ShortenerEnv> = {}) {
  const store = new Map<string, { value: string; ttl?: number }>();
  let lookups = 0;
  const env: ShortenerEnv = {
    TARGET_ORIGIN: ORIGIN,
    SHORTENER_TOKEN: 'secret-token',
    URLS: {
      get: (async (key: string) => store.get(key)?.value ?? null) as never,
      put: (async (key: string, value: string, options?: { expirationTtl?: number }) => {
        store.set(key, { value, ttl: options?.expirationTtl });
      }) as never,
    },
    LOOKUPS: { limit: async () => ({ success: ++lookups <= 3 }) },
    ...overrides,
  };
  return { env, store };
}

const create = (env: ShortenerEnv, body: unknown, token = 'secret-token') =>
  shortener.fetch(new Request('https://l.encrypt.click/api/shorten', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  }), env);

test('slugs are twelve pronounceable letters and stay uniform', () => {
  const seen = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const slug = generateSlug();
    assert.match(slug, SLUG_RE);
    assert.equal(slug.length, 12);
    seen.add(slug);
  }
  assert.doesNotMatch('badokemu', SLUG_RE);
  assert.ok(seen.size > 1990);
});

test('only receive links on the target origin are accepted', () => {
  assert.equal(isReceiveLink(LINK, ORIGIN), true);
  assert.equal(isReceiveLink(`${ORIGIN}/u?p=abc`, ORIGIN), true);
  for (const bad of [
    'https://evil.test/u?p=abc', `${ORIGIN}/u?p=abc#key`, `${ORIGIN}/u?p=abc&next=x`, `${ORIGIN}/share?p=abc`,
    `${ORIGIN}/u?p=`, 'https://user:pw@encrypt.click/u?p=abc', 'https://sub.encrypt.click/u?p=abc', 'not a url',
  ]) assert.equal(isReceiveLink(bad, ORIGIN), false, bad);
});

test('creating a short link needs the token and stores it with the clamped ttl', async () => {
  const { env, store } = fakeEnv();
  assert.equal((await create(env, { url: LINK, ttl: 3600 }, 'wrong')).status, 401);
  assert.equal((await create(fakeEnv({ SHORTENER_TOKEN: undefined }).env, { url: LINK, ttl: 3600 }, '')).status, 401);
  assert.equal((await create(env, { url: 'https://evil.test/u?p=x', ttl: 3600 })).status, 400);
  assert.equal((await create(env, { url: LINK })).status, 400);

  const res = await create(env, { url: LINK, ttl: 5 });
  assert.equal(res.status, 201);
  const { short_url } = await res.json() as { short_url: string };
  const slug = new URL(short_url).pathname.slice(1);
  assert.match(slug, SLUG_RE);
  assert.deepEqual(store.get(`s:${slug}`), { value: LINK, ttl: 60 });

  await create(env, { url: LINK, ttl: 10 ** 12 });
  assert.ok([...store.values()].some((entry) => entry.ttl === MAX_TTL_SECONDS));
});

test('opening a short link redirects without caching and is rate limited', async () => {
  const { env, store } = fakeEnv();
  store.set('s:badokemufita', { value: LINK });
  const open = (path: string) => shortener.fetch(new Request(`https://l.encrypt.click${path}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env);

  const hit = await open('/badokemufita');
  assert.equal(hit.status, 302);
  assert.equal(hit.headers.get('Location')?.includes('#'), false, 'a fragment here would replace the password the browser carries over');
  assert.equal(hit.headers.get('Location'), LINK);
  assert.equal(hit.headers.get('Cache-Control'), 'no-store');
  assert.equal(hit.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(hit.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal((await open('/fumevitabodu')).status, 404);
  assert.equal((await open('/fumevita')).status, 404);
  assert.equal((await open('/api/resolve/badokemufita')).status, 404);
  assert.equal((await open('/badokemufita')).status, 302);
  assert.equal((await open('/badokemufita')).status, 429);
});

test('short links live as long as the share they point to', () => {
  const now = Date.UTC(2026, 10, 20);
  const nowSeconds = now / 1000;
  const fragment = (link: Parameters<typeof formatShareFragment>[0]) => formatShareFragment(link);
  assert.equal(shortLinkTtl(fragment({ payload: 'abc', expires: nowSeconds + 3600 }), now), 3600);
  assert.equal(shortLinkTtl(fragment({ payload: 'abc', expires: nowSeconds - 1 }), now), null);
  assert.equal(shortLinkTtl('abc', now), 7 * 86400);
  const round = roundAt(now + 3 * 86400 * 1000);
  const ttl = shortLinkTtl(fragment({ payload: 'abc', lock: { round, ciphertext: new Uint8Array([1]) } }), now)!;
  assert.ok(Math.abs(ttl - 10 * 86400) <= 3, String(ttl));
  const far = roundAt(now + 366 * 86400 * 1000);
  assert.equal(shortLinkTtl(fragment({ payload: 'abc', lock: { round: far, ciphertext: new Uint8Array([1]) } }), now), null, 'the short link would end before the message opens');
  assert.equal(shortLinkTtl('c=capsule', now), null);
});

test('links that carry the share password are never shortened or served', async () => {
  const now = Date.UTC(2026, 10, 20);
  const carrying = formatShareFragment({ payload: 'abc', key: encodeShareKey('hunter2') });
  assert.equal(shortLinkTtl(carrying, now), null);
  assert.equal(shortLinkTtl(formatShareFragment({ payload: 'abc', expires: now / 1000 + 60, key: encodeShareKey('hunter2') }), now), null);

  const once = encodeURIComponent(carrying);
  const bad = [
    `${ORIGIN}/u/?p=${once}`,
    `${ORIGIN}/u/?p=${encodeURIComponent(once)}`,
    `${ORIGIN}/u/?p=v%3D2%26%6B%3Dc2VjcmV0%26p%3Dabc`,
    `${ORIGIN}/u/?p=v%3D2%26k%3D%25%25%25%26p%3Da+b`,
  ];
  const { env, store } = fakeEnv();
  for (const url of bad) {
    assert.equal(isReceiveLink(url, ORIGIN), false, url);
    assert.equal((await create(env, { url, ttl: 3600 })).status, 400, url);
  }
  assert.equal(store.size, 0);

  store.set('s:badokemufita', { value: bad[0] });
  assert.equal((await shortener.fetch(new Request('https://l.encrypt.click/badokemufita'), env)).status, 404);
});

test('control bytes are refused and only the parsed address is stored and redirected to', async () => {
  const { env, store } = fakeEnv();
  const injected = `${ORIGIN}/u/?p=v%3D2%26\nSet-Cookie: pwn=1\nX-Injected: yes=1%26p%3DAbc`;
  for (const url of [injected, `${LINK}\r`, `\t${LINK}`, `${LINK}\u0000`, `${LINK}\u007f`, `https://encrypt\n.click/u?p=abc`]) {
    assert.equal(isReceiveLink(url, ORIGIN), false, JSON.stringify(url));
    assert.equal((await create(env, { url, ttl: 3600 })).status, 400, JSON.stringify(url));
  }
  assert.equal(store.size, 0);

  const loose = 'HTTPS://ENCRYPT.CLICK:443/u/?p=abc';
  assert.equal((await create(env, { url: loose, ttl: 3600 })).status, 201);
  assert.deepEqual([...store.values()].map((entry) => entry.value), [`${ORIGIN}/u/?p=abc`]);

  store.set('s:badokemufita', { value: loose });
  const hit = await shortener.fetch(new Request('https://l.encrypt.click/badokemufita'), env);
  assert.equal(hit.headers.get('Location'), `${ORIGIN}/u/?p=abc`);
  store.set('s:badokemufita', { value: injected });
  assert.equal((await shortener.fetch(new Request('https://l.encrypt.click/badokemufita'), env)).status, 404);
});

test('lookups are refused when the rate limit binding is missing', async () => {
  let reads = 0;
  const { env } = fakeEnv({ LOOKUPS: undefined });
  env.URLS = { ...env.URLS, get: (async () => { reads++; return LINK; }) as never };
  const res = await shortener.fetch(new Request('https://l.encrypt.click/badokemufita'), env);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get('Location'), null);
  assert.equal(reads, 0);
});

test('every spelling of an address in one IPv6 /64 shares a lookup budget', async () => {
  const keys: string[] = [];
  const { env } = fakeEnv({ LOOKUPS: { limit: async ({ key }) => { keys.push(key); return { success: true }; } } });
  for (const ip of ['2001:db8::1', '2001:db8::ffff:2', '2001:0db8:0000:0000:1:2:3:4', '2001:db8:0:1::1', '203.0.113.9']) {
    await shortener.fetch(new Request('https://l.encrypt.click/badokemufita', { headers: { 'CF-Connecting-IP': ip } }), env);
  }
  assert.deepEqual(keys, ['2001:db8:0:0::/64', '2001:db8:0:0::/64', '2001:db8:0:0::/64', '2001:db8:0:1::/64', '203.0.113.9']);
});
