import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clientPrefix, routingPath } from '../src/lib/httpLimits';
import { sameOriginTarget } from '../src/lib/locale';
import { ReplayWindow } from '../src/lib/roomAccess';
import { DocPartAssembler, splitDocUpdate } from '../src/lib/whiteboardSync';
import { fetchViaProxy, isBareSendUrl, isSendUrl, SEND_AUTH_KEY_HEADER, validSendAuthKey } from '../src/lib/sendClient';
import { GET as fetchFile } from '../src/pages/api/send/fetch';

test('rate limit keys group an IPv6 /64 and leave IPv4 alone', () => {
  assert.equal(clientPrefix('203.0.113.7'), '203.0.113.7');
  assert.equal(clientPrefix('2001:db8:0:1::ff'), '2001:db8:0:1::/64');
  assert.equal(clientPrefix('2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd'), '2001:db8:0:1::/64');
  assert.equal(clientPrefix('2001:db8:0:1:1:2:3:4'), clientPrefix('2001:db8:0:1:ffff::1'));
  assert.notEqual(clientPrefix('2001:db8:0:1::1'), clientPrefix('2001:db8:0:2::1'));
});

test('worker guards see the same decoded path Astro routes on', () => {
  assert.equal(routingPath('/%61pi/send/fetch'), '/api/send/fetch');
  assert.equal(routingPath('/%2561pi/shorten'), '/api/shorten');
  assert.equal(routingPath('//api//turn'), '/api/turn');
  assert.equal(routingPath('/chat/abc'), '/chat/abc');
  assert.equal(routingPath('/%E0%A4%A'), null);
});

test('language choice only continues to same-origin paths', () => {
  const origin = 'https://encrypt.click';
  assert.equal(sameOriginTarget('/cs/tools/chat-cipher?x=1', origin), 'https://encrypt.click/cs/tools/chat-cipher?x=1');
  for (const evil of ['/\t/evil.tld', '/\n/evil.tld', '//evil.tld', '/\\evil.tld', 'https://evil.tld', 'javascript:alert(1)', null]) {
    assert.equal(sameOriginTarget(evil, origin), 'https://encrypt.click/', String(evil));
  }
  assert.equal(sameOriginTarget('/u/#secret', origin), 'https://encrypt.click/u/');
});

test('replay window evicts the oldest entries instead of refusing everything', () => {
  const replay = new ReplayWindow(3);
  for (const v of ['a', 'b', 'c', 'd']) assert.equal(replay.accept(v), true);
  assert.equal(replay.accept('d'), false);
  assert.equal(replay.accept('a'), true);
});

test('one sender cannot stall large-board sync for everyone', () => {
  const asm = new DocPartAssembler();
  const parts = Array.from({ length: 10 }, () => splitDocUpdate(new Uint8Array(600), 300)!);
  for (const p of parts) assert.ok(asm.accept('attacker', p[0]));
  const honest = splitDocUpdate(new Uint8Array(600), 300)!;
  assert.ok(asm.accept('honest', honest[0]));
  assert.ok(asm.accept('honest', honest[1])?.update);
});

test('Send content keys stay in the browser on download', async () => {
  const url = 'https://upload.nolog.cz/download/0123456789abcdef/#c2VjcmV0c2VjcmV0c2VjcmV0';
  assert.equal(isSendUrl(url), true);
  assert.equal(isBareSendUrl(url), false);
  assert.equal(isBareSendUrl(url.slice(0, url.indexOf('#'))), true);

  const original = globalThis.fetch;
  const seen: { url: string; headers: Headers }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response('x');
  }) as typeof fetch;
  try {
    await fetchViaProxy(url);
  } finally { globalThis.fetch = original; }
  assert.equal(seen.length, 1);
  assert.ok(!decodeURIComponent(seen[0].url).includes('#'));
  assert.ok(!seen[0].url.includes('c2VjcmV0'));
  const authKey = seen[0].headers.get(SEND_AUTH_KEY_HEADER);
  assert.equal(validSendAuthKey(authKey), true);
  assert.notEqual(authKey, 'c2VjcmV0c2VjcmV0c2VjcmV0');
});

