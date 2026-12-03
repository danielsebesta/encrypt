export function padme(length: number): number {
  if (!Number.isInteger(length) || length < 0 || length > 0xffffffff) throw new Error('Invalid length');
  if (length < 2) return length;
  const exponent = 31 - Math.clz32(length);
  const bits = 32 - Math.clz32(exponent);
  const step = 2 ** (exponent - bits);
  return Math.ceil(length / step) * step;
}

export const PAD_MAX_CHARS = 65536;
// signPayload appends these after the padding is in place: ,"_pk":"<43.43 chars>" ,"_pq":"<1750>" ,"_sig":"<86>" ,"_pqsig":"<3227>"
export const SIGNATURE_BYTES = (8 + 87 + 1) + (8 + 1750 + 1) + (9 + 86 + 1) + (11 + 3227 + 1);
// The hybrid signature fields alone are 5190 bytes, so the floor sits above them and still hides payloads up to 954 bytes.
export const PAD_MIN_BYTES = 6144;

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/**
 * Adds a _pad field so the final JSON, once signed, is exactly a Padmé bucket long and never shorter than the minimum,
 * which makes typing notices, presence checks and short messages the same size on the wire.
 */
export function padPayload(json: string, extra = SIGNATURE_BYTES, minimum = PAD_MIN_BYTES): string {
  const value = JSON.parse(json) as Record<string, unknown>;
  const size = utf8Length(JSON.stringify({ ...value, _pad: '' })) + extra;
  const target = Math.max(minimum, padme(size));
  return JSON.stringify({ ...value, _pad: '0'.repeat(Math.min(target - size, PAD_MAX_CHARS)) });
}

export function validPad(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= PAD_MAX_CHARS);
}
