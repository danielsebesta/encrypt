import {
  MAX_FIRST_PARTY_BYTES,
  SLOW_TRANSFER_TIMEOUT_MS,
  clientPrefix,
  readJsonLimited,
} from '../lib/httpLimits';
import { MIN_BYTES_PER_MS } from '../lib/httpProgress';
import { KEY_ENVELOPE_MAGIC } from '../lib/keyEnvelope';
import { PASSWORD_ENVELOPE_MAGIC } from '../lib/passwordEnvelope';
import { RECIPIENT_ENVELOPE_MAGIC } from '../lib/recipientMagic';
import {
  BLOB_ID_RE,
  BURN_HEADER,
  DEFAULT_RETENTION,
  RETENTION_HEADER,
  RETENTION_MS,
  blobId,
  isRetention,
  retentionDays,
  retentionOfId,
  uuidOfId,
  type Retention,
} from '../lib/retention';
import { siteName } from '../lib/siteBrand';
import { PASS_HEADER, browserFetch, issuePass, issueReceipt, verifyPass, verifyReceipt } from '../lib/uploadPass';
import type { PendingUpload, Platform, UploadLimits } from '../platform/types';
import { clientNetwork, type DueUpload, type Reservation, type UploadStatus } from './budget';
import { createChallenge, parseSolution, powDifficulty, verifySolution } from './pow';
import { signR2PutUrl } from './r2Presign';

export const UPLOAD_SCOPE = 'uploads';
export const DOWNLOAD_SCOPE = 'downloads';
const GB = 1000 ** 3;
const MAGIC_BYTES = new Uint8Array([69, 67, 76, 75]);
const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const FORMATS = [PASSWORD_ENVELOPE_MAGIC, KEY_ENVELOPE_MAGIC, RECIPIENT_ENVELOPE_MAGIC, PNG_SIGNATURE];
const HEAD_BYTES = MAGIC_BYTES.length + Math.max(...FORMATS.map(format => format.length));
const PRESIGN_MAX_SECONDS = 60 * 60;
const STORE_MARGIN_MS = 5 * 60 * 1000;
const SCHEDULED_BATCHES = 20;

const enc = new TextEncoder();
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');

const gigabytes = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return (Number.isFinite(n) && n > 0 ? n : fallback) * GB;
};

// Defaults keep Cloudflare R2 under about $1 a month; self-hosted instances size them to their disk. Byte quotas count
// stored byte-days: an upload is charged its size once per day it is kept, so a 7-day upload costs seven times as much.
export function uploadLimits(env: Platform['env']): UploadLimits {
  return {
    monthlyBytes: gigabytes(env.UPLOAD_MONTHLY_GB, 1000),
    monthlyUploads: Number(env.UPLOAD_MONTHLY_FILES) > 0 ? Number(env.UPLOAD_MONTHLY_FILES) : 500_000,
    dailyBytes: gigabytes(env.UPLOAD_DAILY_GB, 100),
    dailyBytesPerClient: gigabytes(env.UPLOAD_CLIENT_DAILY_GB, 5),
    maxFileBytes: MAX_FIRST_PARTY_BYTES,
  };
}

/** One secret signs passes and challenges; each use gets its own label so the keys never coincide. */
export function challengeSecret(env: Platform['env']): string {
  return env.UPLOAD_PASS_SECRET || env.RATE_LIMIT_SECRET || env.ROOM_TURN_SECRET || '';
}

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });
}

function secondsUntilTomorrow(): string {
  return String(Math.ceil((86_400_000 - (Date.now() % 86_400_000)) / 1000));
}

let saltCache: { day: string; salt: string } | null = null;

async function clientId(platform: Platform, prefix: string): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  if (saltCache?.day !== day) saltCache = { day, salt: await platform.budget<string>(UPLOAD_SCOPE, { op: 'salt' }) };
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(`${saltCache.salt}:${prefix}`)));
}

function directStorage(env: Platform['env']) {
  const accountId = env.R2_ACCOUNT_ID || env.CLOUDFLARE_ACCOUNT_ID || env.CF_ACCOUNT_ID;
  const accessKeyId = env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
  const bucketName = env.R2_BUCKET_NAME;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) return null;
  return { accountId, accessKeyId, secretAccessKey, bucketName, jurisdiction: env.R2_JURISDICTION || undefined };
}

