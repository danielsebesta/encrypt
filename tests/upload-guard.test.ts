import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ClientLedger, PASS_ALLOWANCE, PASS_TTL_MS, SUSPICION, browserFetch, issuePass, issueReceipt, suspicious, verifyPass, verifyReceipt, type SqlLike } from '../src/lib/uploadPass';
import { POST as sendRelay } from '../src/pages/api/send/upload';
import { createApp } from '../src/server/app';
import { clientNetwork, runBudgetCommand, type UploadStatus } from '../src/server/budget';
import { MAX_UPLOAD_MS, reconcileUploads, uploadLimits } from '../src/server/upload';
import { clientPrefix } from '../src/lib/httpLimits';
import { createChallenge, verifySolution, powDifficulty, type PowChallenge } from '../src/server/pow';
import type { BlobMeta, BlobStore, Platform } from '../src/platform/types';
import { sealPassword } from '../src/lib/passwordEnvelope';
import { RECIPIENT_ENVELOPE_MAGIC } from '../src/lib/recipientMagic';
import { sealWithKey } from '../src/lib/keyEnvelope';
import { prependEclkMagic } from '../src/lib/fileCrypto';

const SECRET = 'test-secret';
const GB = 1000 ** 3;

function sqlite(): SqlLike {
  const db = new DatabaseSync(':memory:');
  return {
    exec(query: string, ...bindings: any[]) {
      const statement = db.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? statement.all(...bindings) : (statement.run(...bindings), []);
      return { toArray: () => rows };
    },
  };
}

test('a pass verifies only for its client, secret and lifetime', async () => {
  const now = Date.now();
  const { pass, expires } = await issuePass(SECRET, '2001:db8:0:1::/64', now);
  assert.equal(expires, now + PASS_TTL_MS);
  assert.ok(!pass.includes('2001'));
  assert.ok(await verifyPass(pass, SECRET, '2001:db8:0:1::/64', now + 1000));
  assert.equal(await verifyPass(pass, SECRET, '2001:db8:0:2::/64', now), null);
  assert.equal(await verifyPass(pass, 'other-secret', '2001:db8:0:1::/64', now), null);
  assert.equal(await verifyPass(pass, undefined, '2001:db8:0:1::/64', now), null);
  assert.equal(await verifyPass(pass, SECRET, '2001:db8:0:1::/64', expires), null);
  const [v, exp, nonce, mac] = pass.split('.');
  assert.equal(await verifyPass([v, String(Number(exp) + 1000), nonce, mac].join('.'), SECRET, '2001:db8:0:1::/64', now), null);
  assert.equal(await verifyPass(`${pass}x`, SECRET, '2001:db8:0:1::/64', now), null);
  assert.equal(await verifyPass(null, SECRET, '2001:db8:0:1::/64', now), null);
  const future = await issuePass(SECRET, '203.0.113.7', now + 10 * PASS_TTL_MS);
  assert.equal(await verifyPass(future.pass, SECRET, '203.0.113.7', now), null);
});

