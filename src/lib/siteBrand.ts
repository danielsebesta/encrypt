import { envString } from '../platform/env';

export const PRODUCT_NAME = 'Encrypt.click';
export const PRODUCT_HOST = 'encrypt.click';
export const PRODUCT_ORIGIN = 'https://encrypt.click';

const MAX_NAME = 64;
// The name is spliced into HTML and script contexts raw, so quotes, backslashes, backticks and markup are out.
const NAME_RE = /^[^\x00-\x1f<>"'\\`&]{1,64}$/;

function cleanName(raw: string): string {
  const value = raw.trim().replace(/\s+/g, ' ');
  if (
    !value ||
    value === PRODUCT_NAME ||
    value.toLowerCase() === PRODUCT_HOST ||
    !NAME_RE.test(value) ||
    value.length > MAX_NAME
  ) {
    return PRODUCT_NAME;
  }
  return value;
}

export function siteName(): string {
  return cleanName(envString('SITE_NAME'));
}

export function isWhitelabeled(): boolean {
  return siteName() !== PRODUCT_NAME;
}

export function siteOrigin(fallback = PRODUCT_ORIGIN): string {
  const raw = envString('PUBLIC_URL');
  if (raw) {
    try {
      return new URL(raw).origin;
    } catch {}
  }
  const domain = envString('DOMAIN');
  if (domain && /^[A-Za-z0-9.-]+$/.test(domain)) return `https://${domain}`;
  return fallback;
}

export function siteHost(fallback = 'encrypt.click'): string {
  try {
    return new URL(siteOrigin(`https://${fallback}`)).hostname;
  } catch {
    return fallback;
  }
}

export function siteContact(): string {
  const email = envString('SITE_CONTACT_EMAIL').trim();
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 128) return email;
  const host = siteHost();
  if (isWhitelabeled() && host !== 'encrypt.click') return `security@${host}`;
  return 'security@encrypt.click';
}

export function siteHello(): string {
  const email = envString('SITE_HELLO_EMAIL').trim();
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 128) return email;
  const host = siteHost();
  if (isWhitelabeled() && host !== 'encrypt.click') return `hello@${host}`;
  return 'hello@encrypt.click';
}

function shortenerHost(): string | null {
  const raw = envString('SHORTENER_URL');
  if (!raw) return null;
  try {
    return new URL(raw).hostname;
  } catch {
    return null;
  }
}

// Every token is replaced in one pass and only as a whole host or address, so a value just inserted is never rewritten
// again, neither here nor when a page repeats the pass over translations that already carry the brand.
const ORIGIN = String.raw`(?<origin>https:\/\/[Ee]ncrypt\.click)`;
const TOKENS = String.raw`(?<short>l\.encrypt\.click)|(?<contact>(?:security|mail)@encrypt\.click)|(?<hello>hello@encrypt\.click)|(?<receive>encrypt\.click(?=\/u(?![\w-])))`;
const NAME = String.raw`(?<name>[Ee]ncrypt\.click)`;
const START = String.raw`(?<![\w@.-])`;
const END = String.raw`(?!\w|\.[A-Za-z0-9])`;
const TEXT_SOURCE = `(?:${ORIGIN}|${START}(?:${TOKENS}|${NAME}))${END}`;
// Leave the visible product name and crypto / storage labels intact (encrypt.click/chat/…, encrypt.click:alias:…).
const HTML_SOURCE = String.raw`(?:${ORIGIN}|(?<=>)(?<product>[Ee]ncrypt\.click)(?=<)|${START}(?:${TOKENS}|(?<label>encrypt\.click(?=[\/:]))|${NAME}))${END}`;

function replaceTokens(input: string, source: string): string {
  const name = siteName();
  const host = siteHost();
  const values: Record<string, string> = {
    origin: siteOrigin(),
    short: shortenerHost() ?? host,
    contact: siteContact(),
    hello: siteHello(),
    receive: host,
    product: PRODUCT_NAME,
    label: PRODUCT_HOST,
    name,
  };
  const kept = /encrypt\.click/i.test(name) ? `${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|` : '';
  return input.replace(new RegExp(kept + source, 'g'), (match, ...args) => {
    const groups = args[args.length - 1] as Record<string, string | undefined>;
    const token = Object.keys(groups).find(key => groups[key] !== undefined);
    return token ? values[token] : match;
  });
}

export function brandText(input: string): string {
  return isWhitelabeled() ? replaceTokens(input, TEXT_SOURCE) : input;
}

export function brandHtml(input: string): string {
  return isWhitelabeled() ? replaceTokens(input, HTML_SOURCE) : input;
}

const BRANDED_TEXT_FILES = new Set(['/security.txt', '/.well-known/security.txt', '/llms.txt']);

function brandableType(type: string | null, path?: string): 'html' | 'text' | null {
  if (!type) return null;
  const lower = type.toLowerCase();
  if (lower.includes('text/html')) return 'html';
  if (lower.includes('application/manifest') || lower.includes('webmanifest')) return 'text';
  if (lower.includes('text/plain') && path && BRANDED_TEXT_FILES.has(path)) return 'text';
  return null;
}

function weakEtag(body: string): string {
  let hash = 2166136261;
  for (let i = 0; i < body.length; i++) hash = Math.imul(hash ^ body.charCodeAt(i), 16777619);
  return `W/"wl-${(hash >>> 0).toString(16)}"`;
}

export async function applySiteBrand(response: Response, path?: string): Promise<Response> {
  if (!isWhitelabeled()) return response;
  if (response.status === 304 || response.status === 204) return response;
  const kind = brandableType(response.headers.get('content-type'), path);
  if (!kind || response.headers.get('content-range')) return response;
  const text = await response.text();
  const branded = kind === 'html' ? brandHtml(text) : brandText(text);
  if (branded === text) return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.set('ETag', weakEtag(branded));
  headers.set('Cache-Control', 'private, no-cache');
  return new Response(branded, { status: response.status, statusText: response.statusText, headers });
}
