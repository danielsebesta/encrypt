import { isKeyEnvelope } from '../../lib/keyEnvelope';
import { PASSWORD_ENVELOPE_OVERHEAD, sealedCompactLength } from '../../lib/passwordEnvelope';
import { classifyQrText, isReceivePath, receivePayload } from '../../lib/qrScan';
import { isRecipientEnvelope } from '../../lib/recipientEnvelope';
import { isCapsuleFragment, parseShareFragment } from '../../lib/shareLink';

/** Why nothing will come out of this share any more, however often somebody tries. */
export type EndedKind = 'used' | 'usedHere' | 'expired' | 'gone' | 'damaged' | 'broken' | 'newer' | 'otherKey';

export type PastedLink =
  | { kind: 'share'; fragment: string }
  | { kind: 'capsule'; fragment: string }
  | { kind: 'elsewhere'; url: string }
  | { kind: 'empty' | 'noEnd' | 'cut' | 'notLink' };

const KNOWN_ENVELOPES = ['ECP3\u0001', 'ECP4\u0003'];
/** Magic, version and Argon2id settings: the same in every link, so there is nothing to see in them. */
const FIXED_CHARS = 16;

function decode(text: string): string | null {
  try { return atob(text.replace(/-/g, '+').replace(/_/g, '/')); } catch { return null; }
}

/** What a link gives away about itself before anybody asks for a password. */
export function linkFault(fragment: string): 'damaged' | 'newer' | null {
  const version = Number(/^v=(\d+)&/.exec(fragment)?.[1] ?? 2);
  if (version > 3) return 'newer';
  const link = parseShareFragment(fragment);
  const head = link && decode(link.payload.slice(0, 8));
  if (!head) return 'damaged';
  if (link.recipients) return head.startsWith('\u001f\u008b') ? null : 'damaged';
  if (KNOWN_ENVELOPES.some((magic) => head.startsWith(magic))) return null;
  return /^ECP\d/.test(head) ? 'newer' : 'damaged';
}

/** For what a person typed or pasted: too short to be anything this site has sealed. Links that are opened never go through here. */
function cutShort(fragment: string): boolean {
  const link = parseShareFragment(fragment);
  if (!link || link.recipients) return !link;
  const bytes = Math.floor((link.payload.length * 3) / 4);
  return bytes < (decode(link.payload.slice(0, 8))?.startsWith(KNOWN_ENVELOPES[1]) ? sealedCompactLength(1) : PASSWORD_ENVELOPE_OVERHEAD);
}

const plain = (text: string) => { try { return decodeURIComponent(text); } catch { return text; } };

/** People paste the whole message with the link somewhere in it, or the address without its beginning. */
function addressIn(text: string, here: { protocol: string }): string {
  const found = text.match(/https?:\/\/[^\s<>"]+/gi) ?? [];
  const share = found.find((url) => { try { return isReceivePath(new URL(url).pathname); } catch { return false; } });
  const address = share ?? found[0];
  if (address) return address;
  const bare = text.trim();
  return /^[\w.-]+(?::\d+)?\/u\/?[#?]/.test(bare) ? `${here.protocol}//${bare}` : bare;
}

export function readPastedLink(text: string, here: { origin: string; pathname: string; protocol: string }): PastedLink {
  if (!text.trim()) return { kind: 'empty' };
  const address = addressIn(text, here);
  const target = classifyQrText(address, here);
  let fragment = address.replace(/^#/, '');
  if (target.kind !== 'text') {
    const url = new URL(target.kind === 'receive' ? address : target.url);
    if (isCapsuleFragment(url.hash.slice(1)) && url.origin === here.origin) return { kind: 'capsule', fragment: url.hash.slice(1) };
    if (!isReceivePath(url.pathname)) return { kind: 'elsewhere', url: url.href };
    fragment = receivePayload(url);
    if (!fragment) return { kind: 'noEnd' };
  }
  fragment = plain(fragment);
  const fault = linkFault(fragment);
  if (fault === 'newer') return { kind: 'share', fragment };
  if (!fault && !cutShort(fragment)) return { kind: 'share', fragment };
  return { kind: target.kind !== 'text' || /^(?:v=\d+&|RUNQ)/.test(fragment) ? 'cut' : 'notLink' };
}

/** The first bytes of the seal itself, to be shown. */
export function cipherSample(fragment: string, length = 160): string {
  const link = parseShareFragment(fragment);
  if (!link) return '';
  return link.payload.slice(link.recipients ? 0 : FIXED_CHARS).slice(0, length);
}

export function payloadBytes(fragment: string): number {
  return Math.floor(((parseShareFragment(fragment)?.payload.length ?? 0) * 3) / 4);
}

export function looksSealed(head: Uint8Array): boolean {
  return String.fromCharCode(...head.subarray(0, 3)) === 'ECP' || isKeyEnvelope(head) || isRecipientEnvelope(head);
}

/**
 * Why a seal did not open. The full envelope checks the password before anything else, so whatever fails after that is
 * damage and no other password would help. The compact one cannot tell the two apart.
 */
export function openingFault(error: unknown, sealed: Uint8Array): 'password' | 'damaged' | 'failed' {
  const { name = '', message = '' } = (error ?? {}) as Partial<Error>;
  if (message === 'Wrong password') return 'password';
  const magic = String.fromCharCode(...sealed.subarray(0, 4));
  if (magic === 'ECK1' && name !== 'RangeError') return 'password';
  if (name === 'OperationError') return magic === 'ECP4' ? 'password' : 'damaged';
  return /^(?:Truncated|Invalid|Unsupported|Trailing)\b/.test(message) ? 'damaged' : 'failed';
}