/** Whether what is stored is a valid upload that matches its reservation; `null` when nothing is stored. */
async function storedAsReserved(platform: Platform, entry: DueUpload): Promise<boolean | null> {
  const blob = await platform.blobs.get(entry.id, true);
  if (!blob) return null;
  const reader = blob.body.getReader();
  const head = await readHead(reader);
  await reader.cancel().catch(() => {});
  return knownFormat(head) && blob.size === entry.size && blob.burn === entry.burn && blob.expires <= entry.expires;
}

// A presigned PUT happens out of the server's sight, and a request can end before it settles its own upload. Once nothing
// can be written any more the object is looked up: a valid one that matches what was reserved keeps its charge, anything
// else is removed and refunded.
async function reconcile(platform: Platform): Promise<number> {
  const entries = await platform.budget<DueUpload[]>(UPLOAD_SCOPE, { op: 'due' });
  for (const entry of entries) {
    try {
      const stored = await storedAsReserved(platform, entry);
      const kept = stored === true && entry.charged > 0;
      if (stored !== null && !kept) await platform.blobs.delete(entry.id);
      if (entry.charged > 0) await platform.budget(UPLOAD_SCOPE, { op: 'settle', id: entry.id, outcome: kept ? 'commit' : 'void' });
    } catch {}
  }
  return entries.length;
}

/** Must run before expired objects are swept: whether one was stored at all decides if its charge stands. */
export async function reconcileUploads(platform: Platform): Promise<void> {
  for (let i = 0; i < SCHEDULED_BATCHES; i++) if (!await reconcile(platform)) return;
}

export function challengeResponse(env: Platform['env']): Response {
  return challengeSecret(env)
    ? json({ challenge: 'pow' }, 428)
    : json({ error: 'Too many uploads. Try again later.' }, 429, { 'Retry-After': '3600' });
}

function knownFormat(head: Uint8Array): boolean {
  return head.length >= HEAD_BYTES
    && MAGIC_BYTES.every((b, i) => head[i] === b)
    && FORMATS.some(format => format.every((b, i) => head[MAGIC_BYTES.length + i] === b));
}

type ByteReader = Pick<ReadableStreamDefaultReader<Uint8Array>, 'read' | 'cancel'>;

const uploadTime = (bytes: number) => SLOW_TRANSFER_TIMEOUT_MS + bytes / MIN_BYTES_PER_MS;

/** How long the largest upload may take at the slowest accepted pace. A server has to accept requests for that long. */
export const MAX_UPLOAD_MS = uploadTime(MAX_FIRST_PARTY_BYTES);

// An upload holds its quota while it arrives, so a body that stalls, or falls behind the slowest accepted pace, is cut off.
function pacedReader(reader: ReadableStreamDefaultReader<Uint8Array>): ByteReader {
  const started = Date.now();
  let received = 0;
  return {
    async read() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Body timeout')), Math.max(0, Math.min(SLOW_TRANSFER_TIMEOUT_MS, started + uploadTime(received) - Date.now())));
      });
      try {
        const chunk = await Promise.race([reader.read(), late]);
        received += chunk.value?.length ?? 0;
        return chunk;
      } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    cancel: reason => reader.cancel(reason),
  };
}

async function readHead(reader: ByteReader): Promise<Uint8Array> {
  let head = new Uint8Array(0);
  while (head.length < HEAD_BYTES) {
    const { value, done } = await reader.read();
    if (done) break;
    const joined = new Uint8Array(head.length + value.length);
    joined.set(head);
    joined.set(value, head.length);
    head = joined;
  }
  return head;
}

