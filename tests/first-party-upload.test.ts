import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTransientUploadStatus, sendWithUploadPass, uploadFirstParty } from '../src/lib/firstPartyUpload';

test('transient upload statuses cover rate limits and gateway blips', () => {
  assert.equal(isTransientUploadStatus(429), true);
  assert.equal(isTransientUploadStatus(502), true);
  assert.equal(isTransientUploadStatus(503), true);
  assert.equal(isTransientUploadStatus(504), true);
  assert.equal(isTransientUploadStatus(428), false);
  assert.equal(isTransientUploadStatus(500), false);
  assert.equal(isTransientUploadStatus(200), false);
});

test('sendWithUploadPass retries 503 then succeeds', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    if (calls < 3) return new Response('Service Unavailable', { status: 503, headers: { 'Retry-After': '0' } });
    return Response.json({ success: true });
  }) as typeof fetch;
  try {
    const res = await sendWithUploadPass('/upload', { method: 'POST', body: '{}' }, {});
    assert.equal(res.status, 200);
    assert.equal(calls, 3);
    assert.deepEqual(await res.json(), { success: true });
  } finally {
    globalThis.fetch = original;
  }
});

test('sendWithUploadPass gives up after repeated 503s', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return new Response('Service Unavailable', { status: 503, headers: { 'Retry-After': '0' } });
  }) as typeof fetch;
  try {
    const res = await sendWithUploadPass('/upload/x/1', { method: 'PUT', body: 'x' }, {});
    assert.equal(res.status, 503);
    assert.equal(calls, 7);
  } finally {
    globalThis.fetch = original;
  }
});

test('sendWithUploadPass reports each wait before retrying a 429', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  const waits: number[] = [];
  globalThis.fetch = (async () => {
    calls++;
    if (calls === 1) return new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '0' } });
    return Response.json({ success: true });
  }) as typeof fetch;
  try {
    const res = await sendWithUploadPass('/upload', { method: 'POST', body: '{}' }, {}, undefined, (ms) => waits.push(ms));
    assert.equal(res.status, 200);
    assert.equal(calls, 2);
    assert.equal(waits.length, 1);
    assert.ok(waits[0] >= 250);
  } finally {
    globalThis.fetch = original;
  }
});

test('a one-time upload asks for its deletion on both routes, with or without a retention', async () => {
  const original = globalThis.fetch;
  const hadLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { origin: 'https://example.test' }, configurable: true });
  const seen: [string, string | null, string | null][] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    seen.push([url, headers.get('X-Upload-Burn'), headers.get('X-Upload-Retention')]);
    return Response.json({ success: true, mode: 'relay' });
  }) as typeof fetch;
  try {
    await uploadFirstParty(new Uint8Array(64), {}, { burn: true });
    await uploadFirstParty(new Uint8Array(64), {}, { burn: true, retention: '7d' });
    await uploadFirstParty(new Uint8Array(64), {}, {});
    assert.deepEqual(seen, [
      ['/upload/direct', '1', null], ['/upload', '1', null],
      ['/upload/direct', '1', '7d'], ['/upload', '1', '7d'],
      ['/upload/direct', '0', null], ['/upload', '0', null],
    ]);
  } finally {
    globalThis.fetch = original;
    if (hadLocation) Object.defineProperty(globalThis, 'location', hadLocation);
    else delete (globalThis as any).location;
  }
});

async function withFetch(answer: (url: string) => Response | Promise<Response>, run: (seen: { url: string; init: RequestInit }[]) => Promise<void>) {
  const original = globalThis.fetch;
  const hadLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { origin: 'https://example.test' }, configurable: true });
  const seen: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => { seen.push({ url, init }); return answer(url); }) as typeof fetch;
  try {
    await run(seen);
  } finally {
    globalThis.fetch = original;
    if (hadLocation) Object.defineProperty(globalThis, 'location', hadLocation);
    else delete (globalThis as any).location;
  }
}

test('a finished direct upload is confirmed by its id, and a failed confirmation does not fail it', async () => {
  const id = '3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b';
  for (const confirm of [() => new Response(null, { status: 204 }), () => Promise.reject(new TypeError('offline'))]) {
    await withFetch(url => url === '/upload/direct'
      ? Response.json({ success: true, mode: 'r2-direct', uploadUrl: 'https://store.test/put', id, expires: 5, burn: false })
      : url === '/upload/confirm' ? confirm() : new Response(null), async (seen) => {
      const uploaded = await uploadFirstParty(new Uint8Array(64), {});
      assert.equal(uploaded?.url, `https://example.test/dl/${id}`);
      assert.deepEqual(seen.map(({ url }) => url), ['/upload/direct', 'https://store.test/put', '/upload/confirm']);
      assert.deepEqual(JSON.parse(String(seen[2].init.body)), { id });
    });
  }
});

test('full storage ends an upload at once, without waiting or sending the file', async () => {
  await withFetch(() => Response.json({ error: 'full' }, { status: 507 }), async (seen) => {
    assert.equal(await uploadFirstParty(new Uint8Array(64), {}), null);
    assert.deepEqual(seen.map(({ url }) => url), ['/upload/direct']);
  });
});