test('fetch metadata tells our page apart from bare scripts', () => {
  const headers = (init: Record<string, string>) => new Headers(init);
  assert.equal(browserFetch(headers({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors' }), ['same-site', 'same-origin']), true);
  assert.equal(browserFetch(headers({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' }), ['same-site', 'same-origin']), false);
  assert.equal(browserFetch(headers({ 'Sec-Fetch-Site': 'same-site' }), ['same-site']), false);
  assert.equal(browserFetch(headers({}), ['same-site']), false);
  assert.equal(browserFetch(headers({ 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors' }), ['same-origin']), false);
});

test('suspicion stays out of the way of normal use', () => {
  const calm = { browser: true, hourUploads: 5, dayBytes: 100e6, globalDayBytes: 10 * GB, globalDayCap: 100 * GB };
  assert.equal(suspicious(calm, 90e6), false);
  assert.equal(suspicious({ ...calm, browser: false }, 1), true);
  assert.equal(suspicious({ ...calm, hourUploads: SUSPICION.hourlyUploads }, 1), true);
  assert.equal(suspicious({ ...calm, dayBytes: SUSPICION.clientDayBytes }, 1), true);
  assert.equal(suspicious({ ...calm, globalDayBytes: 50 * GB }, 1), true);
  assert.equal(suspicious({ browser: true, hourUploads: 0, dayBytes: 0, globalDayBytes: 99 * GB }, 1), false);
});

test('the ledger challenges bursts, honours passes within their allowance and keeps the hard cap', () => {
  const ledger = new ClientLedger(sqlite(), 'clients', 5 * GB);
  const now = Date.UTC(2026, 9, 23, 12, 0, 0);
  const base = { client: 'a', bytes: 1000, browser: true, pass: null, now };
  for (let i = 0; i < SUSPICION.hourlyUploads; i++) assert.equal(ledger.charge({ ...base, now: now + i }), 'ok');
  assert.equal(ledger.charge(base), 'challenge');
  assert.equal(ledger.charge({ ...base, client: 'b' }), 'ok');
  assert.equal(ledger.charge({ ...base, pass: 'nonce-1' }), 'ok');
  assert.equal(ledger.charge({ ...base, now: now + 3 * 3600_000 }), 'ok');

  assert.equal(ledger.charge({ ...base, client: 'c', browser: false }), 'challenge');
  assert.equal(ledger.charge({ ...base, client: 'c', browser: false, pass: 'nonce-2' }), 'ok');

  for (let i = 1; i < PASS_ALLOWANCE.uploads; i++) ledger.add({ ...base, client: 'd', pass: 'nonce-3' });
  assert.equal(ledger.charge({ ...base, client: 'd', browser: false, pass: 'nonce-3' }), 'ok');
  assert.equal(ledger.charge({ ...base, client: 'd', browser: false, pass: 'nonce-3' }), 'challenge');

  assert.equal(ledger.charge({ ...base, client: 'e', bytes: 4 * GB, pass: 'nonce-4' }), 'challenge');
  ledger.add({ ...base, client: 'e', bytes: 4.5 * GB });
  assert.equal(ledger.charge({ ...base, client: 'e', bytes: GB, pass: 'nonce-5' }), 'client');
  ledger.release('e', 4 * GB, now);
  assert.equal(ledger.charge({ ...base, client: 'e', bytes: 100e6 }), 'ok');

  assert.equal(ledger.charge({ ...base, client: 'f', globalDayBytes: 60 * GB, globalDayCap: 100 * GB }), 'challenge');
  assert.equal(ledger.charge({ ...base, client: 'f', globalDayBytes: 60 * GB, globalDayCap: 100 * GB, pass: 'nonce-6' }), 'ok');
});

test('the hourly count slides instead of resetting on the hour', () => {
  const ledger = new ClientLedger(sqlite(), 'relay', 2 * GB);
  const hourStart = Date.UTC(2026, 9, 23, 12, 0, 0);
  for (let i = 0; i < 40; i++) ledger.add({ client: 'a', bytes: 1, browser: true, pass: null, now: hourStart + 3500_000 });
  const base = { client: 'a', bytes: 1, browser: true, pass: null };
  assert.equal(ledger.check({ ...base, now: hourStart + 3600_000 + 60_000 }), 'challenge');
  assert.equal(ledger.check({ ...base, now: hourStart + 3600_000 + 3000_000 }), 'ok');
});

export function memoryBlobs(): BlobStore & { stored: Map<string, Uint8Array>; meta: Map<string, BlobMeta> } {
  const stored = new Map<string, Uint8Array>();
  const meta = new Map<string, BlobMeta>();
  const multipart = new Map<string, { parts: number; complete: boolean; chunks: Map<number, Uint8Array> }>();
  return {
    stored,
    meta,
    async put(id, body, size, info) {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      if (bytes.length !== size) throw new Error('size mismatch');
      stored.set(id, bytes);
      meta.set(id, info);
    },
    async beginMultipart(id, parts, info) {
      multipart.set(id, { parts, complete: false, chunks: new Map() });
      meta.set(id, info);
    },
    async putPart(id, index, body, size) {
      const session = multipart.get(id);
      if (!session || session.complete || index < 0 || index >= session.parts) throw new Error('Invalid part');
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      if (bytes.length !== size) throw new Error('size mismatch');
      session.chunks.set(index, bytes);
    },
    async completeMultipart(id) {
      const session = multipart.get(id);
      if (!session || session.complete) throw new Error('Invalid multipart');
      if (session.chunks.size !== session.parts) throw new Error('Incomplete');
      const total = Array.from({ length: session.parts }, (_, i) => session.chunks.get(i)!).reduce((n, c) => n + c.length, 0);
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (let i = 0; i < session.parts; i++) {
        const part = session.chunks.get(i)!;
        bytes.set(part, offset);
        offset += part.length;
      }
      stored.set(id, bytes);
      session.complete = true;
    },
    async get(id, pastExpiry = false) {
      const session = multipart.get(id);
      if (session && !session.complete) return null;
      if (!pastExpiry && Date.now() >= (meta.get(id)?.expires ?? Infinity)) return null;
      const bytes = stored.get(id);
      return bytes ? { body: new Blob([bytes as BlobPart]).stream(), size: bytes.length, uploaded: Date.now(), ...meta.get(id)! } : null;
    },
    async delete(id) {
      stored.delete(id);
      meta.delete(id);
      multipart.delete(id);
    },
  };
}

function platform(env: Record<string, string> = { UPLOAD_PASS_SECRET: SECRET }) {
  const scopes = new Map<string, SqlLike>();
  const blobs = memoryBlobs();
  const value: Platform = {
    env,
    clientIp: (request) => request.headers.get('X-Test-IP') ?? '2001:db8:0:1::5',
    budget: async <T>(scope: string, command: any) => {
      if (!scopes.has(scope)) scopes.set(scope, sqlite());
      return runBudgetCommand(scopes.get(scope)!, command) as T;
    },
    blobs,
    realtime: async () => new Response('Expected WebSocket', { status: 426 }),
    waitUntil: () => {},
  };
  return { value, blobs, app: createApp(value) };
}

const render = async () => new Response('page');
const browser = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors' };
const envelope = (size = 64) => {
  const body = new Uint8Array(size);
  body.set([69, 67, 76, 75, 69, 67, 80, 51, 1]);
  return body;
};

function upload(body: Uint8Array, headers: Record<string, string> = browser) {
  return new Request('https://example.test/upload', { method: 'POST', body: body as BodyInit, headers: { 'Content-Length': String(body.length), ...headers } });
}

async function solve(challenge: PowChallenge) {
  for (let number = 0; number <= challenge.maxnumber; number++) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${challenge.salt}${number}`)));
    if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') === challenge.challenge) {
      return { algorithm: challenge.algorithm, challenge: challenge.challenge, number, salt: challenge.salt, signature: challenge.signature };
    }
  }
  throw new Error('unsolved');
}

test('a same-origin upload is stored and downloads as the bare ciphertext', async () => {
  const { app, blobs } = platform();
  const body = envelope(80);
  const res = await app.fetch(upload(body), render);
  assert.equal(res.status, 200);
  const { id } = await res.json() as { id: string };
  assert.equal(blobs.stored.get(id)?.length, 80);
  const dl = await app.fetch(new Request(`https://example.test/dl/${id}`, { headers: browser }), render);
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('Content-Disposition')!, /attachment/);
  assert.match(dl.headers.get('Content-Security-Policy')!, /sandbox/);
  assert.deepEqual(new Uint8Array(await dl.arrayBuffer()), body.slice(4));
  assert.equal((await app.fetch(new Request('https://example.test/dl/not-an-id', { headers: browser }), render)).status, 404);
});

test('a one-time upload without a retention is served once and deleted', async () => {
  const { value, app, blobs } = platform();
  const pending: Promise<unknown>[] = [];
  value.waitUntil = (work) => { pending.push(work); };
  const res = await app.fetch(upload(envelope(80), { ...browser, 'X-Upload-Burn': '1' }), render);
  const { id, burn } = await res.json() as { id: string; burn: boolean };
  assert.equal(burn, true);
  const get = () => app.fetch(new Request(`https://example.test/dl/${id}`, { headers: browser }), render);
  const [first, second] = [await get(), await get()];
  assert.deepEqual([first.status, second.status], [200, 404]);
  await first.arrayBuffer();
  await Promise.all(pending);
  assert.equal(blobs.stored.size, 0);
});

test('only encrypted envelopes and stego PNGs are stored', async () => {
  const { app, blobs } = platform();
  const zip = new Uint8Array(64);
  zip.set([69, 67, 76, 75, 80, 75, 3, 4]);
  assert.equal((await app.fetch(upload(zip), render)).status, 400);
  assert.equal(blobs.stored.size, 0);
  const png = new Uint8Array(64);
  png.set([69, 67, 76, 75, 137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal((await app.fetch(upload(png), render)).status, 200);
  const keyBlob = prependEclkMagic(await sealWithKey(new Uint8Array(120), crypto.getRandomValues(new Uint8Array(32))));
  assert.equal((await app.fetch(upload(keyBlob), render)).status, 200);
  const recipients = new Uint8Array(64);
  recipients.set([69, 67, 76, 75, ...RECIPIENT_ENVELOPE_MAGIC]);
  assert.equal((await app.fetch(upload(recipients), render)).status, 200);
  assert.equal(blobs.stored.size, 3);
});

test('version 3 envelopes are accepted, version 2 and unknown envelope layouts are not', async () => {
  const { app, blobs } = platform();
  const sealed = prependEclkMagic(await sealPassword(new Uint8Array(100), 'secret'));
  assert.equal((await app.fetch(upload(sealed), render)).status, 200);
  assert.equal((await app.fetch(upload(envelope()), render)).status, 200);
  const ecp2 = new Uint8Array(64);
  ecp2.set([69, 67, 76, 75, 69, 67, 80, 50, 0, 9, 39, 192]);
  assert.equal((await app.fetch(upload(ecp2), render)).status, 400);
  const future = sealed.slice();
  future[8] = 2;
  assert.equal((await app.fetch(upload(future), render)).status, 400);
  const bare = new Uint8Array(64);
  bare.set([69, 67, 76, 75, 69, 67, 80, 51]);
  assert.equal((await app.fetch(upload(bare), render)).status, 400);
  assert.equal(blobs.stored.size, 2);
});

test('scripted uploads must prove work, and without a secret they are refused', async () => {
  const res = await platform().app.fetch(upload(envelope(), {}), render);
  assert.equal(res.status, 428);
  assert.deepEqual(await res.json(), { challenge: 'pow' });
  const refused = await platform({}).app.fetch(upload(envelope(), {}), render);
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('Retry-After'), '3600');
});

test("a solved challenge buys a pass for the solver's /64 and cannot be redeemed twice", async () => {
  const { app } = platform();
  const issued = await (await app.fetch(new Request('https://example.test/upload/challenge', { headers: browser }), render)).json() as PowChallenge;
  assert.equal(issued.maxnumber, powDifficulty(1));
  const solution = await solve(await createChallenge(SECRET, 500));
  const redeem = () => app.fetch(new Request('https://example.test/upload/pass', {
    method: 'POST', body: JSON.stringify({ solution }), headers: { 'Content-Type': 'application/json', ...browser },
  }), render);
  const first = await redeem();
  assert.equal(first.status, 200);
  const { pass } = await first.json() as { pass: string };
  assert.equal((await redeem()).status, 403);
  assert.equal((await app.fetch(upload(envelope(), { 'X-Upload-Pass': pass }), render)).status, 200);
  assert.equal((await app.fetch(upload(envelope(), { 'X-Upload-Pass': pass, 'X-Test-IP': '2001:db8:0:2::5' }), render)).status, 428);
});

test('proof-of-work solutions are bound to their signature and expiry, and difficulty doubles', async () => {
  const solution = await solve(await createChallenge(SECRET, 300));
  assert.ok(await verifySolution(SECRET, solution));
  assert.equal(await verifySolution('other', solution), null);
  assert.equal(await verifySolution(SECRET, { ...solution, number: solution.number + 1 }), null);
  assert.equal(await verifySolution(SECRET, solution, Date.now() + 11 * 60 * 1000), null);
  assert.equal(powDifficulty(3), powDifficulty(1) * 4);
});

test('cross-site requests and over-budget clients are turned away before any route runs', async () => {
  const { app } = platform();
  assert.equal((await app.fetch(new Request('https://example.test/upload', { method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' } }), render)).status, 403);
  assert.equal((await app.fetch(new Request('https://example.test/%61pi/turn', { headers: { 'Sec-Fetch-Site': 'cross-site' } }), render)).status, 403);
  let last = 0;
  for (let i = 0; i < 31; i++) last = (await app.fetch(new Request('https://example.test/upload/status', { headers: browser }), render)).status;
  assert.equal(last, 429);
  assert.equal(await (await app.fetch(new Request('https://example.test/'), render)).text(), 'page');
});

test('websocket upgrades are guarded like every other realtime request', async () => {
  const { app } = platform();
  const room = `https://example.test/parties/main/${'a'.repeat(64)}`;
  assert.equal(await app.guardRealtime(new Request(room, { headers: browser })), null);
  assert.equal((await app.guardRealtime(new Request(room, { headers: { 'Sec-Fetch-Site': 'cross-site' } })))?.status, 403);
  assert.equal((await app.guardRealtime(new Request('https://example.test/chat/x')))?.status, 404);
  assert.equal((await app.fetch(new Request(room, { headers: browser }), render)).status, 426);
});


test('the browser solver finds what the server checks', async () => {
  const { solvePow } = await import('../src/lib/pow');
  const challenge = await createChallenge(SECRET, 50_000);
  const seen: number[] = [];
  const solution = await solvePow(challenge, (share) => seen.push(share), new AbortController().signal);
  assert.ok(solution);
  assert.ok(await verifySolution(SECRET, solution));
  assert.equal(seen.at(-1), 1);
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await solvePow({ ...challenge, challenge: '0'.repeat(64) }, () => {}, aborted.signal), null);
});

test('one pass has a single allowance across the relay and the upload routes', async () => {
  const { app, value } = platform();
  const { pass } = await issuePass(SECRET, clientPrefix('2001:db8:0:1::5'));
  const relay = (token: string, bytes: number) => app.fetch(new Request('https://example.test/api/send/upload', {
    method: 'POST', headers: { 'Content-Length': String(bytes), 'X-Upload-Pass': token },
  }), render);
  const scripted = (token: string) => app.fetch(upload(envelope(2000), { 'X-Upload-Pass': token }), render);

  assert.equal((await scripted(pass)).status, 200);
  const nonce = pass.split('.')[2];
  await value.budget('uploads', {
    op: 'reserve', passes: true, client: 'other', network: 'elsewhere', bytes: PASS_ALLOWANCE.bytes - 3000, browser: false, pass: nonce, limits: uploadLimits(value.env),
    id: 'other', direct: false, size: 1, burn: false, closes: Date.now() + 60_000, expires: Date.now() + 120_000,
  });
  assert.equal((await relay(pass, 2000)).status, 428);
  assert.equal((await relay(pass, 1000)).status, 200);
  assert.equal((await relay(pass, 1)).status, 428);
  assert.equal((await scripted(pass)).status, 428);

  const fresh = await issuePass(SECRET, clientPrefix('2001:db8:0:1::5'));
  assert.equal((await relay(fresh.pass, 2000)).status, 200);
  assert.equal((await scripted(fresh.pass)).status, 200);
});

const relayed = (bytes: number, headers: Record<string, string> = {}, body: BodyInit | null = null) => new Request('https://example.test/api/send/upload', {
  method: 'POST', body, duplex: 'half', headers: { ...browser, 'Content-Length': String(bytes), ...headers },
} as RequestInit);
const relayedBytes = (value: Platform) => {
  const totals = new Map<string, number>();
  const run = value.budget;
  value.budget = async <T>(scope: string, command: any) => {
    const result = await run<T>(scope, command);
    if (command.op === 'relay' && result === 'ok') totals.set(command.client, (totals.get(command.client) ?? 0) + command.bytes);
    if (command.op === 'relay-refund') totals.set(command.client, totals.get(command.client)! - command.bytes);
    return result;
  };
  return () => [...totals.values()];
};
const busy = (headers: Record<string, string> = {}, status = 503) => async () => new Response('busy', { status, headers: { 'Retry-After': '20', ...headers } });

test('a relay upload refused before its body was read does not use up the daily allowance', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 12) });
  const { app, value } = platform();
  const size = 50 * 1024 * 1024;
  const send = async (answer: () => Promise<Response>, headers: Record<string, string> = {}) => {
    const { pass } = await issuePass(SECRET, clientPrefix('2001:db8:0:1::5'));
    t.mock.timers.tick(MINUTE);
    return app.fetch(relayed(size, { 'X-Upload-Pass': pass, ...headers }), answer);
  };
  const fits = Math.floor(2 * GB / size);
  for (let i = 0; i < fits + 5; i++) {
    const res = await send(busy({ 'X-Relay-Unread': '1' }), i % 2 ? { Accept: 'text/markdown' } : {});
    assert.deepEqual([res.status, res.headers.get('X-Relay-Unread'), res.headers.get('Retry-After'), await res.text()], [503, null, '20', 'busy']);
  }
  const charged: [() => Promise<Response>, Record<string, string>, number][] = [
    [busy(), {}, 503], [busy(), { 'X-Relay-Unread': '1' }, 503], [busy({ 'X-Relay-Unread': '0' }), {}, 503], [busy({ 'X-Relay-Unread': '1' }, 200), {}, 200],
  ];
  for (let i = 0; i < fits; i++) {
    const [answer, headers, status] = charged[i % charged.length];
    const res = await send(answer, headers);
    assert.deepEqual([res.status, res.headers.get('X-Relay-Unread')], [status, null]);
  }
  assert.equal((await send(render)).status, 429);
});

test('a refund that fails leaves the refusal as it is', async () => {
  const { app, value } = platform();
  const run = value.budget;
  value.budget = async <T>(scope: string, command: any) => {
    if (command.op === 'relay-refund') throw new Error('unavailable');
    return run<T>(scope, command);
  };
  const res = await app.fetch(relayed(1000), busy({ 'X-Relay-Unread': '1' }));
  assert.deepEqual([res.status, res.headers.get('X-Relay-Unread')], [503, null]);
});

test('a relay refund takes back bytes only from its own client and day, and still counts the upload', () => {
  const sql = sqlite();
  const noon = Date.UTC(2026, 10, 30, 12);
  const dailyCap = 1000;
  const charge = (client: string, bytes: number, now: number) => runBudgetCommand(sql, { op: 'relay', client, bytes, browser: true, pass: null, dailyCap }, now);
  const refund = (client: string, bytes: number, at: number, now = at) => runBudgetCommand(sql, { op: 'relay-refund', client, bytes, at }, now);
  assert.deepEqual([charge('a', 600, noon), charge('b', 1000, noon)], ['ok', 'ok']);
  refund('a', 600, noon);
  assert.deepEqual([charge('a', 1000, noon), charge('b', 1, noon)], ['ok', 'client']);
  refund('a', 5000, noon);
  assert.deepEqual([charge('a', 1001, noon), charge('a', 1000, noon)], ['client', 'ok']);

  const nextDay = noon + 24 * 60 * MINUTE;
  assert.equal(charge('a', 1000, nextDay), 'ok');
  refund('a', 1000, noon, nextDay);
  assert.equal(charge('a', 1, nextDay), 'client');

  for (let i = 0; i < SUSPICION.hourlyUploads; i++) {
    assert.equal(charge('c', 10, nextDay), 'ok');
    refund('c', 10, nextDay);
  }
  assert.equal(charge('c', 10, nextDay), 'challenge');
});

test('the relay endpoint gives back the allowance only while it has taken nothing of the body', async () => {
  const { app, value } = platform();
  const allowance = relayedBytes(value);
  const relay = async (request: Request) => await sendRelay({ request } as any) as Response;
  const send = { 'X-Send-Metadata': 'A'.repeat(120), 'X-Send-Auth': `send-v1 ${'A'.repeat(86)}` };
  const size = 50 * 1024 * 1024;
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  const holding = app.fetch(relayed(size, send, body), relay);
  source.enqueue(new Uint8Array(size - 1024));
  await new Promise(resolve => setTimeout(resolve, 100));
  const refused = await app.fetch(relayed(size, send, new Uint8Array(16)), relay);
  assert.deepEqual([refused.status, refused.headers.get('X-Relay-Unread'), allowance()], [503, null, [size]]);
  source.error(new Error('connection reset'));
  assert.equal((await holding).status, 502);
  assert.deepEqual(allowance(), [size]);
});

const today = (value: Platform) => value.budget<UploadStatus>('uploads', { op: 'status', limits: uploadLimits(value.env) });

test('a body that fails before its first bytes arrive gives the reservation back', async () => {
  const { app, value, blobs } = platform();
  for (const chunks of [[], [new Uint8Array([69, 67, 76, 75])]]) {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent < chunks.length) controller.enqueue(chunks[sent++]);
        else controller.error(new Error('connection reset'));
      },
    });
    const res = await app.fetch(new Request('https://example.test/upload', {
      method: 'POST', body, duplex: 'half', headers: { 'Content-Length': '5000', ...browser },
    } as RequestInit), render);
    assert.equal(res.status, 400);
    const status = await today(value);
    assert.deepEqual([status.today, status.month], [{ bytes: 0, uploads: 0 }, { bytes: 0, uploads: 0 }]);
  }
  assert.equal(blobs.stored.size, 0);
});

const R2_ENV = {
  UPLOAD_PASS_SECRET: SECRET, R2_ACCOUNT_ID: 'account', R2_ACCESS_KEY_ID: 'key', R2_SECRET_ACCESS_KEY: 'secret', R2_BUCKET_NAME: 'bucket',
};
const MINUTE = 60_000;

type Presign = { id: string; uploadUrl: string; receipt: string; closesIn: number; expires: number; burn: boolean };

function directSetup(t: TestContext, start = Date.UTC(2026, 11, 1, 12)) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start });
  const made = platform(R2_ENV);
  const presign = async (size: number, headers: Record<string, string> = {}) => {
    const res = await made.app.fetch(new Request('https://example.test/upload/direct', {
      method: 'POST', body: JSON.stringify({ size }), headers: { 'Content-Type': 'application/json', ...browser, ...headers },
    }), render);
    assert.equal(res.status, 200);
    return await res.json() as Presign;
  };
  const put = (grant: Presign, bytes: Uint8Array) => {
    made.blobs.stored.set(grant.id, bytes);
    made.blobs.meta.set(grant.id, { expires: grant.expires, burn: grant.burn });
  };
  const get = (id: string) => made.app.fetch(new Request(`https://example.test/dl/${id}`, { headers: browser }), render);
  const reconcile = async () => {
    assert.equal((await made.app.fetch(new Request('https://example.test/upload/status', { headers: browser }), render)).status, 200);
    return today(made.value);
  };
  return { ...made, presign, put, get, reconcile, tick: (ms: number) => t.mock.timers.tick(ms) };
}

test('a presigned upload that never arrives is refunded once its URL has run out', async (t) => {
  const { presign, reconcile, tick } = directSetup(t);
  const grant = await presign(5000, { 'X-Upload-Retention': '7d' });
  assert.equal(new URL(grant.uploadUrl).searchParams.get('X-Amz-Expires'), '3600');
  assert.deepEqual((await reconcile()).today, { bytes: 35_000, uploads: 1 });
  tick(89 * MINUTE);
  assert.deepEqual((await reconcile()).today, { bytes: 35_000, uploads: 1 });
  tick(2 * MINUTE);
  const after = await reconcile();
  assert.deepEqual([after.today, after.month], [{ bytes: 0, uploads: 0 }, { bytes: 0, uploads: 0 }]);
});

test('a one-hour upload is checked while its object can still be looked up', async (t) => {
  const { presign, reconcile, tick } = directSetup(t);
  const grant = await presign(5000, { 'X-Upload-Retention': '1h' });
  assert.equal(new URL(grant.uploadUrl).searchParams.get('X-Amz-Expires'), '1800');
  tick(46 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 0, uploads: 0 });
});

test('the next upload reconciles first, and each charge is refunded only once', async (t) => {
  const { app, value, presign, tick } = directSetup(t);
  await presign(5000);
  await presign(7000);
  tick(91 * MINUTE);
  assert.equal((await app.fetch(upload(envelope(1000)), render)).status, 200);
  assert.deepEqual((await today(value)).month, { bytes: 1000, uploads: 1 });
  tick(11 * MINUTE);
  assert.equal((await app.fetch(upload(envelope(1000)), render)).status, 200);
  assert.deepEqual((await today(value)).month, { bytes: 2000, uploads: 2 });
});

test('a stored direct upload keeps its charge, a mismatched or foreign one is removed and refunded', async (t) => {
  const { blobs, presign, put, reconcile, tick } = directSetup(t);
  const good = await presign(500);
  const short = await presign(600);
  const garbage = await presign(700);
  const flag = await presign(800, { 'X-Upload-Burn': '1' });
  put(good, envelope(500));
  put(short, envelope(599));
  put(garbage, new Uint8Array(700));
  put({ ...flag, burn: false }, envelope(800));
  tick(91 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 500, uploads: 1 });
  assert.deepEqual([...blobs.stored.keys()], [good.id]);
});

test('an upload that turns up after its refund is not served', async (t) => {
  const { blobs, presign, put, get, reconcile, tick } = directSetup(t);
  const grant = await presign(500);
  tick(91 * MINUTE);
  await reconcile();
  put(grant, envelope(500));
  assert.equal((await get(grant.id)).status, 404);
  put(grant, envelope(500));
  tick(11 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 0, uploads: 0 });
  assert.equal(blobs.stored.size, 0);
});

test('purging a direct upload of the wrong format keeps its charge until its URL has run out', async (t) => {
  const { value, blobs, presign, put, get, reconcile, tick } = directSetup(t);
  const grant = await presign(500);
  put(grant, new Uint8Array(500));
  assert.equal((await get(grant.id)).status, 404);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(blobs.stored.size, 0);
  assert.deepEqual((await today(value)).month, { bytes: 500, uploads: 1 });

  put(grant, new Uint8Array(500));
  tick(89 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 500, uploads: 1 });
  tick(2 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 0, uploads: 0 });
  assert.equal(blobs.stored.size, 0);
  put(grant, envelope(500));
  assert.equal((await get(grant.id)).status, 404);
});

