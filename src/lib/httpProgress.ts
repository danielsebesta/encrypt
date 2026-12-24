import { MAX_FIRST_PARTY_BYTES, SLOW_TRANSFER_TIMEOUT_MS } from './httpLimits';

export type ByteProgress = (loaded: number, total: number) => void;
export type ReadLimits = { maxBytes?: number; timeoutMs?: number };

export const MIN_BYTES_PER_MS = 4;

function headersToObject(headers?: HeadersInit): Record<string, string> {
  if (!headers) return {};
  if (headers instanceof Headers) {
    const out: Record<string, string> = {};
    headers.forEach((value, key) => { out[key] = value; });
    return out;
  }
  if (Array.isArray(headers)) {
    const out: Record<string, string> = {};
    for (const [key, value] of headers) out[key] = value;
    return out;
  }
  return { ...headers };
}

function xhrBody(body: BodyInit | null | undefined): XMLHttpRequestBodyInit | null {
  if (body == null) return null;
  if (typeof body === 'string') return body;
  if (body instanceof Blob) return body;
  if (body instanceof ArrayBuffer) return body;
  if (ArrayBuffer.isView(body)) {
    const view = body as ArrayBufferView;
    const copy = new Uint8Array(view.byteLength);
    copy.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    return new Blob([copy], { type: 'application/octet-stream' });
  }
  if (body instanceof FormData || body instanceof URLSearchParams) return body;
  throw new TypeError('Unsupported upload body');
}

function bodyLength(body: BodyInit | null | undefined): number {
  if (body == null) return 0;
  if (typeof body === 'string') return new TextEncoder().encode(body).byteLength;
  if (body instanceof Blob) return body.size;
  if (body instanceof ArrayBuffer) return body.byteLength;
  if (ArrayBuffer.isView(body)) return body.byteLength;
  return 0;
}

export function xhrRequest(
  url: string,
  init: {
    method?: string;
    headers?: HeadersInit;
    body?: BodyInit | null;
    signal?: AbortSignal;
  } = {},
  onUploadProgress?: ByteProgress,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(init.method || 'GET', url, true);
    xhr.responseType = 'arraybuffer';
    const headers = headersToObject(init.headers);
    for (const [key, value] of Object.entries(headers)) xhr.setRequestHeader(key, value);

    const totalHint = bodyLength(init.body);
    if (onUploadProgress && totalHint > 0) onUploadProgress(0, totalHint);

    xhr.upload.onprogress = (event) => {
      if (!onUploadProgress) return;
      const total = event.lengthComputable ? event.total : totalHint;
      onUploadProgress(event.loaded, total > 0 ? total : totalHint);
    };

    xhr.onload = () => {
      if (onUploadProgress && totalHint > 0) onUploadProgress(totalHint, totalHint);
      const responseHeaders = new Headers();
      const raw = xhr.getAllResponseHeaders();
      for (const line of raw.trim().split(/[\r\n]+/)) {
        const idx = line.indexOf(':');
        if (idx > 0) responseHeaders.append(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
      }
      const buffer = xhr.response instanceof ArrayBuffer ? xhr.response : new ArrayBuffer(0);
      resolve(new Response(buffer.byteLength ? buffer : null, {
        status: xhr.status,
        statusText: xhr.statusText,
        headers: responseHeaders,
      }));
    };
    xhr.onerror = () => reject(new TypeError('Network request failed'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));

    if (init.signal) {
      if (init.signal.aborted) {
        xhr.abort();
        return;
      }
      init.signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }

    try {
      xhr.send(xhrBody(init.body ?? null));
    } catch (error) {
      reject(error);
    }
  });
}

/** `timeoutMs` bounds each stall; beyond that grace the whole body must also average `MIN_BYTES_PER_MS`. */
export async function readResponseProgress(
  res: Response,
  onProgress?: ByteProgress,
  limits: ReadLimits = {},
): Promise<Uint8Array> {
  const maxBytes = limits.maxBytes ?? MAX_FIRST_PARTY_BYTES;
  const timeoutMs = limits.timeoutMs ?? SLOW_TRANSFER_TIMEOUT_MS;
  const declared = Number(res.headers.get('content-length'));
  const total = Number.isFinite(declared) && declared > 0 ? declared : 0;
  if (total > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new Error('Body too large');
  }
  if (!res.body) {
    onProgress?.(0, total);
    return new Uint8Array();
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  const started = Date.now();
  let loaded = 0;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    const allowance = started + timeoutMs + loaded / MIN_BYTES_PER_MS - Date.now();
    timer = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, Math.max(0, Math.min(timeoutMs, allowance)));
  };
  try {
    onProgress?.(0, total);
    arm();
    for (;;) {
      const { done, value } = await reader.read();
      if (expired) throw new Error('Body timeout');
      if (done) break;
      if (loaded + value.length > maxBytes) throw new Error('Body too large');
      chunks.push(value);
      loaded += value.length;
      onProgress?.(loaded, total > 0 ? total : loaded);
      arm();
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  const out = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
