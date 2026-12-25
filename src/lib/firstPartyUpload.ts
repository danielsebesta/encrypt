import { mount, unmount } from 'svelte';
import { prependEclkMagic } from './fileCrypto';
import { xhrRequest, type ByteProgress } from './httpProgress';
import { BLOB_ID_RE, BURN_HEADER, RETENTION_HEADER, type Retention } from './retention';
import { uploadCheckView, type UploadCheckView, type UploadPass } from './uploadCheck';
import { PASS_HEADER } from './uploadPass';

type Dict = Record<string, string>;

const TRANSIENT_RETRIES = 6;
const CONFIRM_TIMEOUT_MS = 5000;
const CONFIRM_RETRIES = 4;
const CLOSING_MARGIN_MS = 60_000;
const PACE_SAMPLE_MS = 120_000;

let held: UploadPass | null = null;
let challenging: Promise<string | null> | null = null;

export function isTransientUploadStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function heldPass(): string | null {
  if (held && held.expires - 60_000 > Date.now()) return held.pass;
  held = null;
  return null;
}

async function websiteCheck(): Promise<UploadCheckView> {
  const { default: UploadChallenge } = await import('../components/UploadChallenge.svelte');
  return (dict, handlers) => {
    const component = mount(UploadChallenge, { target: document.body, props: { dict, ...handlers } });
    return () => { void unmount(component); };
  };
}

async function solveChallenge(dict: Dict): Promise<string | null> {
  try {
    const show = uploadCheckView() ?? await websiteCheck();
    return await new Promise<string | null>(resolve => {
      let settled = false;
      const finish = (pass: string | null) => {
        if (settled) return;
        settled = true;
        remove();
        resolve(pass);
      };
      const remove = show(dict, {
        onpass: (next) => { held = next; finish(next.pass); },
        oncancel: () => finish(null),
      });
    });
  } catch {
    return null;
  }
}

function challenge(dict: Dict): Promise<string | null> {
  challenging ??= solveChallenge(dict).finally(() => { challenging = null; });
  return challenging;
}

function hasUploadBody(body: BodyInit | null | undefined): boolean {
  return body != null && body !== '';
}

function retryAfterMs(res: Response, attempt: number): number {
  const header = Number(res.headers.get('Retry-After'));
  const jitter = Math.floor(Math.random() * 250);
  if (Number.isFinite(header) && header >= 0) return Math.min(60_000, Math.max(250, header * 1000)) + jitter;
  return Math.min(30_000, 500 * 2 ** attempt) + jitter;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestOnce(
  url: string,
  init: { method: string; body?: BodyInit | null; headers?: Record<string, string>; signal?: AbortSignal },
  onUploadProgress?: ByteProgress,
): Promise<Response> {
  if (onUploadProgress && hasUploadBody(init.body)) {
    try {
      return await xhrRequest(url, { method: init.method, headers: init.headers, body: init.body, signal: init.signal }, onUploadProgress);
    } catch (error) {
      if (init.signal?.aborted) throw error;
      return fetch(url, init);
    }
  }
  return fetch(url, init);
}

export async function sendWithUploadPass(
  url: string,
  init: { method: string; body?: BodyInit | null; headers?: Record<string, string> },
  dict: Dict,
  onUploadProgress?: ByteProgress,
  onWait?: (ms: number) => void,
): Promise<Response> {
  const send = (pass: string | null, progress?: ByteProgress) => requestOnce(url, {
    ...init,
    headers: { ...init.headers, ...(pass ? { [PASS_HEADER]: pass } : {}) },
  }, progress);

  for (let attempt = 0; ; attempt++) {
    const res = await send(heldPass(), onUploadProgress);
    if (res.status === 428) {
      const reply = await res.clone().json().catch(() => null) as any;
      if (reply?.challenge !== 'pow') return res;
      held = null;
      const pass = await challenge(dict);
      if (!pass) return res;
      continue;
    }
    if (isTransientUploadStatus(res.status) && attempt < TRANSIENT_RETRIES) {
      const wait = retryAfterMs(res, attempt);
      onWait?.(wait);
      await sleep(wait);
      continue;
    }
    return res;
  }
}

type DirectGrant = { uploadUrl: string; headers?: Record<string, string>; id: string; receipt: string; closesIn: number; expires?: number; burn?: boolean };

function isDirectGrant(data: any): data is DirectGrant {
  return Boolean(data?.success && data.mode === 'r2-direct' && data.uploadUrl)
    && typeof data.id === 'string' && BLOB_ID_RE.test(data.id)
    && typeof data.receipt === 'string' && Number.isSafeInteger(data.closesIn);
}

// The server decides whether the upload counts. Only when it cannot be reached does our own clock, and then only for an
// upload that was surely in time.
async function confirmUpload({ id, receipt }: DirectGrant, inTime: boolean): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('/upload/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, receipt }),
      keepalive: true,
      signal: AbortSignal.timeout(CONFIRM_TIMEOUT_MS),
    }).catch(() => null);
    const answer = res?.ok ? await res.json().catch(() => null) as any : null;
    const stored = answer?.stored;
    if (typeof stored === 'boolean') return stored;
    if (inTime || attempt >= CONFIRM_RETRIES) return inTime;
    await sleep(Math.min(60_000, Number(res?.headers.get('Retry-After')) * 1000 || 1000 * 2 ** attempt));
  }
}