function exactly(head: Uint8Array, reader: ByteReader, length: number): ReadableStream<Uint8Array> {
  let sent = 0;
  let first = true;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = first ? { value: head, done: false } : await reader.read();
      first = false;
      if (chunk.done) return controller.close();
      sent += chunk.value.length;
      if (sent > length) {
        await reader.cancel().catch(() => {});
        return controller.error(new Error('Body longer than Content-Length'));
      }
      controller.enqueue(chunk.value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}

export function uploadOptions(headers: Headers): { retention: Retention; burn: boolean } | null {
  const retention = headers.get(RETENTION_HEADER) ?? DEFAULT_RETENTION;
  const burn = headers.get(BURN_HEADER) ?? '0';
  if (!isRetention(retention) || (burn !== '0' && burn !== '1')) return null;
  return { retention, burn: burn === '1' };
}

async function reserveUpload(
  request: Request,
  platform: Platform,
  retention: Retention,
  pending: PendingUpload,
): Promise<Response | null> {
  await reconcile(platform).catch(() => {});
  const limits = uploadLimits(platform.env);
  const prefix = clientPrefix(platform.clientIp(request));
  const client = await clientId(platform, prefix);
  const network = await clientId(platform, clientNetwork(prefix));
  const secret = challengeSecret(platform.env);
  const pass = await verifyPass(request.headers.get(PASS_HEADER), secret || undefined, prefix);
  const browser = browserFetch(request.headers, ['same-origin']);
  const bytes = pending.size * retentionDays(retention);
  const reservation = await platform.budget<Reservation>(UPLOAD_SCOPE, { ...pending, op: 'reserve', client, network, bytes, browser, pass, passes: secret !== '', limits });
  if (reservation === 'full') return json({ error: 'Upload storage is full. Try again later.' }, 507);
  if (reservation === 'relay') return json({ success: true, mode: 'relay' });
  if (reservation === 'client') return json({ error: 'Daily upload limit reached.' }, 429, { 'Retry-After': secondsUntilTomorrow() });
  if (reservation === 'challenge') return challengeResponse(platform.env);
  return null;
}

async function directUpload(request: Request, platform: Platform): Promise<Response> {
  const options = uploadOptions(request.headers);
  if (!options) return json({ error: 'Invalid upload options' }, 400);

  let body: any;
  try {
    body = await readJsonLimited(request, 1024);
  } catch {
    return json({ error: 'Invalid request body' }, 400);
  }
  const length = Number(body?.size);
  if (!Number.isSafeInteger(length) || length <= HEAD_BYTES) return json({ error: 'Invalid size' }, 400);
  if (length > MAX_FIRST_PARTY_BYTES) return json({ error: 'Payload too large' }, 413);

  const storage = directStorage(platform.env);
  if (!storage) return json({ success: true, mode: 'relay' });

  const id = blobId(options.retention, crypto.randomUUID());
  const expires = Date.now() + RETENTION_MS[options.retention];
  const objectKey = `t${retentionOfId(id)}/${uuidOfId(id)}`;
  const metaHeaders: Record<string, string> = {
    'content-type': 'application/octet-stream',
    'x-amz-meta-expires': String(expires),
    'x-amz-meta-burn': options.burn ? '1' : '0',
  };
  const signedHeaders: Record<string, string> = {
    ...metaHeaders,
    'content-length': String(length),
  };
  // Short-lived objects get a shorter URL, so they can still be looked up before they expire.
  const presignSeconds = Math.min(PRESIGN_MAX_SECONDS, RETENTION_MS[options.retention] / 2000);

  // Half as long again as the URL lives, for a PUT that started just in time.
  const closesIn = presignSeconds * 1500;

  let uploadUrl: string;
  let receipt: string;
  try {
    uploadUrl = await signR2PutUrl({ ...storage, key: objectKey, expiresInSeconds: presignSeconds, headers: signedHeaders });
    receipt = await issueReceipt(storage.secretAccessKey, id, expires);
  } catch {
    return json({ error: 'Storage presign error' }, 500);
  }

  const refused = await reserveUpload(request, platform, options.retention, {
    id, direct: true, size: length, burn: options.burn, expires, closes: Date.now() + closesIn,
  });
  if (refused) return refused;

  return json({
    success: true,
    mode: 'r2-direct',
    uploadUrl,
    headers: metaHeaders,
    id,
    receipt,
    closesIn,
    expires,
    burn: options.burn,
  });
}

/** Settles a presigned upload whose PUT went through. False when it is not kept: it came too late, or is not what was reserved. */
async function settleDirect(platform: Platform, id: string): Promise<boolean> {
  const entry = await platform.budget<DueUpload | null>(UPLOAD_SCOPE, { op: 'open', id });
  // Settled already. Looking for the object instead would tell whether a one-time upload has been taken.
  if (!entry) return true;
  return entry.charged > 0
    && await storedAsReserved(platform, entry) === true
    && await platform.budget<boolean>(UPLOAD_SCOPE, { op: 'settle', id, outcome: 'commit' });
}

// The client asks here whether its presigned upload counts before it hands out a link. Only the receipt that came with the
// URL gets an answer; without it every id is refused alike, before anything is looked up.
async function confirmUpload(request: Request, platform: Platform): Promise<Response> {
  let body: any;
  try { body = await readJsonLimited(request, 256); } catch {}
  const id = body?.id;
  if (typeof id !== 'string' || !BLOB_ID_RE.test(id)) return json({ error: 'Invalid request' }, 400);
  const storage = directStorage(platform.env);
  const expires = storage && await verifyReceipt(body.receipt, storage.secretAccessKey, id);
  if (expires === null) return json({ error: 'Forbidden' }, 403);
  try {
    return json({ stored: Date.now() < expires && await settleDirect(platform, id) });
  } catch {
    return json({ error: 'Try again later.' }, 503);
  }
}

async function upload(request: Request, platform: Platform): Promise<Response> {
  const options = uploadOptions(request.headers);
  if (!options) return json({ error: 'Invalid upload options' }, 400);
  const length = Number(request.headers.get('Content-Length'));
  if (!request.headers.get('Content-Length') || !Number.isSafeInteger(length) || length <= HEAD_BYTES) return json({ error: 'Length required' }, 411);
  if (length > MAX_FIRST_PARTY_BYTES) return json({ error: 'Payload too large' }, 413);
  if (!request.body) return json({ error: 'Empty body' }, 400);

  const id = blobId(options.retention, crypto.randomUUID());
  const closes = Date.now() + Math.ceil(uploadTime(length)) + STORE_MARGIN_MS;
  const refused = await reserveUpload(request, platform, options.retention, {
    id, direct: false, size: length, burn: options.burn, closes, expires: closes + RETENTION_MS[options.retention],
  });
  if (refused) return refused;

  // What is not settled here, because this request ended early or the budget was unreachable, is settled by reconcile().
  const release = () => platform.budget(UPLOAD_SCOPE, { op: 'release', id }).catch(() => {});
  const reader = pacedReader(request.body.getReader());
  let head: Uint8Array;
  try {
    head = await readHead(reader);
  } catch {
    await release();
    return json({ error: 'Invalid request body' }, 400);
  }
  if (!knownFormat(head) || head.length > length) {
    await reader.cancel().catch(() => {});
    await release();
    return json({ error: `Only ${siteName()} client data is accepted.` }, 400);
  }

  const expires = Date.now() + RETENTION_MS[options.retention];
  try {
    await platform.blobs.put(id, exactly(head, reader, length), length, { expires, burn: options.burn });
  } catch {
    // The object may have been stored all the same. Unless it is surely gone, its charge stays for reconcile() to settle.
    await platform.blobs.delete(id).then(release, () => {});
    return json({ error: 'Storage error' }, 500);
  }
  if (!await platform.budget<boolean>(UPLOAD_SCOPE, { op: 'settle', id, outcome: 'commit' }).catch(() => true)) {
    await platform.blobs.delete(id).catch(() => {});
    return json({ error: 'Storage error' }, 500);
  }
  return json({ success: true, id, expires, burn: options.burn });
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });

