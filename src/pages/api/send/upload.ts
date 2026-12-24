import { clientPrefix, pacedBody, readBlocks, fetchNoRedirect, MAX_TRANSFER_BYTES, type BodyPace, type PacedBody } from '../../../lib/httpLimits';
import { MIN_BYTES_PER_MS } from '../../../lib/httpProgress';
import type { APIRoute } from 'astro';
import type { SendInstance, StreamedUpload } from '../../../lib/sendClient';
import { proxySendUpload, SendRefusedError, sendUploadTimeoutMs, validSendUploadHeaders } from '../../../lib/sendClient';
import { envString } from '../../../platform/env';
import { clientNetwork } from '../../../server/budget';

export const prerender = false;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const DAY = 86400;

// Limits from each instance's /config, verified with real uploads. Expiry is capped at 7 days; instances that allow
// fewer than 20 downloads are left out because every opened link uses one.
const SEND_INSTANCES: SendInstance[] = [
  { baseUrl: 'https://upload.nolog.cz', label: 'upload.nolog.cz', region: 'eu', country: 'CZ', maxBytes: 5 * GiB, maxExpireSeconds: 7 * DAY, maxDownloads: 500 },
  { baseUrl: 'https://send.codespace.cz', label: 'send.codespace.cz', region: 'eu', country: 'CZ', maxBytes: 10 * GiB, maxExpireSeconds: 7 * DAY, maxDownloads: 100 },
  { baseUrl: 'https://send.adminforge.de', label: 'send.adminforge.de', region: 'eu', country: 'DE', maxBytes: 8 * GiB, maxExpireSeconds: 7 * DAY, maxDownloads: 1000 },
  { baseUrl: 'https://send.mni.li', label: 'send.mni.li', region: 'eu', country: 'NL', maxBytes: 8 * GiB, maxExpireSeconds: 7 * DAY, maxDownloads: 25 },
  { baseUrl: 'https://send.artemislena.eu', label: 'send.artemislena.eu', region: 'eu', country: 'DE', maxBytes: 2560 * MiB, maxExpireSeconds: 7 * DAY, maxDownloads: 100 },
  { baseUrl: 'https://send.vis.ee', label: 'send.vis.ee', region: 'eu', country: 'NL', maxBytes: 2560 * MiB, maxExpireSeconds: 3 * DAY, maxDownloads: 20 },
  { baseUrl: 'https://drop.chapril.org', label: 'drop.chapril.org', region: 'eu', country: 'DE', maxBytes: 819 * MiB, maxExpireSeconds: 5 * DAY, maxDownloads: 100 },
  { baseUrl: 'https://send.jeugdhulp.be', label: 'send.jeugdhulp.be', region: 'eu', country: 'FR', maxBytes: 70 * MiB, maxExpireSeconds: 7 * DAY, maxDownloads: 100 },
  { baseUrl: 'https://send.cyberjake.xyz', label: 'send.cyberjake.xyz', region: 'other', country: 'US', maxBytes: 10 * GiB, maxExpireSeconds: 7 * DAY, maxDownloads: 100 },
  { baseUrl: 'https://send.monks.tools', label: 'send.monks.tools', region: 'other', country: 'US', maxBytes: 5 * GiB, maxExpireSeconds: 7 * DAY, maxDownloads: 100 },
];

const MAX_ATTEMPTS = 4;
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const recentFailures = new Map<string, number>();

const BUSY_RETRY_SECONDS = 20;
const STALL_MS = 30_000;
const BODY_PACE: BodyPace = { timeoutMs: 600_000, graceMs: STALL_MS, holdMs: 300_000, minBytesPerMs: MIN_BYTES_PER_MS };
const HOLD_MARGIN_MS = 5_000;
const PROMPT_SENDER_MS = 10_000;
const ROOM_WAIT_MS = 20_000;
const ROOM_POLL_MS = 250;
const MIN_RELAY_MEMORY_BYTES = 96 * MiB;
const RELAY_MEMORY_BYTES = 128 * MiB;
const CLIENT_SHARE = 2 / 3;
const ROOM_FOR_LARGEST = MAX_TRANSFER_BYTES / CLIENT_SHARE;
// Tells the server in front that no byte of the body was taken, so the client need not be charged for it.
const RELAY_UNREAD_HEADER = 'X-Relay-Unread';

type HeldBody = { client: string; bytes: number; until: number };
const heldBodies = new Set<HeldBody>();

// A Workers isolate has 128 MB for everything, so there the default is the minimum, which lets the largest body fit
// into one client's share while others hold a little.
function relayMemory(): number {
  const isolate = globalThis.navigator?.userAgent === 'Cloudflare-Workers';
  const configured = Number(envString('RELAY_MEMORY_MB')) * MiB;
  return Math.max(MIN_RELAY_MEMORY_BYTES, configured || (isolate ? MIN_RELAY_MEMORY_BYTES : RELAY_MEMORY_BYTES));
}

// One client leaves room for a largest body of someone else wherever the memory is big enough for two.
function clientCap(memory: number): number {
  return Math.max(MAX_TRANSFER_BYTES, Math.min(memory / 2, memory - ROOM_FOR_LARGEST));
}