/** False when the upload is not kept, or cannot be finished before its reservation closes; it then has to go through the server. */
async function putDirect(grant: DirectGrant, payload: Uint8Array, onProgress?: ByteProgress): Promise<boolean> {
  const started = Date.now();
  const deadline = started + grant.closesIn - CLOSING_MARGIN_MS;
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), Math.max(0, deadline - started));
  try {
    const res = await requestOnce(grant.uploadUrl, {
      method: 'PUT',
      headers: grant.headers || {},
      body: payload as BodyInit,
      signal: late.signal,
    }, (loaded, total) => {
      onProgress?.(loaded, total);
      const now = Date.now();
      if (loaded > 0 && loaded < total && now - started >= PACE_SAMPLE_MS && now + (now - started) * (total / loaded - 1) > deadline) late.abort();
    });
    return res.ok && await confirmUpload(grant, Date.now() < deadline);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export type UploadOptions = {
  retention?: Retention;
  burn?: boolean;
  onProgress?: ByteProgress;
  onWait?: (ms: number) => void;
  /** The person closed the check. Another way of uploading would only ask them again. */
  onCalledOff?: () => void;
};

export type FirstPartyUpload = { id: string; url: string; expires: number | null; burn: boolean };

export async function uploadFirstParty(body: Uint8Array, dict: Dict, options?: UploadOptions): Promise<FirstPartyUpload | null> {
  try {
    const payload = prependEclkMagic(body);
    const optionHeaders: Record<string, string> = {
      ...(options?.retention ? { [RETENTION_HEADER]: options.retention } : {}),
      [BURN_HEADER]: options?.burn ? '1' : '0',
    };

    try {
      const directRes = await sendWithUploadPass('/upload/direct', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...optionHeaders,
        },
        body: JSON.stringify({ size: payload.length }),
      }, dict, undefined, options?.onWait);

      if (directRes.status === 507) return null;
      if (directRes.status === 428) {
        options?.onCalledOff?.();
        return null;
      }
      if (directRes.ok) {
        const grant = await directRes.json().catch(() => null);
        if (isDirectGrant(grant) && await putDirect(grant, payload, options?.onProgress)) {
          return {
            id: grant.id,
            url: `${location.origin}/dl/${grant.id}`,
            expires: Number.isSafeInteger(grant.expires) ? grant.expires! : null,
            burn: grant.burn === true,
          };
        }
      }
    } catch {}

    const res = await sendWithUploadPass('/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...optionHeaders,
      },
      body: payload as BodyInit,
    }, dict, options?.onProgress, options?.onWait);
    if (res.status === 428) options?.onCalledOff?.();
    if (!res.ok) return null;
    const data = await res.json().catch(() => null) as any;
    if (!data?.success || typeof data.id !== 'string' || !BLOB_ID_RE.test(data.id)) return null;
    return {
      id: data.id,
      url: `${location.origin}/dl/${data.id}`,
      expires: Number.isSafeInteger(data.expires) ? data.expires : null,
      burn: data.burn === true,
    };
  } catch {
    return null;
  }
}
