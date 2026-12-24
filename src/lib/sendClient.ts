import { readJsonLimited, readLimited, MAX_FIRST_PARTY_BYTES, MAX_TRANSFER_BYTES, SLOW_TRANSFER_TIMEOUT_MS, fetchNoRedirect } from './httpLimits';
import { readResponseProgress, type ByteProgress } from './httpProgress';
import { parseAllowedFetchUrl } from './sendAllowlist';
import { trimTrailing } from './trailing';
const DEFAULT_NONCE = 'yRCdyQ1EMSA3mo4rqSkuNQ==';
const KEY_LENGTH = 16;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const ECE_RECORD_SIZE = 1024 * 64;
const ECE_HEADER_LENGTH = KEY_LENGTH + 5;
const MIN_ECE_RECORD_SIZE = 1024;
const MAX_ECE_RECORDS = 4096;
export const MAX_DOWNLOAD_SOURCES = 2;
export const DOWNLOAD_BUDGET_BYTES = MAX_FIRST_PARTY_BYTES + MAX_TRANSFER_BYTES;
const DEFAULT_TIME_LIMIT = 604800;
const DEFAULT_DOWNLOAD_LIMIT = 100;
const MAX_UPLOAD_ANSWER_BYTES = 8192;

const encoder = new TextEncoder();
type DebugFn = (message: string) => void;

export interface SendInstance {
  baseUrl: string;
  label: string;
  region: 'eu' | 'other';
  country?: string;
  maxBytes: number;
  maxExpireSeconds: number;
  maxDownloads: number;
}

function arrayToB64(array: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < array.length; i++) binary += String.fromCharCode(array[i]);
  return trimTrailing(btoa(binary).replace(/\+/g, '-').replace(/\//g, '_'), '=');
}

function b64ToArray(str: string): Uint8Array {
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(str.length / 4) * 4, '=');
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function textToArrayBuffer(text: string): ArrayBuffer {
  return bytesToArrayBuffer(encoder.encode(text));
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function parseNonce(header: string | null): string {
  return (header || '').split(' ')[1] || '';
}

function toTransformController(
  controller: ReadableStreamDefaultController<Uint8Array>,
  onEnqueue?: () => void,
): TransformStreamDefaultController<Uint8Array> {
  return {
    get desiredSize() {
      return controller.desiredSize;
    },
    enqueue(chunk: Uint8Array) {
      onEnqueue?.();
      controller.enqueue(chunk);
    },
    error(reason?: unknown) {
      controller.error(reason);
    },
    terminate() {
      controller.close();
    },
  } as TransformStreamDefaultController<Uint8Array>;
}

function transformStream(readable: ReadableStream<Uint8Array>, transformer: Transformer<Uint8Array, Uint8Array>) {
  try {
    return readable.pipeThrough(new TransformStream(transformer));
  } catch {
    const reader = readable.getReader();
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        if (transformer.start) {
          await transformer.start(toTransformController(controller));
        }
      },
      async pull(controller) {
        let enqueued = false;
        const wrappedController = toTransformController(controller, () => {
          enqueued = true;
        });

        while (!enqueued) {
          const data = await reader.read();
          if (data.done) {
            if (transformer.flush) {
              await transformer.flush(toTransformController(controller));
            }
            controller.close();
            return;
          }
          await transformer.transform?.(data.value, wrappedController);
        }
      },
      cancel(reason) {
        return readable.cancel(reason);
      },
    });
  }
}

async function streamToUint8Array(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    length += value.length;
  }

  const out = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

class StreamSlicer implements Transformer<Uint8Array, Uint8Array> {
  private chunkSize: number;
  private partialChunk: Uint8Array;
  private offset = 0;

  constructor(private rs: number, private mode: 'encrypt' | 'decrypt') {
    this.chunkSize = mode === 'encrypt' ? rs - 17 : 21;
    this.partialChunk = new Uint8Array(this.chunkSize);
  }

  private send(buf: Uint8Array, controller: TransformStreamDefaultController<Uint8Array>) {
    controller.enqueue(buf);
    if (this.chunkSize === 21 && this.mode === 'decrypt') {
      this.chunkSize = this.rs;
    }
    this.partialChunk = new Uint8Array(this.chunkSize);
    this.offset = 0;
  }