test('download proxy signs Send requests with the forwarded auth key only', async () => {
  const bare = 'https://upload.nolog.cz/download/0123456789abcdef/';
  const authKey = 'A'.repeat(86);
  const original = globalThis.fetch;
  const upstream: Headers[] = [];
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    upstream.push(new Headers(init?.headers));
    return new Response(new Uint8Array([1, 2, 3]));
  }) as typeof fetch;
  try {
    const url = new URL(`https://encrypt.click/api/send/fetch?url=${encodeURIComponent(bare)}`);
    const response = await fetchFile({ url, request: new Request(url, { headers: { [SEND_AUTH_KEY_HEADER]: authKey } }) } as any);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Send-Encrypted'), 'true');
  } finally { globalThis.fetch = original; }
  assert.match(upstream[0].get('Authorization') ?? '', /^send-v1 /);
});

test('a forwarded auth key signs Send challenges exactly like the full secret', async () => {
  const secretB64 = 'c2VjcmV0c2VjcmV0c2VjcmV0';
  const url = `https://upload.nolog.cz/download/0123456789abcdef/#${secretB64}`;
  const original = globalThis.fetch;
  let authKey = '';
  let upstreamAuth = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (String(input).startsWith('/api/')) authKey = headers.get(SEND_AUTH_KEY_HEADER) ?? '';
    else upstreamAuth = headers.get('Authorization') ?? '';
    return new Response(new Uint8Array([1]));
  }) as typeof fetch;
  try {
    await fetchViaProxy(url);
    const proxyUrl = new URL(`https://encrypt.click/api/send/fetch?url=${encodeURIComponent(url.slice(0, url.indexOf('#')))}`);
    await fetchFile({ url: proxyUrl, request: new Request(proxyUrl, { headers: { [SEND_AUTH_KEY_HEADER]: authKey } }) } as any);
  } finally { globalThis.fetch = original; }

  const raw = Uint8Array.from(atob(secretB64), (c) => c.charCodeAt(0));
  const ikm = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
  const hmac = await crypto.subtle.deriveKey({ name: 'HKDF', salt: new Uint8Array(), info: new TextEncoder().encode('authentication'), hash: 'SHA-256' },
    ikm, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const nonce = Uint8Array.from(atob('yRCdyQ1EMSA3mo4rqSkuNQ=='), (c) => c.charCodeAt(0));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', hmac, nonce));
  const expected = `send-v1 ${btoa(String.fromCharCode(...sig)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}`;
  assert.equal(upstreamAuth, expected);
});

test('the download proxy takes only a bare Send URL with an auth key, never a URL that carries the content key', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => { throw new Error('Unexpected outbound request'); }) as typeof fetch;
  const call = (target: string, headers: Record<string, string> = {}) => {
    const url = new URL(`https://encrypt.click/api/send/fetch?url=${encodeURIComponent(target)}`);
    return fetchFile({ url, request: new Request(url, { headers }) } as any);
  };
  try {
    const full = 'https://upload.nolog.cz/download/0123456789abcdef/#c2VjcmV0c2VjcmV0c2VjcmV0';
    assert.equal((await call(full)).status, 400);
    assert.equal((await call(full, { [SEND_AUTH_KEY_HEADER]: 'A'.repeat(86) })).status, 400);
    assert.equal((await call(full.slice(0, full.indexOf('#')))).status, 400);
    assert.equal((await call('https://dl.encrypt.click/x', { [SEND_AUTH_KEY_HEADER]: 'A'.repeat(86) })).status, 400);
    assert.equal((await call('https://upload.nolog.cz/file', { [SEND_AUTH_KEY_HEADER]: 'A'.repeat(86) })).status, 400);
  } finally { globalThis.fetch = original; }
  await assert.rejects(fetchViaProxy('https://dl.encrypt.click/x'));
});