function servedCiphertext(
  headRest: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  done: () => void,
): ReadableStream<Uint8Array> {
  let first = true;
  let finished = false;
  const finish = () => { if (!finished) { finished = true; done(); } };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (first) {
          first = false;
          if (headRest.length > 0) {
            controller.enqueue(headRest);
            return;
          }
        }
        const { value, done: end } = await reader.read();
        if (end) {
          controller.close();
          finish();
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        finish();
      }
    },
    async cancel(reason) {
      await reader.cancel(reason).catch(() => {});
      finish();
    },
  });
}

const DOWNLOAD_HEADERS = (size: number): HeadersInit => ({
  'Content-Type': 'application/octet-stream',
  'Content-Length': String(size),
  'Content-Disposition': 'attachment; filename="encrypted.bin"',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'private, no-store',
});

// Stored objects must be valid ECLK encrypted envelopes; downloads hand back the ciphertext alone.
// Even with direct R2 uploads, format validation occurs before any bytes or burn tokens are spent.
// An invalid or unencrypted file is rejected with 404 and purged immediately.
async function download(id: string, platform: Platform): Promise<Response> {
  const blob = BLOB_ID_RE.test(id) ? await platform.blobs.get(id) : null;
  if (!blob) return notFound();
  if (blob.size <= HEAD_BYTES || Date.now() >= blob.expires) {
    await blob.body.cancel().catch(() => {});
    return notFound();
  }

  const reader = blob.body.getReader();
  const head = await readHead(reader);
  if (!knownFormat(head)) {
    await reader.cancel().catch(() => {});
    platform.waitUntil(Promise.all([platform.blobs.delete(id), platform.budget(UPLOAD_SCOPE, { op: 'settle', id, outcome: 'void' })]));
    return notFound();
  }

  // Serving a direct upload settles its charge; one that was already refunded is gone.
  if (directStorage(platform.env) && !(await platform.budget<boolean>(UPLOAD_SCOPE, { op: 'settle', id, outcome: 'commit' }))) {
    await reader.cancel().catch(() => {});
    platform.waitUntil(platform.blobs.delete(id));
    return notFound();
  }

  if (blob.burn && !(await platform.budget<boolean>(DOWNLOAD_SCOPE, { op: 'spend', nonce: `burn:${id}`, expires: blob.expires }))) {
    await reader.cancel().catch(() => {});
    return notFound();
  }

  const headRest = head.subarray(MAGIC_BYTES.length);
  const body = servedCiphertext(headRest, reader, () => {
    if (blob.burn) platform.waitUntil(platform.blobs.delete(id));
  });

  return new Response(body, { headers: DOWNLOAD_HEADERS(blob.size - MAGIC_BYTES.length) });
}