  transform(chunk: Uint8Array, controller: TransformStreamDefaultController<Uint8Array>) {
    let i = 0;

    if (this.offset > 0) {
      const len = Math.min(chunk.byteLength, this.chunkSize - this.offset);
      this.partialChunk.set(chunk.slice(0, len), this.offset);
      this.offset += len;
      i += len;

      if (this.offset === this.chunkSize) {
        this.send(this.partialChunk, controller);
      }
    }

    while (i < chunk.byteLength) {
      const remaining = chunk.byteLength - i;
      if (remaining >= this.chunkSize) {
        this.send(chunk.slice(i, i + this.chunkSize), controller);
        i += this.chunkSize;
      } else {
        const tail = chunk.slice(i);
        this.partialChunk.set(tail);
        this.offset = tail.byteLength;
        i += tail.byteLength;
      }
    }
  }

  flush(controller: TransformStreamDefaultController<Uint8Array>) {
    if (this.offset > 0) {
      controller.enqueue(this.partialChunk.slice(0, this.offset));
    }
  }
}

class ECETransformer implements Transformer<Uint8Array, Uint8Array> {
  private prevChunk?: Uint8Array;
  private seq = 0;
  private firstChunk = true;
  private key?: CryptoKey;
  private nonceBase?: Uint8Array;

  constructor(
    private mode: 'encrypt' | 'decrypt',
    private ikm: Uint8Array,
    private rs: number,
    private salt?: Uint8Array,
  ) {}

  private async importSecretKey() {
    return crypto.subtle.importKey('raw', bytesToArrayBuffer(this.ikm), 'HKDF', false, ['deriveKey']);
  }

  private async generateKey() {
    const inputKey = await this.importSecretKey();
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        salt: bytesToArrayBuffer(this.salt!),
        info: textToArrayBuffer('Content-Encoding: aes128gcm\0'),
        hash: 'SHA-256',
      },
      inputKey,
      { name: 'AES-GCM', length: 128 },
      true,
      ['encrypt', 'decrypt'],
    );
  }

  private async generateNonceBase() {
    const inputKey = await this.importSecretKey();
    const baseKey = await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        salt: bytesToArrayBuffer(this.salt!),
        info: textToArrayBuffer('Content-Encoding: nonce\0'),
        hash: 'SHA-256',
      },
      inputKey,
      { name: 'AES-GCM', length: 128 },
      true,
      ['encrypt', 'decrypt'],
    );
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', baseKey));
    return raw.slice(0, NONCE_LENGTH);
  }

  private generateNonce(seq: number) {
    const nonce = new Uint8Array(this.nonceBase!);
    const view = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
    const mixed = (view.getUint32(NONCE_LENGTH - 4) ^ seq) >>> 0;
    view.setUint32(NONCE_LENGTH - 4, mixed);
    return nonce;
  }

  private pad(data: Uint8Array, isLast: boolean) {
    if (data.length + TAG_LENGTH >= this.rs) {
      throw new Error('data too large for record size');
    }
    if (isLast) {
      return concatBytes(data, new Uint8Array([2]));
    }
    const padding = new Uint8Array(this.rs - data.length - TAG_LENGTH);
    padding[0] = 1;
    return concatBytes(data, padding);
  }

  private unpad(data: Uint8Array, isLast: boolean) {
    for (let i = data.length - 1; i >= 0; i--) {
      if (data[i]) {
        if (isLast && data[i] !== 2) throw new Error('invalid final record delimiter');
        if (!isLast && data[i] !== 1) throw new Error('invalid record delimiter');
        return data.slice(0, i);
      }
    }
    throw new Error('no delimiter found');
  }

  private createHeader() {
    const header = new Uint8Array(KEY_LENGTH + 5);
    header.set(this.salt!, 0);
    const view = new DataView(header.buffer);
    view.setUint32(KEY_LENGTH, this.rs);
    view.setUint8(KEY_LENGTH + 4, 0);
    return header;
  }

  private readHeader(buffer: Uint8Array) {
    if (buffer.length < 21) throw new Error('chunk too small for header');
    const salt = buffer.slice(0, KEY_LENGTH);
    const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    const rs = view.getUint32(KEY_LENGTH);
    const idlen = view.getUint8(KEY_LENGTH + 4);
    return { salt, rs, length: idlen + KEY_LENGTH + 5 };
  }

  private async encryptRecord(buffer: Uint8Array, seq: number, isLast: boolean) {
    const nonce = this.generateNonce(seq);
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: bytesToArrayBuffer(nonce) },
      this.key!,
      bytesToArrayBuffer(this.pad(buffer, isLast)),
    );
    return new Uint8Array(encrypted);
  }

  private async decryptRecord(buffer: Uint8Array, seq: number, isLast: boolean) {
    const nonce = this.generateNonce(seq);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytesToArrayBuffer(nonce), tagLength: 128 },
      this.key!,
      bytesToArrayBuffer(buffer),
    );
    return this.unpad(new Uint8Array(decrypted), isLast);
  }

  async start(controller: TransformStreamDefaultController<Uint8Array>) {
    if (this.mode === 'encrypt') {
      this.salt = crypto.getRandomValues(new Uint8Array(KEY_LENGTH));
      this.key = await this.generateKey();
      this.nonceBase = await this.generateNonceBase();
      controller.enqueue(this.createHeader());
    }
  }

  private async transformPrevChunk(isLast: boolean, controller: TransformStreamDefaultController<Uint8Array>) {
    if (this.mode === 'encrypt') {
      controller.enqueue(await this.encryptRecord(this.prevChunk!, this.seq, isLast));
      this.seq++;
      return;
    }

    if (this.seq === 0) {
      const header = this.readHeader(this.prevChunk!);
      this.salt = header.salt;
      this.rs = header.rs;
      this.key = await this.generateKey();
      this.nonceBase = await this.generateNonceBase();
    } else {
      controller.enqueue(await this.decryptRecord(this.prevChunk!, this.seq - 1, isLast));
    }
    this.seq++;
  }

  async transform(chunk: Uint8Array, controller: TransformStreamDefaultController<Uint8Array>) {
    if (!this.firstChunk) {
      await this.transformPrevChunk(false, controller);
    }
    this.firstChunk = false;
    this.prevChunk = chunk;
  }

  async flush(controller: TransformStreamDefaultController<Uint8Array>) {
    if (this.prevChunk) {
      await this.transformPrevChunk(true, controller);
    }
  }
}

