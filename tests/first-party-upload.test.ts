import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { drawUploadCheckWith } from '../src/lib/uploadCheck';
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

const DIRECT_ID = '3f2b8c1e-5d4a-4b6f-9a7e-1c2d3e4f5a6b';
const RELAY_ID = '7a1c2d3e-5d4a-4b6f-9a7e-1c2d3e4f5a6b';
const MINUTE = 60_000;
const grant = { success: true, mode: 'r2-direct', uploadUrl: 'https://store.test/put', id: DIRECT_ID, receipt: 'r', closesIn: 90 * MINUTE, expires: 5, burn: false };

const routes = (put: () => Response | Promise<Response>, confirm: () => Response | Promise<Response>) => (url: string) =>
  url === '/upload/direct' ? Response.json(grant)
    : url === '/upload/confirm' ? confirm()
      : url === '/upload' ? Response.json({ success: true, id: RELAY_ID, expires: 6, burn: false })
        : put();
const stored = (value: boolean) => () => Response.json({ stored: value });
const direct = `https://example.test/dl/${DIRECT_ID}`;
const relayed = `https://example.test/dl/${RELAY_ID}`;

test('a finished direct upload is confirmed with its receipt, and one in time survives a failed confirmation', async () => {
  for (const confirm of [stored(true), () => new Response(null, { status: 503 }), () => Promise.reject(new TypeError('offline'))]) {
    await withFetch(routes(() => new Response(null), confirm), async (seen) => {
      const uploaded = await uploadFirstParty(new Uint8Array(64), {});
      assert.equal(uploaded?.url, direct);
      assert.deepEqual(seen.map(({ url }) => url), ['/upload/direct', 'https://store.test/put', '/upload/confirm']);
      assert.deepEqual(JSON.parse(String(seen[2].init.body)), { id: DIRECT_ID, receipt: 'r' });
    });
  }
});

test('a direct upload the server does not keep is sent again through the server', async () => {
  await withFetch(routes(() => new Response(null), stored(false)), async (seen) => {
    assert.equal((await uploadFirstParty(new Uint8Array(64), {}))?.url, relayed);
    assert.deepEqual(seen.map(({ url }) => url), ['/upload/direct', 'https://store.test/put', '/upload/confirm', '/upload']);
  });
});

// Moves the clock without running timers, like a device that slept through them.
function sleepable(t: TestContext) {
  let ahead = 0;
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + ahead);
  return (ms: number) => { ahead += ms; };
}

test('a direct upload that ends too late counts only if the server says so', async (t) => {
  const skip = sleepable(t);
  const late = () => { skip(91 * MINUTE); return new Response(null); };
  await withFetch(routes(late, stored(true)), async () => {
    assert.equal((await uploadFirstParty(new Uint8Array(64), {}))?.url, direct);
  });
  t.mock.method(globalThis, 'setTimeout', (run: () => void, ms = 0) => { if (ms <= MINUTE) queueMicrotask(run); return 0; });
  let asked = 0;
  await withFetch(routes(late, () => { asked++; return Promise.reject(new TypeError('offline')); }), async () => {
    assert.equal((await uploadFirstParty(new Uint8Array(64), {}))?.url, relayed);
  });
  assert.equal(asked, 5);
});

class SlowRequest {
  static pace = 0;
  static skip: (ms: number) => void;
  static aborted = 0;
  upload: { onprogress?: (event: unknown) => void } = {};
  onload?: () => void;
  onabort?: () => void;
  status = 200;
  statusText = '';
  response = null;
  url = '';
  private stopped = false;
  open(_method: string, url: string) { this.url = url; }
  setRequestHeader() {}
  getAllResponseHeaders() { return 'content-type: application/json'; }
  abort() { this.stopped = true; SlowRequest.aborted++; this.onabort?.(); }
  async send(body: Blob) {
    if (this.url === '/upload') {
      this.response = await Response.json({ success: true, id: RELAY_ID }).arrayBuffer() as never;
      return this.onload?.();
    }
    for (let loaded = 0; loaded < body.size && !this.stopped;) {
      SlowRequest.skip(MINUTE);
      loaded = Math.min(body.size, loaded + SlowRequest.pace);
      this.upload.onprogress?.({ lengthComputable: true, loaded, total: body.size });
      await Promise.resolve();
    }
    if (!this.stopped) this.onload?.();
  }
}

test('a direct upload too slow to finish in time moves to the server early, one that will make it stays', async (t) => {
  SlowRequest.skip = sleepable(t);
  (globalThis as any).XMLHttpRequest = SlowRequest;
  t.after(() => { delete (globalThis as any).XMLHttpRequest; });
  for (const [pace, url, aborted] of [[70, relayed, 1], [120, direct, 0]] as const) {
    SlowRequest.pace = pace;
    SlowRequest.aborted = 0;
    const started = Date.now();
    await withFetch(routes(() => new Response(null), stored(true)), async () => {
      assert.equal((await uploadFirstParty(new Uint8Array(10_000), {}, { onProgress: () => {} }))?.url, url);
    });
    assert.equal(SlowRequest.aborted, aborted);
    if (aborted) assert.ok(Date.now() - started < 5 * MINUTE);
  }
});

test('a direct upload that stalls is given up when its reservation closes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const original = routes(() => new Response(null), stored(true));
  await withFetch(original, async (seen) => {
    const answer = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url !== grant.uploadUrl) return answer(url, init);
      return new Promise<Response>((_, reject) => {
        if (init.signal?.aborted) return reject(init.signal.reason);
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }) as typeof fetch;
    const uploading = uploadFirstParty(new Uint8Array(64), {});
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(90 * MINUTE);
    assert.equal((await uploading)?.url, relayed);
    assert.deepEqual(seen.map(({ url }) => url), ['/upload/direct', '/upload']);
  });
});

test('full storage ends an upload at once, without waiting or sending the file', async () => {
  await withFetch(() => Response.json({ error: 'full' }, { status: 507 }), async (seen) => {
    assert.equal(await uploadFirstParty(new Uint8Array(64), {}), null);
    assert.deepEqual(seen.map(({ url }) => url), ['/upload/direct']);
  });
});

test('closing the check ends the upload instead of asking again for the next way', async () => {
  const original = globalThis.fetch;
  const paths: string[] = [];
  let shown = 0;
  let calledOff = 0;
  globalThis.fetch = (async (url: string) => {
    paths.push(url);
    return Response.json({ challenge: 'pow' }, { status: 428 });
  }) as typeof fetch;
  const forget = drawUploadCheckWith((_, { oncancel }) => {
    shown++;
    queueMicrotask(oncancel);
    return () => {};
  });
  try {
    assert.equal(await uploadFirstParty(new Uint8Array(8), {}, { onCalledOff: () => { calledOff++; } }), null);
    assert.deepEqual([paths, shown, calledOff], [['/upload/direct'], 1, 1]);
  } finally {
    forget();
    globalThis.fetch = original;
  }
});