test('a downloaded one-time upload keeps its charge after it is gone', async (t) => {
  const { blobs, presign, put, get, reconcile, tick } = directSetup(t);
  const grant = await presign(500, { 'X-Upload-Burn': '1' });
  put(grant, envelope(500));
  const res = await get(grant.id);
  assert.equal(res.status, 200);
  await res.arrayBuffer();
  await blobs.delete(grant.id);
  tick(91 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 500, uploads: 1 });
});

test('a refund leaves the usage of later days alone', async (t) => {
  const { app, value, presign, reconcile, tick } = directSetup(t, Date.UTC(2026, 11, 1, 23));
  await presign(5000);
  tick(70 * MINUTE);
  assert.equal((await app.fetch(upload(envelope(1000)), render)).status, 200);
  tick(30 * MINUTE);
  await reconcile();
  const status = await today(value);
  assert.deepEqual([status.today, status.month], [{ bytes: 1000, uploads: 1 }, { bytes: 1000, uploads: 1 }]);
});

test('an abandoned one-hour upload is refunded even when it is first looked up after it expired', async (t) => {
  const { blobs, value, presign, put, reconcile, tick } = directSetup(t);
  await presign(5000, { 'X-Upload-Retention': '1h' });
  const stored = await presign(700, { 'X-Upload-Retention': '1h' });
  put(stored, envelope(700));
  tick(61 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 700, uploads: 1 });
  assert.deepEqual([...blobs.stored.keys()], [stored.id]);
  await blobs.delete(stored.id);
  tick(24 * 60 * MINUTE);
  await reconcileUploads(value);
  assert.deepEqual((await today(value)).month, { bytes: 700, uploads: 1 });
});