function encryptStream(input: ReadableStream<Uint8Array>, key: Uint8Array, rs = ECE_RECORD_SIZE) {
  return transformStream(transformStream(input, new StreamSlicer(rs, 'encrypt')), new ECETransformer('encrypt', key, rs));
}

async function encryptSendBytes(data: Uint8Array, key: Uint8Array) {
  const encryptedStream = encryptStream(new Blob([bytesToArrayBuffer(data)]).stream() as ReadableStream<Uint8Array>, key);
  return streamToUint8Array(encryptedStream);
}

class SendKeychain {
  rawSecret: Uint8Array;
  private nonceValue = DEFAULT_NONCE;
  private rawAuthKey?: Uint8Array;

  constructor(secretKeyB64?: string, authKeyB64?: string) {
    this.rawSecret = secretKeyB64 ? b64ToArray(secretKeyB64) : crypto.getRandomValues(new Uint8Array(KEY_LENGTH));
    if (authKeyB64) this.rawAuthKey = b64ToArray(authKeyB64);
  }

  get nonce() {
    return this.nonceValue;
  }

  set nonce(value: string) {
    if (value) this.nonceValue = value;
  }

  private async importSecretKey() {
    return crypto.subtle.importKey('raw', bytesToArrayBuffer(this.rawSecret), 'HKDF', false, ['deriveKey']);
  }

