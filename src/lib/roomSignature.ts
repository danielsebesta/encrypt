import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { arrayToB64url, b64urlToArray, stableStringify } from './chatCrypto';

const ED25519 = { name: 'Ed25519' };
// Only the canonical base64url spelling is accepted: the unused low bits of the last character must be zero, so one
// key or signature has exactly one string and cannot show up under several signer ids.
const B32 = '[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]';
const SIGNATURE_RE = /^[A-Za-z0-9_-]{85}[AQgw]$/;
const SIGNER_ID_RE = new RegExp(`^${B32}[.]${B32}$`);
const PQ_PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{1749}[AQgw]$/;
const PQ_SIGNATURE_RE = /^[A-Za-z0-9_-]{3226}[AEIMQUYcgkosw048]$/;
const PQ_SEED_BYTES = 32;
const PQ_CONTEXT = new TextEncoder().encode('encrypt.click/room-sig/v1');

function bytesToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * A per-room signing identity: Ed25519 (non-extractable) and ML-DSA-44 from a stored seed. Its id is the Ed25519
 * public key and the SHA-256 of the ML-DSA public key, so the id a member is known by commits to both halves.
 */
export type SigningIdentity = { publicKey: string; privateKey: CryptoKey; pqSeed: Uint8Array };

type PqKeys = { secretKey: Uint8Array; publicKey: string };
const pqKeys = new WeakMap<Uint8Array, PqKeys>();

function pqKeysOf(seed: Uint8Array): PqKeys {
  let keys = pqKeys.get(seed);
  if (!keys) {
    const pair = ml_dsa44.keygen(seed);
    keys = { secretKey: pair.secretKey, publicKey: arrayToB64url(pair.publicKey) };
    pqKeys.set(seed, keys);
  }
  return keys;
}

async function pqKeyHash(publicKey: Uint8Array): Promise<string> {
  return arrayToB64url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytesToArrayBuffer(publicKey))));
}

// The Ed25519 private half is created non-extractable so it can be stored in IndexedDB but never read back as bytes.
export async function generateSigningIdentity(): Promise<SigningIdentity> {
  const pair = await crypto.subtle.generateKey(ED25519, false, ['sign', 'verify']) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const pqSeed = crypto.getRandomValues(new Uint8Array(PQ_SEED_BYTES));
  const pq = pqKeysOf(pqSeed);
  return { publicKey: `${arrayToB64url(raw)}.${await pqKeyHash(b64urlToArray(pq.publicKey))}`, privateKey: pair.privateKey, pqSeed };
}

export function validPqSeed(value: unknown): value is Uint8Array {
  return value instanceof Uint8Array && value.length === PQ_SEED_BYTES;
}

export function validSignerId(value: unknown): value is string {
  return typeof value === 'string' && SIGNER_ID_RE.test(value);
}

const ID_NONCE_CHARS = 16;
const ID_NONCE_RE = /^[0-9a-f]{16}$/;

/** The start of every id a signer hands out: 132 bits of each half of its signer id. */
export function signerTag(signer: string): string {
  return signer.split('.').map((half) => half.slice(0, 22)).join('');
}

/**
 * Message and client ids are the signer's tag and a nonce, so an id belongs to one signer wherever it is used as a key.
 * A payload under an id its signer does not own is refused.
 */
export function ownedId(signer: string, nonce: string): string {
  return `${signerTag(signer)}-${nonce}`;
}

export function ownsId(signer: string, id: unknown): id is string {
  return typeof id === 'string' && ID_NONCE_RE.test(idNonce(id)) && id === ownedId(signer, idNonce(id));
}

/** The part of an id that names nobody, which is all a relay may see. */
export function idNonce(id: string): string {
  return id.slice(-ID_NONCE_CHARS);
}

export function idTag(id: string): string {
  return id.slice(0, -ID_NONCE_CHARS - 1);
}

/**
 * Both signatures cover the stable JSON of every field but the two signatures, including both public keys and the
 * room and stamp fields. ML-DSA signs under its own context string.
 */
export async function signPayload(identity: SigningIdentity, json: string): Promise<string> {
  const value = JSON.parse(json) as Record<string, unknown>;
  const { _sig, _pqsig, ...rest } = value;
  const pq = pqKeysOf(identity.pqSeed);
  const unsigned: Record<string, unknown> = { ...rest, _pk: identity.publicKey, _pq: pq.publicKey };
  const bytes = new TextEncoder().encode(stableStringify(unsigned));
  const sig = await crypto.subtle.sign(ED25519, identity.privateKey, bytesToArrayBuffer(bytes));
  const pqSig = ml_dsa44.sign(bytes, pq.secretKey, { context: PQ_CONTEXT });
  return JSON.stringify({ ...unsigned, _sig: arrayToB64url(new Uint8Array(sig)), _pqsig: arrayToB64url(pqSig) });
}

type VerifyKeys = { ed: CryptoKey; pq: Uint8Array };
const verifyKeys = new Map<string, Promise<VerifyKeys | null>>();
const MAX_VERIFY_KEYS = 1024;

// A signer's keys are parsed once per id and ML-DSA key; a _pq that does not hash to the id's second half is refused.
function verifyKeysOf(signer: string, pqPublicKey: string): Promise<VerifyKeys | null> {
  const cacheKey = `${signer}:${pqPublicKey}`;
  let keys = verifyKeys.get(cacheKey);
  if (!keys) {
    keys = (async () => {
      const [edPart, pqHash] = signer.split('.');
      const pq = b64urlToArray(pqPublicKey);
      if (pq.length !== ml_dsa44.lengths.publicKey || await pqKeyHash(pq) !== pqHash) return null;
      const ed = await crypto.subtle.importKey('raw', bytesToArrayBuffer(b64urlToArray(edPart!)), ED25519, false, ['verify']);
      return { ed, pq };
    })().catch(() => null);
    if (verifyKeys.size >= MAX_VERIFY_KEYS) verifyKeys.delete(verifyKeys.keys().next().value as string);
    verifyKeys.set(cacheKey, keys);
  }
  return keys;
}

export type SignatureFields = { _pk: string; _pq: string; _sig: string; _pqsig: string };

/** Only the shape: exact lengths and alphabet of the signer id, the ML-DSA public key and both signatures. */
export function validSignatureFields(value: Record<string, unknown>): value is Record<string, unknown> & SignatureFields {
  const { _pk, _pq, _sig, _pqsig } = value;
  return validSignerId(_pk) && typeof _pq === 'string' && PQ_PUBLIC_KEY_RE.test(_pq)
    && typeof _sig === 'string' && SIGNATURE_RE.test(_sig) && typeof _pqsig === 'string' && PQ_SIGNATURE_RE.test(_pqsig);
}

export async function verifyPayload(value: unknown): Promise<string | null> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !validSignatureFields(value as Record<string, unknown>)) return null;
  const { _sig, _pqsig, ...unsigned } = value as Record<string, unknown> & SignatureFields;
  const { _pk, _pq } = unsigned;
  try {
    const keys = await verifyKeysOf(_pk, _pq);
    if (!keys) return null;
    const bytes = new TextEncoder().encode(stableStringify(unsigned));
    if (!await crypto.subtle.verify(ED25519, keys.ed, bytesToArrayBuffer(b64urlToArray(_sig)), bytesToArrayBuffer(bytes))) return null;
    return ml_dsa44.verify(b64urlToArray(_pqsig), bytes, keys.pq, { context: PQ_CONTEXT }) ? _pk : null;
  } catch {
    return null;
  }
}
