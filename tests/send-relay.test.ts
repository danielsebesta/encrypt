import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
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
const realSetTimeout = globalThis.setTimeout;
const settle = () => new Promise(resolve => realSetTimeout(resolve, 20));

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
    await assert.rejects(proxySendUpload('https://upload.nolog.cz', [new Uint8Array(1)], METADATA, AUTH), /too large/);
  });
  assert.equal(cancelled, true);
  assert.ok(pulled <= 64 * 1024, `pulled ${pulled}`);
});

const MiB = 1024 * 1024;

function arriving(bytes: number, thenStall = false): { body: ReadableStream<Uint8Array>; pulled: () => number } {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent < bytes) {
        const chunk = new Uint8Array(Math.min(MiB, bytes - sent));
        sent += chunk.length;
        controller.enqueue(chunk);
      } else if (thenStall) return new Promise<void>(() => {});
      else controller.close();
    },
  }, { highWaterMark: 0 });
  return { body, pulled: () => sent };
}

const from = (ip: string) => ({ 'CF-Connecting-IP': ip });

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !condition(); i++) await new Promise(resolve => realSetTimeout(resolve, 5));
  assert.ok(condition());
}

/** Relays whose instance does not answer before `finish`, so their bodies stay in memory. */
async function withSlowInstances(work: (outbound: () => number, finish: () => void) => Promise<void>): Promise<void> {
  let finish = () => {};
  const gate = new Promise<void>(resolve => { finish = resolve; });
  let outbound = 0;
  await withFetch(async () => { outbound++; await gate; return accepted(); }, async () => {
    try { await work(() => outbound, finish); } finally { finish(); await settle(); }
  });
}