  private async deriveAuthKey() {
    if (this.rawAuthKey) {
      return crypto.subtle.importKey('raw', bytesToArrayBuffer(this.rawAuthKey), { name: 'HMAC', hash: 'SHA-256' }, true, ['sign']);
    }
    const secretKey = await this.importSecretKey();
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        salt: bytesToArrayBuffer(new Uint8Array()),
        info: textToArrayBuffer('authentication'),
        hash: 'SHA-256',
      },
      secretKey,
      { name: 'HMAC', hash: { name: 'SHA-256' } },
      true,
      ['sign'],
    );
  }

  async authKeyB64() {
    const authKey = await this.deriveAuthKey();
    const raw = await crypto.subtle.exportKey('raw', authKey);
    return arrayToB64(new Uint8Array(raw));
  }

  async authHeader() {
    const authKey = await this.deriveAuthKey();
    const sig = await crypto.subtle.sign({ name: 'HMAC' }, authKey, bytesToArrayBuffer(b64ToArray(this.nonceValue)));
    return `send-v1 ${arrayToB64(new Uint8Array(sig))}`;
  }

  async encryptMetadata(metadata: { name: string; size: number; type: string; manifest?: Record<string, unknown> }) {
    const secretKey = await this.importSecretKey();
    const metaKey = await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        salt: bytesToArrayBuffer(new Uint8Array()),
        info: textToArrayBuffer('metadata'),
        hash: 'SHA-256',
      },
      secretKey,
      { name: 'AES-GCM', length: 128 },
      false,
      ['encrypt'],
    );
    const data = encoder.encode(JSON.stringify({
      name: metadata.name,
      size: metadata.size,
      type: metadata.type || 'application/octet-stream',
      manifest: metadata.manifest || {},
    }));
    return new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: bytesToArrayBuffer(new Uint8Array(12)), tagLength: 128 },
      metaKey,
      bytesToArrayBuffer(data),
    ));
  }
}

function normalizeSendBaseUrl(baseUrl: string) {
  return trimTrailing(baseUrl, '/');
}

function parseSendDownloadUrl(urlString: string, requireSecret = true) {
  const url = parseAllowedFetchUrl(urlString);
  if (!url) throw new Error('Invalid Send URL');
  const match = url.pathname.match(/\/download\/([0-9a-fA-F]{10,16})\/?$/);
  const secret = url.hash.slice(1);

  if (!match || (requireSecret ? !secret : !!secret)) {
    throw new Error('Invalid Send URL');
  }

  return {
    baseUrl: `${url.protocol}//${url.host}`,
    id: match[1],
    secret,
  };
}

export interface PreparedSendUpload {
  encryptedBytes: Uint8Array;
  metadataB64: string;
  authHeader: string;
  secretB64: string;
}

export async function prepareSendUpload(data: Uint8Array, filename: string, fileType = 'application/octet-stream'): Promise<PreparedSendUpload> {
  const keychain = new SendKeychain();
  const metadata = await keychain.encryptMetadata({ name: filename, size: data.byteLength, type: fileType });
  const verifierB64 = await keychain.authKeyB64();
  const encryptedBytes = await encryptSendBytes(data, keychain.rawSecret);
  return {
    encryptedBytes,
    metadataB64: arrayToB64(metadata),
    authHeader: `send-v1 ${verifierB64}`,
    secretB64: arrayToB64(keychain.rawSecret),
  };
}

/** The instance answered and refused this one request, which says nothing about whether it works for others. */
export class SendRefusedError extends Error {}

export function sendUploadTimeoutMs(bytes: number): number {
  return 30_000 + Math.ceil(bytes / 1024);
}

const byteLengthOf = (blocks: Uint8Array[]) => blocks.reduce((total, block) => total + block.byteLength, 0);

// fetch on Node copies a byte array before sending it, but passes streamed views on as they are.
function streamBlocks(blocks: Uint8Array[]): ReadableStream<Uint8Array> {
  let next = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next < blocks.length) controller.enqueue(blocks[next++]);
      else controller.close();
    },
  }, { highWaterMark: 0 });
}

// Workers take the length from the stream and ignore the header, Node takes it from the header.
function withLength(stream: ReadableStream<Uint8Array>, size: number): ReadableStream<Uint8Array> {
  return typeof FixedLengthStream === 'undefined' ? stream : stream.pipeThrough(new FixedLengthStream(size));
}

/** A body that is still arriving. `signal` ends the upload, because only the source knows whom it is waiting for. */
export interface StreamedUpload {
  size: number;
  stream: ReadableStream<Uint8Array>;
  signal: AbortSignal;
}