// Everyone may hold the same fraction of what others left over, so no client can take all of it. Only bytes that have
// arrived count: a declared length costs its sender nothing and must not cost anyone else anything.
// Workers drop the handler when the client disconnects, without running finally, so every hold also expires.
function roomFor(client: string): number {
  let own = 0;
  let others = 0;
  for (const held of heldBodies) {
    if (held.until <= Date.now()) heldBodies.delete(held);
    else if (held.client === client) own += held.bytes;
    else others += held.bytes;
  }
  const memory = relayMemory();
  return Math.max(0, Math.min((memory - others) * CLIENT_SHARE, clientCap(memory))) - own;
}

class RelayBusyError extends Error {}

function keepHeld(held: HeldBody, ms: number) {
  held.until = Date.now() + ms;
  heldBodies.add(held);
}

// A body that has already begun to arrive waits for others to finish instead of being thrown away at once.
// One that can be passed on without being held does not wait, it gets false.
async function growHeld(held: HeldBody, bytes: number, mayStream: boolean): Promise<boolean> {
  for (let waited = 0; bytes > 0 && roomFor(held.client) < bytes; waited += ROOM_POLL_MS) {
    if (mayStream) return false;
    if (waited >= ROOM_WAIT_MS) throw new RelayBusyError('Relay busy');
    keepHeld(held, STALL_MS + HOLD_MARGIN_MS);
    await new Promise(resolve => setTimeout(resolve, ROOM_POLL_MS));
  }
  held.bytes += bytes;
  keepHeld(held, STALL_MS + HOLD_MARGIN_MS);
  return true;
}

type PassedOn = StreamedUpload & {
  /** Why the body stopped arriving, which says nothing about the instance. */
  failure(): Error | undefined;
  complete(): boolean;
  /** Some servers cut off a request that takes long, so only a sender that kept up lets a failure count against them. */
  prompt(): boolean;
  stop(): void;
};

// Sends the blocks held so far and then every chunk as it arrives. The instance gets the time it would have for a held
// body, not counting the waits for the sender, which `body` bounds.
function passOn(body: PacedBody, blocks: Uint8Array[], rest: Uint8Array, size: number, held: HeldBody): PassedOn {
  const instance = new AbortController();
  const waiting = [...blocks.splice(0), rest];
  let left = sendUploadTimeoutMs(size);
  let since = Date.now();
  let timer = setTimeout(() => instance.abort(), left);
  let senderMs = 0;
  let askedAt = 0;
  let passed = 0;
  let failure: Error | undefined;

  async function nextChunk(): Promise<Uint8Array | null> {
    askedAt = Date.now();
    clearTimeout(timer);
    left -= askedAt - since;
    try {
      return await body.next();
    } finally {
      since = Date.now();
      senderMs += since - askedAt;
      askedAt = 0;
      if (!instance.signal.aborted) timer = setTimeout(() => instance.abort(), Math.max(0, left));
    }
  }

  return {
    size,
    signal: instance.signal,
    stream: new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = waiting.shift() ?? await nextChunk();
          if (waiting.length === 0) held.bytes = 0;
          if (!chunk && passed < size) throw new Error('Body incomplete');
          if (!chunk) return controller.close();
          passed += chunk.length;
          controller.enqueue(chunk);
        } catch (e: any) {
          failure ??= e;
          throw e;
        }
      },
    }, { highWaterMark: 0 }),
    failure: () => failure,
    complete: () => passed === size,
    prompt: () => senderMs + (askedAt && Date.now() - askedAt) < PROMPT_SENDER_MS,
    stop() { clearTimeout(timer); instance.abort(); },
  };
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function failedRecently(instance: SendInstance): boolean {
  const failedAt = recentFailures.get(instance.baseUrl);
  return failedAt !== undefined && Date.now() - failedAt < FAILURE_COOLDOWN_MS;
}

// Failures only reorder instances within a region, so they never move an upload out of the EU.
function orderedSendInstances(fileSize: number, regions: SendInstance['region'][], excluded = new Set<string>()): SendInstance[] {
  return regions.flatMap(region => {
    const ordered = shuffle(SEND_INSTANCES.filter(i => i.region === region && fileSize <= i.maxBytes && !excluded.has(i.label)));
    return [...ordered.filter(i => !failedRecently(i)), ...ordered.filter(failedRecently)].slice(0, MAX_ATTEMPTS);
  });
}