test('the scheduled run refunds a whole backlog without any upload traffic', async (t) => {
  const { value, presign, tick } = directSetup(t);
  for (let i = 0; i < 25; i++) await presign(1000, { 'X-Test-IP': `203.0.${i}.1` });
  assert.equal((await today(value)).month.uploads, 25);
  tick(91 * MINUTE);
  await reconcileUploads(value);
  assert.deepEqual((await today(value)).month, { bytes: 0, uploads: 0 });
});

test('uploads that were already refunded do not delay the first lookup of newer ones', async (t) => {
  const { presign, reconcile, tick } = directSetup(t);
  for (let i = 0; i < 20; i++) await presign(1000, { 'X-Test-IP': `203.0.${i}.1`, 'X-Upload-Retention': '7d' });
  tick(60 * MINUTE);
  await presign(5000, { 'X-Upload-Retention': '1h' });
  tick(31 * MINUTE);
  await reconcile();
  assert.deepEqual((await reconcile()).month, { bytes: 5000, uploads: 1 });
  tick(19 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 0, uploads: 0 });
});

test('both servers settle unfinished uploads before they sweep expired ones', () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.match(read('src/worker.ts'), /const now = Date\.now\(\);\s+ctx\.waitUntil\(reconcileUploads\([^;]+\.then\(\(\) => sweepExpiredUploads\(env\.BUCKET, now\)\)\)/);
  assert.match(read('src/adapters/node/server.ts'), /reconcileUploads\(platform\)[^;]+\.then\(\(\) => blobs\.sweep\(\)\)/);
  assert.match(read('src/adapters/cloudflare/platform.ts'), /if \(!pastExpiry && Date\.now\(\) >= expires\)/);
});

