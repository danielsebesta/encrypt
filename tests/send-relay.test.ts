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

async function withMemory<T>(value: string | undefined, work: () => Promise<T>): Promise<T> {
  const saved = process.env.RELAY_MEMORY_MB;
  const set = (next: string | undefined) => { if (next === undefined) delete process.env.RELAY_MEMORY_MB; else process.env.RELAY_MEMORY_MB = next; };
  set(value);
  try { return await work(); } finally { set(saved); }
}

/** A body whose bytes arrive when the test says so. `asking` is true while its reader has taken everything and waits for more. */
function sending(content?: Uint8Array): { body: ReadableStream<Uint8Array>; send: (bytes: number) => void; end: () => void; asking: () => boolean } {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let open = true;
  let asked = false;
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; }, pull() { asked = true; }, cancel() { open = false; } }, { highWaterMark: 0 });
  return {
    body,
    send: bytes => { asked = false; if (open) controller.enqueue(content?.slice(sent, sent += bytes) ?? new Uint8Array(bytes)); },
    end: () => { asked = false; if (open) controller.close(); },
    asking: () => open && asked,
  };
}

const from = (ip: string) => ({ 'CF-Connecting-IP': ip });

async function until(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 30_000;
  while (!condition() && performance.now() < deadline) await new Promise(resolve => setImmediate(resolve));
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
  await withMemory('96', () => withSlowInstances(async (outbound, finish) => {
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
  }));
});

test('a body that arrives while the memory is full waits, and goes on once there is room', async () => {
  await withMemory('96', () => withSlowInstances(async (outbound, finish) => {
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
  }));
});

test('a body that finds no room for too long is refused as busy and gives back what it held', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withMemory('96', () => withSlowInstances(async (outbound, finish) => {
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
  }));
});

test('by default two of the largest uploads from different networks fit, however much one network holds', async () => {
  for (const memory of [undefined, '128', '140', '160']) {
    await withMemory(memory, () => withSlowInstances(async (outbound, finish) => {
      const greedy = [upload(arriving(MAX_TRANSFER_BYTES).body, from('198.51.100.7'), MAX_TRANSFER_BYTES)];
      await until(() => outbound() === 1);
      const answers: number[] = [];
      for (let i = 0; i < 40; i++) {
        const more = upload(arriving(MiB).body, from(`198.51.100.${i}`), MiB);
        greedy.push(more);
        void more.then(({ status }) => answers.push(status));
        await until(() => outbound() + answers.length === i + 2);
      }
      assert.ok(answers.length > 0 && answers.every(status => status === 503));
      const before = outbound();
      const other = upload(arriving(MAX_TRANSFER_BYTES).body, from('203.0.113.9'), MAX_TRANSFER_BYTES);
      await until(() => outbound() === before + 1);
      finish();
      assert.equal((await other).status, 200);
      await Promise.all(greedy);
    }));
  }
});

test('a Workers isolate, which has little memory, keeps to one of the largest uploads unless told otherwise', async (t) => {
  t.mock.getter(globalThis, 'navigator', () => ({ userAgent: 'Cloudflare-Workers' }) as Navigator);
  const second = (memory: string | undefined) => withMemory(memory, async () => {
    let status = 0;
    await withSlowInstances(async (outbound, finish) => {
      const first = upload(arriving(MAX_TRANSFER_BYTES).body, from('198.51.100.7'), MAX_TRANSFER_BYTES);
      await until(() => outbound() === 1);
      const other = upload(arriving(MAX_TRANSFER_BYTES).body, from('203.0.113.9'), MAX_TRANSFER_BYTES);
      void other.then(response => { status = response.status; });
      await until(() => outbound() === 2 || status > 0);
      finish();
      await Promise.all([first, other]);
    });
    return status;
  });
  assert.equal(await second(undefined), 503);
  assert.equal(await second('128'), 200);
});