async function isReachable(instance: SendInstance): Promise<boolean> {
  try {
    const res = await fetchNoRedirect(`${instance.baseUrl}/config`, { signal: AbortSignal.timeout(5_000) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

// The client keeps the Send secret and appends it to the returned URL itself.
// A pinned instance is the one the sender agreed to, so there is no failover to others.
async function uploadToSendNetwork(encryptedBody: Uint8Array[] | PassedOn, metadataB64: string, authHeader: string, pinned: SendInstance | undefined, euOnly: boolean, onAttempt: (timeoutMs: number) => void): Promise<string> {
  const passedOn = Array.isArray(encryptedBody) ? undefined : encryptedBody;
  const size = Array.isArray(encryptedBody) ? encryptedBody.reduce((total, block) => total + block.byteLength, 0) : encryptedBody.size;
  const failures: string[] = [];
  const candidates = pinned
    ? [pinned].filter(i => size <= i.maxBytes)
    : orderedSendInstances(size, euOnly ? ['eu'] : ['eu', 'other']).slice(0, MAX_ATTEMPTS);

  for (const instance of candidates) {
    onAttempt(sendUploadTimeoutMs(size) + HOLD_MARGIN_MS);
    try {
      const url = await proxySendUpload(instance.baseUrl, encryptedBody, metadataB64, authHeader, undefined, instance.maxExpireSeconds, instance.maxDownloads);
      if (passedOn && !passedOn.complete()) throw new Error('Send upload failed: answered before the end');
      recentFailures.delete(instance.baseUrl);
      return url;
    } catch (e: any) {
      if (passedOn?.failure()) throw passedOn.failure();
      if (!(e instanceof SendRefusedError) && passedOn?.prompt() !== false) recentFailures.set(instance.baseUrl, Date.now());
      failures.push(`${instance.label}: ${e?.message || 'upload failed'}`);
    }
  }

  throw new Error(`Send network failed (${failures.join(' | ')})`);
}

function json(body: unknown, status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function relayBusy(headers: Record<string, string> = {}): Response {
  return json({ error: 'Relay busy' }, 503, { 'Retry-After': String(BUSY_RETRY_SECONDS), ...headers });
}

export const GET: APIRoute = async ({ url }) => {
  const size = Number(url.searchParams.get('size'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_TRANSFER_BYTES) return json({ error: 'Invalid size' }, 400);
  const excluded = new Set((url.searchParams.get('exclude') || '').split(','));

  for (const instance of orderedSendInstances(size, ['eu', 'other'], excluded)) {
    if (await isReachable(instance)) return json({ instance: { host: instance.label, country: instance.country } }, 200);
    recentFailures.set(instance.baseUrl, Date.now());
  }
  return json({ error: 'No Send instance available' }, 503);
};

export const POST: APIRoute = async ({ request }) => {
  const sendMetadataB64 = request.headers.get('X-Send-Metadata');
  const sendAuth = request.headers.get('X-Send-Auth');
  if (!sendMetadataB64 || !sendAuth) return json({ error: 'Missing Send headers' }, 400);
  if (!validSendUploadHeaders(sendAuth, sendMetadataB64)) return json({ error: 'Invalid Send headers' }, 400);
  const requestedInstance = request.headers.get('X-Send-Instance');
  const pinned = requestedInstance ? SEND_INSTANCES.find(i => i.label === requestedInstance) : undefined;
  if (requestedInstance && !pinned) return json({ error: 'Unknown Send instance' }, 400);
  // Chat uploads happen without a consent step, so they stay on EU instances.
  const euOnly = request.headers.get('X-Send-Region') === 'eu';

  const declared = Number(request.headers.get('Content-Length'));
  const size = declared > 0 && declared < MAX_TRANSFER_BYTES ? declared : MAX_TRANSFER_BYTES;
  const client = clientNetwork(clientPrefix(request.headers.get('CF-Connecting-IP') || 'local'));
  // A body is held so that another instance can be tried, and so that no instance waits for a slow sender. A pinned one has
  // no other instance, so where memory is short it is passed on as it arrives, which needs its exact length up front.
  const mayStream = pinned !== undefined && declared === size;
  const room = roomFor(client) >= size;
  if (!room && !mayStream) return relayBusy({ [RELAY_UNREAD_HEADER]: '1' });
  const held: HeldBody = { client, bytes: 0, until: 0 };
  const body = pacedBody(request, size, BODY_PACE);
  let passedOn: PassedOn | undefined;

  try {
    const { blocks, rest } = await readBlocks(body, size, async bytes => room && growHeld(held, bytes, mayStream));
    if (rest) passedOn = passOn(body, blocks, rest, size, held);
    else await body.close();
    if (!passedOn && blocks.length === 0) return json({ error: 'File missing' }, 400);

    try {
      const url = await uploadToSendNetwork(passedOn ?? blocks, sendMetadataB64, sendAuth, pinned, euOnly, ms => keepHeld(held, ms));
      return json({ results: [{ service: 'send', url }] }, 200);
    } catch (e: any) {
      if (passedOn?.failure()) throw e;
      const message = e?.message || 'Upload failed';
      const details = message.startsWith('Send network failed (') && message.endsWith(')')
        ? message.slice('Send network failed ('.length, -1).split(' | ').filter(Boolean)
        : undefined;
      return json({ results: [{ service: 'send', url: null, error: message, details }] }, 200);
    }
  } catch (e: any) {
    if (e instanceof RelayBusyError) return relayBusy();
    return json({ error: e?.message || 'Internal server error' }, e?.message === 'Body too large' ? 413 : 502);
  } finally {
    passedOn?.stop();
    await body.close();
    heldBodies.delete(held);
  }
};