const MAX_BYTES = 129 * 1024 * 1024;

test('unused presigned uploads hold only a small part of the quotas, and further ones go through the server', async (t) => {
  const { app, value, tick } = directSetup(t);
  const ask = async (ip: string, size: number) => {
    const pass = (await issuePass(SECRET, clientPrefix(ip))).pass;
    const res = await app.fetch(new Request('https://example.test/upload/direct', {
      method: 'POST', body: JSON.stringify({ size }),
      headers: { 'Content-Type': 'application/json', ...browser, 'X-Upload-Retention': '7d', 'X-Upload-Pass': pass, 'X-Test-IP': ip },
    }), render);
    assert.equal(res.status, 200);
    return (await res.json() as { mode: string }).mode;
  };
  assert.equal(await ask('198.51.100.1', MAX_BYTES), 'r2-direct');
  assert.equal(await ask('198.51.100.1', MAX_BYTES), 'relay');
  for (let i = 0; i < 40; i++) {
    await ask(`203.0.${i}.1`, MAX_BYTES);
    tick(MINUTE);
  }
  const { bytes } = (await today(value)).today;
  assert.ok(bytes > 15 * GB && bytes <= 20 * GB, String(bytes));
  assert.equal(await ask('192.0.2.1', MAX_BYTES), 'relay');
});

test('one client can hold only a limited number of unused presigned uploads', async (t) => {
  const { app, value, tick } = directSetup(t);
  const modes: string[] = [];
  for (let i = 0; i < 22; i++) {
    const res = await app.fetch(new Request('https://example.test/upload/direct', {
      method: 'POST', body: JSON.stringify({ size: 1000 }), headers: { 'Content-Type': 'application/json', ...browser },
    }), render);
    modes.push((await res.json() as { mode: string }).mode);
    tick(10_000);
  }
  assert.deepEqual([modes.filter(mode => mode === 'r2-direct').length, modes.at(-1)], [20, 'relay']);
  assert.equal((await today(value)).month.uploads, 20);
});

let reservations = 0;
function reserveDirectly(sql: SqlLike, ip: string, bytes: number, now: number) {
  const prefix = clientPrefix(ip);
  const id = `r${reservations++}`;
  const result = runBudgetCommand(sql, {
    op: 'reserve', id, direct: false, client: prefix, network: clientNetwork(prefix), bytes, size: bytes, burn: false,
    closes: now + 10 * MINUTE, expires: now + 60 * MINUTE, browser: true, pass: id, passes: true, limits: uploadLimits({}),
  }, now);
  return { id, result };
}

function drain(sql: SqlLike, ips: string[], now: number) {
  for (const ip of ips) for (const bytes of [GB, GB / 4, GB / 16]) while (reserveDirectly(sql, ip, bytes, now).result === 'ok');
  return (runBudgetCommand(sql, { op: 'status', limits: uploadLimits({}) }, now) as UploadStatus).today.bytes;
}

test('twenty greedy clients leave room for everyone else, and the daily total stays a hard ceiling', () => {
  const now = Date.UTC(2026, 11, 1, 12);
  const near = sqlite();
  const sameNetwork = drain(near, Array.from({ length: 20 }, (_, i) => `2001:db8:1:${(i + 1).toString(16)}::1`), now);
  assert.ok(sameNetwork <= 10 * GB, String(sameNetwork));
  assert.equal(reserveDirectly(near, '2001:db8:2:1::1', 100e6, now).result, 'ok');

  const far = sqlite();
  const spread = drain(far, Array.from({ length: 20 }, (_, i) => `203.0.${i}.1`), now);
  assert.ok(spread > 50 * GB && spread < 70 * GB, String(spread));
  assert.equal(reserveDirectly(far, '198.51.100.1', 7 * MAX_BYTES, now).result, 'ok');

  const all = drain(far, Array.from({ length: 250 }, (_, i) => `10.${i}.0.1`), now);
  assert.ok(all <= 100 * GB, String(all));
});

test('a client alone may use its whole allowance, and a refund restores it for its network too', () => {
  const now = Date.UTC(2026, 11, 1, 12);
  const sql = sqlite();
  const held = Array.from({ length: 5 }, () => reserveDirectly(sql, '203.0.113.1', GB, now));
  assert.deepEqual(held.map(entry => entry.result), Array(5).fill('ok'));
  assert.equal(reserveDirectly(sql, '203.0.113.1', 1, now).result, 'client');
  for (let i = 0; i < 4; i++) assert.equal(reserveDirectly(sql, '203.0.113.2', GB, now).result, 'ok');
  assert.equal(reserveDirectly(sql, '203.0.113.3', 1.5 * GB, now).result, 'client');
  runBudgetCommand(sql, { op: 'release', id: held[0].id }, now);
  runBudgetCommand(sql, { op: 'release', id: held[0].id }, now);
  assert.equal(reserveDirectly(sql, '203.0.113.3', 1.5 * GB, now).result, 'ok');
});