export async function proxySendUpload(baseUrl: string, encryptedBody: Uint8Array[] | StreamedUpload, metadataB64: string, authHeader: string, onDebug?: DebugFn, timeLimit = DEFAULT_TIME_LIMIT, dlimit = DEFAULT_DOWNLOAD_LIMIT): Promise<string> {
  const normalizedBaseUrl = normalizeSendBaseUrl(baseUrl);
  const { size, stream, signal } = Array.isArray(encryptedBody)
    ? { size: byteLengthOf(encryptedBody), stream: streamBlocks(encryptedBody), signal: AbortSignal.timeout(sendUploadTimeoutMs(byteLengthOf(encryptedBody))) }
    : encryptedBody;
  onDebug?.(`Send ${normalizedBaseUrl}: proxying pre-encrypted upload (${size} bytes, timeLimit=${timeLimit}s, dlimit=${dlimit})`);

  const res = await fetchNoRedirect(`${normalizedBaseUrl}/api/upload`, {
    method: 'POST',
    signal,
    headers: {
      'Authorization': authHeader,
      'X-File-Metadata': metadataB64,
      'X-Time-Limit': String(timeLimit),
      'X-Download-Limit': String(dlimit),
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(size),
    },
    body: withLength(stream, size),
    duplex: 'half',
  } as RequestInit);
  onDebug?.(`Send ${normalizedBaseUrl}: HTTP upload response ${res.status}`);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    const message = `Send upload failed: HTTP ${res.status}`;
    throw res.status >= 400 && res.status < 500 ? new SendRefusedError(message) : new Error(message);
  }

  const uploadInfo = await readJsonLimited(res, MAX_UPLOAD_ANSWER_BYTES);
  if (!uploadInfo?.url) {
    throw new Error('Send upload failed: missing URL');
  }
  onDebug?.(`Send ${normalizedBaseUrl}: upload accepted (id=${uploadInfo.id}, url=${uploadInfo.url})`);
  return String(uploadInfo.url);
}

async function fetchSendBlob(baseUrl: string, id: string, keychain: SendKeychain, onDebug?: DebugFn) {
  const normalizedBaseUrl = normalizeSendBaseUrl(baseUrl);
  const doFetch = async () => {
    const res = await fetchNoRedirect(`${normalizedBaseUrl}/api/download/blob/${id}`, {
      headers: { Authorization: await keychain.authHeader() },
      signal: AbortSignal.timeout(SLOW_TRANSFER_TIMEOUT_MS),
    });
    const nonce = parseNonce(res.headers.get('WWW-Authenticate'));
    return { res, nonce };
  };

  let { res, nonce } = await doFetch();
  onDebug?.(`Send ${normalizedBaseUrl}: blob fetch response ${res.status}`);
  if (res.status === 401 && nonce && nonce !== keychain.nonce) {
    keychain.nonce = nonce;
    onDebug?.(`Send ${normalizedBaseUrl}: received nonce challenge, retrying fetch`);
    ({ res } = await doFetch());
    onDebug?.(`Send ${normalizedBaseUrl}: retry response ${res.status}`);
  }

  if (!res.ok) {
    throw new Error(`Send download failed: HTTP ${res.status}`);
  }

  const bytes = await readLimited(res, MAX_TRANSFER_BYTES, SLOW_TRANSFER_TIMEOUT_MS);
  onDebug?.(`Send ${normalizedBaseUrl}: encrypted blob downloaded (${bytes.byteLength} bytes)`);
  return bytes;
}

export async function fetchSendEncryptedBlob(urlString: string, onDebug?: DebugFn, authKeyB64?: string): Promise<Uint8Array> {
  const { baseUrl, id, secret } = parseSendDownloadUrl(urlString, !authKeyB64);
  const keychain = new SendKeychain(secret || undefined, authKeyB64);
  onDebug?.(`Send ${baseUrl}: fetching encrypted blob ${id}`);
  return fetchSendBlob(baseUrl, id, keychain, onDebug);
}

async function deriveEceKey(ikm: Uint8Array, salt: Uint8Array) {
  const baseKey = await crypto.subtle.importKey('raw', bytesToArrayBuffer(ikm), 'HKDF', false, ['deriveKey']);
  const aesKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: bytesToArrayBuffer(salt),
      info: textToArrayBuffer('Content-Encoding: aes128gcm\0'),
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 128 },
    true,
    ['decrypt'],
  );
  const nonceKey = await crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      salt: bytesToArrayBuffer(salt),
      info: textToArrayBuffer('Content-Encoding: nonce\0'),
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 128 },
    true,
    ['encrypt', 'decrypt'],
  );
  const nonceBase = new Uint8Array(await crypto.subtle.exportKey('raw', nonceKey)).slice(0, NONCE_LENGTH);
  return { aesKey, nonceBase };
}

