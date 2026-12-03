import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { ClientLedger, PASS_ALLOWANCE, PASS_TTL_MS, SUSPICION, browserFetch, issuePass, suspicious, verifyPass, type SqlLike } from '../src/lib/uploadPass';
import { createApp } from '../src/server/app';
import { runBudgetCommand, type UploadStatus } from '../src/server/budget';
import { uploadLimits } from '../src/server/upload';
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
    async get(id) {
      const session = multipart.get(id);
      if (session && !session.complete) return null;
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
    op: 'reserve', client: 'other', bytes: PASS_ALLOWANCE.bytes - 3000, browser: false, pass: nonce, limits: uploadLimits(value.env),
  });
  assert.equal((await relay(pass, 2000)).status, 428);
  assert.equal((await relay(pass, 1000)).status, 200);
  assert.equal((await relay(pass, 1)).status, 428);
  assert.equal((await scripted(pass)).status, 428);

  const fresh = await issuePass(SECRET, clientPrefix('2001:db8:0:1::5'));
  assert.equal((await relay(fresh.pass, 2000)).status, 200);
  assert.equal((await scripted(fresh.pass)).status, 200);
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

type Presign = { id: string; uploadUrl: string; expires: number; burn: boolean };

function directSetup(t: TestContext, start = Date.UTC(2026, 11, 1, 12)) {
  t.mock.timers.enable({ apis: ['Date'], now: start });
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

test('purging a direct upload of the wrong format refunds it, and its URL cannot be used for free', async (t) => {
  const { value, blobs, presign, put, get } = directSetup(t);
  const grant = await presign(500);
  put(grant, new Uint8Array(500));
  assert.equal((await get(grant.id)).status, 404);
  assert.equal((await get(grant.id)).status, 404);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual((await today(value)).month, { bytes: 0, uploads: 0 });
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