test('networks are the /48 of an IPv6 client and the /24 of an IPv4 one', () => {
  assert.equal(clientNetwork(clientPrefix('2001:db8:5:1::1')), '2001:db8:5::/48');
  assert.equal(clientNetwork(clientPrefix('2001:db8:5:ffff::1')), '2001:db8:5::/48');
  assert.equal(clientNetwork('203.0.113.9'), '203.0.113.0/24');
  assert.equal(clientNetwork('local'), 'local');
  for (const ip of ['192.168.1.20', '10.1.2.3', '172.16.0.9', '172.31.0.9', '127.0.0.1', '169.254.1.1', '100.64.0.1', '100.127.255.1', 'fd12:3456:789a:1::5', 'fe80::1']) {
    assert.equal(clientNetwork(clientPrefix(ip)), clientPrefix(ip), ip);
  }
  for (const [ip, network] of [['172.32.0.9', '172.32.0.0/24'], ['100.128.0.1', '100.128.0.0/24'], ['192.169.1.1', '192.169.1.0/24'], ['1.10.0.1', '1.10.0.0/24'], ['fd::1', 'fd:0:0::/48']]) {
    assert.equal(clientNetwork(clientPrefix(ip)), network);
  }
});

test('a few clients filling a route do not lock out one that has not used it', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1, 12) });
  const { app } = platform();
  const hit = async (ip: string) => (await app.fetch(new Request('https://example.test/upload', { headers: { ...browser, 'X-Test-IP': ip } }), render)).status;
  const spend = async (ip: string) => { let passed = 0; while (await hit(ip) !== 429) passed++; return passed; };
  for (let i = 0; i < 6; i++) assert.equal(await spend(`203.0.${i}.1`), 20);
  assert.equal(await spend('198.51.100.1'), 5);
  assert.equal(await spend('203.0.0.2'), 0);

  const room = (ip: string) => app.guardRealtime(new Request(`https://example.test/parties/main/${'a'.repeat(64)}`, { headers: { ...browser, 'X-Test-IP': ip } }));
  for (let i = 0; i < 10; i++) for (let j = 0; j < 60; j++) assert.equal(await room(`203.0.${i}.1`), null);
  assert.equal(await room('198.51.100.1'), null);
});

test('one network cannot supply unseen clients without end, and a route keeps a last ceiling', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1, 12) });
  const { app } = platform();
  const passed = async (ips: string[]) => {
    let count = 0;
    for (const ip of ips) {
      while ((await app.fetch(new Request('https://example.test/upload', { headers: { ...browser, 'X-Test-IP': ip } }), render)).status !== 429) count++;
    }
    return count;
  };
  assert.equal(await passed(Array.from({ length: 30 }, (_, i) => `2001:db8:1:${i + 1}::1`)), 60);
  assert.equal(await passed(Array.from({ length: 400 }, (_, i) => `10.${i >> 8}.${i & 255}.1`)), 1200 - 60);
});

const stalled = (size: number, ip: string, head = envelope(64)) => {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent) return new Promise<void>(() => {});
      sent = true;
      if (head.length) controller.enqueue(head);
      else return new Promise<void>(() => {});
    },
  }, { highWaterMark: 0 });
  return new Request('https://example.test/upload', {
    method: 'POST', body, duplex: 'half', headers: { ...browser, 'Content-Length': String(size), 'X-Upload-Retention': '7d', 'X-Test-IP': ip },
  } as RequestInit);
};
async function charged(value: Platform, bytes: number) {
  for (let i = 0; i < 5000; i++) {
    if ((await today(value)).month.bytes === bytes) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error(`never charged ${bytes}`);
}
const settled = async () => { for (let i = 0; i < 50; i++) await new Promise(resolve => setImmediate(resolve)); };

test('an upload body that stalls is cut off and its reservation returned', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 1, 12) });
  for (const head of [envelope(64), new Uint8Array(0)]) {
    const { app, value, blobs } = platform();
    const pending = app.fetch(stalled(5000, '203.0.113.1', head), render);
    await charged(value, 35_000);
    await settled();
    t.mock.timers.tick(119_000);
    await settled();
    assert.equal((await today(value)).today.bytes, 35_000);
    t.mock.timers.tick(5000);
    assert.ok((await pending).status >= 400);
    assert.deepEqual((await today(value)).today, { bytes: 0, uploads: 0 });
    assert.equal(blobs.stored.size, 0);
  }
});

test('a slow but steady upload is not cut off', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 1, 12) });
  const { app, value } = platform();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  const chunk = 4_000_000;
  const pending = app.fetch(new Request('https://example.test/upload', {
    method: 'POST', body, duplex: 'half', headers: { ...browser, 'Content-Length': String(3 * chunk) },
  } as RequestInit), render);
  await charged(value, 3 * chunk);
  for (let i = 0; i < 3; i++) {
    await settled();
    t.mock.timers.tick(100_000);
    source.enqueue(i ? new Uint8Array(chunk) : envelope(chunk));
  }
  source.close();
  assert.equal((await pending).status, 200);
});

test('a relayed upload whose request never came back is settled later', async (t) => {
  const { app, value, blobs, reconcile, tick } = directSetup(t);
  const budget = value.budget;
  const without = (...ops: string[]) => { value.budget = (async (scope: string, command: any) => {
    if (ops.includes(command.op)) throw new Error('unreachable');
    return budget(scope, command);
  }) as Platform['budget']; };

  void app.fetch(stalled(5000, '203.0.113.1'), render);
  await charged(value, 35_000);
  without('release');
  assert.equal((await app.fetch(upload(new Uint8Array(600)), render)).status, 400);
  without('settle');
  const res = await app.fetch(upload(envelope(700)), render);
  assert.equal(res.status, 200);
  without('release');
  assert.deepEqual((await today(value)).month, { bytes: 35_000 + 600 + 700, uploads: 3 });
  tick(8 * MINUTE);
  await settled();
  assert.deepEqual((await reconcile()).month, { bytes: 700, uploads: 1 });
  assert.deepEqual([...blobs.stored.keys()], [(await res.json() as { id: string }).id]);
});

test('an upload that finishes after its reservation was refunded is not kept', async (t) => {
  const { app, value, blobs, reconcile, tick } = directSetup(t);
  const put = blobs.put;
  let finish!: () => void;
  blobs.put = async (...args) => { await put(...args); await new Promise<void>(resolve => { finish = resolve; }); };
  const get = blobs.get;
  blobs.get = async () => null;
  const pending = app.fetch(upload(envelope(700)), render);
  await charged(value, 700);
  while (!finish) await settled();
  tick(60 * MINUTE);
  await reconcile();
  blobs.get = get;
  finish();
  assert.equal((await pending).status, 500);
  assert.equal(blobs.stored.size, 0);
  assert.deepEqual((await today(value)).month, { bytes: 0, uploads: 0 });
});

test('a failed relayed upload is refunded in the day and month it was charged in', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 30, 23, 59) });
  const { app, value } = platform();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
  const pending = app.fetch(new Request('https://example.test/upload', {
    method: 'POST', body, duplex: 'half', headers: { ...browser, 'Content-Length': '5000' },
  } as RequestInit), render);
  await charged(value, 5000);
  t.mock.timers.tick(2 * MINUTE);
  assert.equal((await app.fetch(upload(envelope(1000)), render)).status, 200);
  source.error(new Error('connection reset'));
  assert.equal((await pending).status, 400);
  const status = await today(value);
  assert.deepEqual([status.today, status.month], [{ bytes: 1000, uploads: 1 }, { bytes: 1000, uploads: 1 }]);
  t.mock.timers.setTime(Date.UTC(2026, 10, 30, 23, 59, 59));
  assert.deepEqual((await today(value)).month, { bytes: 0, uploads: 0 });
});