test('link shortening is off unless configured and only wraps receive links on this site', async () => {
  const { POST } = await import('../src/pages/api/shorten');
  const { setRuntimeEnv } = await import('../src/platform/env');
  const call = (url: string) => POST({ request: new Request('https://self.example/api/shorten', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) }) } as any);
  setRuntimeEnv({});
  assert.equal((await call('https://self.example/u/?p=abc')).status, 404);
  setRuntimeEnv({ SHORTENER_URL: 'https://short.example/api/shorten' });
  assert.equal((await call('https://self.example/u/?p=abc')).status, 404);
  setRuntimeEnv({ SHORTENER_URL: 'https://short.example/api/shorten', SHORTENER_TOKEN: 'token' });
  assert.equal((await call('https://other.example/u/?p=abc')).status, 400);
  assert.equal((await call('https://self.example/chat/x?p=abc')).status, 400);
  assert.equal((await call('https://self.example/u/?p=v%3D2%26x%3D1000%26p%3Dabc')).status, 400);
  const original = globalThis.fetch;
  let sent: { auth: string | null; body: { url: string; ttl: number } } | null = null;
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    sent = { auth: new Headers(init?.headers).get('Authorization'), body: JSON.parse(String(init?.body)) };
    return Response.json({ short_url: 'https://short.example/xyz' });
  }) as typeof fetch;
  try {
    const res = await call('https://self.example/u/?p=abc');
    assert.equal(res.status, 200);
    assert.equal((await res.json() as { shorturl: string }).shorturl, 'https://short.example/xyz');
    assert.deepEqual(sent, { auth: 'Bearer token', body: { url: 'https://self.example/u/?p=abc', ttl: 7 * 86400 } });

    sent = null;
    for (const refused of [
      'https://self.example/u/?p=v%3D2%26k%3Dc2VjcmV0%26p%3Dabc',
      'https://self.example/u/?p=v%253D2%2526k%253Dc2VjcmV0%2526p%253Dabc',
      'https://self.example/u/?p=abc&p=v%3D2%26k%3Dc2VjcmV0%26p%3Dabc',
      'https://self.example/u/?p=abc&k=c2VjcmV0',
      'https://self.example/u/?p=v%3D2%26\nSet-Cookie: pwn=1%26p%3Dabc',
      'https://self.example/u/?p=abc\r\n',
      '\thttps://self.example/u/?p=abc',
    ]) assert.equal((await call(refused)).status, 400, JSON.stringify(refused));
    assert.equal(sent, null);

    assert.equal((await call('  HTTPS://SELF.EXAMPLE:443/u/?p=abc ')).status, 200);
    assert.equal(sent!.body.url, 'https://self.example/u/?p=abc');
  } finally {
    globalThis.fetch = original;
    setRuntimeEnv({});
  }
});

test('a redirect target cannot become another host through dot segments', () => {
  const origin = 'https://encrypt.click';
  for (const to of ['/..//evil.tld', '/.//evil.tld', '/%2e%2e//evil.tld', '/a/..//evil.tld/x?y=1', '/a/%2E%2E/\\evil.tld']) {
    assert.equal(sameOriginTarget(to, origin), 'https://encrypt.click/', to);
  }
});

test('the image build installs one pinned, checksummed Corepack', () => {
  const dockerfile = readFileSync('Dockerfile', 'utf8').replace(/\s*\\\r?\n\s*/g, ' ');
  assert.doesNotMatch(dockerfile, /npm (?:install|i)\b[^\n&]*\scorepack(?:@latest)?(?=\s|$)/m);
  const [, version] = dockerfile.match(/npm pack corepack@(\d+\.\d+\.\d+)\s/)!;
  const file = `corepack-${version}.tgz`.replaceAll('.', '\\.');
  assert.match(dockerfile, new RegExp(`echo "[0-9a-f]{128}  ${file}" \\| sha512sum -c - && npm install -g --force \\./${file}`));
});

test('a path that decodes too deep or changes shape when written back into a URL is refused', () => {
  const layered = (layers: number) => `/%${'25'.repeat(layers - 1)}61pi/turn`;
  for (const layers of [1, 2, 9]) assert.equal(routingPath(layered(layers)), '/api/turn', String(layers));
  for (const layers of [10, 11, 12, 20]) assert.equal(routingPath(layered(layers)), null, String(layers));
  for (const path of ['/cs%5Capi/turn', '/%5Capi/turn', '/cs/a%09pi/turn', '/a%250api/turn', '/x/%252e%252e/api/turn', '/x/%252e/turn', '/x/%252e%252e']) {
    assert.equal(routingPath(path), null, path);
  }
  for (const path of ['/chat/a..b', '/.well-known/security.txt', '/chat/%C5%99', '/_astro/x.y.js']) assert.equal(routingPath(path), decodeURI(path), path);
});
