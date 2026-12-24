import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GET, POST } from '../src/pages/api/send/upload';
import { prepareSendUpload, proxySendUpload } from '../src/lib/sendClient';
import { MAX_TRANSFER_BYTES } from '../src/lib/httpLimits';

const EU = ['upload.nolog.cz', 'send.codespace.cz', 'send.adminforge.de', 'send.mni.li', 'send.artemislena.eu', 'send.vis.ee', 'drop.chapril.org', 'send.jeugdhulp.be'];
const AUTH = `send-v1 ${'A'.repeat(86)}`;
const METADATA = 'A'.repeat(120);

async function withFetch<T>(mock: (url: string, init?: RequestInit) => Response | Promise<Response>, work: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => mock(String(input), init)) as typeof fetch;
  try { return await work(); } finally { globalThis.fetch = original; }
}

function upload(body: BodyInit, headers: Record<string, string> = {}, bytes?: number): Promise<Response> {
  const size = bytes ?? (body as Uint8Array).byteLength;
  const request = new Request('https://example.test/api/send/upload', {
    method: 'POST', body, duplex: 'half',
    headers: { 'Content-Length': String(size), 'X-Send-Metadata': METADATA, 'X-Send-Auth': AUTH, ...headers },
  } as RequestInit);
  return POST({ request } as any) as Promise<Response>;
}

async function offer(exclude = ''): Promise<{ host: string; country: string } | undefined> {
  const response = await GET({ url: new URL(`https://example.test/api/send/upload?size=1024&exclude=${exclude}`) } as any) as Response;
  return (await response.json() as any).instance;
}

const accepted = () => Response.json({ url: 'https://upload.nolog.cz/download/0123456789abcdef/', id: '0123456789abcdef' });
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('the relay forwards only Send headers this site could have made', async () => {
  let outbound = 0;
  await withFetch(() => { outbound++; return accepted(); }, async () => {
    const malformed: Record<string, string>[] = [
      { 'X-Send-Auth': 'x' }, { 'X-Send-Auth': `send-v1 ${'A'.repeat(85)}` }, { 'X-Send-Auth': `Bearer ${'A'.repeat(86)}` },
      { 'X-Send-Metadata': 'x' }, { 'X-Send-Metadata': '{}'.repeat(40) }, { 'X-Send-Metadata': 'A'.repeat(20_000) },
    ];
    for (const headers of malformed) assert.equal((await upload(new Uint8Array(1), headers)).status, 400, JSON.stringify(headers).slice(0, 80));
    assert.equal(outbound, 0);
    const prepared = await prepareSendUpload(new Uint8Array(10), `${'ž'.repeat(255)}.png`, 'image/png');
    const response = await upload(prepared.encryptedBytes as Uint8Array<ArrayBuffer>, { 'X-Send-Metadata': prepared.metadataB64, 'X-Send-Auth': prepared.authHeader });
    assert.equal(response.status, 200);
    assert.equal(outbound, 1);
  });
});

test('an upload an instance refuses does not change which instance others are offered', async () => {
  const kept = EU[0];
  await withFetch(url => url.endsWith('/config') ? Response.json({}) : new Response('no', { status: 400 }), async () => {
    for (const host of EU.slice(1)) {
      const { results } = await (await upload(new Uint8Array(1), { 'X-Send-Instance': host })).json() as any;
      assert.equal(results[0].url, null);
    }
    const offered = new Set<string>();
    for (let i = 0; i < 200; i++) offered.add((await offer())!.host);
    assert.equal(offered.size, EU.length);
    assert.ok(offered.has(kept));
  });
});

test('failed EU instances never put one outside the EU first while they still answer', async () => {
  await withFetch(url => url.endsWith('/config') ? Response.json({}) : new Response('down', { status: 502 }), async () => {
    for (const host of EU) await upload(new Uint8Array(1), { 'X-Send-Instance': host });
    for (let i = 0; i < 20; i++) assert.ok(EU.includes((await offer())!.host));
  });
  await withFetch(url => EU.includes(new URL(url).host) ? new Response(null, { status: 503 }) : Response.json({}), async () => {
    assert.equal((await offer())?.country, 'US');
    assert.equal((await offer(EU.join(',')))?.country, 'US');
  });
});

test('a Send instance answer is read only up to a small limit', async () => {
  let pulled = 0;
  let cancelled = false;
  const chunk = new TextEncoder().encode(' '.repeat(4096));
  await withFetch(() => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled === 0) controller.enqueue(new TextEncoder().encode('{"url":"https://upload.nolog.cz/download/0123456789abcdef/"'));
      pulled += chunk.length;
      if (pulled > 4 * 1024 * 1024) { controller.enqueue(new TextEncoder().encode('}')); controller.close(); } else controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  })), async () => {
    await assert.rejects(proxySendUpload('https://upload.nolog.cz', new Uint8Array(1), METADATA, AUTH), /too large/);
  });
  assert.equal(cancelled, true);
  assert.ok(pulled <= 64 * 1024, `pulled ${pulled}`);
});

test('the relay hands its only copy of the body to the outgoing request', async () => {
  const bytes = new Uint8Array(1024);
  let sent: unknown;
  await withFetch((_url, init) => { sent = init?.body; return accepted(); }, () => proxySendUpload('https://upload.nolog.cz', bytes, METADATA, AUTH));
  assert.equal(sent, bytes);
});

test('bodies held by the relay share one memory limit', async () => {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let outbound = 0;
  await withFetch(async () => { outbound++; await gate; return accepted(); }, async () => {
    const half = MAX_TRANSFER_BYTES / 2;
    const first = upload(new Uint8Array(1), {}, half);
    const second = upload(new Uint8Array(1), {}, half);
    await settle();
    assert.equal(outbound, 2);
    let read = false;
    const waiting = new ReadableStream<Uint8Array>({ pull(controller) { read = true; controller.enqueue(new Uint8Array(1)); controller.close(); } }, { highWaterMark: 0 });
    const refused = await upload(waiting, {}, 1);
    assert.equal(refused.status, 503);
    assert.ok(Number(refused.headers.get('Retry-After')) > 0);
    assert.equal(read, false);
    release();
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 200);
    assert.equal((await upload(new Uint8Array(1), {}, MAX_TRANSFER_BYTES)).status, 200);
  });
});

test('a relay upload that fails or is abandoned gives its memory share back', async (t) => {
  await withFetch(() => { throw new Error('offline'); }, async () => {
    const response = await upload(new Uint8Array(1), {}, MAX_TRANSFER_BYTES);
    assert.equal((await response.json() as any).results[0].url, null);
  });
  assert.equal((await upload(new Uint8Array(0), {}, MAX_TRANSFER_BYTES)).status, 400);
  const broken = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new Error('gone')); } });
  assert.equal((await upload(broken, {}, MAX_TRANSFER_BYTES)).status, 502);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  let stalled!: ReadableStreamDefaultController<Uint8Array>;
  const abandoned = upload(new ReadableStream<Uint8Array>({ start(controller) { stalled = controller; } }), {}, MAX_TRANSFER_BYTES);
  await withFetch(accepted, async () => {
    assert.equal((await upload(new Uint8Array(1))).status, 503);
    t.mock.timers.tick(5 * 60_000);
    assert.equal((await upload(new Uint8Array(1))).status, 200);
  });
  stalled.error(new Error('gone'));
  assert.equal((await abandoned).status, 502);
});