const directMode = async (app: ReturnType<typeof createApp>, ip: string, size: number, retention = '1d') => {
  const pass = (await issuePass(SECRET, clientPrefix(ip))).pass;
  const res = await app.fetch(new Request('https://example.test/upload/direct', {
    method: 'POST', body: JSON.stringify({ size }),
    headers: { 'Content-Type': 'application/json', ...browser, 'X-Upload-Retention': retention, 'X-Upload-Pass': pass, 'X-Test-IP': ip },
  }), render);
  return { status: res.status, ...await res.json() as Presign & { mode: string } };
};
const confirm = (app: ReturnType<typeof createApp>, { id, receipt }: { id: unknown; receipt?: unknown }, headers: Record<string, string> = {}) => app.fetch(new Request('https://example.test/upload/confirm', {
  method: 'POST', body: JSON.stringify({ id, receipt }), headers: { 'Content-Type': 'application/json', ...browser, ...headers },
}), render);

test('one network cannot take every open presigned upload', async (t) => {
  const { app, tick } = directSetup(t);
  let granted = 0;
  for (let client = 1; client <= 10; client++) {
    for (let i = 0; i < 20; i++) if ((await directMode(app, `2001:db8:1:${client}::1`, 21)).mode === 'r2-direct') granted++;
    tick(MINUTE);
  }
  assert.equal(granted, 40);
  assert.equal((await directMode(app, '198.51.100.1', 21)).mode, 'r2-direct');
});

test('small presigned uploads leave room for the ones a relay may not carry', async (t) => {
  const { app, tick } = directSetup(t);
  const modes: string[] = [];
  for (let i = 0; i < 12; i++) {
    for (let j = 0; j < 20; j++) modes.push((await directMode(app, `203.0.${i}.1`, 21)).mode);
    tick(MINUTE);
  }
  assert.equal(modes.filter(mode => mode === 'r2-direct').length, 100);
  assert.equal((await directMode(app, '198.51.100.1', 21)).mode, 'relay');
  assert.equal((await directMode(app, '198.51.100.1', MAX_BYTES)).mode, 'r2-direct');
});

test('a confirmed presigned upload keeps its charge and frees its place at once', async (t) => {
  const { app, value, put, get, reconcile, tick } = directSetup(t);
  const ip = '198.51.100.1';
  const first = await directMode(app, ip, MAX_BYTES, '7d');
  assert.equal((await directMode(app, ip, MAX_BYTES, '7d')).mode, 'relay');
  put(first, envelope(MAX_BYTES));
  for (let i = 0; i < 2; i++) assert.deepEqual(await (await confirm(app, first, { 'X-Test-IP': ip })).json(), { stored: true });
  assert.equal((await directMode(app, ip, MAX_BYTES, '7d')).mode, 'r2-direct');
  assert.equal((await today(value)).today.bytes, 14 * MAX_BYTES);
  tick(91 * MINUTE);
  assert.equal((await reconcile()).today.bytes, 7 * MAX_BYTES);
  const res = await get(first.id);
  assert.equal(res.status, 200);
  await res.body?.cancel();
});

test('only the receipt of an upload gets an answer about it, and every other id is refused alike', async (t) => {
  const { app, blobs, presign, put, reconcile, tick } = directSetup(t);
  const [missing, short, stored] = [await presign(500), await presign(600), await presign(700)];
  put(short, envelope(599));
  put(stored, envelope(700));
  const lookups: string[] = [];
  const get = blobs.get;
  blobs.get = (id, past) => { lookups.push(id); return get(id, past); };
  const forged = `${stored.expires}.${'A'.repeat(43)}`;
  const answers = [];
  for (const receipt of [undefined, null, 5, '', forged, missing.receipt, `${stored.expires + 1}${stored.receipt.slice(stored.receipt.indexOf('.'))}`]) {
    answers.push(await confirm(app, { id: stored.id, receipt }));
  }
  answers.push(await confirm(app, { id: crypto.randomUUID(), receipt: stored.receipt }));
  for (const res of answers) assert.deepEqual([res.status, await res.json()], [403, { error: 'Forbidden' }]);
  assert.deepEqual(lookups, []);

  assert.deepEqual(await (await confirm(app, missing)).json(), { stored: false });
  assert.deepEqual(await (await confirm(app, short)).json(), { stored: false });
  assert.deepEqual(lookups, [missing.id, short.id]);
  await blobs.delete(stored.id);
  tick(91 * MINUTE);
  assert.deepEqual((await reconcile()).month, { bytes: 0, uploads: 0 });

  assert.equal((await confirm(app, { id: 'nonsense' })).status, 400);
  assert.equal((await confirm(app, { id: 5 })).status, 400);
  assert.equal((await confirm(app, missing, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await app.fetch(new Request('https://example.test/upload/confirm', { headers: browser }), render)).status, 405);
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await confirm(app, missing)).status;
  assert.equal(last, 429);
});

test('a steady upload at 64 kbit/s is accepted, one that stops after a fast start is not', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 1, 12) });
  for (const steady of [true, false]) {
    const { app, value } = platform();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
    const chunk = 800_000;
    const pending = app.fetch(new Request('https://example.test/upload', {
      method: 'POST', body, duplex: 'half', headers: { ...browser, 'Content-Length': String(25 * chunk) },
    } as RequestInit), render);
    await charged(value, 25 * chunk);
    source.enqueue(envelope(chunk));
    if (!steady) {
      for (let i = 0; i < 10; i++) source.enqueue(new Uint8Array(chunk));
      await settled();
      t.mock.timers.tick(121_000);
      assert.equal((await pending).status, 500);
      assert.equal((await today(value)).today.bytes, 0);
      continue;
    }
    for (let i = 1; i < 25; i++) {
      await settled();
      t.mock.timers.tick(100_000);
      source.enqueue(new Uint8Array(chunk));
    }
    source.close();
    assert.equal((await pending).status, 200);
  }
});

test('the largest upload fits the accepted pace, and the Node server waits that long', () => {
  assert.ok(MAX_UPLOAD_MS >= MAX_BYTES / 4);
  assert.match(readFileSync(new URL('../src/adapters/node/server.ts', import.meta.url), 'utf8'), /requestTimeout: MAX_UPLOAD_MS,/);
});

test('uploads count as unavailable once a new client would be refused, and that refusal is not one to retry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1, 12) });
  const now = Date.now();
  const { app, value } = platform();
  const available = async () => (await today(value)).available;
  const fill = (bytes: number, id: string) => value.budget('uploads', {
    op: 'reserve', passes: true, id, direct: false, client: id, network: id, bytes, size: bytes, burn: false, browser: true, pass: id,
    closes: now + 60_000, expires: now + 120_000, limits: { ...uploadLimits({}), dailyBytesPerClient: 100 * GB },
  });
  for (let i = 0; i < 48; i++) assert.equal(await fill(2 * GB, `a${i}`), 'ok');
  assert.equal(await available(), true);
  assert.equal(await fill(1.5 * GB, 'b'), 'ok');
  assert.equal(await available(), false);
  const { pass } = await issuePass(SECRET, '198.51.100.1');
  const res = await app.fetch(new Request('https://example.test/upload', {
    method: 'POST', body: envelope(), headers: { ...browser, 'Content-Length': String(MAX_BYTES), 'X-Test-IP': '198.51.100.1', 'X-Upload-Pass': pass },
  }), render);
  assert.equal(res.status, 507);
});

test('an instance that gives each client less than one largest file still offers uploads', () => {
  const status = runBudgetCommand(sqlite(), { op: 'status', limits: uploadLimits({ UPLOAD_CLIENT_DAILY_GB: '0.1' }) }) as UploadStatus;
  assert.equal(status.available, true);
});

test('a store that fails after saving leaves nothing uncounted', async (t) => {
  for (const deletable of [true, false]) {
    const { app, value, blobs, reconcile, tick } = directSetup(t);
    const { put, delete: remove } = blobs;
    blobs.put = async (...args) => { await put(...args); throw new Error('answer lost'); };
    if (!deletable) blobs.delete = async () => { throw new Error('unreachable'); };
    assert.equal((await app.fetch(upload(envelope(700)), render)).status, 500);
    assert.deepEqual([blobs.stored.size, (await today(value)).month.bytes], deletable ? [0, 0] : [1, 700]);
    blobs.delete = remove;
    tick(60 * MINUTE);
    const { month } = await reconcile();
    assert.equal(month.bytes, blobs.stored.size * 700);
    t.mock.timers.reset();
  }
});