function eceNonce(nonceBase: Uint8Array, seq: number) {
  const nonce = new Uint8Array(nonceBase);
  const view = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);
  const mixed = (view.getUint32(NONCE_LENGTH - 4) ^ seq) >>> 0;
  view.setUint32(NONCE_LENGTH - 4, mixed);
  return nonce;
}

function eceUnpad(data: Uint8Array, isLast: boolean) {
  for (let i = data.length - 1; i >= 0; i--) {
    if (data[i]) {
      if (isLast && data[i] !== 2) throw new Error('invalid final record delimiter');
      if (!isLast && data[i] !== 1) throw new Error('invalid record delimiter');
      return data.slice(0, i);
    }
  }
  throw new Error('no delimiter found');
}

async function decryptEceBytes(encryptedBytes: Uint8Array, ikm: Uint8Array, onDebug?: DebugFn): Promise<Uint8Array> {
  if (encryptedBytes.length <= ECE_HEADER_LENGTH + TAG_LENGTH) throw new Error('Truncated Send blob');
  const headerView = new DataView(encryptedBytes.buffer, encryptedBytes.byteOffset, encryptedBytes.byteLength);
  const salt = encryptedBytes.slice(0, KEY_LENGTH);
  const rs = headerView.getUint32(KEY_LENGTH);
  const idlen = headerView.getUint8(KEY_LENGTH + 4);
  onDebug?.(`ECE header: salt=${salt.length}B, rs=${rs}, idlen=${idlen}`);
  if (idlen !== 0) throw new Error('Unsupported ECE key id');
  if (rs < MIN_ECE_RECORD_SIZE) throw new Error('ECE record size too small');
  const body = encryptedBytes.subarray(ECE_HEADER_LENGTH);
  if (Math.ceil(body.length / rs) > MAX_ECE_RECORDS) throw new Error('Too many ECE records');

  const { aesKey, nonceBase } = await deriveEceKey(ikm, salt);

  const parts: Uint8Array[] = [];
  let offset = 0;
  let seq = 0;

  while (offset < body.length) {
    const end = Math.min(offset + rs, body.length);
    const record = body.subarray(offset, end);
    const isLast = end >= body.length;

    const nonce = eceNonce(nonceBase, seq);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytesToArrayBuffer(nonce), tagLength: 128 },
      aesKey,
      bytesToArrayBuffer(record),
    );
    parts.push(eceUnpad(new Uint8Array(decrypted), isLast));
    offset = end;
    seq++;
  }

  let totalLen = 0;
  for (const p of parts) totalLen += p.length;
  const result = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of parts) { result.set(p, pos); pos += p.length; }
  return result;
}

export async function decryptSendBlob(encryptedBytes: Uint8Array, urlString: string, onDebug?: DebugFn): Promise<Uint8Array> {
  const { baseUrl, secret } = parseSendDownloadUrl(urlString);
  const key = b64ToArray(secret);
  onDebug?.(`Send ${baseUrl}: decrypting ECE blob client-side (${encryptedBytes.byteLength} bytes)`);
  const decryptedBytes = await decryptEceBytes(encryptedBytes, key, onDebug);
  onDebug?.(`Send ${baseUrl}: outer Send layer decrypted (${decryptedBytes.byteLength} bytes)`);
  return decryptedBytes;
}

export const SEND_AUTH_KEY_HEADER = 'X-Send-Auth-Key';

const SEND_AUTH_RE = /^send-v1 [A-Za-z0-9_-]{86}$/;
const SEND_METADATA_RE = /^[A-Za-z0-9_-]{24,4096}$/;

export function validSendUploadHeaders(auth: string, metadata: string): boolean {
  return SEND_AUTH_RE.test(auth) && SEND_METADATA_RE.test(metadata);
}

export function validSendAuthKey(value: string | null): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{86}$/.test(value);
}