test('the relay sends a body on with its length and without copying it', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  let headers: Record<string, string | string[] | undefined> | undefined;
  let received = 0;
  let read = () => {};
  let correct = true;
  const server = createServer((request, response) => {
    headers = request.headers;
    read = () => {
      request.on('data', (chunk: Buffer) => {
        for (let i = 0; i < chunk.length; i += 997) correct &&= chunk[i] === Math.floor((received + i) / MiB) + 1;
        received += chunk.length;
      });
      request.on('end', () => { response.setHeader('Content-Type', 'application/json'); response.end('{"url":"https://upload.nolog.cz/download/0123456789abcdef/"}'); });
    };
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const blocks = Array.from({ length: 40 }, (_, i) => new Uint8Array(MiB).fill(i + 1));
    collect();
    const before = process.memoryUsage().arrayBuffers;
    const sending = proxySendUpload(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, blocks, METADATA, AUTH);
    await until(() => headers !== undefined);
    await new Promise(resolve => setTimeout(resolve, 200));
    collect();
    const extra = process.memoryUsage().arrayBuffers - before;
    read();
    assert.match(await sending, /^https:\/\/upload\.nolog\.cz\//);
    assert.equal(received, 40 * MiB);
    assert.equal(correct, true);
    assert.equal(headers?.['content-length'], String(40 * MiB));
    assert.equal(headers?.['transfer-encoding'], undefined);
    assert.ok(extra < 10 * MiB, `held ${extra} more bytes`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('a body reaches the instance unchanged however it was cut into chunks', async () => {
  const bytes = Uint8Array.from({ length: 700_001 }, (_, i) => (i * 31) % 251);
  for (const step of [1021, 262_144, 300_000, bytes.length]) {
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) return controller.close();
        controller.enqueue(bytes.slice(offset, offset + step));
        offset += step;
      },
    });
    let sent: Uint8Array | undefined;
    await withFetch(async (_url, init) => { sent = new Uint8Array(await new Response(init?.body).arrayBuffer()); return accepted(); }, async () => {
      assert.equal((await upload(body, {}, bytes.length)).status, 200);
    });
    assert.deepEqual(sent, bytes);
  }
});

test('announcing a large body and not sending it keeps nobody else out', async () => {
  const stalled = Array.from({ length: 4 }, () => {
    let end = () => {};
    const body = new ReadableStream<Uint8Array>({ start(controller) { end = () => controller.error(new Error('gone')); } });
    return { answer: upload(body, from('198.51.100.7'), MAX_TRANSFER_BYTES), end: () => end() };
  });
  await settle();
  await withFetch(accepted, async () => {
    assert.equal((await upload(new Uint8Array(1024), from('203.0.113.9'))).status, 200);
    assert.equal((await upload(arriving(MAX_TRANSFER_BYTES).body, from('203.0.113.9'), MAX_TRANSFER_BYTES)).status, 200);
    assert.equal((await upload(new Uint8Array(1024), from('198.51.100.7'))).status, 200);
  });
  await withSlowInstances(async (outbound, finish) => {
    const small = upload(arriving(MiB).body, from('198.51.100.7'), MiB);
    await until(() => outbound() === 1);
    const large = upload(arriving(MAX_TRANSFER_BYTES).body, from('203.0.113.9'), MAX_TRANSFER_BYTES);
    await until(() => outbound() === 2);
    finish();
    for (const answer of [small, large]) assert.equal((await answer).status, 200);
  });
  for (const { answer, end } of stalled) { end(); assert.equal((await answer).status, 502); }
});

test('one network cannot fill the memory the relay shares between everyone', async () => {
  await withSlowInstances(async (outbound, finish) => {
    const full = upload(arriving(MAX_TRANSFER_BYTES).body, from('198.51.100.7'), MAX_TRANSFER_BYTES);
    await until(() => outbound() === 1);
    for (const neighbour of ['198.51.100.7', '198.51.100.200']) {
      const waiting = arriving(1024);
      const refused = await upload(waiting.body, from(neighbour), 1024);
      assert.equal(refused.status, 503);
      assert.ok(Number(refused.headers.get('Retry-After')) > 0);
      assert.equal(refused.headers.get('X-Relay-Unread'), '1');
      assert.equal(waiting.pulled(), 0);
    }
    const other = upload(arriving(30 * MiB).body, from('203.0.113.9'), 30 * MiB);
    await until(() => outbound() === 2);
    const third = upload(arriving(10 * MiB).body, from('2001:db8:1:2::3'), 10 * MiB);
    await until(() => outbound() === 3);
    const tooMuch = arriving(5 * MiB);
    assert.equal((await upload(tooMuch.body, from('192.0.2.4'), 5 * MiB)).status, 503);
    assert.equal(tooMuch.pulled(), 0);
    finish();
    for (const answer of [full, other, third]) assert.equal((await answer).status, 200);
    assert.equal((await upload(arriving(MAX_TRANSFER_BYTES).body, from('198.51.100.7'), MAX_TRANSFER_BYTES)).status, 200);
  });
});

test('a body that arrives while the memory is full waits, and goes on once there is room', async () => {
  await withSlowInstances(async (outbound, finish) => {
    const size = 40 * MiB;
    const slow = arriving(size);
    const gated = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new Uint8Array(1));
        await until(() => outbound() === 1);
        const reader = slow.body.getReader();
        for (let left = size - 1; left > 0;) {
          const { value } = await reader.read();
          controller.enqueue(value!.subarray(0, left));
          left -= Math.min(left, value!.length);
        }
        controller.close();
      },
    });
    const second = upload(gated, from('203.0.113.9'), size);
    const first = upload(arriving(MAX_TRANSFER_BYTES).body, from('198.51.100.7'), MAX_TRANSFER_BYTES);
    await until(() => outbound() === 1);
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.equal(outbound(), 1);
    finish();
    assert.equal((await first).status, 200);
    assert.equal((await second).status, 200);
  });
});