test('RELAY_MEMORY_MB makes room for more, and never less than one full upload', async () => {
  await withMemory('200', () => withSlowInstances(async (outbound, finish) => {
    const both = ['198.51.100.7', '198.51.100.8'].map(ip => upload(arriving(MAX_TRANSFER_BYTES).body, from(ip), MAX_TRANSFER_BYTES));
    await until(() => outbound() === 2);
    finish();
    for (const answer of both) assert.equal((await answer).status, 200);
  }));
  for (const value of ['10', '-1', 'lots']) {
    await withMemory(value, () => withFetch(accepted, async () => {
      assert.equal((await upload(new Uint8Array(1), {}, MAX_TRANSFER_BYTES)).status, 200);
    }));
  }
});

test('memory stays taken only while bytes keep coming in proportion to it', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const turns = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };
  /** Sends `first` bytes at once and then `bytesPerSecond`, and says when it was answered. */
  const run = async (size: number, first: number, bytesPerSecond: number, everySeconds = 1) => {
    const { body, send, end } = sending();
    let status = 0;
    const answer = upload(body, from('198.51.100.7'), size).then(response => { status = response.status; });
    let left = size;
    const next = (bytes: number) => { const part = Math.min(left, bytes); left -= part; if (part > 0) send(part); if (left === 0) { left = -1; end(); } };
    if (first) next(first);
    await turns();
    let seconds = 0;
    while (!status && seconds < 3600) {
      t.mock.timers.tick(1000);
      seconds++;
      if (seconds % everySeconds === 0 && left > 0) next(bytesPerSecond * everySeconds);
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
    }
    await answer;
    return { status, seconds };
  };
  await withFetch(accepted, async () => {
    for (const [first, rate, every] of [[22 * MiB, 1, 25], [22 * MiB, 4000, 1], [49 * MiB, 1000, 10], [22 * MiB, 32_000, 1]]) {
      const trickle = await run(MAX_TRANSFER_BYTES, first, rate, every);
      assert.equal(trickle.status, 502);
      assert.ok(trickle.seconds <= 75, `${first} then ${rate} B/s held for ${trickle.seconds} s`);
      assert.equal((await upload(arriving(MAX_TRANSFER_BYTES).body, from('203.0.113.9'), MAX_TRANSFER_BYTES)).status, 200);
    }
    for (const [size, rate] of [[MAX_TRANSFER_BYTES, 125_000], [10 * MiB, 32_000], [MiB, 4096]]) {
      assert.equal((await run(size, 0, rate)).status, 200, `${size} at ${rate} B/s`);
    }
    assert.equal((await run(20 * MiB, 0, 125_000, 20)).status, 200);
  });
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
  assert.equal((await upload(new Uint8Array(5 * MiB))).status, 503);
  t.mock.timers.tick(31_000);
  assert.equal((await stalled).status, 502);
  await withFetch(accepted, async () => { assert.equal((await full()).status, 200); });

  // The handler of a client that left may never run again, so the share has to lapse on its own.
  await withFetch(() => new Promise<Response>(() => {}), async () => {
    void full();
    await turns(() => false);
    assert.equal((await upload(new Uint8Array(4 * MiB))).status, 503);
  });
  t.mock.timers.tick(5 * 60_000);
  await withFetch(accepted, async () => { assert.equal((await full()).status, 200); });
});

const PINNED = { 'X-Send-Instance': EU[0] };

/** Whether the pinned instance is offered only after the others. */
const demoted = async () => withFetch(() => Response.json({}), async () => {
  for (let i = 0; i < 200; i++) if ((await offer())!.host === EU[0]) return false;
  return true;
});

/** A body in chunks of the size a server sees, each filled with its number, so a missing or swapped one shows. */
function numbered(bytes: number): ReadableStream<Uint8Array> {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === bytes) return controller.close();
      const chunk = new Uint8Array(Math.min(64 * 1024, bytes - sent)).fill((sent / (64 * 1024)) % 251);
      sent += chunk.length;
      controller.enqueue(chunk);
    },
  }, { highWaterMark: 0 });
}