test('routes that cost money stay near their shared ceiling however many networks ask', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1, 12) });
  const { app } = platform();
  for (const [path, most] of [['/api/shorten', 360], ['/api/turn', 360], ['/api/send/upload', 180], ['/api/send/fetch', 360]] as const) {
    let passed = 0;
    for (let i = 0; i < 200; i++) {
      while ((await app.fetch(new Request(`https://example.test${path}`, { headers: { ...browser, 'X-Test-IP': `2001:db8:${i.toString(16)}::1` } }), render)).status !== 429) passed++;
    }
    assert.equal(passed, most, path);
  }
});

test('who made an upload is forgotten with its refund, and at the latest the next day', () => {
  const now = Date.UTC(2026, 11, 1, 23, 58);
  const sql = sqlite();
  const owners = () => sql.exec('SELECT client, network FROM pending ORDER BY id').toArray().map(row => `${row.client}|${row.network}`);
  runBudgetCommand(sql, { op: 'salt' }, now);
  const [first] = [reserveDirectly(sql, '203.0.113.1', GB, now), reserveDirectly(sql, '203.0.113.1', GB, now)];
  runBudgetCommand(sql, { op: 'settle', id: first.id, outcome: 'void' }, now + 10 * MINUTE);
  assert.deepEqual(owners().sort(), ['203.0.113.1|203.0.113.0/24', '|']);
  runBudgetCommand(sql, { op: 'salt' }, now + 10 * MINUTE);
  assert.deepEqual(owners(), ['|', '|']);
  assert.equal((runBudgetCommand(sql, { op: 'status', limits: uploadLimits({}) }, now) as UploadStatus).today.bytes, GB);
});

test('a presigned upload that arrives after its refund is answered as not kept', async (t) => {
  const { app, blobs, presign, put, get, reconcile, tick } = directSetup(t);
  for (const [retention, minutes] of [['1d', 91], ['1h', 46]] as const) {
    const grant = await presign(500, { 'X-Upload-Retention': retention });
    assert.equal(grant.closesIn, (minutes - 1) * MINUTE);
    tick(minutes * MINUTE);
    await reconcile();
    put(grant, envelope(500));
    assert.deepEqual(await (await confirm(app, grant)).json(), { stored: false }, retention);
    assert.equal((await get(grant.id)).status, 404);
    tick(11 * MINUTE);
    assert.deepEqual((await reconcile()).month, { bytes: 0, uploads: 0 });
    assert.equal(blobs.stored.size, 0);
  }
});

test('a late presigned upload that was not refunded yet is kept, one that expired meanwhile is not', async (t) => {
  const { app, presign, put, get, reconcile, tick } = directSetup(t);
  const day = await presign(500);
  const hour = await presign(600, { 'X-Upload-Retention': '1h' });
  tick(91 * MINUTE);
  put(day, envelope(500));
  put(hour, envelope(600));
  assert.deepEqual(await (await confirm(app, day)).json(), { stored: true });
  assert.deepEqual(await (await confirm(app, hour)).json(), { stored: false });
  await reconcile();
  assert.equal((await get(day.id)).status, 200);
  assert.equal((await get(hour.id)).status, 404);
});

test('an upload is confirmed from another address and after midnight, and never tells whether it was taken', async (t) => {
  const { app, presign, put, get, tick } = directSetup(t, Date.UTC(2026, 11, 1, 23, 50));
  const grant = await presign(500, { 'X-Upload-Burn': '1' });
  tick(20 * MINUTE);
  await presign(600);
  put(grant, envelope(500));
  const elsewhere = { 'X-Test-IP': '198.51.100.1' };
  assert.deepEqual(await (await confirm(app, grant, elsewhere)).json(), { stored: true });
  const res = await get(grant.id);
  assert.equal(res.status, 200);
  await res.arrayBuffer();
  assert.equal((await get(grant.id)).status, 404);
  assert.deepEqual(await (await confirm(app, grant, elsewhere)).json(), { stored: true });
});

test('a confirmation the server cannot check is not answered as a loss', async (t) => {
  const { app, blobs, presign, put } = directSetup(t);
  const grant = await presign(500);
  put(grant, envelope(500));
  const get = blobs.get;
  blobs.get = async () => { throw new Error('store down'); };
  assert.equal((await confirm(app, grant)).status, 503);
  blobs.get = get;
  assert.deepEqual(await (await confirm(app, grant)).json(), { stored: true });
});

test('a receipt holds only for its upload, expiry and secret', async () => {
  const receipt = await issueReceipt(SECRET, 'a', 1000);
  assert.equal(await verifyReceipt(receipt, SECRET, 'a'), 1000);
  assert.equal(await verifyReceipt(receipt, SECRET, 'b'), null);
  assert.equal(await verifyReceipt(receipt, 'other', 'a'), null);
  assert.equal(await verifyReceipt(receipt.replace('1000', '2000'), SECRET, 'a'), null);
});

test('declared sizes alone fill half of the open presigned uploads, and the rest takes proof of work', async (t) => {
  const { app, value, reconcile, tick } = directSetup(t);
  const ask = async (ip: string, size: number, pass?: string) => {
    const res = await app.fetch(new Request('https://example.test/upload/direct', {
      method: 'POST', body: JSON.stringify({ size }),
      headers: { 'Content-Type': 'application/json', ...browser, 'X-Upload-Retention': '1d', 'X-Test-IP': ip, ...(pass ? { 'X-Upload-Pass': pass } : {}) },
    }), render);
    const body = await res.json() as { mode?: string; challenge?: string };
    return body.mode ?? body.challenge;
  };
  for (let round = 0; round < 3; round++) {
    const answers: unknown[] = [];
    for (let network = 0; network < 11; network++) {
      for (const host of [1, 2]) for (let i = 0; i < 7; i++) answers.push(await ask(`203.0.${network}.${host}`, MAX_BYTES));
      tick(MINUTE);
    }
    assert.ok((await today(value)).today.bytes <= 10 * GB);
    assert.equal(answers.filter(mode => mode === 'r2-direct').length, 73);
    assert.equal(answers.at(-1), 'pow');
    assert.equal(await ask('198.51.100.1', MAX_BYTES), 'pow');
    assert.equal(await ask('198.51.100.1', 5000), 'r2-direct');
    assert.equal(await ask('198.51.100.1', MAX_BYTES, (await issuePass(SECRET, '198.51.100.1')).pass), 'r2-direct');
    tick(103 * MINUTE);
    for (let i = 0; i < 10; i++) await reconcile();
    assert.equal((await today(value)).today.bytes, 0);
  }
});

test('refunds do not give a pass its allowance back, and an instance that cannot issue passes asks for none', () => {
  const now = Date.UTC(2026, 11, 1, 12);
  const sql = sqlite();
  const ask = (i: number, passes: boolean, pass: string | null = null) => runBudgetCommand(sql, {
    op: 'reserve', id: `n${i}`, direct: true, client: `c${i}`, network: `c${i}`, bytes: MAX_BYTES, size: MAX_BYTES, burn: false,
    closes: now + 90 * MINUTE, expires: now + 1440 * MINUTE, browser: true, pass, passes, limits: uploadLimits({}),
  }, now);
  for (let i = 0; i < 100; i++) assert.equal(ask(i, false), 'ok');
  assert.equal(ask(100, true), 'challenge');
  for (let i = 0; i < 14; i++) {
    assert.equal(ask(100, true, 'pass'), 'ok');
    runBudgetCommand(sql, { op: 'release', id: 'n100' }, now);
  }
  assert.equal(ask(100, true, 'pass'), 'challenge');
  assert.equal(ask(100, false), 'ok');
});