test('a body that finds no room for too long is refused as busy and gives back what it held', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withSlowInstances(async (outbound, finish) => {
    let go = () => {};
    const started = new Promise<void>(resolve => { go = resolve; });
    let begun = false;
    let sent = 0;
    const late = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (begun) await started;
        begun = true;
        sent += MiB;
        controller.enqueue(new Uint8Array(MiB));
      },
    }, { highWaterMark: 0 });
    const waiting = upload(late, from('203.0.113.9'), 40 * MiB);
    await settle();
    const first = upload(arriving(48 * MiB).body, from('198.51.100.7'), 48 * MiB);
    await until(() => outbound() === 1);
    go();
    let answer: Response | undefined;
    void waiting.then(response => { answer = response; });
    for (let i = 0; i < 400 && !answer; i++) {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(250);
    }
    assert.equal(answer?.status, 503);
    assert.ok(Number(answer?.headers.get('Retry-After')) > 0);
    assert.equal(answer?.headers.get('X-Relay-Unread'), null);
    assert.ok(sent < 40 * MiB);
    const small = upload(arriving(16 * MiB).body, from('203.0.113.9'), 16 * MiB);
    await until(() => outbound() === 2);
    finish();
    assert.equal((await first).status, 200);
    assert.equal((await small).status, 200);
  });
});

test('RELAY_MEMORY_MB makes room for more, and never less than one full upload', async () => {
  const saved = process.env.RELAY_MEMORY_MB;
  try {
    process.env.RELAY_MEMORY_MB = '200';
    await withSlowInstances(async (outbound, finish) => {
      const both = ['198.51.100.7', '203.0.113.9'].map(ip => upload(arriving(MAX_TRANSFER_BYTES).body, from(ip), MAX_TRANSFER_BYTES));
      await until(() => outbound() === 2);
      finish();
      for (const answer of both) assert.equal((await answer).status, 200);
    });
    for (const value of ['10', '-1', 'lots']) {
      process.env.RELAY_MEMORY_MB = value;
      await withFetch(accepted, async () => {
        assert.equal((await upload(new Uint8Array(1), {}, MAX_TRANSFER_BYTES)).status, 200);
      });
    }
  } finally {
    if (saved === undefined) delete process.env.RELAY_MEMORY_MB;
    else process.env.RELAY_MEMORY_MB = saved;
  }
});

test('a relay upload that fails, stalls or is abandoned gives its memory share back', async (t) => {
  const full = () => upload(arriving(MAX_TRANSFER_BYTES).body, {}, MAX_TRANSFER_BYTES);
  await withFetch(() => { throw new Error('offline'); }, async () => {
    assert.equal((await (await full()).json() as any).results[0].url, null);
  });
  assert.equal((await upload(new Uint8Array(0), {}, MAX_TRANSFER_BYTES)).status, 400);
  assert.equal((await upload(arriving(2 * MiB).body, {}, MiB)).status, 413);
  let pulls = 0;
  const broken = new ReadableStream<Uint8Array>({ pull(controller) { if (pulls++ < 40) controller.enqueue(new Uint8Array(MiB)); else controller.error(new Error('gone')); } });
  assert.equal((await upload(broken, {}, MAX_TRANSFER_BYTES)).status, 502);

  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const quiet = arriving(49 * MiB, true);
  const stalled = upload(quiet.body, {}, MAX_TRANSFER_BYTES);
  const turns = async (done: () => boolean) => { for (let i = 0; i < 5000 && !done(); i++) await new Promise(resolve => setImmediate(resolve)); };
  await turns(() => quiet.pulled() === 49 * MiB);
  await turns(() => false);
  assert.equal((await upload(new Uint8Array(2 * MiB))).status, 503);
  t.mock.timers.tick(31_000);
  assert.equal((await stalled).status, 502);
  await withFetch(accepted, async () => { assert.equal((await full()).status, 200); });

  // The handler of a client that left may never run again, so the share has to lapse on its own.
  await withFetch(() => new Promise<Response>(() => {}), async () => {
    void full();
    await turns(() => false);
    assert.equal((await upload(new Uint8Array(1))).status, 503);
  });
  t.mock.timers.tick(5 * 60_000);
  await withFetch(accepted, async () => { assert.equal((await full()).status, 200); });
});