test('where memory is short, large uploads that name their instance pass through side by side without being held', async () => {
  setFlagsFromString('--expose-gc');
  const collect = runInNewContext('gc') as () => void;
  const lengths: unknown[] = [];
  const received: number[] = [];
  let correct = true;
  let read = () => {};
  const reading = new Promise<void>(resolve => { read = resolve; });
  const server = createServer(async (request, response) => {
    const index = lengths.push([request.headers['content-length'], request.headers['transfer-encoding']]) - 1;
    received[index] = 0;
    await reading;
    for await (const chunk of request) {
      for (let i = 0; i < chunk.length; i += 997) correct &&= chunk[i] === Math.floor((received[index] + i) / (64 * 1024)) % 251;
      received[index] += chunk.length;
    }
    response.setHeader('Content-Type', 'application/json');
    response.end('{"url":"https://upload.nolog.cz/download/0123456789abcdef/"}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const realFetch = globalThis.fetch;
  try {
    await withMemory('96', () => withSlowInstances(async (outbound, finish) => {
      const holding = upload(arriving(30 * MiB).body, from('198.51.100.7'), 30 * MiB);
      await until(() => outbound() === 1);
      assert.equal((await upload(arriving(MAX_TRANSFER_BYTES).body, from('203.0.113.9'), MAX_TRANSFER_BYTES)).status, 503);
      collect();
      const before = process.memoryUsage().arrayBuffers;
      await withFetch((_url, init) => realFetch(local, init), async () => {
        const passing = ['203.0.113.9', '203.0.113.9', '192.0.2.4'].map(ip => upload(numbered(MAX_TRANSFER_BYTES), { ...from(ip), ...PINNED }, MAX_TRANSFER_BYTES));
        await until(() => lengths.length === 3);
        await new Promise(resolve => setTimeout(resolve, 300));
        collect();
        const extra = process.memoryUsage().arrayBuffers - before;
        read();
        for (const answer of await Promise.all(passing)) {
          assert.equal(answer.status, 200);
          assert.match((await answer.json() as any).results[0].url, /^https:\/\/upload\.nolog\.cz\//);
        }
        assert.ok(extra < 10 * MiB, `held ${extra} more bytes`);
      });
      finish();
      assert.equal((await holding).status, 200);
    }));
    assert.deepEqual(lengths, Array(3).fill([String(MAX_TRANSFER_BYTES), undefined]));
    assert.deepEqual(received, Array(3).fill(MAX_TRANSFER_BYTES));
    assert.equal(correct, true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('an upload that names its instance and runs out of memory halfway goes on without it and frees what it held', async () => {
  await withMemory('96', async () => {
    const bytes = Uint8Array.from({ length: 45 * MiB }, (_, i) => (i * 31) % 251);
    const { body, send, end, asking } = sending(bytes);
    let sent: Uint8Array | undefined;
    await withFetch(async (_url, init) => {
      if (init?.headers && (init.headers as Record<string, string>)['Content-Length'] !== String(bytes.length)) return accepted();
      sent = new Uint8Array(await new Response(init?.body).arrayBuffer());
      return accepted();
    }, async () => {
      const passing = upload(body, { ...from('203.0.113.9'), ...PINNED }, bytes.length);
      send(20 * MiB + 1);
      await until(asking);
      const blocker = sending();
      const holding = upload(blocker.body, from('198.51.100.7'), 44 * MiB);
      blocker.send(43 * MiB);
      await until(blocker.asking);
      for (let i = 0; i < 24; i++) send(MiB);
      await until(asking);
      assert.equal(sent, undefined);
      assert.equal((await upload(arriving(30 * MiB).body, from('192.0.2.4'), 30 * MiB)).status, 200);
      send(MiB - 1);
      end();
      assert.equal((await passing).status, 200);
      blocker.send(MiB);
      blocker.end();
      assert.equal((await holding).status, 200);
    });
    assert.ok(sent && Buffer.compare(sent, bytes) === 0);
  });
});

test('a passed on upload is as bound to its pace as a held one, and only the instance answers for its own failures', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() + 60 * 60_000 });
  const drain = async (_url: string, init?: RequestInit) => { await new Response(init?.body).arrayBuffer(); return accepted(); };
  let unanswered: AbortSignal | undefined;
  const silent = (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
    unanswered = init!.signal!;
    unanswered.addEventListener('abort', () => reject(unanswered!.reason));
  });
  /** What becomes of a pinned upload while another one takes the memory, and after how many seconds. */
  const run = async (size: number, first: number, bytesPerSecond: number, instance: Parameters<typeof withFetch>[0], cutAt = size) => withMemory('96', async () => {
    let release: (() => void) | undefined;
    const { body, send, end, asking } = sending();
    let answer: Response | undefined;
    let seconds = 0;
    const onlyTimeHelps = () => answer !== undefined || asking() || unanswered?.aborted === false;
    await withFetch((url, init) => release ? instance(url, init) : new Promise(resolve => { release = () => resolve(accepted()); }), async () => {
      // Its success clears the failures of its instance, so it must not land on the one under test.
      const holding = upload(arriving(48 * MiB).body, { ...from('198.51.100.7'), 'X-Send-Instance': EU[1] }, 48 * MiB);
      await until(() => release !== undefined);
      const passing = upload(body, { ...from('203.0.113.9'), ...PINNED }, size).then(response => { answer = response; });
      let left = cutAt;
      const next = (bytes: number) => { const part = Math.min(left, bytes); left -= part; if (part > 0) send(part); if (left === 0) { left = -1; end(); } };
      next(first);
      await until(onlyTimeHelps);
      while (!answer && seconds < 1000) {
        t.mock.timers.tick(1000);
        seconds++;
        if (left > 0) next(bytesPerSecond);
        await until(onlyTimeHelps);
      }
      await passing;
      release!();
      await holding;
    });
    return { status: answer!.status, url: (await answer!.json() as any).results?.[0].url, seconds };
  });
  const size = 49 * MiB;

  assert.equal((await run(size, 1, 125_000, drain)).status, 200);
  const trickle = await run(size, 22 * MiB, 1000, drain);
  assert.equal(trickle.status, 502);
  assert.ok(trickle.seconds <= 75, `${trickle.seconds} s`);
  assert.equal((await run(size, 2 * MiB, 2 * MiB, drain, 40 * MiB)).status, 502);
  assert.equal((await run(size, 1, 125_000, async (url, init) => { await drain(url, init); return new Response('', { status: 502 }); })).url, null);
  assert.equal(await demoted(), false);

  const early = await run(size, MiB, 1, () => Response.json({ url: 'https://upload.nolog.cz/download/0123456789abcdef/' }));
  assert.deepEqual([early.status, early.url], [200, null]);
  assert.equal(await demoted(), true);
  t.mock.timers.tick(11 * 60_000);
  const stuck = await run(size, size, 0, silent);
  assert.deepEqual([stuck.status, stuck.url], [200, null]);
  assert.ok(stuck.seconds <= 90, `${stuck.seconds} s`);
  assert.equal(await demoted(), true);
});

test('an instance that hangs up on a sender who has gone quiet is not blamed for it', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() + 3 * 60 * 60_000 });
  const size = 49 * MiB;
  const quietFor = async (ms: number) => withMemory('96', async () => {
    let release: (() => void) | undefined;
    let hangUp: (() => void) | undefined;
    const { body, send, asking } = sending();
    await withFetch((_url, init) => new Promise<Response>((resolve, reject) => {
      if (!release) { release = () => resolve(accepted()); return; }
      void new Response(init?.body).arrayBuffer().catch(() => {});
      hangUp = () => reject(new TypeError('fetch failed'));
    }), async () => {
      const holding = upload(arriving(48 * MiB).body, { ...from('198.51.100.7'), 'X-Send-Instance': EU[1] }, 48 * MiB);
      await until(() => release !== undefined);
      const passing = upload(body, { ...from('203.0.113.9'), ...PINNED }, size);
      send(64 * 1024);
      await until(() => hangUp !== undefined && asking());
      t.mock.timers.tick(ms);
      hangUp!();
      const answer = await passing;
      assert.equal(answer.status, 200);
      assert.match((await answer.json() as any).results[0].error, /fetch failed/);
      release!();
      await holding;
    });
  });
  await quietFor(20_000);
  assert.equal(await demoted(), false);
  await quietFor(5_000);
  assert.equal(await demoted(), true, 'one that hangs up on a sender who kept up is');
});