export function isBareSendUrl(urlString: string) {
  try {
    parseSendDownloadUrl(urlString, false);
    return true;
  } catch {
    return false;
  }
}

function sameOriginDownload(urlString: string): boolean {
  if (typeof location === 'undefined') return false;
  try {
    const url = new URL(urlString);
    return url.origin === location.origin && /^\/dl\/(?:t(?:1h|7d)-)?[0-9a-f-]{36}$/.test(url.pathname) && !url.search && !url.hash;
  } catch {
    return false;
  }
}

/** The proxy gets only the HMAC key Send checks on download; the content key in the fragment stays in the browser. */
export async function fetchViaProxy(urlString: string, signal?: AbortSignal): Promise<Response> {
  if (sameOriginDownload(urlString)) return fetch(urlString, { cache: 'no-store', signal });
  const { secret } = parseSendDownloadUrl(urlString);
  const bare = urlString.slice(0, urlString.indexOf('#'));
  const authKey = await new SendKeychain(secret).authKeyB64();
  return fetch(`/api/send/fetch?url=${encodeURIComponent(bare)}`, { headers: { [SEND_AUTH_KEY_HEADER]: authKey }, signal });
}

export function isSendUrl(urlString: string) {
  try {
    parseSendDownloadUrl(urlString);
    return true;
  } catch {
    return false;
  }
}

function downloadTarget(urlString: string): string | null {
  try {
    if (isSendUrl(urlString)) {
      const { baseUrl, id } = parseSendDownloadUrl(urlString);
      return `${baseUrl}/${id}`.toLowerCase();
    }
    const url = new URL(urlString);
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

/** The distinct downloads a share may try. Its list is sender-controlled, so repeats and extras are dropped. */
export function downloadSources(urls: unknown): string[] {
  const sources = new Map<string, string>();
  for (const url of Array.isArray(urls) ? urls : []) {
    if (sources.size === MAX_DOWNLOAD_SOURCES) break;
    if (typeof url !== 'string') continue;
    const target = downloadTarget(url);
    if (target && !sources.has(target)) sources.set(target, url);
  }
  return [...sources.values()];
}

export type DownloadHooks = {
  onSource?: (url: string) => void;
  onResponse?: (status: number, url: string) => void;
  onProgress?: ByteProgress;
  onFailure?: (url: string, reason: string) => void;
};

/**
 * Returns the first source that downloads completely. Only transport failures move on to the next one, and every byte
 * received counts against one shared budget because nothing is authenticated yet.
 */
export async function downloadFirstSource(
  urls: string[],
  hooks: DownloadHooks = {},
  limits: { budget?: number; timeoutMs?: number } = {},
): Promise<{ url: string; bytes: Uint8Array; sendEncrypted: boolean } | null> {
  let budget = limits.budget ?? DOWNLOAD_BUDGET_BYTES;
  for (const url of urls) {
    if (budget <= 0) break;
    hooks.onSource?.(url);
    let res: Response;
    const unanswered = new AbortController();
    const timer = setTimeout(() => unanswered.abort(), limits.timeoutMs ?? SLOW_TRANSFER_TIMEOUT_MS);
    try {
      res = await fetchViaProxy(url, unanswered.signal);
    } catch (e: any) {
      hooks.onFailure?.(url, e?.message || 'request failed');
      continue;
    } finally {
      clearTimeout(timer);
    }
    hooks.onResponse?.(res.status, url);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      hooks.onFailure?.(url, `HTTP ${res.status}`);
      continue;
    }
    const sourceLimit = isSendUrl(url) ? MAX_TRANSFER_BYTES : MAX_FIRST_PARTY_BYTES;
    let received = 0;
    try {
      const bytes = await readResponseProgress(res, (loaded, total) => {
        received = loaded;
        hooks.onProgress?.(loaded, total);
      }, { maxBytes: Math.min(sourceLimit, budget), timeoutMs: limits.timeoutMs });
      return { url, bytes, sendEncrypted: res.headers.get('X-Send-Encrypted') === 'true' && isSendUrl(url) };
    } catch (e: any) {
      budget -= received;
      hooks.onFailure?.(url, e?.message || 'download failed');
    }
  }
  return null;
}