async function challenge(request: Request, platform: Platform): Promise<Response> {
  const secret = challengeSecret(platform.env);
  if (!secret) return json({ error: 'Not available' }, 404);
  const prefix = clientPrefix(platform.clientIp(request));
  const count = await platform.budget<number>(UPLOAD_SCOPE, { op: 'challenges', client: await clientId(platform, prefix) });
  return json(await createChallenge(secret, powDifficulty(count)));
}

async function redeem(request: Request, platform: Platform): Promise<Response> {
  const secret = challengeSecret(platform.env);
  if (!secret) return json({ error: 'Not available' }, 404);
  let solution;
  try { solution = parseSolution((await readJsonLimited(request, 4096))?.solution); } catch { return json({ error: 'Invalid request' }, 400); }
  if (!solution) return json({ error: 'Invalid request' }, 400);
  const expires = await verifySolution(secret, solution);
  if (expires === null) return json({ error: 'Verification failed' }, 403);
  if (!(await platform.budget<boolean>(UPLOAD_SCOPE, { op: 'spend', nonce: solution.challenge, expires }))) return json({ error: 'Already used' }, 403);
  return json(await issuePass(secret, clientPrefix(platform.clientIp(request))));
}

export async function handleUploadRoute(request: Request, path: string, platform: Platform): Promise<Response | null> {
  const method = request.method;
  if (path === '/upload') {
    if (method !== 'POST') return json({ error: 'Method not allowed' }, 405, { Allow: 'POST' });
    const work = upload(request, platform);
    platform.waitUntil(work.then(() => {}, () => {}));
    return work;
  }
  if (path === '/upload/direct') return method === 'POST' ? directUpload(request, platform) : json({ error: 'Method not allowed' }, 405, { Allow: 'POST' });
  if (path === '/upload/status') {
    if (method !== 'GET') return json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
    await reconcile(platform).catch(() => {});
    const { available, maxFileSize } = await platform.budget<UploadStatus>(UPLOAD_SCOPE, { op: 'status', limits: uploadLimits(platform.env) });
    return json({ available, maxFileSize });
  }
  if (path === '/upload/challenge') return method === 'GET' ? challenge(request, platform) : json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
  if (path === '/upload/pass') return method === 'POST' ? redeem(request, platform) : json({ error: 'Method not allowed' }, 405, { Allow: 'POST' });
  if (path === '/upload/confirm') return method === 'POST' ? confirmUpload(request, platform) : json({ error: 'Method not allowed' }, 405, { Allow: 'POST' });
  if (path.startsWith('/dl/')) {
    // No HEAD: it would show whether a one-time upload has been taken without taking it.
    if (method !== 'GET') return json({ error: 'Method not allowed' }, 405, { Allow: 'GET' });
    return download(path.slice(4), platform);
  }
  if (path === '/upload' || path.startsWith('/upload/')) return json({ error: 'Not found' }, 404);
  return null;
}
